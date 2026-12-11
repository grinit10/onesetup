import type { ClientAdapter, SyncContext } from '../types.js';
import {
  GLOBAL_RULES_HEADER,
  importMcpJson,
  renderRules,
  syncMcpJson,
  syncRules,
  WORKSPACE_RULES_HEADER,
} from './_helpers.js';

export const geminiCliAdapter: ClientAdapter = {
  id: 'gemini-cli',
  label: 'Gemini CLI',
  capabilities: { rules: true, skills: false, mcp: true, hooks: false, subagents: false, global: true, workspace: true },

  syncGlobal(ctx: SyncContext): void {
    const p = ctx.paths['gemini-cli'].global;
    syncRules(ctx, p.rules, renderRules(GLOBAL_RULES_HEADER, ctx.canonical.rulesContent), 'Gemini CLI global GEMINI.md');
    syncMcpJson(ctx, 'gemini-cli', p.settings, 'mcpServers', 'Gemini CLI ~/.gemini/settings.json mcpServers');
  },

  syncWorkspace(ctx: SyncContext): void {
    syncRules(
      ctx,
      ctx.paths['gemini-cli'].workspace.rules,
      renderRules(WORKSPACE_RULES_HEADER, ctx.canonical.rulesContent),
      'Gemini CLI workspace GEMINI.md'
    );
  },

  rulesFiles(paths, scope) {
    return [paths['gemini-cli'][scope].rules];
  },

  importExisting({ paths }) {
    return { skills: [], mcpServers: importMcpJson('gemini-cli', paths['gemini-cli'].global.settings, 'mcpServers') };
  },
};
