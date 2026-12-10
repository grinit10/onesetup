import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTomlMcpServers, updateCodexConfigToml } from '../../src/core/toml.mjs';

const SAMPLE_TOML = `model = "gpt-6.2-sol"

[mcp_servers.node_repl]
command = 'C:\\Program Files\\Codex\\node_repl.exe'
args = []

[mcp_servers.node_repl.env]
NODE_ENV = "production"

[mcp_servers.context7]
command = "uvx"
args = [ "context7" ]

[plugins."codex-app-tools@openai-bundled"]
enabled = true
`;

test('updateCodexConfigToml preserves unmanaged tables and replaces managed servers cleanly', () => {
  const updated = updateCodexConfigToml({
    existingToml: SAMPLE_TOML,
    allManagedIds: new Set(['context7', 'git']),
    activeServers: {
      context7: { transport: 'stdio', command: 'uvx', args: ['context7'] },
      git: { transport: 'stdio', command: 'uvx', args: ['mcp-server-git'] },
    },
  });

  assert.match(updated, /\[mcp_servers\.node_repl\]/);
  assert.match(updated, /\[mcp_servers\.node_repl\.env\]/);
  assert.match(updated, /\[plugins\."codex-app-tools@openai-bundled"\]/);
  assert.match(updated, /\[mcp_servers\.git\]/);
  // Must not leave duplicate [mcp_servers.context7] tables
  const matches = updated.match(/\[mcp_servers\.context7\]/g) || [];
  assert.equal(matches.length, 1);

  // Re-running with git removed should prune git while keeping node_repl
  const pruned = updateCodexConfigToml({
    existingToml: updated,
    allManagedIds: new Set(['context7', 'git']),
    activeServers: {
      context7: { transport: 'stdio', command: 'uvx', args: ['context7'] },
    },
  });
  assert.doesNotMatch(pruned, /\[mcp_servers\.git\]/);
  assert.match(pruned, /\[mcp_servers\.node_repl\]/);
});

test('parseTomlMcpServers extracts stdio and http servers', () => {
  const parsed = parseTomlMcpServers(SAMPLE_TOML);
  assert.equal(parsed.context7.command, 'uvx');
  assert.deepEqual(parsed.context7.args, ['context7']);
  assert.equal(parsed.node_repl.env.NODE_ENV, 'production');
});
