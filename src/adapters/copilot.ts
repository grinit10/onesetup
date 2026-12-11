import { findImportableSkills, syncSkillsDirectory } from '../core/skills.js';
import type { ClientAdapter, SyncContext } from '../types.js';
import { importMcpJson, renderRules, syncMcpJson, syncRules, WORKSPACE_RULES_HEADER } from './_helpers.js';

export const copilotAdapter: ClientAdapter = {
  id: 'copilot',
  label: 'GitHub Copilot',
  capabilities: { rules: true, skills: true, mcp: true, hooks: false, subagents: false, global: true, workspace: true },

  syncGlobal(ctx: SyncContext): void {
    syncSkillsDirectory(ctx, 'copilot', ctx.paths.copilot.global.skills);
  },

  syncWorkspace(ctx: SyncContext): void {
    const p = ctx.paths.copilot.workspace;
    syncRules(
      ctx,
      p.rules,
      renderRules(WORKSPACE_RULES_HEADER, ctx.canonical.rulesContent),
      'GitHub Copilot .github/copilot-instructions.md'
    );
    syncSkillsDirectory(ctx, 'copilot-ws', p.skills);
    syncMcpJson(ctx, 'copilot', p.mcp, 'servers', 'GitHub Copilot / VS Code .vscode/mcp.json');
  },

  rulesFiles(paths, scope) {
    return scope === 'workspace' ? [paths.copilot.workspace.rules] : [];
  },

  importExisting({ paths, ignoredDirs }) {
    return {
      skills: findImportableSkills(paths.copilot.global.skills, paths.canonical.globalSkills, ignoredDirs),
      mcpServers: {},
    };
  },

  importWorkspaceMcp(paths) {
    const filePath = paths.copilot.workspace.mcp;
    return { filePath, servers: () => importMcpJson('copilot', filePath, 'servers') };
  },
};
