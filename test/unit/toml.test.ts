import assert from 'node:assert/strict';
import test from 'node:test';
import { deepEqual } from '../../src/core/fs-utils.js';
import { fencedServerIds, parseToml, tomlMultiline, tomlString, updateCodexConfigToml } from '../../src/core/toml.js';

const update = (existingToml: string, managed: Record<string, Record<string, unknown>>, remove: string[] = []): string =>
  updateCodexConfigToml({ existingToml, filePath: 'config.toml', managed, remove });

const SAMPLE = `model = "gpt"
notes = """
[mcp_servers.git]
this is text, not a table
"""

[mcp_servers.node_repl]
command = 'C:\\Program Files\\Codex\\node_repl.exe'

[mcp_servers.node_repl.env]
NODE_ENV = "production"

[mcp_servers.git]
command = "uvx"

[plugins."codex-app-tools@openai-bundled"]
enabled = true
`;

test('updateCodexConfigToml replaces managed servers and keeps everything else', () => {
  const updated = update(SAMPLE, { git: { command: 'new' } });
  const before = parseToml(SAMPLE, 'x') as { mcp_servers: object };
  assert.ok(deepEqual(parseToml(updated, 'x'), { ...before, mcp_servers: { ...before.mcp_servers, git: { command: 'new' } } }));
  assert.deepEqual(fencedServerIds(updated), ['git']);

  const removed = update(updated, {}, ['git']);
  assert.doesNotMatch(removed, /ONESETUP MANAGED/);
  assert.deepEqual(Object.keys((parseToml(removed, 'x') as { mcp_servers: object }).mcp_servers), ['node_repl']);
});

test('updateCodexConfigToml refuses to write when a server is defined in a form it cannot edit safely', () => {
  assert.throws(() => update('[mcp_servers]\ngit = { command = "uvx" }\n', { git: { command: 'new' } }), /Refusing to write/);
});

test('TOML strings decode to the original text', () => {
  const samples = ['C:\\Users\\me', '`\\d+` """quoted""""', "it's", 'tab\tnul\u0000 del\u007f', 'line1\nline2\n', '"'];
  for (const text of samples) {
    const doc = parseToml(`a = ${tomlString(text)}\nb = ${tomlMultiline(text)}\n`, 'x');
    assert.equal(doc.a, text);
    assert.equal(doc.b, `${text}\n`);
  }
});
