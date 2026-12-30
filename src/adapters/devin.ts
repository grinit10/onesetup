/**
 * @module adapters/devin
 * Client adapter for Devin Desktop and Devin CLI.
 *
 * What this adapter writes and reads:
 * Devin already reads repo `AGENTS.md`, `.agents/skills`, and global `~/.agents/skills` natively,
 * so Onesetup only needs to write:
 * - Global rules: Devin's global `AGENTS.md`
 * - MCP servers: Global `mcp_config.json` and workspace `.devin/mcp_config.json` under `mcpServers`
 */
import type { ClientAdapter, SyncContext } from '../types.js';
import { GLOBAL_RULES_HEADER, importMcpJson, instructionsForClient, renderRules, syncMcpJson, syncRules } from './_helpers.js';

/**
 * Devin Desktop & CLI client adapter for Onesetup (Devin replaced Windsurf's built-in agent).
 * Devin reads `AGENTS.md` and `.agents/skills` natively, so this adapter manages global `AGENTS.md`
 * and global/workspace `mcp_config.json`.
 */
export const devinAdapter: ClientAdapter = {
  id: 'devin',
  label: 'Devin',
  capabilities: { rules: true, skills: true, mcp: true, hooks: false, subagents: false, global: true, workspace: true },

  /** Syncs Devin's global `AGENTS.md` and global `mcp_config.json` (`mcpServers`). */
  syncGlobal(ctx: SyncContext): void {
    const p = ctx.paths.devin.global;
    const rules = instructionsForClient(ctx, 'devin');
    syncRules(ctx, p.rules, renderRules(GLOBAL_RULES_HEADER, rules), 'Devin global AGENTS.md', {
      client: 'devin',
      sourceText: rules,
    });
    syncMcpJson(ctx, 'devin', p.mcp, 'mcpServers', 'Devin global mcp_config.json');
  },

  /** Syncs workspace `.devin/mcp_config.json` (`mcpServers`). */
  syncWorkspace(ctx: SyncContext): void {
    syncMcpJson(ctx, 'devin', ctx.paths.devin.workspace.mcp, 'mcpServers', 'Devin workspace .devin/mcp_config.json');
  },

  /** Returns Devin's global `AGENTS.md` for `init --import`; in a repo `AGENTS.md` is already the shared source. */
  rulesFiles(paths, scope) {
    return scope === 'global' ? [paths.devin.global.rules] : [];
  },

  /** Imports global `mcpServers` from Devin's `mcp_config.json` (global skills already live in `~/.agents/skills`). */
  importExisting({ paths }) {
    return { skills: [], mcpServers: importMcpJson('devin', paths.devin.global.mcp, 'mcpServers') };
  },

  /** Returns workspace `.devin/mcp_config.json` and a lazy `mcpServers` importer for `onesetup init --import`. */
  importWorkspaceMcp(paths) {
    const { mcp } = paths.devin.workspace;
    return { filePath: mcp, servers: () => importMcpJson('devin', mcp, 'mcpServers') };
  },
};
