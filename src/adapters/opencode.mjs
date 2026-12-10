import fs from 'node:fs';
import path from 'node:path';
import { filterMcpServers } from '../core/canonical.mjs';
import { readJsonSafe, syncSkillsDirectory } from '../core/fs-utils.mjs';
import { mergeManagedMap, writeMergedJsonSection } from './_helpers.mjs';

function buildOpenCodeMcpMap(mcpRegistry) {
  const active = filterMcpServers(mcpRegistry, 'opencode');
  const out = {};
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

export const opencodeAdapter = {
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

  syncGlobal(ctx) {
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

    const existing = readJsonSafe(p.config, {}) || {};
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

  syncWorkspace(ctx) {
    const p = ctx.paths.opencode.workspace;
    const { canonical, io, prevState, allManagedMcp } = ctx;
    const activeMcp = buildOpenCodeMcpMap(canonical.mcpRegistry);
    if (Object.keys(activeMcp).length > 0 || prevState.mcp.length > 0 || fs.existsSync(p.config)) {
      const existing = readJsonSafe(p.config, {}) || {};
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
    const skills = [];
    if (fs.existsSync(p.skills)) {
      for (const entry of fs.readdirSync(p.skills, { withFileTypes: true })) {
        if (ignoredDirs.has(entry.name)) continue;
        const dir = path.join(p.skills, entry.name);
        if (fs.existsSync(path.join(dir, 'SKILL.md'))) skills.push({ name: entry.name, sourceDir: dir });
      }
    }
    const cfg = readJsonSafe(p.config, {});
    const mcpServers = {};
    for (const [id, def] of Object.entries(cfg?.mcp || {})) {
      if (def.type === 'remote' && def.url) {
        mcpServers[id] = { enabled: def.enabled !== false, transport: 'http', url: def.url, ...(def.headers ? { headers: def.headers } : {}) };
      } else if (def.type === 'local' && Array.isArray(def.command) && def.command.length > 0) {
        mcpServers[id] = {
          enabled: def.enabled !== false,
          transport: 'stdio',
          command: def.command[0],
          args: def.command.slice(1),
          ...(def.environment ? { env: def.environment } : {}),
        };
      }
    }
    return { skills, mcpServers };
  },
};
