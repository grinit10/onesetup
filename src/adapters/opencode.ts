/**
 * @module adapters/opencode
 * Client adapter for OpenCode across global and workspace scopes.
 *
 * What this adapter writes and reads:
 * - Rules: `capabilities.rules` is `true` because OpenCode reads `AGENTS.md` natively, so no extra
 *   rules file needs to be generated.
 * - Skills: Global skills synced to OpenCode's global `skills` folder.
 * - MCP servers: Global and workspace OpenCode JSON configs stored under the `'mcp'` top-level key
 *   (instead of `'mcpServers'`).
 */
import { findImportableSkills, syncSkillsDirectory } from '../core/skills.js';
import type { ClientAdapter, SyncContext } from '../types.js';
import { importMcpJson, renderMarkdownCommand, syncCommands, syncMcpJson } from './_helpers.js';

/**
 * OpenCode client adapter for Onesetup.
 * Syncs global skills and global/workspace MCP server configs under the `'mcp'` key.
 */
export const opencodeAdapter: ClientAdapter = {
  id: 'opencode',
  label: 'OpenCode',
  capabilities: { rules: true, skills: true, mcp: true, hooks: false, subagents: false, commands: true, global: true, workspace: true },

  /** Syncs OpenCode's global `skills` folder and global config `'mcp'` section. */
  syncGlobal(ctx: SyncContext): void {
    const p = ctx.paths.opencode.global;
    syncSkillsDirectory(ctx, 'opencode', p.skills);
    syncMcpJson(ctx, 'opencode', p.config, 'mcp', 'OpenCode global config');
    syncCommands(ctx, 'opencode', '.md', (c) => renderMarkdownCommand(c, { hint: false }));
  },

  /** Syncs OpenCode's workspace config `'mcp'` section. */
  syncWorkspace(ctx: SyncContext): void {
    syncMcpJson(ctx, 'opencode', ctx.paths.opencode.workspace.config, 'mcp', 'OpenCode workspace config');
    syncCommands(ctx, 'opencode', '.md', (c) => renderMarkdownCommand(c, { hint: false }));
  },

  /** Collects existing OpenCode global skills and `'mcp'` servers for `onesetup init --import`. */
  importExisting({ paths, ignoredDirs }) {
    const p = paths.opencode.global;
    return {
      skills: findImportableSkills(p.skills, paths.canonical.globalSkills, ignoredDirs),
      mcpServers: importMcpJson('opencode', p.config, 'mcp'),
    };
  },

  /** Returns OpenCode's workspace config file path and a lazy `'mcp'` importer for `onesetup init --import`. */
  importWorkspaceMcp(paths) {
    const filePath = paths.opencode.workspace.config;
    return { filePath, servers: () => importMcpJson('opencode', filePath, 'mcp') };
  },
};
