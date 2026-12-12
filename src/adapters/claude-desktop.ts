/**
 * @module adapters/claude-desktop
 * Client adapter for the Anthropic Claude Desktop app.
 *
 * What this adapter writes and reads:
 * Claude Desktop only has one configuration Onesetup manages: its global `claude_desktop_config.json`
 * (`mcpServers`). It has no per-repo workspace settings, rules files, skills folder, hooks, or subagents.
 */
import type { ClientAdapter, SyncContext } from '../types.js';
import { importMcpJson, syncMcpJson } from './_helpers.js';

/**
 * Claude Desktop client adapter for Onesetup.
 * Global-only adapter that syncs `mcpServers` in `claude_desktop_config.json`.
 */
export const claudeDesktopAdapter: ClientAdapter = {
  id: 'claude-desktop',
  label: 'Claude Desktop',
  capabilities: { rules: false, skills: false, mcp: true, hooks: false, subagents: false, global: true, workspace: false },

  /** Syncs shared MCP servers into Claude Desktop's global `claude_desktop_config.json`. */
  syncGlobal(ctx: SyncContext): void {
    syncMcpJson(ctx, 'claude-desktop', ctx.paths['claude-desktop'].global.mcp, 'mcpServers', 'Claude Desktop claude_desktop_config.json');
  },

  /** Does nothing because Claude Desktop has no per-repository workspace config. */
  syncWorkspace(): void {
    // Claude Desktop has no per-repository configuration.
  },

  /** Imports existing `mcpServers` from `claude_desktop_config.json` (Claude Desktop has no skills folder). */
  importExisting({ paths }) {
    return { skills: [], mcpServers: importMcpJson('claude-desktop', paths['claude-desktop'].global.mcp, 'mcpServers') };
  },
};
