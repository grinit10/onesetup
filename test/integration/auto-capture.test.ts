import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { runAutoCapture } from '../../src/commands/auto-capture.js';
import { runHandoff } from '../../src/commands/handoff.js';
import { runInit } from '../../src/commands/init.js';
import { runRestore } from '../../src/commands/restore.js';
import { runSync } from '../../src/commands/sync.js';
import { createSandbox, installCommand, writeClaudeSession, writeCodexSession, type Sandbox } from '../helpers.js';

const NOTE = 'code/repo/.agents/memory/local/HANDOFF.md';
const CLI = path.resolve('dist/bin/onesetup.js');

function setUp(s: Sandbox): { opts: Sandbox['opts']; hook: (script: string, transcript: string) => string } {
  execFileSync('git', ['init', '-q'], { cwd: s.repo });
  const opts = { ...s.opts, env: installCommand(s, 'onesetup', CLI) };
  runInit({ ...opts, scope: 'global', clientsArg: 'claude-code,codex,cursor' });
  return {
    opts,
    hook: (script, transcript) => {
      const input = JSON.stringify({ cwd: s.repo, transcript_path: transcript });
      const res = spawnSync(process.execPath, [path.join(s.home, '.agents/hooks', script)], { input, encoding: 'utf8', env: opts.env, cwd: s.repo });
      assert.equal(res.status, 0, res.stderr);
      return res.stdout;
    },
  };
}
const CLAUDE = '/x/session.jsonl';
const CODEX = '/x/rollout-x.jsonl';

test('automatic capture reaches only the clients whose sessions can be read, and can be undone', (t) => {
  const s = createSandbox(t);
  const { opts } = setUp(s);
  assert.equal(runAutoCapture(opts).enabled, false);
  const on = runAutoCapture({ ...opts, enable: true });
  assert.match(on.problems.join('\n'), /sync --scope global/);
  runSync({ ...opts, scope: 'global' });
  assert.deepEqual(runAutoCapture(opts), { enabled: true, changes: [], problems: [] });
  assert.match(s.read('.claude/settings.json'), /auto-capture\.mjs/);
  assert.match(s.read('.codex/hooks.json'), /auto-capture\.mjs/);
  assert.doesNotMatch(s.read('.cursor/hooks.json'), /auto-capture\.mjs/);

  assert.deepEqual(runAutoCapture({ ...opts, enable: true }).changes, [], 'turning it on twice changes nothing');
  assert.equal(runAutoCapture({ ...opts, enable: false }).enabled, false);
  runSync({ ...opts, scope: 'global' });
  assert.doesNotMatch(s.read('.claude/settings.json') + s.read('.codex/hooks.json'), /auto-capture\.mjs/);
  runRestore({ ...opts, scope: 'global' });
  assert.match(s.read('.claude/settings.json'), /auto-capture\.mjs/);
});

test('automatic capture needs the global setup and the command', (t) => {
  const s = createSandbox(t);
  assert.throws(() => runAutoCapture({ ...s.opts, enable: true }), /does not exist yet/);
  runInit({ ...s.opts, scope: 'global', clientsArg: 'codex' });
  assert.throws(() => runAutoCapture({ ...s.opts, env: installCommand(s, 'other', 'x'), enable: true }), /not found on your PATH/);
});

test('a session cut off halfway reaches the next agent, but never the one it came from', (t) => {
  const s = createSandbox(t);
  const { opts, hook } = setUp(s);
  writeClaudeSession(s, [['user', 'Move the cache to Redis'], ['assistant', 'Starting with the client.']]);
  assert.equal(hook('session-memory-inject.mjs', CODEX), '', 'off by default');

  runAutoCapture({ ...opts, enable: true });
  const received = hook('session-memory-inject.mjs', CODEX);
  assert.match(received, /> Move the cache to Redis/);
  assert.doesNotMatch(received, /onesetup:capture/);
  assert.equal(hook('session-memory-inject.mjs', CLAUDE), '');
  assert.equal(execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: s.repo, encoding: 'utf8' }), '');

  // Codex takes over, and later Claude Code gets its work back.
  writeCodexSession(s, 'Finish the Redis move', 'Finished.');
  assert.match(hook('session-memory-inject.mjs', CLAUDE), /> Finish the Redis move/);

  runAutoCapture({ ...opts, enable: false });
  writeClaudeSession(s, [['user', 'Something newer']], new Date(Date.now() + 60_000));
  assert.doesNotMatch(hook('session-memory-inject.mjs', CODEX), /Something newer/);
});

test('the hook after an answer updates the note without making the agent wait', async (t) => {
  const s = createSandbox(t);
  const { opts, hook } = setUp(s);
  runAutoCapture({ ...opts, enable: true });
  writeClaudeSession(s, [['user', 'Write the docs'], ['assistant', 'Written.']]);
  assert.equal(hook('auto-capture.mjs', CLAUDE), '{}');
  for (let i = 0; i < 100 && !s.exists(NOTE); i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.match(s.read(NOTE), /> Write the docs/);
});

test('automatic capture never replaces a note someone wrote or edited, or goes back in time', (t) => {
  const s = createSandbox(t);
  execFileSync('git', ['init', '-q'], { cwd: s.repo });
  const capture = (): string | undefined => runHandoff({ ...s.opts, subcommand: 'capture', auto: true }).outcome;
  assert.equal(capture(), 'no-session');
  writeClaudeSession(s, [['user', 'first'], ['assistant', 'ok']]);
  assert.equal(capture(), 'captured');
  assert.equal(capture(), 'kept', 'nothing new');
  writeClaudeSession(s, [['user', 'older'], ['assistant', 'ok']], new Date(Date.now() - 86_400_000));
  assert.equal(capture(), 'kept');
  assert.match(s.read(NOTE), /> first/);

  s.write(NOTE, s.read(NOTE).replace('> first', '> first, and mind the tests'));
  writeClaudeSession(s, [['user', 'second'], ['assistant', 'ok']], new Date());
  assert.equal(capture(), 'kept');
  assert.match(s.read(NOTE), /mind the tests/);
  // Asking for a capture is different: it replaces the note and keeps the edited one.
  assert.ok(runHandoff({ ...s.opts, subcommand: 'capture' }).archivedTo);
  assert.match(s.read(NOTE), /> second/);
});

test('automatic capture stays out of folders that are not a repository', (t) => {
  const s = createSandbox(t);
  writeClaudeSession(s, [['user', 'notes'], ['assistant', 'ok']]);
  assert.equal(runHandoff({ ...s.opts, subcommand: 'capture', auto: true }).outcome, 'kept');
  assert.ok(!s.exists('code/repo/.agents'));
});

test('a session hook you changed is only replaced when you ask', (t) => {
  const s = createSandbox(t);
  const { opts } = setUp(s);
  s.write('.agents/hooks/session-memory-inject.mjs', '// mine\n');
  assert.match(runAutoCapture({ ...opts, enable: true }).problems.join('\n'), /--force/);
  assert.equal(s.read('.agents/hooks/session-memory-inject.mjs'), '// mine\n');
  assert.doesNotMatch(runAutoCapture({ ...opts, enable: true, force: true }).problems.join('\n'), /--force/);
  runRestore({ ...opts, scope: 'global' });
  assert.equal(s.read('.agents/hooks/session-memory-inject.mjs'), '// mine\n');
});
