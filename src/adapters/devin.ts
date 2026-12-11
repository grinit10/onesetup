import type { ClientAdapter, SyncContext } from '../types.js';
import { GLOBAL_RULES_HEADER, importMcpJson, renderRules, syncMcpJson, syncRules } from './_helpers.js';

/**
 * Devin Desktop and Devin CLI, which replaced Windsurf's built-in agent. Devin reads AGENTS.md and
 * .agents/skills by itself, so only MCP servers and the global instructions need a file of their own.
 */
export const devinAdapter: ClientAdapter = {
  id: 'devin',
  label: 'Devin',
  capabilities: { rules: true, skills: true, mcp: true, hooks: false, subagents: false, global: true, workspace: true },

  syncGlobal(ctx: SyncContext): void {
    const p = ctx.paths.devin.global;
    syncRules(ctx, p.rules, renderRules(GLOBAL_RULES_HEADER, ctx.canonical.rulesContent), 'Devin global AGENTS.md');
    syncMcpJson(ctx, 'devin', p.mcp, 'mcpServers', 'Devin global mcp_config.json');
  },

  syncWorkspace(ctx: SyncContext): void {
    syncMcpJson(ctx, 'devin', ctx.paths.devin.workspace.mcp, 'mcpServers', 'Devin workspace .devin/mcp_config.json');
  },

  rulesFiles(paths, scope) {
    return scope === 'global' ? [paths.devin.global.rules] : [];
  },

  importExisting({ paths }) {
    return { skills: [], mcpServers: importMcpJson('devin', paths.devin.global.mcp, 'mcpServers') };
  },

  importWorkspaceMcp(paths) {
    const { mcp } = paths.devin.workspace;
    return { filePath: mcp, servers: () => importMcpJson('devin', mcp, 'mcpServers') };
  },
};
