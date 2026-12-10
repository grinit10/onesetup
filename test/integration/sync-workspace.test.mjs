import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runDoctor } from '../../src/commands/doctor.mjs';
import { runHandoff } from '../../src/commands/handoff.mjs';
import { runInit } from '../../src/commands/init.mjs';
import { runSync } from '../../src/commands/sync.mjs';

test('workspace init, all-client sync, hook CWD correctness, handoff archive, and check', () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'braid-ws-home-'));
  const fakeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'braid-ws-repo-'));
  const env = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome };

  try {
    fs.writeFileSync(path.join(fakeRepo, '.gitignore'), 'node_modules/\n');
    fs.mkdirSync(path.join(fakeRepo, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(fakeRepo, '.claude', 'settings.json'),
      JSON.stringify({ permissions: { allow: ['WebSearch'] } }, null, 2)
    );

    // Init workspace with all clients
    runInit({ scope: 'workspace', clientsArg: 'all', home: fakeHome, env, workspace: fakeRepo, quiet: true });

    // Add a workspace MCP server to verify multi-client MCP generation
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

    // Antigravity .agents/hooks.json uses ./hooks/... (CWD = .agents/)
    const agyHooks = JSON.parse(fs.readFileSync(path.join(fakeRepo, '.agents', 'hooks.json'), 'utf8'));
    assert.equal(agyHooks['workspace-git-guardrails'].PreToolUse[0].hooks[0].command, 'node ./hooks/guard-dangerous-git.mjs');

    // Claude settings.json preserves permissions and uses .agents/hooks/...
    const claudeSettings = JSON.parse(fs.readFileSync(path.join(fakeRepo, '.claude', 'settings.json'), 'utf8'));
    assert.deepEqual(claudeSettings.permissions, { allow: ['WebSearch'] });
    assert.equal(claudeSettings.hooks.PreToolUse[0].hooks[0].command, 'node .agents/hooks/guard-dangerous-git.mjs');

    // Check Cursor, Windsurf, Copilot, Gemini CLI, OpenCode outputs
    assert.match(fs.readFileSync(path.join(fakeRepo, '.cursor', 'rules', 'agents.mdc'), 'utf8'), /alwaysApply: true/);
    assert.match(fs.readFileSync(path.join(fakeRepo, '.windsurf', 'rules', 'agents.md'), 'utf8'), /Project Agent Instructions/);
    assert.match(fs.readFileSync(path.join(fakeRepo, '.github', 'copilot-instructions.md'), 'utf8'), /Project Agent Instructions/);
    assert.match(fs.readFileSync(path.join(fakeRepo, 'GEMINI.md'), 'utf8'), /Project Agent Instructions/);

    const vsCodeMcp = JSON.parse(fs.readFileSync(path.join(fakeRepo, '.vscode', 'mcp.json'), 'utf8'));
    assert.equal(vsCodeMcp.servers.docs.type, 'http');

    const ocCfg = JSON.parse(fs.readFileSync(path.join(fakeRepo, 'opencode.json'), 'utf8'));
    assert.equal(ocCfg.mcp.docs.type, 'remote');

    // .gitignore updated cleanly
    const gi = fs.readFileSync(path.join(fakeRepo, '.gitignore'), 'utf8');
    assert.match(gi, /\.agents\/memory\/local\//);

    // Drift check + doctor
    const checkRes = runSync({ scope: 'workspace', check: true, home: fakeHome, env, workspace: fakeRepo, quiet: true });
    assert.equal(checkRes.exitCode, 0);
    const docRes = runDoctor({ home: fakeHome, env, workspace: fakeRepo, quiet: true });
    assert.equal(docRes.ok, true);

    // Handoff init & archive
    runHandoff({ subcommand: 'init', home: fakeHome, workspace: fakeRepo, quiet: true });
    const archRes = runHandoff({ subcommand: 'archive', slug: 'oauth', home: fakeHome, workspace: fakeRepo, quiet: true });
    assert.ok(archRes.archivedTo && fs.existsSync(archRes.archivedTo));
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(fakeRepo, { recursive: true, force: true });
  }
});
