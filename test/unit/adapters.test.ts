import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_ADAPTERS, DEFAULT_WORKSPACE_CLIENTS, resolveSelectedAdapters } from '../../src/adapters/index.js';
import type { DetectedClient } from '../../src/types.js';

test('adapter selection honors explicit, configured, detected and default clients in order', () => {
  const detectedClients: DetectedClient[] = [
    { id: 'codex', installed: true, label: 'Codex', scopeSupport: ['global'], primaryPath: '', detectedPaths: [] },
    { id: 'cursor', installed: false, label: 'Cursor', scopeSupport: ['global'], primaryPath: '', detectedPaths: [] },
  ];
  const select = (opts: Parameters<typeof resolveSelectedAdapters>[0]) => resolveSelectedAdapters(opts).map((adapter) => adapter.id);
  assert.deepEqual(select({ scope: 'global', clientsArg: 'all' }), ALL_ADAPTERS.map((adapter) => adapter.id));
  assert.deepEqual(select({ scope: 'global', clientsArg: ' cursor, ,codex ', configClients: ['copilot'] }), ['cursor', 'codex']);
  assert.deepEqual(select({ scope: 'global', clientsArg: 'auto', configClients: ['cursor'], detectedClients }), ['codex']);
  assert.deepEqual(select({ scope: 'global', clientsArg: 'auto' }), [...DEFAULT_WORKSPACE_CLIENTS, 'claude-desktop']);
  assert.deepEqual(select({ scope: 'workspace', clientsArg: 'auto', detectedClients }), DEFAULT_WORKSPACE_CLIENTS);
  assert.deepEqual(select({ scope: 'workspace', configClients: ['copilot'] }), ['copilot']);
  assert.deepEqual(select({ scope: 'workspace', configClients: [] }), DEFAULT_WORKSPACE_CLIENTS);
  assert.deepEqual(select({ scope: 'global', detectedClients }), ['codex']);
  assert.deepEqual(select({ scope: 'global', configClients: null }), [...DEFAULT_WORKSPACE_CLIENTS, 'claude-desktop']);
  assert.throws(() => select({ scope: 'global', clientsArg: 'unknown' }), /Unknown client adapter "unknown"/);
});
