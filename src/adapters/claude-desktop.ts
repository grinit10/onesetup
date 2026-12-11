import type { ClientAdapter, SyncContext } from '../types.js';
import { importMcpJson, syncMcpJson } from './_helpers.js';

export const claudeDesktopAdapter: ClientAdapter = {
  id: 'claude-desktop',
  label: 'Claude Desktop',
  capabilities: { rules: false, skills: false, mcp: true, hooks: false, subagents: false, global: true, workspace: false },

  syncGlobal(ctx: SyncContext): void {
    syncMcpJson(ctx, 'claude-desktop', ctx.paths['claude-desktop'].global.mcp, 'mcpServers', 'Claude Desktop claude_desktop_config.json');
  },

  syncWorkspace(): void {
    // Claude Desktop has no per-repository configuration.
  },

  importExisting({ paths }) {
    return { skills: [], mcpServers: importMcpJson('claude-desktop', paths['claude-desktop'].global.mcp, 'mcpServers') };
  },
};
