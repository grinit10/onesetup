/**
 * @module adapters/gemini-cli
 * Client adapter for Google's Gemini CLI across global (`~/.gemini/`) and workspace scopes.
 *
 * What this adapter writes and reads:
 * - Rules: Global `~/.gemini/GEMINI.md` (using `renderGeminiRules` so Gemini's `## Gemini Added Memories`
 *   section from `save_memory` isn't wiped out) and workspace `GEMINI.md`.
 * - MCP servers: Global `~/.gemini/settings.json` under `mcpServers`.
 * - Skills, hooks, and subagents are not managed by this adapter (`capabilities` sets them to `false`).
 */
import type { ClientAdapter, SyncContext } from '../types.js';
import {
  renderTomlCommand,
  syncCommands,
  importMcpJson,
  instructionsForClient,
  renderGeminiRules,
  renderRules,
  syncMcpJson,
  syncRules,
  WORKSPACE_RULES_HEADER,
} from './_helpers.js';

/**
 * Gemini CLI client adapter for Onesetup.
 * Manages global/workspace `GEMINI.md` rules and global `~/.gemini/settings.json` `mcpServers`.
 */
export const geminiCliAdapter: ClientAdapter = {
  id: 'gemini-cli',
  label: 'Gemini CLI',
  capabilities: { rules: true, skills: false, mcp: true, hooks: false, subagents: false, commands: true, global: true, workspace: true },

  /** Syncs global `~/.gemini/GEMINI.md` (keeping memories intact) and `~/.gemini/settings.json` `mcpServers`. */
  syncGlobal(ctx: SyncContext): void {
    const p = ctx.paths['gemini-cli'].global;
    const rules = instructionsForClient(ctx, 'gemini-cli');
    syncRules(ctx, p.rules, renderGeminiRules(ctx, p.rules, 'gemini-cli'), 'Gemini CLI global GEMINI.md', {
      client: 'gemini-cli',
      sourceText: rules,
    });
    syncMcpJson(ctx, 'gemini-cli', p.settings, 'mcpServers', 'Gemini CLI ~/.gemini/settings.json mcpServers');
    syncCommands(ctx, 'gemini-cli', '.toml', renderTomlCommand);
  },

  /** Syncs workspace `GEMINI.md`. */
  syncWorkspace(ctx: SyncContext): void {
    const rules = instructionsForClient(ctx, 'gemini-cli');
    syncRules(
      ctx,
      ctx.paths['gemini-cli'].workspace.rules,
      renderRules(WORKSPACE_RULES_HEADER, rules),
      'Gemini CLI workspace GEMINI.md',
      { client: 'gemini-cli', sourceText: rules }
    );
    syncCommands(ctx, 'gemini-cli', '.toml', renderTomlCommand);
  },

  /** Returns `GEMINI.md` for the requested scope so `onesetup init --import` can read existing rules. */
  rulesFiles(paths, scope) {
    return [paths['gemini-cli'][scope].rules];
  },

  /** Imports existing `mcpServers` from `~/.gemini/settings.json` (no skills folder is managed). */
  importExisting({ paths }) {
    return { skills: [], mcpServers: importMcpJson('gemini-cli', paths['gemini-cli'].global.settings, 'mcpServers') };
  },
};
