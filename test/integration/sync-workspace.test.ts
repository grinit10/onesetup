import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runDoctor } from '../../src/commands/doctor.js';
import { runHandoff } from '../../src/commands/handoff.js';
import { runInit } from '../../src/commands/init.js';
import { runSync } from '../../src/commands/sync.js';
import { withoutAgentHomes } from '../helpers.js';

test('init and sync stop when git left a link behind as a text file', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-links-'));
  try {
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    fs.writeFileSync(path.join(repo, 'CLAUDE.md'), '# Rules\n');
    fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'CLAUDE.md');
    const options = { scope: 'workspace', home: path.join(repo, 'home'), workspace: repo, quiet: true } as const;
    git('update-index', '--add', '--cacheinfo', `120000,${git('hash-object', '-w', 'AGENTS.md')},AGENTS.md`);
    assert.throws(() => runInit({ ...options, clientsArg: 'claude-code,codex' }), /AGENTS\.md: a symbolic link in git, but a text file/);
    assert.equal(fs.existsSync(path.join(repo, '.agents')), false);
    assert.equal(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8'), 'CLAUDE.md');

    // The same short text in a file that git knows as a normal file is only short.
    git('update-index', '--cacheinfo', `100644,${git('hash-object', '-w', 'AGENTS.md')},AGENTS.md`);
    runInit({ ...options, clientsArg: 'claude-code,codex' });
    assert.equal(runSync(options).exitCode, 0);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('two clients that share one file through a link both get their servers', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-shared-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const mcp = path.join(repo, '.mcp.json');
  fs.writeFileSync(mcp, JSON.stringify({ mcpServers: { mine: { command: 'node', args: ['mine.js'] } } }, null, 2));
  fs.mkdirSync(path.join(repo, '.cursor'));
  try {
    fs.symlinkSync('../.mcp.json', path.join(repo, '.cursor', 'mcp.json'), 'file');
  } catch {
    t.skip('links are not allowed on this computer');
    return;
  }
  const options = { scope: 'workspace', home: path.join(repo, 'home'), workspace: repo, quiet: true } as const;
  runInit({ ...options, clientsArg: 'claude-code,cursor' });
  const source = path.join(repo, '.agents', 'mcp.json');
  const registry = JSON.parse(fs.readFileSync(source, 'utf8')) as { servers: Record<string, unknown> };
  Object.assign(registry.servers, { docs: { transport: 'stdio', command: 'node', args: ['docs.js'] }, remote: { transport: 'http', url: 'https://example.com/mcp' } });
  fs.writeFileSync(source, JSON.stringify(registry));

  const result = runSync(options);
  assert.deepEqual(result.conflicts, []);
  const { mcpServers } = JSON.parse(fs.readFileSync(mcp, 'utf8')) as { mcpServers: Record<string, unknown> };
  assert.deepEqual(Object.keys(mcpServers).sort(), ['docs', 'mine', 'remote']);
  assert.deepEqual(mcpServers.remote, { type: 'http', url: 'https://example.com/mcp' });
  assert.ok(fs.lstatSync(path.join(repo, '.cursor', 'mcp.json')).isSymbolicLink());
  assert.equal(runSync({ ...options, check: true }).exitCode, 0);
});

test('workspace init, all-client sync, hook CWD correctness, handoff archive, and check', () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-ws-home-'));
  const fakeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-ws-repo-'));
  const env: NodeJS.ProcessEnv = { ...withoutAgentHomes(process.env), HOME: fakeHome, USERPROFILE: fakeHome };

  try {
    fs.writeFileSync(path.join(fakeRepo, '.gitignore'), 'node_modules/\n');
    fs.mkdirSync(path.join(fakeRepo, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(fakeRepo, '.claude', 'settings.json'),
      JSON.stringify({ permissions: { allow: ['WebSearch'] } }, null, 2)
    );

    runInit({ scope: 'workspace', clientsArg: 'all', home: fakeHome, env, workspace: fakeRepo, quiet: true });

    const wsMcpPath = path.join(fakeRepo, '.agents', 'mcp.json');
    fs.writeFileSync(
      wsMcpPath,
      JSON.stringify(
        {
          version: 1,
          servers: {
            docs: { enabled: true, transport: 'http', url: 'https://mcp.example.com/mcp' },
          },
        },
        null,
        2
      )
    );

    const syncRes = runSync({ scope: 'workspace', home: fakeHome, env, workspace: fakeRepo, quiet: true });
    assert.equal(syncRes.exitCode, 0);

    const agyHooks = JSON.parse(fs.readFileSync(path.join(fakeRepo, '.agents', 'hooks.json'), 'utf8')) as {
      'workspace-git-guardrails': { PreToolUse: Array<{ hooks: Array<{ command: string }> }> };
    };
    assert.equal(
      agyHooks['workspace-git-guardrails'].PreToolUse[0]?.hooks[0]?.command,
      'node ./hooks/guard-dangerous-git.mjs'
    );

    const claudeSettings = JSON.parse(fs.readFileSync(path.join(fakeRepo, '.claude', 'settings.json'), 'utf8')) as {
      permissions: { allow: string[] };
      hooks: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> };
    };
    assert.deepEqual(claudeSettings.permissions, { allow: ['WebSearch'] });
    assert.equal(
      claudeSettings.hooks.PreToolUse[0]?.hooks[0]?.command,
      'node .agents/hooks/guard-dangerous-git.mjs'
    );

    assert.match(fs.readFileSync(path.join(fakeRepo, '.cursor', 'rules', 'agents.mdc'), 'utf8'), /alwaysApply: true/);
    assert.match(fs.readFileSync(path.join(fakeRepo, '.windsurf', 'rules', 'agents.md'), 'utf8'), /Project Agent Instructions/);
    assert.match(fs.readFileSync(path.join(fakeRepo, '.github', 'copilot-instructions.md'), 'utf8'), /Project Agent Instructions/);
    assert.match(fs.readFileSync(path.join(fakeRepo, 'GEMINI.md'), 'utf8'), /Project Agent Instructions/);

    const vsCodeMcp = JSON.parse(fs.readFileSync(path.join(fakeRepo, '.vscode', 'mcp.json'), 'utf8')) as {
      servers: { docs: { type: string } };
    };
    assert.equal(vsCodeMcp.servers.docs.type, 'http');

    const ocCfg = JSON.parse(fs.readFileSync(path.join(fakeRepo, 'opencode.json'), 'utf8')) as {
      mcp: { docs: { type: string } };
    };
    assert.equal(ocCfg.mcp.docs.type, 'remote');

    const gi = fs.readFileSync(path.join(fakeRepo, '.gitignore'), 'utf8');
    assert.match(gi, /\.agents\/memory\/local\//);

    const checkRes = runSync({ scope: 'workspace', check: true, home: fakeHome, env, workspace: fakeRepo, quiet: true });
    assert.equal(checkRes.exitCode, 0);
    const docRes = runDoctor({ home: fakeHome, env, workspace: fakeRepo, quiet: true });
    assert.equal(docRes.ok, true);

    runHandoff({ subcommand: 'init', home: fakeHome, workspace: fakeRepo, quiet: true });
    const archRes = runHandoff({ subcommand: 'archive', slug: 'oauth', home: fakeHome, workspace: fakeRepo, quiet: true });
    assert.ok(archRes.archivedTo && fs.existsSync(archRes.archivedTo));
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(fakeRepo, { recursive: true, force: true });
  }
});
