import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  archiveHandoff,
  createSkill,
  deleteMcpServer,
  deleteSubagent,
  getDashboard,
  getHandoffAndMemory,
  getHooksAndSubagents,
  getMcpServers,
  getRules,
  getSkills,
  initHandoff,
  initScope,
  listBackups,
  readBackupFile,
  restoreBackupFile,
  saveMemoryFile,
  saveRules,
  saveSubagent,
  syncNow,
  toggleHook,
  toggleMcpServer,
  upsertMcpServer,
} from '../electron/service.js';

test('desktop service supports full CRUD, sync, handoff, and safe backup restore', () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'braid-desk-home-'));
  const fakeWs = fs.mkdtempSync(path.join(os.tmpdir(), 'braid-desk-ws-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    APPDATA: path.join(fakeHome, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(fakeHome, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(fakeHome, '.config'),
  };

  try {
    // Seed an existing claude.json so sync creates a backup snapshot
    fs.writeFileSync(path.join(fakeHome, '.claude.json'), JSON.stringify({ numStartups: 2, mcpServers: {} }, null, 2));
    fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true });

    initScope({ scope: 'global', clientsArg: 'claude-code,antigravity', home: fakeHome, env, workspace: fakeWs });
    initScope({ scope: 'workspace', clientsArg: 'claude-code,antigravity,codex', home: fakeHome, env, workspace: fakeWs });

    // MCP CRUD
    upsertMcpServer({
      scope: 'global',
      home: fakeHome,
      env,
      workspace: fakeWs,
      id: 'demo-git',
      def: { enabled: true, transport: 'stdio', command: 'uvx', args: ['mcp-server-git'] },
    });
    assert.ok(getMcpServers({ scope: 'global', home: fakeHome, env, workspace: fakeWs })['demo-git']);

    toggleMcpServer({ scope: 'global', home: fakeHome, env, workspace: fakeWs, id: 'demo-git', enabled: false });
    assert.equal(getMcpServers({ scope: 'global', home: fakeHome, env, workspace: fakeWs })['demo-git']?.enabled, false);

    toggleMcpServer({ scope: 'global', home: fakeHome, env, workspace: fakeWs, id: 'demo-git', enabled: true });

    // Rules save & compiled previews
    saveRules({ scope: 'workspace', home: fakeHome, env, workspace: fakeWs, content: '# Custom Rules\n\nUse strict TS.\n' });
    const rules = getRules({ scope: 'workspace', home: fakeHome, env, workspace: fakeWs });
    assert.match(rules.previews.cursor, /alwaysApply: true/);
    assert.match(rules.previews.claude, /@AGENTS\.md/);

    // Skills create
    createSkill({
      scope: 'global',
      home: fakeHome,
      env,
      workspace: fakeWs,
      name: 'release-prep',
      description: 'Prepare release checklist',
      body: '1. Run tests.',
    });
    const skills = getSkills({ scope: 'global', home: fakeHome, env, workspace: fakeWs });
    assert.ok(skills.some((s) => s.name === 'release-prep'));

    // Hooks & subagents
    toggleHook({ scope: 'global', home: fakeHome, env, workspace: fakeWs, id: 'braid-git-guardrails', enabled: false });
    const ha1 = getHooksAndSubagents({ scope: 'global', home: fakeHome, env, workspace: fakeWs });
    assert.equal(ha1.hooks.find((h) => h.id === 'braid-git-guardrails')?.enabled, false);

    saveSubagent({
      scope: 'workspace',
      home: fakeHome,
      env,
      workspace: fakeWs,
      name: 'qa-auditor',
      description: 'Audits tests',
      readonly: true,
      body: 'Inspect test coverage.',
    });
    assert.ok(getHooksAndSubagents({ scope: 'workspace', home: fakeHome, env, workspace: fakeWs }).subagents.some((s) => s.name === 'qa-auditor'));
    deleteSubagent({ scope: 'workspace', home: fakeHome, env, workspace: fakeWs, name: 'qa-auditor' });
    assert.ok(!getHooksAndSubagents({ scope: 'workspace', home: fakeHome, env, workspace: fakeWs }).subagents.some((s) => s.name === 'qa-auditor'));

    // Sync & Dashboard
    const syncRes = syncNow({ scope: 'global', scopeAll: 'all', home: fakeHome, env, workspace: fakeWs });
    assert.equal(syncRes.exitCode, 0);

    const dash = getDashboard({ scope: 'global', home: fakeHome, env, workspace: fakeWs });
    assert.equal(dash.globalInitialized, true);
    assert.equal(dash.workspaceInitialized, true);
    assert.equal(dash.check.inSync, true);

    // Handoff & Memory
    initHandoff({ home: fakeHome, workspace: fakeWs });
    saveMemoryFile({ kind: 'handoff', content: '# Active\n\n- **Goal:** Ship desktop UI.\n', home: fakeHome, workspace: fakeWs });
    const arch = archiveHandoff({ home: fakeHome, workspace: fakeWs, slug: 'desktop-ui' });
    assert.ok(arch.archivedTo && fs.existsSync(arch.archivedTo));
    const mem = getHandoffAndMemory({ home: fakeHome, workspace: fakeWs });
    assert.ok(mem.archives.some((a) => a.name.includes('desktop-ui')));

    // Backups list, read, restore + traversal guard
    const backups = listBackups({ scope: 'global', home: fakeHome, env, workspace: fakeWs });
    assert.ok(backups.length > 0);
    const claudeBackup = backups.flatMap((b) => b.files).find((f) => f.name.endsWith('.claude.json'));
    assert.ok(claudeBackup);
    const backupTxt = readBackupFile({ scope: 'global', home: fakeHome, env, workspace: fakeWs, filePath: claudeBackup.fullPath });
    assert.match(backupTxt, /"numStartups": 2/);

    const restoreDest = path.join(fakeWs, 'restored-claude.json');
    restoreBackupFile({ scope: 'global', home: fakeHome, env, workspace: fakeWs, backupFilePath: claudeBackup.fullPath, targetPath: restoreDest });
    assert.equal(fs.readFileSync(restoreDest, 'utf8'), backupTxt);

    assert.throws(
      () => readBackupFile({ scope: 'global', home: fakeHome, env, workspace: fakeWs, filePath: path.join(fakeHome, '.claude.json') }),
      /Access denied/
    );

    deleteMcpServer({ scope: 'global', home: fakeHome, env, workspace: fakeWs, id: 'demo-git' });
    assert.equal(getMcpServers({ scope: 'global', home: fakeHome, env, workspace: fakeWs })['demo-git'], undefined);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(fakeWs, { recursive: true, force: true });
  }
});
