import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ALL_ADAPTERS } from '../../src/adapters/index.js';
import { runInit } from '../../src/commands/init.js';
import { listBackupSummaries, runRestore } from '../../src/commands/restore.js';
import { createScopePlan, runSync } from '../../src/commands/sync.js';
import { importMcpEntry, mcpCore, renderMcpEntry } from '../../src/core/mcp.js';
import type { ClientId, McpServerDef } from '../../src/types.js';
import { createSandbox, snapshot } from '../helpers.js';

const DEFS: Record<string, McpServerDef> = {
  stdio: { enabled: true, transport: 'stdio', command: 'C:\\Program Files\\x.exe', args: ['a,b', '--q="1"', ''], env: { 'A.B': "it's" } },
  http: { enabled: true, transport: 'http', url: 'https://x/mcp?a=1', headers: { Authorization: 'Bearer ${T}' } },
  sse: { enabled: true, transport: 'sse', url: 'https://x/sse' },
};
// These clients cannot represent the difference, so an SSE entry reads back as plain HTTP.
const SSE_READS_AS_HTTP: ClientId[] = ['cursor', 'windsurf', 'opencode'];

test('restoring a snapshot preserves binary bytes and can itself be undone', (t) => {
  const s = createSandbox(t);
  const file = path.join(s.repo, 'fixture.bin');
  const original = Buffer.from([0xff, 0xfe, 0, 0x80]);
  fs.writeFileSync(file, original);
  const plan = createScopePlan({ scope: 'workspace', command: 'test', canonicalRoot: path.join(s.repo, '.agents'), workspace: s.repo, platform: process.platform });
  plan.replace(file, { kind: 'file', text: 'replacement' }, 'Replace fixture');
  plan.apply();
  const result = runRestore({ ...s.opts, scope: 'workspace', diff: true });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(fs.readFileSync(file), original);
  assert.match(result.diff ?? '', /RESTORE/);
  runRestore({ ...s.opts, scope: 'workspace', id: path.basename(result.backups[0] ?? '') });
  assert.equal(fs.readFileSync(file, 'utf8'), 'replacement');
});

for (const { id } of ALL_ADAPTERS) {
  test(`${id}: every MCP definition it supports reads back unchanged`, () => {
    for (const [kind, def] of Object.entries(DEFS)) {
      const withNative: McpServerDef = { ...def, native: { [id]: { customSetting: { nested: [1, 2] } } } };
      const rendered = renderMcpEntry(id, withNative);
      if ('unsupported' in rendered) {
        assert.notEqual(kind, 'stdio');
        continue;
      }
      const back = importMcpEntry(id, rendered.entry);
      const expected = kind === 'sse' && SSE_READS_AS_HTTP.includes(id) ? { ...def, transport: 'http' as const } : def;
      assert.deepEqual(mcpCore(back), mcpCore(expected as McpServerDef), `${id}/${kind}`);
      assert.deepEqual(back?.native, withNative.native);
    }
  });
}

test('each client gets its own field names for remote servers', () => {
  const entry = (id: ClientId, kind: string): unknown => {
    const res = renderMcpEntry(id, DEFS[kind] as McpServerDef);
    return 'entry' in res ? res.entry : null;
  };
  const headers = { Authorization: 'Bearer ${T}' };
  const url = 'https://x/mcp?a=1';
  assert.deepEqual(entry('gemini-cli', 'http'), { httpUrl: url, headers });
  assert.deepEqual(entry('gemini-cli', 'sse'), { url: 'https://x/sse' });
  assert.deepEqual(entry('antigravity', 'http'), { serverUrl: url, headers });
  assert.deepEqual(entry('codex', 'http'), { url, http_headers: headers });
  assert.deepEqual(entry('claude-code', 'sse'), { type: 'sse', url: 'https://x/sse' });
  assert.equal(entry('codex', 'sse'), null);
  assert.equal(entry('claude-desktop', 'http'), null);
});

test('syncing all clients and restoring returns every file to its original bytes', (t) => {
  const s = createSandbox(t);
  s.write('.claude.json', '{\r\n  "numStartups": 5,\r\n  "mcpServers": {}\r\n}\r\n');
  s.write('.codex/config.toml', '# mine\nmodel = "x"\n');
  s.write('.cursor/mcp.json', '{\n    // note\n    "mcpServers": {},\n}\n');
  s.write('.gemini/settings.json', { theme: 'dark' });
  runInit({ ...s.opts, scope: 'global', clientsArg: 'all' });
  s.write('.agents/mcp.json', { version: 1, servers: { a: DEFS.stdio, b: DEFS.http } });

  const before = snapshot(s.home, /\.backups/);
  runSync({ ...s.opts, scope: 'global' });
  assert.notDeepEqual(snapshot(s.home, /\.backups/), before);
  const second = runSync({ ...s.opts, scope: 'global' });
  assert.deepEqual(second.changes, []);
  assert.deepEqual(second.backups, []);

  assert.equal(runRestore({ ...s.opts, scope: 'global' }).conflicts.length, 0);
  assert.deepEqual(snapshot(s.home, /\.backups/), before);
});

test('restore skips files edited since, and restoring a restore redoes the sync', (t) => {
  const s = createSandbox(t);
  s.write('.agents/onesetup.config.json', { clients: ['claude-code', 'cursor'] });
  s.write('.agents/mcp.json', { servers: { a: DEFS.stdio } });
  runSync({ ...s.opts, scope: 'global' });
  const synced = s.read('.cursor/mcp.json');
  s.write('.claude.json', { edited: true });

  const res = runRestore({ ...s.opts, scope: 'global' });
  assert.equal(res.conflicts.length, 1);
  assert.deepEqual(s.readJson('.claude.json'), { edited: true });
  assert.equal(s.exists('.cursor/mcp.json'), false);

  const redo = path.basename(res.backups[0] ?? '');
  assert.ok(listBackupSummaries('global', s.opts).some((b) => b.id === redo));
  runRestore({ ...s.opts, scope: 'global', id: redo });
  assert.equal(s.read('.cursor/mcp.json'), synced);
});

test('dry run and check write nothing, and the diff hides credentials', (t) => {
  const s = createSandbox(t);
  s.write('.agents/onesetup.config.json', { clients: ['claude-code', 'codex'] });
  s.write('.agents/mcp.json', { servers: { gh: { ...DEFS.stdio, env: { GITHUB_TOKEN: 'ghp_verysecret' } } } });
  const before = snapshot(s.home);
  const res = runSync({ ...s.opts, scope: 'global', dryRun: true, diff: true });
  runSync({ ...s.opts, scope: 'global', check: true });
  assert.deepEqual(snapshot(s.home), before);
  assert.match(res.diff ?? '', /^\+.*GITHUB_TOKEN.*<redacted>$/m);
  assert.doesNotMatch(res.diff ?? '', /verysecret/);
});

test('onesetup check passes on a fresh clone and fails on real drift', (t) => {
  const s = createSandbox(t);
  const git = (cwd: string, ...args: string[]): void => {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd, stdio: 'ignore' });
  };
  git(s.repo, 'init', '-q');
  runInit({ ...s.opts, scope: 'workspace', clientsArg: 'all' });
  s.write('code/repo/.agents/mcp.json', { servers: { docs: DEFS.http } });
  runSync({ ...s.opts, scope: 'workspace' });
  git(s.repo, 'add', '-A');
  git(s.repo, 'commit', '-qm', 'init');
  git(s.home, 'clone', '-q', s.repo, 'clone');
  const clone = { ...s.opts, workspace: path.join(s.home, 'clone'), scope: 'workspace' as const };

  const res = runSync({ ...clone, check: true });
  assert.deepEqual(res.changes, []);
  assert.deepEqual(res.conflicts, []);
  assert.ok(res.notes.length > 0);
  assert.equal(fs.existsSync(path.join(clone.workspace, '.agents/.backups')), false);

  fs.appendFileSync(path.join(clone.workspace, 'AGENTS.md'), '\nNew rule.\n');
  const drift = runSync({ ...clone, check: true });
  assert.equal(drift.exitCode, 1);
  assert.match(drift.changes.join('\n'), /GEMINI\.md/);
});
