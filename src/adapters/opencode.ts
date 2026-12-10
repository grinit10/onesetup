import fs from 'node:fs';
import path from 'node:path';
import { filterMcpServers } from '../core/canonical.js';
import { readJsonSafe, syncSkillsDirectory } from '../core/fs-utils.js';
import type { ClientAdapter, McpRegistry, McpServerDef, SyncContext } from '../types.js';
import { mergeManagedMap, writeMergedJsonSection } from './_helpers.js';

function buildOpenCodeMcpMap(mcpRegistry: McpRegistry): Record<string, Record<string, unknown>> {
  const active = filterMcpServers(mcpRegistry, 'opencode');
  const out: Record<string, Record<string, unknown>> = {};
  for (const [id, def] of Object.entries(active)) {
    if (def.transport === 'http') {
      out[id] = {
        type: 'remote',
        url: def.url,
        ...(def.headers ? { headers: def.headers } : {}),
        enabled: true,
      };
    } else {
      out[id] = {
        type: 'local',
        command: [def.command, ...(def.args || [])],
        ...(def.env ? { environment: def.env } : {}),
        enabled: true,
      };
    }
  }
  return out;
}

export const opencodeAdapter: ClientAdapter = {
  id: 'opencode',
  label: 'OpenCode',
  capabilities: {
    rules: true,
    skills: true,
    mcp: true,
    hooks: false,
    subagents: false,
    global: true,
    workspace: true,
  },

  syncGlobal(ctx: SyncContext): void {
    const p = ctx.paths.opencode.global;
    const { canonical, io, allManagedMcp } = ctx;

    syncSkillsDirectory({
      ctx,
      clientName: 'opencode',
      canonicalSkillsDir: canonical.skillsDir,
      canonicalSkills: canonical.skills,
      targetDir: p.skills,
      ignoredDirs: canonical.ignoredDirs,
    });

    const existing = readJsonSafe<{ mcp?: Record<string, unknown> }>(p.config, {}) || {};
    const nextMcp = mergeManagedMap(existing.mcp, allManagedMcp, buildOpenCodeMcpMap(canonical.mcpRegistry));
    writeMergedJsonSection({
      io,
      targetPath: p.config,
      existingObj: existing,
      sectionKey: 'mcp',
      nextSection: nextMcp,
      label: 'OpenCode global opencode.json',
    });
  },

  syncWorkspace(ctx: SyncContext): void {
    const p = ctx.paths.opencode.workspace;
    const { canonical, io, prevState, allManagedMcp } = ctx;
    const activeMcp = buildOpenCodeMcpMap(canonical.mcpRegistry);
    if (Object.keys(activeMcp).length > 0 || prevState.mcp.length > 0 || fs.existsSync(p.config)) {
      const existing = readJsonSafe<{ mcp?: Record<string, unknown> }>(p.config, {}) || {};
      const nextMcp = mergeManagedMap(existing.mcp, allManagedMcp, activeMcp);
      if (Object.keys(nextMcp).length > 0 || fs.existsSync(p.config)) {
        writeMergedJsonSection({
          io,
          targetPath: p.config,
          existingObj: existing,
          sectionKey: 'mcp',
          nextSection: nextMcp,
          label: 'OpenCode workspace opencode.json',
        });
      }
    }
  },

  importExisting({ paths, ignoredDirs }) {
    const p = paths.opencode.global;
    const skills: Array<{ name: string; sourceDir: string }> = [];
    if (fs.existsSync(p.skills)) {
      for (const entry of fs.readdirSync(p.skills, { withFileTypes: true })) {
        if (ignoredDirs.has(entry.name)) continue;
        const dir = path.join(p.skills, entry.name);
        if (fs.existsSync(path.join(dir, 'SKILL.md'))) skills.push({ name: entry.name, sourceDir: dir });
      }
    }
    const cfg = readJsonSafe<{
      mcp?: Record<string, { type?: string; url?: string; headers?: Record<string, string>; command?: string[]; environment?: Record<string, string>; enabled?: boolean }>;
    }>(p.config, {});
    const mcpServers: Record<string, McpServerDef> = {};
    for (const [id, def] of Object.entries(cfg?.mcp || {})) {
      if (def.type === 'remote' && def.url) {
        mcpServers[id] = { enabled: def.enabled !== false, transport: 'http', url: def.url, ...(def.headers ? { headers: def.headers } : {}) };
      } else if (def.type === 'local' && Array.isArray(def.command) && def.command.length > 0) {
        const [cmd, ...rest] = def.command;
        if (cmd) {
          mcpServers[id] = {
            enabled: def.enabled !== false,
            transport: 'stdio',
            command: cmd,
            args: rest,
            ...(def.environment ? { env: def.environment } : {}),
          };
        }
      }
    }
    return { skills, mcpServers };
  },
};
