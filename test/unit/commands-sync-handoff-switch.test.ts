import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pickSessionClients, resolveRepoRoot, runHandoff } from '../../src/commands/handoff.js';
import { hasDesktopApp, listSwitchTargets, openDesktopApp, runSwitch } from '../../src/commands/switch.js';
import { createScopePlan, runSync } from '../../src/commands/sync.js';
import { findExecutable } from '../../src/core/exec.js';
import { sha256 } from '../../src/core/fs-utils.js';
import { SHIPPED_SESSION_SCRIPTS } from '../../src/templates/index.js';
import { createSandbox, type Sandbox, writeExecutable } from '../helpers.js';

function captureLogs(t: test.TestContext) {
  const out: string[] = [];
  const warn: string[] = [];
  const err: string[] = [];
  t.mock.method(console, 'log', (...args: unknown[]) => out.push(args.map(String).join(' ')));
  t.mock.method(console, 'warn', (...args: unknown[]) => warn.push(args.map(String).join(' ')));
  t.mock.method(console, 'error', (...args: unknown[]) => err.push(args.map(String).join(' ')));
  return { out, warn, err };
}

function seedClaudeSession(
  s: Sandbox,
  id: string,
  opts: {
    cwd?: string;
    title?: string | null;
    requests?: string[];
    replies?: string[];
    unfinished?: boolean;
    todos?: Array<{ content: string; status: string }>;
    files?: string[];
    timestamp?: string;
  } = {}
) {
  const cwd = opts.cwd ?? s.repo;
  const slug = path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-');
  const requests = opts.requests ?? ['Implement feature'];
  const replies = opts.replies ?? ['Implemented feature'];
  const ts = opts.timestamp;
  const lines: unknown[] = [];
  if (opts.title) lines.push({ type: 'custom-title', customTitle: opts.title });
  requests.forEach((req, i) => {
    lines.push({ type: 'user', cwd, ...(ts ? { timestamp: ts } : {}), message: { content: req } });
    const rep = replies[i];
    if (rep !== undefined) {
      const blocks: unknown[] = [{ type: 'text', text: rep }];
      if (i === requests.length - 1) {
        for (const f of opts.files ?? []) blocks.push({ type: 'tool_use', name: 'Write', input: { file_path: f } });
        if (opts.todos) blocks.push({ type: 'tool_use', name: 'TodoWrite', input: { todos: opts.todos } });
      }
      lines.push({ type: 'assistant', cwd, ...(ts ? { timestamp: ts } : {}), message: { content: blocks } });
    }
  });
  if (opts.unfinished) {
    lines.push({ type: 'assistant', cwd, ...(ts ? { timestamp: ts } : {}), message: { content: [{ type: 'tool_use', name: 'Bash', input: {} }] } });
  }
  s.write(`.claude/projects/${slug}/${id}.jsonl`, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

test('runSync covers scope selection, session hook upgrades, check/dryRun/diff/apply, conflicts, warnings, and notes', (t) => {
  const s = createSandbox(t);
  const logs = captureLogs(t);

  // createScopePlan on non-win32 uses 'dir'
  assert.ok(createScopePlan({ scope: 'global', command: 't', canonicalRoot: path.join(s.home, '.agents'), workspace: s.repo, platform: 'linux' }));

  // Scope selection errors
  assert.throws(() => runSync({ ...s.opts, scope: 'workspace', workspace: s.home, quiet: true }), /home directory is the global scope/);
  assert.throws(() => runSync({ ...s.opts, scope: 'global', quiet: true }), /Global canonical directory not found/);
  assert.throws(() => runSync({ ...s.opts, scope: 'workspace', quiet: true }), /Workspace canonical directory not found/);
  assert.throws(() => runSync({ ...s.opts, scope: 'all', quiet: true }), /No \.agents\/ directory found/);
  // Initialize both global and workspace with shipped session hook upgrade + warning + conflict + note
  s.write('.agents/onesetup.config.json', { clients: ['claude-code', 'hermes'] });
  s.write('.agents/AGENTS.md', '# Global rules\n');
  s.write('.agents/mcp.json', { version: 1, servers: { s1: { command: 'node' } } });
  s.write('.agents/hooks/session-memory-inject.mjs', '// old shipped hook\n');
  s.write('.claude/CLAUDE.md', 'User hand-written global rules\n');
  s.write('code/repo/.agents/onesetup.config.json', { clients: ['cursor'] });
  s.write('code/repo/AGENTS.md', '# Repo rules\n');
  s.write('code/repo/.agents/hooks.manifest.json', { version: 1, hooks: [{ id: 'bad', event: 'Notification', script: 'hooks/n.mjs' }] });

  const oldHash = sha256('// old shipped hook\n');
  (SHIPPED_SESSION_SCRIPTS as Set<string>).add(oldHash);
  try {
    // Check mode detects drift + conflict + warning + note
    const checkDrift = runSync({ ...s.opts, scope: 'all', check: true, diff: true, quiet: false });
    assert.equal(checkDrift.exitCode, 1);
    assert.equal(checkDrift.inSync, false);
    assert.ok(checkDrift.diff);
    assert.ok(logs.warn.some((w) => w.includes('WARN:')));
    assert.ok(logs.err.some((e) => e.includes('DRIFT DETECTED')));
    assert.ok(logs.err.some((e) => e.includes('CONFLICTS')));
    assert.ok(logs.out.some((o) => o.includes('NOTE:')));

    // Dry run prints DRY RUN
    logs.out.length = 0;
    const dry = runSync({ ...s.opts, scope: 'all', dryRun: true, quiet: false });
    assert.equal(dry.exitCode, 0);
    assert.match(logs.out.join('\n'), /DRY RUN/);

    // Apply writes changes and saves backups
    logs.out.length = 0;
    const applied = runSync({ ...s.opts, scope: 'all', quiet: false });
    assert.equal(applied.exitCode, 0);
    assert.ok(applied.backups.length > 0);
    assert.match(logs.out.join('\n'), /APPLIED/);
    assert.match(logs.out.join('\n'), /Previous state saved/);
  } finally {
    (SHIPPED_SESSION_SCRIPTS as Set<string>).delete(oldHash);
  }

  // After apply, conflict still exists with 0 changes -> check returns exitCode 1 and sync prints Already in sync
  logs.out.length = 0;
  const checkConflictOnly = runSync({ ...s.opts, scope: 'global', check: true, quiet: false });
  assert.equal(checkConflictOnly.exitCode, 1);
  assert.equal(checkConflictOnly.changes.length, 0);
  runSync({ ...s.opts, scope: 'global', quiet: false });
  assert.match(logs.out.join('\n'), /Already in sync/);

  // Adopt resolves conflict, then check passes with IN SYNC
  runSync({ ...s.opts, scope: 'global', adopt: true, quiet: true });
  logs.out.length = 0;
  const cleanCheck = runSync({ ...s.opts, scope: 'global', check: true, quiet: false });
  assert.equal(cleanCheck.exitCode, 0);
  assert.equal(cleanCheck.inSync, true);
  assert.match(logs.out.join('\n'), /IN SYNC/);
});

test('runHandoff covers resolveRepoRoot, capture, auto-capture, rendering, init, archive, and status', (t) => {
  const s = createSandbox(t);
  const logs = captureLogs(t);
  const gitBin = findExecutable('git')!;
  execFileSync(gitBin, ['init', '-q'], { cwd: s.repo });

  // resolveRepoRoot: subfolder inside git repo, junction into subfolder (hits fallback path.resolve(top)), home as git repo, direct .agents dir
  const sub = path.join(s.repo, 'src', 'nested');
  fs.mkdirSync(sub, { recursive: true });
  assert.equal(resolveRepoRoot(sub, s.home), s.repo);
  const linkSub = path.join(s.home, 'link-to-sub');
  fs.symlinkSync(sub, linkSub, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(resolveRepoRoot(linkSub, s.home), path.resolve(s.repo));
  assert.equal(resolveRepoRoot(s.home, s.home), s.home);
  s.write('with-agents/.agents/onesetup.config.json', {});
  assert.equal(resolveRepoRoot(path.join(s.home, 'with-agents'), s.home), path.join(s.home, 'with-agents'));

  // pickSessionClients aliases and error
  assert.deepEqual(pickSessionClients('claude'), ['claude-code']);
  assert.deepEqual(pickSessionClients('gemini'), ['gemini-cli']);
  assert.throws(() => pickSessionClients('bogus'), /Cannot capture from "bogus"/);

  // Unknown subcommand throws
  assert.throws(() => runHandoff({ subcommand: 'nope', home: s.home, workspace: s.repo, quiet: true }), /Unknown handoff subcommand/);

  // Status when missing, default args
  const emptyStatus = runHandoff({ home: s.home, workspace: s.repo, quiet: false });
  assert.equal(emptyStatus.wsContent, '');
  assert.match(logs.out.join('\n'), /missing/);
  assert.ok(runHandoff());

  // Archive when idle
  assert.equal(runHandoff({ subcommand: 'archive', home: s.home, workspace: s.repo, quiet: false }).archivedTo, null);

  // Capture with no sessions: throws when manual, returns no-session when auto
  assert.throws(() => runHandoff({ subcommand: 'capture', home: s.home, workspace: s.repo, quiet: true }), /No .* session found/);
  assert.equal(
    runHandoff({ subcommand: 'capture', auto: true, home: s.home, workspace: s.repo, quiet: true }).outcome,
    'no-session'
  );
  // Auto-capture outside a repo (home dir) returns kept
  assert.equal(runHandoff({ subcommand: 'capture', auto: true, home: s.home, workspace: s.home, quiet: true }).outcome, 'kept');

  // Seed rich session to exercise clip, widen, >5 exchanges, todos (open+done), >12 files, unfinished, git status & branch
  const manyFiles = Array.from({ length: 14 }, (_, i) => `src/file-${i}.ts`);
  seedClaudeSession(s, 'abcd1111', {
    title: 'Long Session Topic',
    requests: [
      `Goal ${'word '.repeat(1200)}end`,
      'Step 2',
      'Step 3',
      'Step 4',
      'Step 5',
      'Step 6',
      'Short follow-up referencing previous reply',
    ],
    replies: ['Ans 1', 'Ans 2', 'Ans 3', 'Ans 4', 'Ans 5', 'Detailed reply before latest', 'Progress update 1'],
    unfinished: true,
    todos: [
      { content: 'Finished item', status: 'completed' },
      { content: 'Next item', status: 'pending' },
    ],
    files: manyFiles,
    timestamp: '2026-12-12T10:00:00Z',
  });
  seedClaudeSession(s, 'abcd2222', {
    requests: ['Unanswered earlier', 'Answered earlier', `Long finished latest ${'x'.repeat(220)}`],
    replies: [undefined as unknown as string, 'Previous answer', 'Final answer'],
    unfinished: false,
    timestamp: '',
  });
  // Keep abcd1111 newer on disk so findLatestSession picks abcd1111 (with real updatedAt) for preferOwnNote
  const slugDir = path.join(s.home, '.claude', 'projects', path.resolve(s.repo).replace(/[^a-zA-Z0-9]/g, '-'));
  fs.utimesSync(path.join(slugDir, 'abcd2222.jsonl'), new Date(1000), new Date(1000));
  fs.utimesSync(path.join(slugDir, 'abcd1111.jsonl'), new Date(9000), new Date(9000));
  s.write('code/repo/dirty.txt', 'uncommitted\n');

  // chooseSession errors: <4 chars, ambiguous prefix, missing id
  assert.throws(() => runHandoff({ subcommand: 'capture', session: 'abc', home: s.home, workspace: s.repo, quiet: true }), /at least 4 characters/);
  assert.throws(() => runHandoff({ subcommand: 'capture', session: 'abcd', home: s.home, workspace: s.repo, quiet: true }), /matches 2 sessions/);
  assert.throws(() => runHandoff({ subcommand: 'capture', session: 'zzzz9999', home: s.home, workspace: s.repo, quiet: true }), /No session "zzzz9999"/);

  // Dry-run capture by specific session id (unfinished + rich metadata)
  const dryCap = runHandoff({ subcommand: 'capture', session: 'abcd1111', dryRun: true, home: s.home, workspace: s.repo, quiet: false });
  assert.equal(dryCap.outcome, 'captured');
  assert.match(dryCap.content ?? '', /\[...\]/);
  assert.match(dryCap.content ?? '', /earlier steps are done/);
  assert.match(dryCap.content ?? '', /\.\.\. and 2 more/);
  assert.match(dryCap.content ?? '', /Uncommitted changes/);

  // Real capture of finished session without timestamp -> 'last active unknown'
  const cap2 = runHandoff({ subcommand: 'capture', session: 'abcd2222', home: s.home, workspace: s.repo, quiet: false });
  assert.equal(cap2.outcome, 'captured');
  assert.match(cap2.content ?? '', /last active unknown/);
  assert.equal(s.read('code/repo/.agents/memory/local/.gitignore'), '*\n');

  // Auto-capture when mark is already newer returns kept; re-capturing latest session works
  const autoUpToDate = runHandoff({ subcommand: 'capture', auto: true, home: s.home, workspace: s.repo, quiet: true });
  assert.equal(autoUpToDate.outcome, 'kept');

  // Capture with manual note: empty throws, new note replaces (captured), identical note -> kept
  assert.throws(() => runHandoff({ subcommand: 'capture', note: '   ', home: s.home, workspace: s.repo, quiet: true }), /note is empty/);
  const noteCap = runHandoff({ subcommand: 'capture', note: '# Hand-written note\n\nDetails.\n', home: s.home, workspace: s.repo, quiet: true });
  assert.equal(noteCap.outcome, 'captured');
  const noteKept = runHandoff({ subcommand: 'capture', note: '# Hand-written note\n\nDetails.\n', home: s.home, workspace: s.repo, quiet: true });
  assert.equal(noteKept.outcome, 'kept');

  // Auto-capture respects hand-written note (active && !mark -> kept)
  assert.equal(runHandoff({ subcommand: 'capture', auto: true, home: s.home, workspace: s.repo, quiet: true }).outcome, 'kept');
  // preferOwnNote keeps recent hand-written note
  assert.equal(runHandoff({ subcommand: 'capture', preferOwnNote: true, home: s.home, workspace: s.repo, quiet: true }).outcome, 'kept');

  // Explicit capture replaces hand-written note and archives it
  const replaced = runHandoff({ subcommand: 'capture', home: s.home, workspace: s.repo, quiet: false });
  assert.ok(replaced.archivedTo);

  // Init replaces existing (archives it), writes SESSION_LOG.md, second init keeps existing SESSION_LOG.md
  const init1 = runHandoff({ subcommand: 'init', home: s.home, workspace: s.repo, quiet: false });
  assert.ok(init1.archivedTo);
  assert.ok(fs.existsSync(path.join(s.repo, '.agents', 'memory', 'local', 'SESSION_LOG.md')));
  const init2 = runHandoff({ subcommand: 'init', home: s.home, workspace: s.repo, quiet: true });
  assert.ok(init2.archivedTo);

  // Init in non-git folder hits branch || 'unknown'
  const plainDir = path.join(s.home, 'plain-proj');
  fs.mkdirSync(plainDir, { recursive: true });
  runHandoff({ subcommand: 'init', home: s.home, workspace: plainDir, quiet: true });
  assert.match(s.read('plain-proj/.agents/memory/local/HANDOFF.md'), /Branch:\*\* unknown/);

  // Status with both global and workspace present
  s.write('.agents/memory/active-context.md', '# Global Active\n');
  const fullStatus = runHandoff({ subcommand: 'status', home: s.home, workspace: s.repo, quiet: false });
  assert.ok(fullStatus.globalContent && fullStatus.wsContent);

  // Archive with non-alphanumeric slug falls back to 'session'
  const arch = runHandoff({ subcommand: 'archive', slug: '', home: s.home, workspace: s.repo, quiet: false });
  assert.ok(arch.archivedTo && arch.archivedTo.includes('-session.md'));
});

test('hasDesktopApp, openDesktopApp, listSwitchTargets, and runSwitch cover all launchers, platforms, setups, and errors', (t) => {
  const s = createSandbox(t);
  const logs = captureLogs(t);

  // Mock childProcess.spawnSync and spawn to test desktop app helpers across all platforms safely
  const spawnSyncMock = t.mock.method(childProcess, 'spawnSync', (file: string) => {
    if (String(file).includes('reg.exe')) return { status: 0, stdout: '' } as ReturnType<typeof childProcess.spawnSync>;
    return { status: 0, stdout: 'claude.desktop\n' } as ReturnType<typeof childProcess.spawnSync>;
  });
  const spawned: Array<{ file: string; args: string[] }> = [];
  const spawnMock = t.mock.method(childProcess, 'spawn', (file: string, args: string[]) => {
    spawned.push({ file, args });
    return {
      on: (_ev: string, cb: () => void) => cb(),
      unref: () => undefined,
    } as unknown as ReturnType<typeof childProcess.spawn>;
  });

  const app = { label: 'Claude', scheme: 'claude', macName: 'Claude' };
  const origSysRoot = process.env.SystemRoot;
  assert.equal(hasDesktopApp(app, { home: s.home, platform: 'win32' }), true);
  delete process.env.SystemRoot;
  assert.equal(hasDesktopApp(app, { home: s.home, platform: 'win32' }), true);
  openDesktopApp(app, 'win32');
  process.env.SystemRoot = origSysRoot;
  openDesktopApp(app, 'win32');
  openDesktopApp(app, 'darwin');
  openDesktopApp(app, 'linux');

  // /Applications is a real system folder, so this check only runs where Claude is not installed there.
  if (!fs.existsSync('/Applications/Claude.app')) assert.equal(hasDesktopApp(app, { home: s.home, platform: 'darwin' }), false);
  fs.mkdirSync(path.join(s.home, 'Applications', 'Claude.app'), { recursive: true });
  assert.equal(hasDesktopApp(app, { home: s.home, platform: 'darwin' }), true);

  // Linux xdg-mime found vs absent
  const origPlat = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
  const fakeLinuxBin = path.join(s.home, 'lbin');
  // Linux only treats a file as a command when it is executable, so write these stubs with the execute bit set.
  fs.mkdirSync(fakeLinuxBin, { recursive: true });
  fs.writeFileSync(path.join(fakeLinuxBin, 'xdg-mime'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(fakeLinuxBin, 'xdg-open'), '#!/bin/sh\n', { mode: 0o755 });
  const origPath = process.env.PATH;
  process.env.PATH = fakeLinuxBin;
  try {
    assert.equal(hasDesktopApp(app, { home: s.home, platform: 'linux' }), true);
    openDesktopApp(app, 'linux');
    process.env.PATH = '';
    assert.equal(hasDesktopApp(app, { home: s.home, platform: 'linux' }), false);
  } finally {
    if (origPath !== undefined) process.env.PATH = origPath;
    if (origPlat) Object.defineProperty(process, 'platform', origPlat);
  }
  // Default arguments check the real machine, so only the result type is asserted here.
  assert.equal(typeof hasDesktopApp(app), 'boolean');

  // listSwitchTargets default & custom
  const targets = listSwitchTargets({ home: s.home, env: {}, platform: 'darwin' });
  assert.ok(targets.some((x) => x.id === 'claude-code' && x.app === 'Claude'));
  assert.ok(listSwitchTargets().length > 0);

  // runSwitch validation errors
  assert.throws(() => runSwitch({ to: 'unknown', ...s.opts, quiet: true }), /Cannot switch to "unknown"/);
  assert.throws(() => runSwitch({ to: 'cursor', app: true, ...s.opts, quiet: true }), /has no desktop app/);
  assert.throws(() => runSwitch({ to: 'codex', ...s.opts, workspace: s.home, quiet: true }), /Run this inside the repository/);
  assert.throws(() => runSwitch({ to: 'codex', ...s.opts, quiet: true }), /Nothing to hand over/);

  // Seed session + global/workspace configs covering all SetupReport statuses: applied, pending, matched, conflict, skipped, failed
  seedClaudeSession(s, 'sw-1111', { requests: ['Build API'], replies: ['Done'], timestamp: '2026-12-12T10:00:00Z' });
  s.write('.agents/onesetup.config.json', { clients: ['codex', 'claude-code', 'cursor', 'copilot', 'opencode', 'devin', 'gemini-cli', 'hermes', 'openclaw', 'antigravity'] });
  s.write('.agents/AGENTS.md', '# Global\n');
  s.write('.codex/AGENTS.md', 'Hand-written conflict\n');
  s.write('code/repo/.agents/onesetup.config.json', { clients: ['claude-code'] }); // does NOT include codex -> skipped

  // Uninitialized workspace hits !isInitialized(root) in syncSetup
  const sUninit = createSandbox(t);
  sUninit.write('code/repo/.agents/memory/local/HANDOFF.md', '# Ready\n\nContinue.\n');
  const uninitSw = runSwitch({ to: 'codex', open: 'no', ...sUninit.opts, env: { PATH: '' }, quiet: true });
  assert.ok(uninitSw.setup.every((r) => r.status === 'skipped'));

  // Dry run with diff + captured session + pending changes (prints note, captured session, pending/skipped)
  s.write('.agents/mcp.json', { version: 1, servers: { pendingSrv: { command: 'node' } } });
  const dryRes = runSwitch({ to: 'codex', dryRun: true, diff: true, ...s.opts, env: { PATH: '' }, quiet: false });
  assert.equal(dryRes.outcome, 'captured');
  assert.ok(dryRes.setup.some((r) => r.status === 'pending'));
  assert.match(logs.out.join('\n'), /would capture Claude Code session/);

  // Reviewed diff mismatch throws
  assert.throws(
    () => runSwitch({ to: 'codex', reviewed: { note: '# Reviewed\n', diff: 'stale-diff' }, ...s.opts, quiet: true }),
    /different from the ones you reviewed/
  );

  // Reviewed with matching diff, sync: false, and missing binary -> exitCode 1 + warning
  const noBinRes = runSwitch({
    to: 'codex',
    sync: false,
    open: 'here',
    reviewed: { note: '# Reviewed note\n', diff: '' },
    ...s.opts,
    env: { PATH: '' },
    quiet: false,
  });
  assert.equal(noBinRes.outcome, 'reviewed');
  assert.equal(noBinRes.exitCode, 1);
  assert.ok(noBinRes.warnings.some((w) => w.includes('not found')));

  // Sync setup: applied + conflict + warnings + matched + failed
  s.write('.agents/AGENTS.md', '# Global\n');
  s.write('.codex/AGENTS.md', 'Hand-written conflict\n');
  s.write('.codex/config.toml', '');
  s.write('.agents/mcp.json', { version: 1, servers: { s1: { command: 'node' } } });
  const appliedWithConflict = runSwitch({ to: 'codex', open: 'no', diff: true, ...s.opts, env: { PATH: '' }, quiet: false });
  assert.ok(appliedWithConflict.setup.some((r) => r.status === 'applied'));
  assert.ok(appliedWithConflict.conflicts.length > 0);
  // Second run: conflict-only status
  const conflictOnly = runSwitch({ to: 'codex', open: 'no', ...s.opts, env: { PATH: '' }, quiet: false });
  assert.ok(conflictOnly.setup.some((r) => r.status === 'conflict'));
  // Remove conflict -> matched status
  fs.unlinkSync(path.join(s.home, '.codex', 'AGENTS.md'));
  runSwitch({ to: 'codex', open: 'no', ...s.opts, env: { PATH: '' }, quiet: true });
  const matched = runSwitch({ to: 'codex', open: 'no', ...s.opts, env: { PATH: '' }, quiet: false });
  assert.ok(matched.setup.some((r) => r.status === 'matched'));

  // Broken client config triggers failed status + exitCode 1
  s.write('.codex/config.toml', '[broken =');
  const failed = runSwitch({ to: 'codex', open: 'no', ...s.opts, env: { PATH: '' }, quiet: false });
  assert.equal(failed.exitCode, 1);
  assert.ok(failed.setup.some((r) => r.status === 'failed'));
  s.write('.codex/config.toml', '');

  // Desktop app mode: dryRun with diff, open: 'here' when found, and open: 'here' when not found
  const appDry = runSwitch({ to: 'claude', app: true, dryRun: true, diff: true, sync: false, ...s.opts, quiet: false });
  assert.equal(appDry.opened, false);
  const appFound = runSwitch({ to: 'claude', app: true, open: 'here', sync: false, ...s.opts, platform: 'darwin', quiet: false });
  assert.equal(appFound.opened, true);
  assert.equal(appFound.exitCode, 0);
  const appMissing = runSwitch({ to: 'codex', app: true, open: 'here', sync: false, ...s.opts, platform: 'darwin', quiet: false });
  assert.equal(appMissing.opened, false);
  assert.equal(appMissing.exitCode, 1);
  // Desktop app mode with failed setup sets exitCode = 1 even when open: 'no'
  s.write('.codex/config.toml', '[broken =');
  assert.equal(runSwitch({ to: 'codex', app: true, open: 'no', ...s.opts, quiet: true }).exitCode, 1);
  s.write('.codex/config.toml', '');

  // Real CLI launchers: withPrompt (copilot, devin, gemini, hermes, claude) + withoutPrompt (cursor, agy, opencode, claw/openclaw)
  const binDir = path.join(s.home, 'agent-bins');
  // `xterm` is the window program that Linux looks for; its spawn is mocked in this test, so nothing really starts.
  for (const name of ['claude', 'codex', 'cursor', 'agy', 'copilot', 'opencode', 'devin', 'gemini', 'hermes', 'openclaw', 'xterm']) {
    if (process.platform === 'win32') s.write(`agent-bins/${name}.cmd`, '@echo off\r\nexit /b 0\r\n');
    else writeExecutable(s, `agent-bins/${name}`, '#!/bin/sh\nexit 0\n');
  }
  const binEnv = { PATH: binDir };

  // open: 'here' withPrompt and withoutPrompt, plus open: 'window'
  assert.equal(runSwitch({ to: 'claude', open: 'here', sync: false, ...s.opts, env: binEnv, quiet: false }).opened, true);
  assert.equal(runSwitch({ to: 'copilot', open: 'window', sync: false, ...s.opts, env: binEnv, quiet: false }).opened, true);
  assert.equal(runSwitch({ to: 'devin', open: 'no', sync: false, ...s.opts, env: binEnv, quiet: true }).exitCode, 0);
  assert.equal(runSwitch({ to: 'gemini', open: 'no', sync: false, ...s.opts, env: binEnv, quiet: true }).exitCode, 0);
  assert.equal(runSwitch({ to: 'hermes', open: 'no', sync: false, ...s.opts, env: binEnv, quiet: true }).exitCode, 0);
  assert.equal(runSwitch({ to: 'cursor', open: 'here', sync: false, ...s.opts, env: binEnv, quiet: false }).opened, true);
  assert.equal(runSwitch({ to: 'agy', open: 'no', sync: false, ...s.opts, env: binEnv, quiet: true }).exitCode, 0);
  assert.equal(runSwitch({ to: 'opencode', open: 'no', sync: false, ...s.opts, env: binEnv, quiet: true }).exitCode, 0);
  assert.match(runSwitch({ to: 'claw', open: 'no', sync: false, ...s.opts, env: binEnv, quiet: false }).prompt, /HANDOFF\.md/);

  // Explicit --session omits the "Not the right one?" hint; sync warnings are printed
  s.write('code/repo/.agents/onesetup.config.json', { clients: ['cursor'] });
  s.write('code/repo/.agents/hooks.manifest.json', { version: 1, hooks: [{ id: 'w', event: 'Notification', script: 'hooks/w.mjs' }] });
  const withWarn = runSwitch({ to: 'cursor', session: 'sw-1111', open: 'no', ...s.opts, env: binEnv, quiet: false });
  assert.ok(withWarn.warnings.length > 0);

  spawnSyncMock.mock.restore();
  spawnMock.mock.restore();
});
