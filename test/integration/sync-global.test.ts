import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runDoctor } from '../../src/commands/doctor.js';
import { runInit } from '../../src/commands/init.js';
import { runSync } from '../../src/commands/sync.js';
import { getClientPaths } from '../../src/core/paths.js';
import { withoutAgentHomes } from '../helpers.js';

test('global init --import, sync, idempotent check, MCP removal, and doctor preserve unmanaged native keys', () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-global-'));
  const env: NodeJS.ProcessEnv = {
    ...withoutAgentHomes(process.env),
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    APPDATA: path.join(fakeHome, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(fakeHome, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(fakeHome, '.config'),
  };

  try {
    fs.mkdirSync(path.join(fakeHome, '.codex', 'skills', '.system', 'helper'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.codex', 'skills', '.system', 'helper', 'SKILL.md'), '---\nname: helper\n---\n');
    fs.writeFileSync(
      path.join(fakeHome, '.codex', 'config.toml'),
      `model = "gpt-6.2-sol"\n\n[mcp_servers.node_repl]\ncommand = "node_repl.exe"\nargs = []\n\n[mcp_servers.node_repl.env]\nSAFE = "1"\n\n[mcp_servers.legacy-git]\ncommand = "uvx"\nargs = ["mcp-server-git"]\n`
    );

    fs.mkdirSync(path.join(fakeHome, '.claude', 'skills', 'my-custom-skill'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.claude', 'skills', 'my-custom-skill', 'SKILL.md'), '---\nname: my-custom-skill\ndescription: Custom\n---\n\nHi\n');
    fs.writeFileSync(
      path.join(fakeHome, '.claude', 'settings.json'),
      JSON.stringify({ permissions: { allow: ['Bash(git status)'] }, enabledPlugins: { foo: true } }, null, 2)
    );
    fs.writeFileSync(
      path.join(fakeHome, '.claude.json'),
      JSON.stringify({ numStartups: 5, projects: { '/repo': { allowedTools: ['Read'] } }, mcpServers: {} }, null, 2)
    );

    // Every operating system has another folder for it.
    const desktopConfig = getClientPaths({ home: fakeHome, env })['claude-desktop'].global.mcp;
    fs.mkdirSync(path.dirname(desktopConfig), { recursive: true });
    fs.writeFileSync(
      desktopConfig,
      JSON.stringify({ coworkUserFilesPath: '/tmp/claude', preferences: { sidebarMode: 'task' } }, null, 2)
    );

    fs.mkdirSync(path.join(fakeHome, '.gemini', 'config'), { recursive: true });

    const initRes = runInit({ scope: 'global', clientsArg: 'all', importExisting: true, home: fakeHome, env, quiet: true });
    assert.ok(initRes.importedSkills.includes('claude-code:my-custom-skill'));
    assert.ok(initRes.importedMcps.includes('codex:legacy-git'));

    const syncRes = runSync({ scope: 'global', home: fakeHome, env, quiet: true });
    assert.equal(syncRes.exitCode, 0);
    assert.ok(syncRes.changes.length > 0);

    const codexToml = fs.readFileSync(path.join(fakeHome, '.codex', 'config.toml'), 'utf8');
    assert.match(codexToml, /\[mcp_servers\.node_repl\]/);
    assert.match(codexToml, /\[mcp_servers\.legacy-git\]/);
    assert.ok(fs.existsSync(path.join(fakeHome, '.codex', 'skills', '.system', 'helper', 'SKILL.md')));

    const cdJson = JSON.parse(fs.readFileSync(desktopConfig, 'utf8')) as { preferences: { sidebarMode: string }; mcpServers: Record<string, unknown> };
    assert.equal(cdJson.preferences.sidebarMode, 'task');
    assert.ok(cdJson.mcpServers['legacy-git']);

    const claudeSettings = JSON.parse(fs.readFileSync(path.join(fakeHome, '.claude', 'settings.json'), 'utf8')) as {
      permissions: { allow: string[] };
      hooks: { PreToolUse: unknown[] };
    };
    assert.deepEqual(claudeSettings.permissions, { allow: ['Bash(git status)'] });
    assert.ok(claudeSettings.hooks.PreToolUse.length >= 1);

    const openCodeCfg = JSON.parse(fs.readFileSync(path.join(fakeHome, '.config', 'opencode', 'opencode.json'), 'utf8')) as {
      mcp: Record<string, { type: string }>;
    };
    assert.equal(openCodeCfg.mcp['legacy-git']?.type, 'local');

    const checkRes = runSync({ scope: 'global', check: true, home: fakeHome, env, quiet: true });
    assert.equal(checkRes.exitCode, 0);
    assert.equal(checkRes.inSync, true);

    const docRes = runDoctor({ home: fakeHome, workspace: fakeHome, env, quiet: true });
    assert.equal(docRes.ok, true);

    const mcpPath = path.join(fakeHome, '.agents', 'mcp.json');
    const mcpJson = JSON.parse(fs.readFileSync(mcpPath, 'utf8')) as { servers: Record<string, { enabled?: boolean }> };
    const legacyGit = mcpJson.servers['legacy-git'];
    assert.ok(legacyGit);
    legacyGit.enabled = false;
    fs.writeFileSync(mcpPath, JSON.stringify(mcpJson, null, 2));
    runSync({ scope: 'global', home: fakeHome, env, quiet: true });

    const codexAfter = fs.readFileSync(path.join(fakeHome, '.codex', 'config.toml'), 'utf8');
    assert.match(codexAfter, /\[mcp_servers\.node_repl\]/);
    assert.doesNotMatch(codexAfter, /\[mcp_servers\.legacy-git\]/);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});
