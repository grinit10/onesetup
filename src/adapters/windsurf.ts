import type { ClientAdapter, SyncContext } from '../types.js';
import { importMcpJson, renderRules, syncMcpJson, syncRules, WORKSPACE_RULES_HEADER } from './_helpers.js';

export const windsurfAdapter: ClientAdapter = {
  id: 'windsurf',
  label: 'Windsurf',
  capabilities: { rules: true, skills: false, mcp: true, hooks: false, subagents: false, global: true, workspace: true },

  syncGlobal(ctx: SyncContext): void {
    syncMcpJson(ctx, 'windsurf', ctx.paths.windsurf.global.mcp, 'mcpServers', 'Windsurf global mcp_config.json');
  },

  syncWorkspace(ctx: SyncContext): void {
    syncRules(
      ctx,
      ctx.paths.windsurf.workspace.rules,
      renderRules(WORKSPACE_RULES_HEADER, ctx.canonical.rulesContent),
      'Windsurf .windsurf/rules/agents.md'
    );
  },

  rulesFiles(paths, scope) {
    return scope === 'workspace' ? [paths.windsurf.workspace.rules] : [];
  },

  importExisting({ paths }) {
    return { skills: [], mcpServers: importMcpJson('windsurf', paths.windsurf.global.mcp, 'mcpServers') };
  },
};
