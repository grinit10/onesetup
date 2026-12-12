import assert from 'node:assert/strict';
import test from 'node:test';
import { filterMcpServers, importMcpEntry, mcpCore, mergeMcpServers, renderMcpEntry } from '../../src/core/mcp.js';
import type { McpRegistry, McpServerDef } from '../../src/types.js';

const local = { transport: 'stdio', command: 'fixture' } as const;
const http = { transport: 'http', url: 'https://example.test/mcp' } as const;
const sse = { transport: 'sse', url: 'https://example.test/events' } as const;
const registry = (servers: Record<string, McpServerDef>): McpRegistry => ({ version: 1, servers });

test('MCP registry selects enabled, applicable servers only', () => {
  assert.deepEqual(filterMcpServers(registry({
    shared: local,
    codex: { ...local, targets: ['codex'] },
    claude: { ...local, targets: ['claude-code'] },
    disabled: { ...local, enabled: false },
  }), 'codex'), { shared: local, codex: { ...local, targets: ['codex'] } });
  assert.deepEqual(filterMcpServers({ version: 1 } as McpRegistry, 'codex'), {});
});

test('MCP rendering uses each client dialect and reports unsupported transports', () => {
  assert.deepEqual(renderMcpEntry('claude-desktop', http), { unsupported: 'this client only accepts stdio servers' });
  assert.deepEqual(renderMcpEntry('codex', sse), { unsupported: 'this client does not support the legacy SSE transport' });
  assert.deepEqual(renderMcpEntry('gemini-cli', sse), { entry: { url: sse.url } });
  assert.deepEqual(renderMcpEntry('codex', { ...http, headers: { Accept: 'application/json' } }), {
    entry: { url: http.url, http_headers: { Accept: 'application/json' } },
  });
  assert.deepEqual(renderMcpEntry('claude-code', http), { entry: { type: 'http', url: http.url } });
  assert.deepEqual(renderMcpEntry('opencode', { ...local, args: ['run'], env: { MODE: 'test' }, native: { opencode: { timeout: 100 } } }), {
    entry: { type: 'local', command: ['fixture', 'run'], environment: { MODE: 'test' }, enabled: true, timeout: 100 },
  });
  assert.deepEqual(renderMcpEntry('opencode', local), { entry: { type: 'local', command: ['fixture'], enabled: true } });
});

test('MCP importing recognizes URL variants, normalizes values and preserves native fields', () => {
  for (const raw of [null, [], {}, { command: '' }, { command: 7 }]) assert.equal(importMcpEntry('codex', raw), null);
  assert.equal(mcpCore(null), null);
  assert.deepEqual(importMcpEntry('gemini-cli', { url: sse.url, disabled: true }), { ...sse, enabled: false });
  assert.deepEqual(importMcpEntry('claude-code', { type: 'sse', url: sse.url, headers: { Count: 7 } }), {
    ...sse, enabled: true, headers: { Count: '7' },
  });
  assert.deepEqual(mcpCore(importMcpEntry('gemini-cli', { httpUrl: http.url })), { ...http, headers: {} });
  assert.deepEqual(mcpCore(importMcpEntry('antigravity', { serverUrl: http.url })), { ...http, headers: {} });
  assert.deepEqual(mcpCore({ ...http, headers: { Accept: 'application/json' } }), { ...http, headers: { Accept: 'application/json' } });
  assert.deepEqual(mcpCore(local), { ...local, args: [], env: {} });
  assert.deepEqual(importMcpEntry('opencode', { command: ['fixture', 2], environment: { ENABLED: true }, enabled: false, timeout: 8 }), {
    ...local, enabled: false, args: ['2'], env: { ENABLED: 'true' }, native: { opencode: { timeout: 8 } },
  });
  assert.deepEqual(mcpCore({ ...local, args: ['test'], env: { MODE: 'test' } }), { ...local, args: ['test'], env: { MODE: 'test' } });
});

test('MCP merge protects unmanaged conflicts, retains native options and prunes only owned entries', () => {
  const existing = {
    equal: { command: 'fixture', args: [], env: {} },
    named: { type: 'http', url: http.url },
    conflict: { command: 'user-tool' },
    owned: { command: 'old', timeout: 60 },
    remove: { command: 'obsolete' },
    manual: { command: 'manual' },
  };
  const result = mergeMcpServers({
    clientId: 'codex', registry: registry({ equal: local, named: http, conflict: local, owned: local, fresh: local, unsupported: sse }),
    existing, owned: ['owned', 'remove', 'alreadyAbsent'], adopt: false,
  });
  assert.deepEqual(result.set, { fresh: { command: 'fixture', args: [] }, owned: { command: 'fixture', args: [], timeout: 60 } });
  assert.deepEqual(result.conflicts, ['conflict']);
  assert.deepEqual(result.remove, ['remove']);
  assert.equal(result.managed.equal, existing.equal);
  assert.equal(result.managed.named, existing.named);
  assert.equal(result.managed.manual, undefined);
  assert.match(result.warnings.join('\n'), /unsupported.*legacy SSE/);

  const adopted = mergeMcpServers({
    clientId: 'codex', registry: registry({ conflict: local, invalid: local }),
    existing: { conflict: existing.conflict, invalid: 'not a server' }, owned: [], adopt: true,
  });
  assert.deepEqual(adopted.conflicts, []);
  assert.deepEqual(adopted.set, { conflict: { command: 'fixture', args: [] }, invalid: { command: 'fixture', args: [] } });
});
