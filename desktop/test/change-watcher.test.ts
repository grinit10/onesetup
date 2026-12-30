import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createChangeWatcher, isRelevantChange } from '../electron/change-watcher.js';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('only changes that alter what the window shows count', () => {
  assert.equal(isRelevantChange('AGENTS.md'), true);
  assert.equal(isRelevantChange(path.join('skills', 'review', 'SKILL.md')), true);
  assert.equal(isRelevantChange(path.join('skills', 'context', 'SKILL.md')), true, 'a skill named "context" is not the savings folder');
  assert.equal(isRelevantChange(path.join('.state', 'watch.json')), true, 'the background watcher finished a sync');
  assert.equal(isRelevantChange(null), true, 'an unnamed change reloads to be safe');

  assert.equal(isRelevantChange(path.join('.state', 'watch.lock')), false, 'heartbeat');
  assert.equal(isRelevantChange(path.join('.state', 'watch.log')), false);
  assert.equal(isRelevantChange(path.join('.state', 'context', 'savings', 'claude-code.json')), false);
  assert.equal(isRelevantChange(path.join('.backups', '2026-12-30', 'AGENTS.md')), false);
  assert.equal(isRelevantChange('AGENTS.md.onesetup-123-abcd.tmp'), false, 'atomic write temp file');
});

test('a burst of changes reports once, ignored files and other names do not report, and close stops it', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-change-watcher-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const agents = path.join(tmp, '.agents');
  fs.mkdirSync(path.join(agents, '.state'), { recursive: true });
  fs.mkdirSync(path.join(agents, 'skills', 'a'), { recursive: true });
  const lock = path.join(agents, '.state', 'watch.lock');
  fs.writeFileSync(lock, '{}');

  let calls = 0;
  const watcher = createChangeWatcher({ onChange: () => (calls += 1), debounceMs: 80 });
  t.after(() => watcher.close());
  watcher.setRoots([
    { dir: agents, recursive: true },
    { dir: tmp, recursive: false, only: ['AGENTS.md'] },
    { dir: path.join(tmp, 'missing'), recursive: true },
  ]);
  await pause(100);

  const heartbeat = new Date();
  fs.utimesSync(lock, heartbeat, heartbeat);
  fs.writeFileSync(path.join(tmp, 'README.md'), 'not watched');
  await pause(250);
  assert.equal(calls, 0, 'heartbeat and unrelated files do not reload');

  fs.writeFileSync(path.join(agents, 'skills', 'a', 'SKILL.md'), 'one');
  fs.writeFileSync(path.join(agents, 'mcp.json'), '{}');
  await pause(250);
  assert.equal(calls, 1, 'two quick writes reload once');

  fs.writeFileSync(path.join(tmp, 'AGENTS.md'), 'rules');
  await pause(250);
  assert.equal(calls, 2, 'the project AGENTS.md counts');

  watcher.setRoots([]);
  fs.writeFileSync(path.join(agents, 'mcp.json'), '{"a":1}');
  await pause(250);
  assert.equal(calls, 2, 'swapping folders stops watching the old ones');
});
