import { findImportableSkills, syncSkillsDirectory } from '../core/skills.js';
import type { ClientAdapter, SyncContext } from '../types.js';
import { importMcpJson, syncMcpJson } from './_helpers.js';

export const opencodeAdapter: ClientAdapter = {
  id: 'opencode',
  label: 'OpenCode',
  capabilities: { rules: true, skills: true, mcp: true, hooks: false, subagents: false, global: true, workspace: true },

  syncGlobal(ctx: SyncContext): void {
    const p = ctx.paths.opencode.global;
    syncSkillsDirectory(ctx, 'opencode', p.skills);
    syncMcpJson(ctx, 'opencode', p.config, 'mcp', 'OpenCode global config');
  },

  syncWorkspace(ctx: SyncContext): void {
    syncMcpJson(ctx, 'opencode', ctx.paths.opencode.workspace.config, 'mcp', 'OpenCode workspace config');
  },

  importExisting({ paths, ignoredDirs }) {
    const p = paths.opencode.global;
    return {
      skills: findImportableSkills(p.skills, paths.canonical.globalSkills, ignoredDirs),
      mcpServers: importMcpJson('opencode', p.config, 'mcp'),
    };
  },

  importWorkspaceMcp(paths) {
    const filePath = paths.opencode.workspace.config;
    return { filePath, servers: () => importMcpJson('opencode', filePath, 'mcp') };
  },
};
