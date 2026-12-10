import fs from 'node:fs';
import { readJsonSafe } from '../core/fs-utils.mjs';
import { buildStandardMcpMap, mergeManagedMap, writeMergedJsonSection } from './_helpers.mjs';

export const claudeDesktopAdapter = {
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

  syncGlobal(ctx) {
    const p = ctx.paths['claude-desktop'].global;
    const { canonical, io, allManagedMcp } = ctx;
    if (!fs.existsSync(p.mcp) && !fs.existsSync(p.mcp.replace(/claude_desktop_config\.json$/, ''))) {
      // Create if directory exists or user explicitly targeted claude-desktop
    }
    const existing = readJsonSafe(p.mcp, {}) || {};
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

  syncWorkspace() {
    // Global-only client
  },

  importExisting({ paths }) {
    const p = paths['claude-desktop'].global;
    const cfg = readJsonSafe(p.mcp, {});
    const mcpServers = {};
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
