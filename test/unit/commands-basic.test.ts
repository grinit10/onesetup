import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runAutoCapture } from '../../src/commands/auto-capture.js';
import { runDetect } from '../../src/commands/detect.js';
import { runDoctor } from '../../src/commands/doctor.js';
import { runMemory } from '../../src/commands/memory.js';
import { listBackupSummaries, readBackupManifest, restoreBackupFile, runRestore } from '../../src/commands/restore.js';
import { runSessions } from '../../src/commands/sessions.js';
import { createScopePlan } from '../../src/commands/sync.js';
import { applyPlans } from '../../src/core/plan.js';
import { readTemplate } from '../../src/templates/index.js';
import { addCommandStub, createSandbox, HERMES_DIR, loadDatabaseSync } from '../helpers.js';

/** Node's built-in SQLite, or null on Node.js versions before 22.5. */
const SQLITE = loadDatabaseSync();

function captureLogs(t: test.TestContext) {
  const out: string[] = [];
  const err: string[] = [];
  t.mock.method(console, 'log', (...args: unknown[]) => out.push(args.map(String).join(' ')));
  t.mock.method(console, 'error', (...args: unknown[]) => err.push(args.map(String).join(' ')));
  return { out, err };
}

test('runDetect prints installed and missing clients and supports quiet mode', (t) => {
  const s = createSandbox(t);
  s.write('.codex/config.toml', '# codex');
  const logs = captureLogs(t);
  const loud = runDetect({ ...s.opts, quiet: false });
  assert.ok(loud.some((r) => r.id === 'codex' && r.installed));
  assert.ok(logs.out.some((l) => l.includes('[INSTALLED]')));
  assert.ok(logs.out.some((l) => l.includes('[not found]')));

  logs.out.length = 0;
  assert.ok(runDetect({ ...s.opts, quiet: true }).length > 0);
  assert.deepEqual(logs.out, []);

  // Default argument call (runs against sandboxed HOME from scripts/run-tests.mjs)
  assert.ok(runDetect().length > 0);
});

test('runSessions lists, shortens colliding IDs, handles empty checkouts, and prints formatted output', (t) => {
  const s = createSandbox(t);
  const logs = captureLogs(t);

  assert.deepEqual(runSessions({ home: s.home, env: {}, workspace: s.repo, quiet: false }), []);
  assert.match(logs.out.join('\n'), /No .* sessions found/);
  assert.deepEqual(runSessions({ home: s.home, env: {}, workspace: s.repo, quiet: true }), []);

  const slug = path.resolve(s.repo).replace(/[^a-zA-Z0-9]/g, '-');
  const dir = `.claude/projects/${slug}`;
  // Two long colliding prefixes + one short id
  const mk = (title: string | null, finished: boolean) =>
    [
      ...(title ? [{ type: 'custom-title', customTitle: title }] : []),
      { type: 'user', cwd: s.repo, timestamp: '2026-12-12T10:00:00Z', message: { content: 'Help me' } },
      ...(finished ? [{ type: 'assistant', cwd: s.repo, timestamp: '2026-12-12T10:01:00Z', message: { content: 'Done' } }] : []),
    ]
      .map((r) => JSON.stringify(r))
      .join('\n') + '\n';
  s.write(`${dir}/aaaaaaaa1111.jsonl`, mk('First Title', true));
  s.write(`${dir}/aaaaaaaa2222.jsonl`, mk(null, false));
  s.write(`${dir}/short.jsonl`, mk('Short', true));

  logs.out.length = 0;
  const listed = runSessions({ home: s.home, env: {}, workspace: s.repo, limit: 10, quiet: false });
  assert.equal(listed.length, 3);
  const printed = logs.out.join('\n');
  assert.match(printed, /aaaaaaaa1/);
  assert.match(printed, /aaaaaaaa2/);
  assert.match(printed, /short/);
  assert.match(printed, /\(stopped midway\)/);

  // Default argument call
  assert.ok(Array.isArray(runSessions()));
});

test('runDoctor inspects healthy, uninitialized, invalid, out-of-sync, and failing global/workspace scopes', (t) => {
  const s = createSandbox(t);
  const logs = captureLogs(t);

  // Uninitialized global passes quietly and loudly
  const uninit = runDoctor({ ...s.opts, quiet: false });
  assert.equal(uninit.ok, true);
  assert.match(logs.out.join('\n'), /DOCTOR PASSED/);
  // Default arguments check the real working folder, so only the shape of the result is asserted here.
  assert.equal(typeof runDoctor().ok, 'boolean');

  // Broken canonical mcp.json hits !canonical early return
  s.write('.agents/mcp.json', '{broken');
  const brokenCanonical = runDoctor({ ...s.opts, quiet: true });
  assert.equal(brokenCanonical.ok, false);
  assert.equal(brokenCanonical.exitCode, 1);

  // Invalid configured client hits !adapters (adapters ?? []) and invalid native JSON/TOML hits issuesBefore check
  s.write('.agents/mcp.json', { version: 1, servers: {} });
  s.write('.agents/onesetup.config.json', { clients: ['codex', 'claude-code'] });
  s.write('.claude/settings.json', '{broken-json');
  s.write('.codex/config.toml', '[broken =');
  const brokenNative = runDoctor({ ...s.opts, quiet: false });
  assert.equal(brokenNative.ok, false);
  assert.ok(logs.err.join('\n').includes('ISSUES FOUND'));

  // Invalid client ID triggers adapters === null
  s.write('.agents/onesetup.config.json', { clients: ['nonexistent-client'] });
  assert.equal(runDoctor({ ...s.opts, quiet: true }).ok, false);

  // Out-of-sync global + workspace with conflicts/warnings/notes
  s.write('.agents/onesetup.config.json', { clients: ['claude-code', 'codex'] });
  s.write('.agents/AGENTS.md', '# Global\n');
  s.write('.claude/settings.json', '{}');
  s.write('.codex/config.toml', '');
  s.write('code/repo/.agents/onesetup.config.json', { clients: ['claude-code'] });
  s.write('code/repo/AGENTS.md', '# Repo\n');
  const outOfSync = runDoctor({ ...s.opts, quiet: true });
  assert.equal(outOfSync.ok, false);
  assert.ok(outOfSync.issues.some((i) => i.includes('global is out of sync')));
  assert.ok(outOfSync.issues.some((i) => i.includes('workspace is out of sync')));

  // planScope failure inside doctor (workspace has broken JSON for client not checked earlier or non-object hooks)
  s.write('code/repo/.agents/hooks.manifest.json', { version: 1, hooks: [] });
  s.write('code/repo/.claude/settings.json', { hooks: 'bad-not-object' });
  const planErr = runDoctor({ ...s.opts, quiet: true });
  assert.equal(planErr.ok, false);
  assert.ok(planErr.issues.some((i) => i.includes('sync plan:')));
});

test('runAutoCapture toggles auto-capture on/off, checks prerequisites, reports problems, and prints guidance', (t) => {
  const s = createSandbox(t);
  const logs = captureLogs(t);
  const binDir = addCommandStub(s, 'onesetup');
  const envWithBin = { PATH: binDir };
  const envNoBin = { PATH: '' };

  // Status when uninitialized (off)
  const offStatus = runAutoCapture({ ...s.opts, env: envNoBin, quiet: false });
  assert.equal(offStatus.enabled, false);
  assert.match(logs.out.join('\n'), /Automatic capture is off/);
  assert.equal(runAutoCapture().enabled, false);

  // Enable fails if ~/.agents not initialized
  assert.throws(() => runAutoCapture({ ...s.opts, enable: true, env: envWithBin, quiet: true }), /does not exist yet/);

  // Enable fails if onesetup not on PATH
  s.write('.agents/onesetup.config.json', { clients: ['claude-code'] });
  assert.throws(() => runAutoCapture({ ...s.opts, enable: true, env: envNoBin, quiet: true }), /not found on your PATH/);

  // Enable succeeds, installs auto-capture.mjs and session-memory-inject.mjs, and prints notes
  logs.out.length = 0;
  const enabled = runAutoCapture({ ...s.opts, enable: true, env: envWithBin, quiet: false });
  assert.equal(enabled.enabled, true);
  assert.ok(enabled.changes.length > 0);
  assert.ok(enabled.problems.some((p) => p.includes('session hook is turned off')));
  assert.match(logs.out.join('\n'), /Codex skips new hooks/);

  // Re-enabling when already configured (deepEqual skip + custom session script preserved unless force=true)
  s.write('.agents/hooks/session-memory-inject.mjs', '// custom edited script\n');
  const keepCustom = runAutoCapture({ ...s.opts, enable: true, force: false, env: envWithBin, quiet: true });
  assert.ok(keepCustom.problems.some((p) => p.includes('is not the current version')));
  assert.equal(s.read('.agents/hooks/session-memory-inject.mjs'), '// custom edited script\n');

  const forced = runAutoCapture({ ...s.opts, enable: true, force: true, env: envWithBin, quiet: true });
  assert.equal(s.read('.agents/hooks/session-memory-inject.mjs'), readTemplate('session-memory-inject.mjs'));
  assert.ok(forced.changes.some((c) => c.includes('session-memory-inject.mjs')));

  // Status check with session hook enabled -> hits false branch on line 74
  s.write('.agents/hooks.manifest.json', {
    version: 1,
    hooks: [
      { id: 'onesetup-auto-capture', enabled: true, event: 'Stop', script: 'hooks/auto-capture.mjs', timeout: 10, targets: ['claude-code', 'codex'] },
      { id: 'session-mem', enabled: true, event: 'SessionStart', script: 'hooks/session-memory-inject.mjs', timeout: 10 },
    ],
  });
  const withSessionHook = runAutoCapture({ ...s.opts, env: envWithBin, quiet: true });
  assert.equal(withSessionHook.problems.some((p) => p.includes('session hook is turned off')), false);

  // Status check with missing PATH, missing session script file, and broken config causing planScope to throw
  fs.unlinkSync(path.join(s.home, '.agents', 'hooks', 'session-memory-inject.mjs'));
  s.write('.agents/onesetup.config.json', '{broken');
  const brokenStatus = runAutoCapture({ ...s.opts, env: envNoBin, quiet: true });
  assert.ok(brokenStatus.problems.some((p) => p.includes('not found on your PATH')));
  assert.ok(brokenStatus.problems.some((p) => p.includes('is not the current version')));
  assert.ok(brokenStatus.problems.some((p) => p.includes('Could not check whether your agents have the hook')));

  // Missing hooks property in manifest + disable prints removal guidance
  s.write('.agents/onesetup.config.json', { clients: ['claude-code'] });
  logs.out.length = 0;
  const disabled = runAutoCapture({ ...s.opts, enable: false, env: envWithBin, quiet: false });
  assert.equal(disabled.enabled, false);
  assert.match(logs.out.join('\n'), /Run "onesetup sync --scope global" to remove/);

  // Manifest without hooks array hits ?? [] fallback
  s.write('.agents/hooks.manifest.json', { version: 1 });
  assert.equal(runAutoCapture({ ...s.opts, enable: false, env: envWithBin, quiet: true }).enabled, false);
});

test('runRestore, listBackupSummaries, readBackupManifest, and restoreBackupFile cover all backup/restore paths', (t) => {
  const s = createSandbox(t);
  const logs = captureLogs(t);
  const wsRoot = path.join(s.repo, '.agents');

  assert.deepEqual(listBackupSummaries('workspace', s.opts), []);
  assert.throws(() => runRestore({ scope: 'workspace', ...s.opts, quiet: true }), /No workspace backups found/);
  assert.throws(() => runRestore({ scope: 'workspace', id: '../escape', ...s.opts, quiet: true }), /Invalid backup id/);
  assert.throws(() => runRestore({ scope: 'workspace', id: 'missing-id', ...s.opts, quiet: true }), /was not found/);

  // Malformed manifest directory is ignored by listBackupSummaries
  s.write('code/repo/.agents/.backups/bad-manifest/manifest.json', { version: 2 });
  s.write('code/repo/.agents/.backups/plain-file.txt', 'ignored');
  assert.equal(readBackupManifest(path.join(wsRoot, '.backups', 'bad-manifest')), null);
  assert.deepEqual(listBackupSummaries('workspace', s.opts), []);

  // Create a real backup covering file, dir, link, and created-from-none entries
  const f1 = path.join(s.repo, 'f1.txt');
  const fNew = path.join(s.repo, 'f-new.txt');
  const d1 = path.join(s.repo, 'd1');
  const dSrc = path.join(s.repo, 'd-src');
  const l1 = path.join(s.repo, 'l1');
  const lTarget = path.join(s.repo, 'l-target');
  s.write('code/repo/f1.txt', 'original\n');
  s.write('code/repo/d1/old.txt', 'old-dir\n');
  s.write('code/repo/d-src/new.txt', 'new-dir\n');
  s.write('code/repo/l-target/a.txt', 'target\n');
  fs.symlinkSync(lTarget, l1, process.platform === 'win32' ? 'junction' : 'dir');

  const plan = createScopePlan({ scope: 'workspace', command: 'seed', canonicalRoot: wsRoot, workspace: s.repo, platform: process.platform });
  plan.writeText(f1, 'updated\n', 'f1');
  plan.writeText(fNew, 'created\n', 'fNew');
  plan.replace(d1, { kind: 'dir', from: dSrc }, 'replace dir');
  plan.replace(l1, { kind: 'link', target: dSrc }, 'replace link');
  const [snap1] = applyPlans([plan]);
  assert.ok(snap1);

  // Create a second backup with same timestamp/different id to exercise sort comparator tie-breaker
  s.write('code/repo/.agents/.backups/20990101-000001/manifest.json', { version: 1, createdAt: '2099-01-01T00:00:00Z', command: 'a', entries: [] });
  s.write('code/repo/.agents/.backups/20990101-000002/manifest.json', { version: 1, createdAt: '2099-01-01T00:00:00Z', command: 123, entries: [] });
  const summaries = listBackupSummaries('workspace', s.opts);
  assert.equal(summaries[0]?.id, '20990101-000002');
  assert.equal(summaries[1]?.id, '20990101-000001');

  // Dry-run + diff restore of snap1
  const id1 = path.basename(snap1);
  logs.out.length = 0;
  const dry = runRestore({ scope: 'workspace', id: id1, dryRun: true, diff: true, ...s.opts, quiet: false });
  assert.equal(dry.exitCode, 0);
  assert.ok(dry.diff && dry.diff.includes('-updated'));
  assert.match(logs.out.join('\n'), /DRY RUN/);

  // Modify f1 so isUntouched fails -> conflict without --force
  s.write('code/repo/f1.txt', 'user-edited\n');
  const conflicted = runRestore({ scope: 'workspace', id: id1, ...s.opts, quiet: false });
  assert.equal(conflicted.exitCode, 1);
  assert.equal(conflicted.conflicts.length, 1);
  assert.match(logs.err.join('\n'), /SKIPPED:/);

  // Force restore when f1 was replaced by a directory triggers "is no longer a file"
  fs.unlinkSync(f1);
  fs.mkdirSync(f1);
  const notAFile = runRestore({ scope: 'workspace', id: id1, force: true, ...s.opts, quiet: true });
  assert.ok(notAFile.conflicts.some((c) => c.includes('is no longer a file')));
  fs.rmSync(f1, { recursive: true, force: true });

  // Clean force restore puts f1 back, and restores dir/link/none cleanly; also test entry where before='none' and after='none' (already deleted)
  s.write('code/repo/.agents/.backups/none-check/manifest.json', {
    version: 1,
    createdAt: '2020-01-01T00:00:00Z',
    command: 'none',
    entries: [{ path: path.join(s.repo, 'already-gone.txt'), before: 'none', after: 'none' }],
  });
  assert.equal(runRestore({ scope: 'workspace', id: 'none-check', ...s.opts, quiet: true }).exitCode, 0);

  const restored = runRestore({ scope: 'workspace', id: id1, force: true, ...s.opts, quiet: false });
  assert.equal(restored.exitCode, 0);
  assert.equal(s.read('code/repo/f1.txt'), 'original\n');
  assert.equal(fs.existsSync(fNew), false);

  // restoreBackupFile validations and success (global scope too!)
  assert.throws(() => restoreBackupFile({ scope: 'global', backupFilePath: 'x', targetPath: '   ', ...s.opts }), /Target restore path is required/);
  assert.throws(() => restoreBackupFile({ scope: 'workspace', backupFilePath: path.join(s.repo, 'f1.txt'), targetPath: d1, ...s.opts }), /is no longer a file/);
  assert.throws(
    () => restoreBackupFile({ scope: 'workspace', backupFilePath: path.join(s.home, 'outside.txt'), targetPath: f1, ...s.opts }),
    /Access denied/
  );
  const backupFile = path.join(snap1, '001-f1.txt');
  const oneRestored = restoreBackupFile({ scope: 'workspace', backupFilePath: backupFile, targetPath: f1, ...s.opts });
  assert.equal(oneRestored.restoredTo, path.resolve(f1));

  // Also test global restore with default id selection
  const gRoot = path.join(s.home, '.agents');
  const gFile = path.join(s.home, 'global-note.txt');
  s.write('global-note.txt', 'v1\n');
  const gPlan = createScopePlan({ scope: 'global', command: 'g', canonicalRoot: gRoot, workspace: s.repo, platform: process.platform });
  gPlan.writeText(gFile, 'v2\n', 'g');
  applyPlans([gPlan]);
  assert.equal(runRestore({ scope: 'global', ...s.opts, quiet: true }).exitCode, 0);
  assert.equal(s.read('global-note.txt'), 'v1\n');

  // Exercise isUntouched kind !== entry.after (modify after to dir while disk has file)
  s.write('code/repo/.agents/.backups/mismatch/manifest.json', {
    version: 1,
    createdAt: '2020-01-01T00:00:00Z',
    command: 'm',
    entries: [{ path: f1, before: 'file', after: 'dir' }],
  });
  assert.equal(runRestore({ scope: 'workspace', id: 'mismatch', ...s.opts, quiet: true }).exitCode, 1);
});

test('runMemory inspects uninitialized, initialized, split Gemini, Hermes, OpenClaw, Claude projects, Codex DB, and error states', { skip: SQLITE ? false : 'node:sqlite needs Node.js 22.5 or later' }, (t) => {
  const s = createSandbox(t);
  const logs = captureLogs(t);

  // Uninitialized
  const uninit = runMemory({ ...s.opts, quiet: false });
  assert.equal(uninit.initialized, false);
  assert.match(logs.out.join('\n'), /There is no ~\/\.agents\/ yet/);
  assert.equal(runMemory().exitCode, 0);

  // Initialized with everything present: Hermes, OpenClaw, split Gemini, Antigravity knowledge, Claude current + 1 other + 2 others, Codex memories sqlite
  s.write('.agents/onesetup.config.json', { clients: ['hermes', 'openclaw', 'antigravity', 'gemini-cli', 'claude-code'] });
  s.write('.agents/AGENTS.md', '# Global\n');
  s.write('.agents/memory/MEMORY.md', '# Shared\n\n- Single entry\n');
  s.write('.agents/SOUL.md', '# Soul\n\nDirect.\n');
  s.write('.agents/memory/daily/2026-12-12.md', '- Daily\n');
  s.write(`${HERMES_DIR}/memories/MEMORY.md`, 'Hermes note');
  s.write('.openclaw/workspace/MEMORY.md', '- Claw note\n');
  s.write('.openclaw/workspace/memory/2026-12-12.md', '- Claw daily\n');
  s.write('.gemini/GEMINI.md', '<!-- GENERATED BY Onesetup -->\n# Global\n\n## Gemini Added Memories\n- G1\n');
  s.write('alt-gemini/.gemini/GEMINI.md', '# No section\n');
  s.write('.gemini/antigravity/knowledge/item1', 'k');
  s.write('.gemini/antigravity/knowledge/item.lock', 'lock');

  const curSlug = path.resolve(s.repo).replace(/[^a-zA-Z0-9]/g, '-');
  s.write(`.claude/projects/${curSlug}/memory/note.md`, '---\nname: x\n---\nBody\n');
  s.write('.claude/projects/other-one/memory/a.md', '---\nname: a\n---\nA\n');

  // Codex memories_1.sqlite
  const codexDbPath = path.join(s.home, '.codex', 'memories_1.sqlite');
  fs.mkdirSync(path.dirname(codexDbPath), { recursive: true });
  const db = new (SQLITE!)(codexDbPath);
  db.exec('CREATE TABLE stage1_outputs (id INTEGER); INSERT INTO stage1_outputs VALUES (1), (2);');
  db.close();

  logs.out.length = 0;
  const splitRes = runMemory({ ...s.opts, env: { GEMINI_CLI_HOME: path.join(s.home, 'alt-gemini') }, quiet: false });
  assert.equal(splitRes.initialized, true);
  assert.equal(splitRes.problem, null);
  assert.ok(splitRes.locations.some((l) => l.agent === 'Codex' && l.entries === 2));
  assert.ok(splitRes.locations.some((l) => l.label.includes('1 other repository')));
  assert.ok(logs.out.join('\n').includes('OUT OF STEP'));

  // With workspace initialized + 2 other repos + workspace === home branch
  s.write('code/repo/.agents/onesetup.config.json', {});
  s.write('.claude/projects/other-two/memory/b.md', '---\nname: b\n---\nB\n');
  const withRepo = runMemory({ ...s.opts, quiet: true });
  assert.ok(withRepo.locations.some((l) => l.label === 'Memory of this repository'));
  assert.ok(withRepo.locations.some((l) => l.label.includes('2 other repositories')));

  const homeWs = runMemory({ ...s.opts, workspace: s.home, quiet: true });
  assert.equal(homeWs.locations.some((l) => l.label === 'Memory of this repository'), false);

  // Broken client settings causes planScope to throw -> problem reported
  s.write('.claude/settings.json', '{broken');
  logs.err.length = 0;
  const errRes = runMemory({ ...s.opts, quiet: false });
  assert.equal(errRes.exitCode, 1);
  assert.ok(errRes.problem);
  assert.match(logs.err.join('\n'), /Could not check what a sync would change/);
});
