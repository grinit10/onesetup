import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createChangeWatcher, isRelevantChange, type ChangeWatcherOptions } from '../electron/change-watcher.js';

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

test('a burst of changes reports once, ignored files and other names do not report, and swapping roots closes watchers', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-change-watcher-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const agents = path.join(tmp, '.agents');
  fs.mkdirSync(agents);

  let calls = 0;
  let closed = 0;
  type Watch = NonNullable<ChangeWatcherOptions['watch']>;
  const listeners = new Map<string, Parameters<Watch>[2]>();
  const watcher = createChangeWatcher({
    onChange: () => (calls += 1),
    debounceMs: 20,
    watch(dir, options, listener) {
      listeners.set(dir, listener);
      const native = fs.watch(dir, options);
      native.once('close', () => (closed += 1));
      return native;
    },
  });
  t.after(() => watcher.close());
  watcher.setRoots([
    { dir: agents, recursive: true },
    { dir: tmp, recursive: false, only: ['AGENTS.md'] },
    { dir: path.join(tmp, 'missing'), recursive: true },
  ]);
  const agentEvent = listeners.get(agents);
  const projectEvent = listeners.get(tmp);
  assert.ok(agentEvent);
  assert.ok(projectEvent);
  assert.equal(listeners.size, 2, 'missing folders are skipped');

  agentEvent('change', path.join('.state', 'watch.lock'));
  projectEvent('rename', 'README.md');
  await pause(50);
  assert.equal(calls, 0, 'heartbeat and unrelated files do not reload');

  agentEvent('rename', path.join('skills', 'a', 'SKILL.md'));
  agentEvent('change', 'mcp.json');
  await pause(50);
  assert.equal(calls, 1, 'two quick writes reload once');

  projectEvent('rename', 'AGENTS.md');
  await pause(50);
  assert.equal(calls, 2, 'the project AGENTS.md counts');

  watcher.setRoots([]);
  await pause(50);
  assert.equal(closed, 2, 'swapping folders stops watching the old ones');
});

test('a real write inside a watched folder triggers a reload', { timeout: 5000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-change-watcher-'));
  const changed = new Promise<void>((resolve) => {
    const watcher = createChangeWatcher({ onChange: resolve, debounceMs: 20 });
    t.after(() => {
      watcher.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    watcher.setRoots([{ dir, recursive: true }]);
  });
  await pause(100);
  fs.writeFileSync(path.join(dir, 'mcp.json'), '{}');
  await changed;
});
