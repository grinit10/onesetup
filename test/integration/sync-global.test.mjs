import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runDoctor } from '../../src/commands/doctor.mjs';
import { runInit } from '../../src/commands/init.mjs';
import { runSync } from '../../src/commands/sync.mjs';

test('global init --import, sync, idempotent check, MCP removal, and doctor preserve unmanaged native keys', () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'braid-global-'));
  const env = {
    ...process.env,
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    APPDATA: path.join(fakeHome, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(fakeHome, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(fakeHome, '.config'),
  };

  try {
    // Seed existing client state with unmanaged keys and an existing skill + MCP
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

    fs.mkdirSync(path.join(fakeHome, 'AppData', 'Roaming', 'Claude'), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json'),
      JSON.stringify({ coworkUserFilesPath: '/tmp/claude', preferences: { sidebarMode: 'task' } }, null, 2)
    );

    fs.mkdirSync(path.join(fakeHome, '.gemini', 'config'), { recursive: true });

    // 1. Init with --import
    const initRes = runInit({ scope: 'global', clientsArg: 'all', importExisting: true, home: fakeHome, env, quiet: true });
    assert.ok(initRes.importedSkills.includes('claude-code:my-custom-skill'));
    assert.ok(initRes.importedMcps.includes('codex:legacy-git'));

    // 2. Sync
    const syncRes = runSync({ scope: 'global', home: fakeHome, env, quiet: true });
    assert.equal(syncRes.exitCode, 0);
    assert.ok(syncRes.changes.length > 0);

    // 3. Verify native unmanaged keys preserved
    const codexToml = fs.readFileSync(path.join(fakeHome, '.codex', 'config.toml'), 'utf8');
    assert.match(codexToml, /\[mcp_servers\.node_repl\]/);
    assert.match(codexToml, /\[mcp_servers\.legacy-git\]/);
    assert.ok(fs.existsSync(path.join(fakeHome, '.codex', 'skills', '.system', 'helper', 'SKILL.md')));

    const cdJson = JSON.parse(fs.readFileSync(path.join(fakeHome, 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json'), 'utf8'));
    assert.equal(cdJson.preferences.sidebarMode, 'task');
    assert.ok(cdJson.mcpServers['legacy-git']);

    const claudeSettings = JSON.parse(fs.readFileSync(path.join(fakeHome, '.claude', 'settings.json'), 'utf8'));
    assert.deepEqual(claudeSettings.permissions, { allow: ['Bash(git status)'] });
    assert.ok(claudeSettings.hooks.PreToolUse.length >= 1);

    const openCodeCfg = JSON.parse(fs.readFileSync(path.join(fakeHome, '.config', 'opencode', 'opencode.json'), 'utf8'));
    assert.equal(openCodeCfg.mcp['legacy-git'].type, 'local');

    // 4. Idempotent check passes
    const checkRes = runSync({ scope: 'global', check: true, home: fakeHome, env, quiet: true });
    assert.equal(checkRes.exitCode, 0);
    assert.equal(checkRes.inSync, true);

    // 5. Doctor passes
    const docRes = runDoctor({ home: fakeHome, env, quiet: true });
    assert.equal(docRes.ok, true);

    // 6. Disabling managed MCP removes ONLY managed entry and preserves node_repl
    const mcpPath = path.join(fakeHome, '.agents', 'mcp.json');
    const mcpJson = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
    mcpJson.servers['legacy-git'].enabled = false;
    fs.writeFileSync(mcpPath, JSON.stringify(mcpJson, null, 2));
    runSync({ scope: 'global', home: fakeHome, env, quiet: true });

    const codexAfter = fs.readFileSync(path.join(fakeHome, '.codex', 'config.toml'), 'utf8');
    assert.match(codexAfter, /\[mcp_servers\.node_repl\]/);
    assert.doesNotMatch(codexAfter, /\[mcp_servers\.legacy-git\]/);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});
