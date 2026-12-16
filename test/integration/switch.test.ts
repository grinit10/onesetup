import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { runHandoff } from '../../src/commands/handoff.js';
import { runInit } from '../../src/commands/init.js';
import { runSessions } from '../../src/commands/sessions.js';
import { listSwitchTargets, runSwitch } from '../../src/commands/switch.js';
import { runSync } from '../../src/commands/sync.js';
import { findExecutable, runHere, terminalCommand } from '../../src/core/exec.js';
import { createSandbox, installCommand, snapshot, writeClaudeSession, writeCodexSession, type Sandbox } from '../helpers.js';

const NOTE = 'code/repo/.agents/memory/local/HANDOFF.md';

/** A stand-in agent that records how it was started. */
function fakeAgent(s: Sandbox, name: string, exitCode = 0): NodeJS.ProcessEnv {
  s.write('record.cjs', `require('fs').writeFileSync(${JSON.stringify(path.join(s.home, 'started.json'))}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() })); process.exit(${exitCode});`);
  return installCommand(s, name, path.join(s.home, 'record.cjs'));
}

test('switch captures the session, syncs only the next client, and starts it on the work', (t) => {
  const s = createSandbox(t);
  execFileSync('git', ['init', '-q'], { cwd: s.repo });
  fs.mkdirSync(path.join(s.repo, 'src'));
  runInit({ ...s.opts, scope: 'workspace', clientsArg: 'codex,cursor' });
  writeClaudeSession(s, [['user', 'Build the importer'], ['assistant', 'The parser works, the writer is next.']]);
  const env = fakeAgent(s, 'codex', 3);

  const result = runSwitch({ ...s.opts, env, workspace: path.join(s.repo, 'src'), to: 'codex' });

  assert.equal(result.outcome, 'captured');
  assert.equal(result.session?.client, 'claude-code');
  assert.match(s.read(NOTE), /> Build the importer/);
  assert.ok(s.exists('code/repo/.codex/hooks.json'));
  assert.ok(!s.exists('code/repo/.cursor/hooks.json'), 'other clients are left alone');
  const started = s.readJson('started.json') as { args: string[]; cwd: string };
  assert.equal(fs.realpathSync(started.cwd), s.repo, 'it starts where the note is');
  assert.equal(started.args.length, 1, 'the prompt arrives as one argument');
  assert.match(started.args[0] ?? '', /^Continue the work described in \.agents\/memory\/local\/HANDOFF\.md\./);
  assert.equal(result.exitCode, 3, "the agent's own exit code is passed on");
});

test('switch works in a repository that does not use Onesetup, and adds nothing but the note', (t) => {
  const s = createSandbox(t);
  execFileSync('git', ['init', '-q'], { cwd: s.repo });
  s.write('code/repo/AGENTS.md', '# Rules\n');
  writeClaudeSession(s, [['user', 'Fix the bug'], ['assistant', 'Found it.']]);
  const result = runSwitch({ ...s.opts, to: 'codex', open: 'no' });
  assert.deepEqual([result.changes, result.warnings, result.opened], [[], [], false]);
  assert.match(result.nextStep, /^Run: codex "Continue/);
  assert.equal(execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: s.repo, encoding: 'utf8' }).trim(), '?? AGENTS.md');
  // The folder that now holds the note is not a setup to sync.
  assert.throws(() => runSync({ ...s.opts, scope: 'workspace' }), /not found/);
});

test('switch goes back and forth, always from the other client', (t) => {
  const s = createSandbox(t);
  writeClaudeSession(s, [['user', 'claude work'], ['assistant', 'ok']]);
  assert.equal(runSwitch({ ...s.opts, to: 'codex', open: 'no' }).session?.client, 'claude-code');
  writeCodexSession(s, 'codex work', 'done');
  assert.equal(runSwitch({ ...s.opts, to: 'codex', open: 'no' }).session?.client, 'claude-code', 'a newer session of its own does not count');
  assert.equal(runSwitch({ ...s.opts, to: 'claude', open: 'no' }).session?.client, 'codex');
  assert.equal(runSwitch({ ...s.opts, to: 'copilot', open: 'no' }).session?.client, 'codex', 'others get the most recent one');
  assert.equal(runSwitch({ ...s.opts, to: 'codex', from: 'codex', open: 'no' }).session?.client, 'codex', 'unless asked for');
  assert.ok(!s.exists('.agents/memory/handoffs'), 'untouched captures are not archived');
});

test('switch uses a note the agent or you wrote, but not one from before the session', (t) => {
  const s = createSandbox(t);
  writeClaudeSession(s, [['user', 'work'], ['assistant', 'I wrote the handoff note.']], new Date());
  s.write(NOTE, '# My note\n\nDo the migration next.\n');
  assert.equal(runSwitch({ ...s.opts, to: 'codex', open: 'no' }).outcome, 'kept');
  assert.match(s.read(NOTE), /migration next/);

  const old = new Date(Date.now() - 3 * 86_400_000);
  fs.utimesSync(path.join(s.home, NOTE), old, old);
  assert.equal(runSwitch({ ...s.opts, to: 'codex', open: 'no' }).outcome, 'captured');
  const archive = path.join(s.home, '.agents/memory/handoffs');
  assert.match(fs.readFileSync(path.join(archive, fs.readdirSync(archive)[0] ?? ''), 'utf8'), /migration next/);
});

test('switch explains what is missing instead of guessing', (t) => {
  const s = createSandbox(t);
  assert.throws(() => runSwitch({ ...s.opts, to: 'nope' }), /Cannot switch to "nope"/);
  assert.throws(() => runSwitch({ ...s.opts, to: 'codex' }), /Nothing to hand over/);
  assert.throws(() => runSwitch({ ...s.opts, to: 'codex', workspace: s.home }), /inside the repository/);

  writeClaudeSession(s, [['user', 'work'], ['assistant', 'ok']]);
  const env = installCommand(s, 'unrelated', 'x.js');
  const missing = runSwitch({ ...s.opts, env, to: 'devin' });
  assert.deepEqual([missing.opened, missing.exitCode], [false, 1]);
  assert.match(missing.warnings.join(), /"devin" was not found/);
  assert.ok(s.exists(NOTE), 'the note is still ready');
  assert.equal(listSwitchTargets({ home: s.home, env }).filter((x) => x.available).length, 0);

  runInit({ ...s.opts, scope: 'workspace', clientsArg: 'codex' });
  const other = runSwitch({ ...s.opts, to: 'claude', from: 'claude-code', open: 'no' });
  assert.deepEqual(other.setup.map((r) => [r.scope, r.status]), [['global', 'skipped'], ['workspace', 'skipped']]);
  assert.match(other.setup[1]?.reason ?? '', /does not include claude-code/);
  assert.ok(!s.exists('code/repo/CLAUDE.md'));

  // A broken setup must not stop someone from continuing their work.
  s.write('code/repo/.agents/mcp.json', '{bad');
  const broken = runSwitch({ ...s.opts, to: 'codex', open: 'no' });
  assert.equal(broken.setup[1]?.status, 'failed');
  assert.match(broken.setup[1]?.reason ?? '', /Cannot parse/);
  assert.equal(broken.exitCode, 1, 'a script can tell');
  assert.ok(s.exists(NOTE));
});

test('a successful foreground agent preserves a failed setup exit code', (t) => {
  const s = createSandbox(t);
  s.write(NOTE, '# My note\n\nFinish the importer.\n');
  s.write('code/repo/.agents/onesetup.config.json', { clients: ['codex'] });
  s.write('code/repo/.agents/mcp.json', '{bad');

  const result = runSwitch({ ...s.opts, to: 'codex', env: fakeAgent(s, 'codex') });
  assert.equal(result.setup[1]?.status, 'failed');
  assert.equal(result.opened, true);
  assert.equal(result.exitCode, 1);
});

test('switch --dry-run changes nothing and starts nothing', (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'workspace', clientsArg: 'codex' });
  writeClaudeSession(s, [['user', 'work'], ['assistant', 'ok']]);
  const env = fakeAgent(s, 'codex');
  const before = snapshot(s.home);
  const result = runSwitch({ ...s.opts, env, to: 'codex', dryRun: true });
  assert.match(result.content, /> work/);
  assert.ok(result.changes.length > 0);
  assert.deepEqual(snapshot(s.home), before);
});

/** What a command prints. */
function printed(t: TestContext, run: () => void): string {
  const lines: string[] = [];
  const mock = t.mock.method(console, 'log', (line: string) => lines.push(line));
  run();
  mock.mock.restore();
  return lines.join('\n');
}

test('switch says what happened to the setup, and a preview shows the note and the diff', (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'workspace', clientsArg: 'codex' });
  writeClaudeSession(s, [['user', 'Build the importer'], ['assistant', 'ok']]);
  const options = { ...s.opts, to: 'codex', open: 'no', quiet: false } as const;

  const preview = printed(t, () => runSwitch({ ...options, dryRun: true, diff: true }));
  assert.match(preview, /--- The note ---[\s\S]*> Build the importer[\s\S]*--- What would happen ---/);
  assert.match(preview, /Repository setup: would apply \d+ change/);
  assert.match(preview, /^\+.*session-memory-inject/m);
  assert.match(preview, /Nothing was written or started/);
  assert.doesNotMatch(s.read(NOTE), /importer/);

  assert.match(printed(t, () => runSwitch(options)), /Global setup: skipped: there is no Onesetup configuration[\s\S]*Repository setup: applied \d+ change/);
  assert.match(printed(t, () => runSwitch(options)), /Repository setup: already matched/);
  assert.match(printed(t, () => runSwitch({ ...options, sync: false })), /Setup: skipped: you asked/);

  s.write('code/repo/.agents/mcp.json', JSON.stringify({ version: 1, servers: { docs: { transport: 'stdio', command: 'node', args: ['ours.js'] } } }));
  s.write('code/repo/.codex/config.toml', '[mcp_servers.docs]\ncommand = "mine"\n');
  const conflict = runSwitch({ ...options, quiet: true });
  assert.equal(conflict.setup[1]?.status, 'conflict', 'a conflict is never reported as up to date');
  assert.match(printed(t, () => runSwitch(options)), /nothing applied: 1 conflict\(s\) left untouched/);
});

test('an older session can be chosen, and automatic capture does not undo that', (t) => {
  const s = createSandbox(t);
  execFileSync('git', ['init', '-q'], { cwd: s.repo });
  writeClaudeSession(s, [['user', 'Right task, key sk-abcdefghijklmnop1234'], ['assistant', 'half done']], new Date(Date.now() - 7_200_000), 'aaaa1111-old');
  writeClaudeSession(s, [['user', 'Quick question'], ['assistant', 'answer']], new Date(Date.now() - 60_000), 'aaaa2222-new');
  writeCodexSession(s, 'Codex task', 'done', new Date(Date.now() - 30_000));

  const list = runSessions({ ...s.opts });
  assert.deepEqual(list.map((x) => x.id), ['cx', 'aaaa2222-new', 'aaaa1111-old']);
  assert.doesNotMatch(list[2]?.title ?? '', /sk-abc/);
  assert.deepEqual(runSessions({ ...s.opts, from: 'codex' }).map((x) => x.id), ['cx']);

  assert.throws(() => runSwitch({ ...s.opts, to: 'codex', session: 'aaaa' }), /matches 2 sessions/);
  assert.throws(() => runSwitch({ ...s.opts, to: 'codex', session: 'aaa' }), /at least 4/);
  assert.throws(() => runSwitch({ ...s.opts, to: 'codex', session: 'bbbb' }), /No session "bbbb"[\s\S]*handoff sessions/);

  const result = runSwitch({ ...s.opts, to: 'codex', session: 'aaaa1', open: 'no' });
  assert.equal(result.session?.id, 'aaaa1111-old');
  assert.match(s.read(NOTE), /Right task/);
  // The session hook of the next agent refreshes the note first. The newer session must not win there.
  assert.equal(runHandoff({ ...s.opts, subcommand: 'capture', auto: true }).outcome, 'kept');
  assert.match(s.read(NOTE), /Right task/);
  writeClaudeSession(s, [['user', 'Later work'], ['assistant', 'ok']], new Date(Date.now() + 60_000), 'cccc3333');
  assert.equal(runHandoff({ ...s.opts, subcommand: 'capture', auto: true }).outcome, 'captured', 'work done since then does count');

  // Choosing a session also goes before a note written by hand, which is archived.
  s.write(NOTE, '# Mine\n');
  assert.equal(runSwitch({ ...s.opts, to: 'codex', session: 'aaaa1', open: 'no' }).outcome, 'captured');
  assert.equal(fs.readdirSync(path.join(s.home, '.agents/memory/handoffs')).length, 1);
});

test('sessions of another worktree are not offered', (t) => {
  const s = createSandbox(t);
  execFileSync('git', ['init', '-q'], { cwd: s.repo });
  const inner = path.join(s.repo, 'trees', 'feature');
  fs.mkdirSync(path.join(inner, 'src'), { recursive: true });
  // This is what a linked worktree has instead of a .git folder.
  fs.writeFileSync(path.join(inner, '.git'), 'gitdir: elsewhere\n');
  fs.mkdirSync(path.join(s.repo, 'packages', 'api'), { recursive: true });
  writeClaudeSession(s, [['user', 'main'], ['assistant', 'ok']], new Date(Date.now() - 90_000), 'in-main', path.join(s.repo, 'packages', 'api'));
  writeClaudeSession(s, [['user', 'feature'], ['assistant', 'ok']], new Date(), 'in-feature', path.join(inner, 'src'));
  writeClaudeSession(s, [['user', 'removed'], ['assistant', 'ok']], new Date(), 'in-removed', path.join(s.repo, '.claude', 'worktrees', 'gone'));
  assert.deepEqual(runSessions({ ...s.opts }).map((x) => x.id), ['in-main']);
  assert.deepEqual(runSessions({ ...s.opts, workspace: inner }).map((x) => x.id), ['in-feature']);
});

test('a reviewed note is handed over as edited, and only with the setup changes that were shown', (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'workspace', clientsArg: 'codex' });
  writeClaudeSession(s, [['user', 'work'], ['assistant', 'ok']]);
  const base = { ...s.opts, to: 'codex', open: 'no' } as const;
  const preview = runSwitch({ ...base, dryRun: true, diff: true });
  const reviewed = { note: preview.content.replace('> work', '> work, but keep the old API'), diff: preview.diff ?? '' };

  const before = snapshot(s.home);
  assert.throws(() => runSwitch({ ...base, reviewed: { ...reviewed, diff: 'something else' } }), /different from the ones you reviewed/);
  assert.throws(() => runSwitch({ ...base, reviewed: { ...reviewed, note: ' ' } }), /empty/);
  assert.deepEqual(snapshot(s.home), before, 'nothing is done when the review no longer applies');

  const result = runSwitch({ ...base, reviewed });
  assert.deepEqual([result.outcome, result.setup[1]?.status], ['reviewed', 'applied']);
  assert.match(s.read(NOTE), /keep the old API/);
  assert.doesNotMatch(s.read(NOTE), /onesetup:capture/, 'an edited note counts as written by hand');
  // The setup matches now, so an unedited note is the only thing left.
  assert.equal(runSwitch({ ...base, reviewed: { note: preview.content, diff: '' } }).outcome, 'reviewed');
  assert.match(s.read(NOTE), /onesetup:capture/);
});

test('a long session keeps its first request and what the agent decided', (t) => {
  const s = createSandbox(t);
  const rows: Array<['user' | 'assistant', string]> = [['user', 'Add discounts. Never round a price up.'], ['assistant', 'Amounts are stored as integer cents.']];
  for (let i = 0; i < 8; i += 1) rows.push(['user', `Step ${i}`], ['assistant', `Did step ${i}`]);
  writeClaudeSession(s, rows);
  const { content } = runSwitch({ ...s.opts, to: 'codex', dryRun: true });
  assert.match(content, /- Add discounts\. Never round a price up\.\n {2}- Answer: Amounts are stored as integer cents\./);
  assert.doesNotMatch(content, /Step 1\b/);
  assert.match(content, /- Step 6\n/);
});

test('a repository cannot supply the program that is started', { skip: process.platform !== 'win32' }, (t) => {
  const s = createSandbox(t);
  const env = fakeAgent(s, 'codex');
  s.write('code/repo/codex.cmd', '@echo planted');
  const file = findExecutable('codex', { PATH: ['.', '', env.PATH].join(path.delimiter) }, s.home) ?? '';
  assert.equal(path.dirname(file), path.join(s.home, 'bin'));
  s.write('code/repo/node.exe', 'planted');
  assert.throws(() => runHere({ file, args: ['x'], cwd: s.repo }, env), /Refusing to start/);
  assert.throws(() => runHere({ file, args: ['x & calc'], cwd: s.home }, env), /Cannot pass/);
});

test('terminal windows get quoted paths on every system', (t) => {
  const s = createSandbox(t);
  const command = { file: "/opt/it's/codex", args: ['Read it.'], cwd: "/code/o'brien & co" };
  const mac = terminalCommand(command, {}, 'darwin');
  assert.equal(mac.args.at(-1), `cd '/code/o'\\''brien & co' && '/opt/it'\\''s/codex' 'Read it.'`);
  const win = terminalCommand({ file: 'C:\\a b\\codex.cmd', args: ['Read it.'], cwd: 'C:\\my repo' }, { SystemRoot: 'C:\\Windows' }, 'win32');
  assert.equal(win.args[0], '/d /s /c "start "" /D "C:\\my repo" "C:\\Windows\\System32\\cmd.exe" /d /k call "C:\\a b\\codex.cmd" "Read it.""');
  if (process.platform !== 'win32') {
    const env = installCommand(s, 'x-terminal-emulator', 'x.js');
    assert.equal(terminalCommand(command, env, 'linux').file, path.join(s.home, 'bin', 'x-terminal-emulator'));
  }
});
