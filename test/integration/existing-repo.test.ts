import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runInit } from '../../src/commands/init.js';
import { runSync } from '../../src/commands/sync.js';
import type { McpServerDef } from '../../src/types.js';
import { createSandbox, type Sandbox } from '../helpers.js';

const servers = (s: Sandbox): Record<string, McpServerDef> =>
  (s.readJson('code/repo/.agents/mcp.json') as { servers: Record<string, McpServerDef> }).servers;

test('init in an existing repository needs no flags and leaves nothing out', (t) => {
  const s = createSandbox(t);
  s.write('.codex/config.toml', '');
  s.write('code/repo/CLAUDE.md', '# My app\n\nUse pnpm.\n');
  s.write('code/repo/.cursor/rules/ts.mdc', '---\nglobs: "*.ts"\nalwaysApply: false\n---\nUse strict types.\n');
  s.write('code/repo/.cursor/rules/style.mdc', '---\nalwaysApply: true\n---\nPrefer small PRs.\n');
  const mcp = '{"mcpServers":{"gh":{"command":"npx","args":["-y","gh-mcp"]}}}';
  s.write('code/repo/.mcp.json', mcp);

  const res = runInit({ ...s.opts, scope: 'workspace' });
  assert.deepEqual(res.clients.workspace, ['claude-code', 'cursor'], 'Codex is installed here, but the repository does not use it');
  assert.deepEqual(res.importedRules, ['CLAUDE.md', '.cursor/rules/style.mdc']);
  assert.deepEqual(res.importedMcps, ['claude-code:gh']);
  assert.match(res.notes.join('\n'), /ts\.mdc: applies only to some files/);

  const rules = s.read('code/repo/AGENTS.md');
  assert.ok(rules.startsWith('# My app\n\nUse pnpm.'));
  assert.match(rules, /Prefer small PRs/);
  assert.equal(rules.match(/^# /gm)?.length, 1);

  const sync = runSync({ ...s.opts, scope: 'workspace' });
  assert.deepEqual(sync.conflicts, []);
  assert.equal(s.read('code/repo/.mcp.json'), mcp, 'an entry that already means the same is not rewritten');
  assert.match(s.read('code/repo/.cursor/mcp.json'), /gh-mcp/);
  assert.equal(s.exists('code/repo/.codex'), false);
  assert.equal(runSync({ ...s.opts, scope: 'workspace', check: true }).exitCode, 0);

  fs.appendFileSync(path.join(s.repo, 'CLAUDE.md'), '\nLocal edit.\n');
  assert.deepEqual(runInit({ ...s.opts, scope: 'workspace' }).importedRules, [], 'only the first run imports by itself');
});

test('client choice falls back to installed clients, then to the defaults', (t) => {
  const s = createSandbox(t);
  s.write('code/repo/AGENTS.md', '# Mine\n');
  assert.deepEqual(runInit({ ...s.opts, scope: 'workspace' }).clients.workspace, ['antigravity', 'claude-code', 'codex']);
  assert.equal(s.read('code/repo/AGENTS.md'), '# Mine\n');
  fs.rmSync(path.join(s.repo, '.agents'), { recursive: true });
  s.write('.cursor/mcp.json', {});
  assert.deepEqual(runInit({ ...s.opts, scope: 'workspace' }).clients.workspace, ['cursor']);
});

test('importing never moves a credential into a committed file or a variable into the wrong client', (t) => {
  const s = createSandbox(t);
  execFileSync('git', ['init', '-q'], { cwd: s.repo });
  s.write('code/repo/.gitignore', '.mcp.json\n');
  s.write('code/repo/.mcp.json', { mcpServers: { private: { command: 'x', env: { TOKEN: 'hunter2' } } } });
  s.write('code/repo/.cursor/mcp.json', { mcpServers: { db: { command: 'db', env: { T: '${env:DB}' } } } });
  const res = runInit({ ...s.opts, scope: 'workspace' });
  assert.deepEqual(Object.keys(servers(s)), ['db']);
  assert.deepEqual(servers(s).db?.targets, ['cursor']);
  assert.match(res.notes.join('\n'), /\.mcp\.json is ignored by git/);
  assert.doesNotMatch(JSON.stringify(res), /hunter2/);
});

test('init does not import through links that leave the repository', (t) => {
  const s = createSandbox(t);
  s.write('private/CLAUDE.md', 'PRIVATE NOTES');
  fs.mkdirSync(path.join(s.repo, '.claude'), { recursive: true });
  fs.symlinkSync(path.join(s.home, 'private'), path.join(s.repo, '.cursor'), process.platform === 'win32' ? 'junction' : 'dir');
  fs.mkdirSync(path.join(s.home, 'private', 'rules'));
  s.write('private/rules/a.mdc', '---\nalwaysApply: true\n---\nPRIVATE RULES');
  s.write('private/mcp.json', { mcpServers: { secret: { command: 'x' } } });
  const res = runInit({ ...s.opts, scope: 'workspace', clientsArg: 'claude-code' });
  assert.deepEqual([res.importedRules, res.importedMcps], [[], []]);
  assert.match(res.notes.join('\n'), /points outside the repository/);
  assert.doesNotMatch(s.read('code/repo/AGENTS.md'), /PRIVATE/);
});

test('Devin gets MCP servers in its own format and reads everything else natively', (t) => {
  const s = createSandbox(t);
  s.write('code/repo/.devin/mcp_config.json', { mcpServers: { old: { url: 'https://x/sse', transport: 'sse' } } });
  const res = runInit({ ...s.opts, scope: 'workspace' });
  assert.deepEqual(res.clients.workspace, ['devin']);
  assert.equal(servers(s).old?.transport, 'sse');
  s.write('code/repo/.agents/mcp.json', { servers: { ...servers(s), docs: { transport: 'http', url: 'https://d/mcp' }, git: { command: 'uvx' } } });
  runSync({ ...s.opts, scope: 'workspace' });
  assert.deepEqual(s.readJson('code/repo/.devin/mcp_config.json'), {
    mcpServers: {
      old: { url: 'https://x/sse', transport: 'sse' },
      docs: { transport: 'http', url: 'https://d/mcp' },
      git: { command: 'uvx', args: [] },
    },
  });
});
