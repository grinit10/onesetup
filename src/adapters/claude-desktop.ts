import { readJsonSafe } from '../core/fs-utils.js';
import type { ClientAdapter, McpServerDef, SyncContext } from '../types.js';
import { buildStandardMcpMap, mergeManagedMap, writeMergedJsonSection } from './_helpers.js';

export const claudeDesktopAdapter: ClientAdapter = {
  id: 'claude-desktop',
  label: 'Claude Desktop',
  capabilities: {
    rules: false,
    skills: false,
    mcp: true,
    hooks: false,
    subagents: false,
    global: true,
    workspace: false,
  },

  syncGlobal(ctx: SyncContext): void {
    const p = ctx.paths['claude-desktop'].global;
    const { canonical, io, allManagedMcp } = ctx;
    const existing = readJsonSafe<{ mcpServers?: Record<string, unknown> }>(p.mcp, {}) || {};
    const nextServers = mergeManagedMap(
      existing.mcpServers,
      allManagedMcp,
      buildStandardMcpMap(canonical.mcpRegistry, 'claude-desktop', { stdioOnly: true, warnings: ctx.warnings })
    );
    writeMergedJsonSection({
      io,
      targetPath: p.mcp,
      existingObj: existing,
      sectionKey: 'mcpServers',
      nextSection: nextServers,
      label: 'Claude Desktop claude_desktop_config.json',
    });
  },

  syncWorkspace(): void {
    // Global-only client
  },

  importExisting({ paths }) {
    const p = paths['claude-desktop'].global;
    const cfg = readJsonSafe<{
      mcpServers?: Record<string, { command?: string; args?: string[]; env?: Record<string, string> }>;
    }>(p.mcp, {});
    const mcpServers: Record<string, McpServerDef> = {};
    for (const [id, def] of Object.entries(cfg?.mcpServers || {})) {
      if (def.command) {
        mcpServers[id] = {
          enabled: true,
          transport: 'stdio',
          command: def.command,
          args: def.args || [],
          ...(def.env && Object.keys(def.env).length ? { env: def.env } : {}),
        };
      }
    }
    return { skills: [], mcpServers };
  },
};
