import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { EMPTY_CLIENT_STATE, getStatePath, loadManagedState, ownedBy, renderState } from '../../src/core/state.js';
import { createSandbox } from '../helpers.js';

test('managed state loads absent, legacy and per-client state, filtering invalid entries', (t) => {
  const s = createSandbox(t);
  const workspaceFile = getStatePath(s.repo, 'workspace');
  const relative = path.relative(s.home, workspaceFile);
  const empty = loadManagedState(workspaceFile);
  assert.deepEqual(empty, { version: 2, clients: {} });
  assert.deepEqual(ownedBy(empty, 'codex'), EMPTY_CLIENT_STATE);
  s.write(relative, { version: 1, mcp: ['old', false], agents: ['reviewer', '../other'] });
  const legacy = loadManagedState(workspaceFile);
  assert.deepEqual(ownedBy(legacy, 'codex'), { ...EMPTY_CLIENT_STATE, mcp: ['old'], agents: ['reviewer'] });
  s.write(relative, { version: 2, clients: { codex: { hooks: ['hook'], hookCommands: ['node hook.js'], rules: ['ts', '../escape'] }, cursor: false }, legacy: legacy.legacy });
  const current = loadManagedState(workspaceFile);
  assert.deepEqual(ownedBy(current, 'codex'), { ...EMPTY_CLIENT_STATE, hooks: ['hook'], hookCommands: ['node hook.js'], rules: ['ts'] });
  assert.deepEqual(ownedBy(current, 'cursor'), legacy.legacy);
  s.write(relative, { version: 2, clients: [] });
  assert.deepEqual(loadManagedState(workspaceFile), empty);
});

test('managed state deduplicates and sorts client entries before writing', () => {
  const result = renderState({
    version: 2,
    clients: {
      cursor: { ...EMPTY_CLIENT_STATE, mcp: ['z', 'a', 'z'], hooks: ['y', 'b'], agents: ['d', 'c'], hookCommands: ['node z', 'node a'], rules: ['b', 'a', 'b'] },
      codex: EMPTY_CLIENT_STATE,
    },
    legacy: { ...EMPTY_CLIENT_STATE, mcp: ['b', 'b', 'a'] },
  });
  assert.ok(result.indexOf('"codex"') < result.indexOf('"cursor"'));
  assert.deepEqual(JSON.parse(result), {
    version: 2,
    clients: { codex: EMPTY_CLIENT_STATE, cursor: { mcp: ['a', 'z'], hooks: ['b', 'y'], agents: ['c', 'd'], hookCommands: ['node a', 'node z'], rules: ['a', 'b'] } },
    legacy: { ...EMPTY_CLIENT_STATE, mcp: ['a', 'b'] },
  });
  assert.doesNotMatch(renderState({ version: 2, clients: {} }), /"legacy"/);
});
