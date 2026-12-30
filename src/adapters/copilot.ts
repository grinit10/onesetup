/**
 * @module adapters/copilot
 * Client adapter for GitHub Copilot and VS Code Copilot MCP config.
 *
 * What this adapter writes and reads:
 * - Global scope: Syncs `~/.copilot/skills`. Copilot has no global rules or global MCP file managed here.
 * - Workspace scope: Syncs `.github/copilot-instructions.md` (rules), `.github/skills` (skills),
 *   and `.vscode/mcp.json` (MCP servers, stored under `'servers'` rather than `'mcpServers'`).
 */
import { findImportableSkills, syncSkillsDirectory } from '../core/skills.js';
import type { ClientAdapter, SyncContext } from '../types.js';
import {
  importMcpJson,
  instructionsForClient,
  renderCopilotScopedRule,
  renderMarkdownCommand,
  renderRules,
  syncCommands,
  syncMcpJson,
  syncRules,
  syncScopedRules,
  WORKSPACE_RULES_HEADER,
} from './_helpers.js';

/**
 * Formats repository rules for GitHub Copilot's `.github/copilot-instructions.md`.
 *
 * @param rules - Markdown instructions read from the repo's `AGENTS.md`.
 * @returns Rules text prefixed with `WORKSPACE_RULES_HEADER`.
 */
export function renderCopilotRules(rules: string): string {
  return renderRules(WORKSPACE_RULES_HEADER, rules);
}

/**
 * GitHub Copilot client adapter for Onesetup.
 * Syncs global skills and workspace `.github/copilot-instructions.md`, `.github/skills`, and `.vscode/mcp.json`.
 */
export const copilotAdapter: ClientAdapter = {
  id: 'copilot',
  label: 'GitHub Copilot',
  capabilities: { rules: true, skills: true, mcp: true, hooks: false, subagents: false, commands: true, global: true, workspace: true },

  /** Syncs global `~/.copilot/skills`. */
  syncGlobal(ctx: SyncContext): void {
    syncSkillsDirectory(ctx, 'copilot', ctx.paths.copilot.global.skills);
  },

  /** Syncs `.github/copilot-instructions.md`, `.github/skills`, and `.vscode/mcp.json` (`servers`). */
  syncWorkspace(ctx: SyncContext): void {
    const p = ctx.paths.copilot.workspace;
    const rules = instructionsForClient(ctx, 'copilot');
    syncRules(
      ctx,
      p.rules,
      renderCopilotRules(rules),
      'GitHub Copilot .github/copilot-instructions.md',
      { client: 'copilot', sourceText: rules }
    );
    syncScopedRules(ctx, 'copilot', '.instructions.md', renderCopilotScopedRule);
    syncSkillsDirectory(ctx, 'copilot-ws', p.skills);
    syncMcpJson(ctx, 'copilot', p.mcp, 'servers', 'GitHub Copilot / VS Code .vscode/mcp.json');
    syncCommands(ctx, 'copilot', '.prompt.md', (c) => renderMarkdownCommand(c, { hint: false }));
  },

  /** Returns `.github/copilot-instructions.md` in a workspace (Copilot has no global rules file). */
  rulesFiles(paths, scope) {
    return scope === 'workspace' ? [paths.copilot.workspace.rules] : [];
  },

  /** Collects existing global Copilot skills for `onesetup init --import` (no global MCP file). */
  importExisting({ paths, ignoredDirs }) {
    return {
      skills: findImportableSkills(paths.copilot.global.skills, paths.canonical.globalSkills, ignoredDirs),
      mcpServers: {},
    };
  },

  /** Returns `.vscode/mcp.json` and a lazy importer reading its `'servers'` map for `onesetup init --import`. */
  importWorkspaceMcp(paths) {
    const filePath = paths.copilot.workspace.mcp;
    return { filePath, servers: () => importMcpJson('copilot', filePath, 'servers') };
  },
};
