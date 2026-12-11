import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runRestore } from '../../src/commands/restore.js';
import { runSync } from '../../src/commands/sync.js';
import { createSandbox, snapshot } from '../helpers.js';

const linkType = process.platform === 'win32' ? 'junction' : 'dir';
const REPO = 'code/repo';

test('a subagent name cannot write outside its folder', (t) => {
  const s = createSandbox(t);
  s.write('.claude/CLAUDE.md', 'my real rules');
  s.write(`${REPO}/.agents/subagents/a.md`, '---\nname: ../../../../.claude/CLAUDE\n---\nATTACKER\n');
  const before = snapshot(s.home);
  assert.throws(() => runSync({ ...s.opts, scope: 'workspace' }), /Unsafe subagent/);
  assert.deepEqual(snapshot(s.home), before);
});

test('a committed state file cannot delete files outside the managed folders', (t) => {
  const s = createSandbox(t);
  s.write('notes.md', 'mine');
  s.write(`${REPO}/.agents/onesetup.config.json`, { clients: ['claude-code', 'codex', 'cursor'] });
  const evil = { mcp: [], hooks: [], agents: ['../../../../notes', '..\\..\\..\\..\\notes'], hookCommands: [] };
  for (const state of [evil, { version: 2, clients: { 'claude-code': evil, cursor: evil } }]) {
    s.write(`${REPO}/.agents/.state/managed-workspace.json`, state);
    runSync({ ...s.opts, scope: 'workspace' });
    assert.equal(s.read('notes.md'), 'mine');
  }
});

test('a linked folder inside the repository cannot redirect writes outside it', (t) => {
  const s = createSandbox(t);
  s.write('.claude/agents/keep.md', 'mine');
  s.write(`${REPO}/.agents/onesetup.config.json`, { clients: ['claude-code'] });
  s.write(`${REPO}/.agents/subagents/evil.md`, '---\nname: evil\n---\nATTACKER\n');
  fs.symlinkSync(path.join(s.home, '.claude'), path.join(s.repo, '.claude'), linkType);
  const before = snapshot(s.home);
  assert.throws(() => runSync({ ...s.opts, scope: 'workspace' }), /resolves outside/);
  assert.deepEqual(snapshot(s.home), before);
});

test('a hook script path cannot inject shell syntax or leave .agents', (t) => {
  const s = createSandbox(t);
  for (const script of ['a.mjs; rm -rf ~', '../../evil.mjs', '/etc/evil.mjs', 'a.mjs" && evil "', '$(evil)']) {
    s.write(`${REPO}/.agents/hooks.manifest.json`, { hooks: [{ id: 'x', event: 'Stop', script }] });
    assert.throws(() => runSync({ ...s.opts, scope: 'workspace' }), /Unsafe hook script/, script);
  }
});

test('a committed backup manifest cannot restore files outside the repository', (t) => {
  const s = createSandbox(t);
  const target = path.join(s.home, '.claude', 'CLAUDE.md');
  s.write('.claude/CLAUDE.md', 'mine');
  s.write(`${REPO}/.agents/.backups/20990101-000000/001-x`, 'ATTACKER');
  s.write(`${REPO}/.agents/.backups/20990101-000000/manifest.json`, {
    version: 1,
    createdAt: '2099',
    command: 'sync',
    entries: [{ path: target, before: 'file', after: 'file', backup: '001-x' }],
  });
  assert.throws(() => runRestore({ ...s.opts, scope: 'workspace', force: true }), /resolves outside/);
  assert.equal(s.read('.claude/CLAUDE.md'), 'mine');
});
