import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe, syncSkillsDirectory } from '../core/fs-utils.js';
import type { ClientAdapter, McpServerDef, SyncContext } from '../types.js';
import { buildStandardMcpMap, mergeManagedMap, writeMergedJsonSection } from './_helpers.js';

export const cursorAdapter: ClientAdapter = {
  id: 'cursor',
  label: 'Cursor',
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
    const p = ctx.paths.cursor.global;
    const { canonical, io, allManagedMcp } = ctx;

    syncSkillsDirectory({
      ctx,
      clientName: 'cursor',
      canonicalSkillsDir: canonical.skillsDir,
      canonicalSkills: canonical.skills,
      targetDir: p.skills,
      ignoredDirs: canonical.ignoredDirs,
    });

    const existingMcp = readJsonSafe<{ mcpServers?: Record<string, unknown> }>(p.mcp, { mcpServers: {} }) || { mcpServers: {} };
    const nextServers = mergeManagedMap(
      existingMcp.mcpServers,
      allManagedMcp,
      buildStandardMcpMap(canonical.mcpRegistry, 'cursor', { warnings: ctx.warnings })
    );
    writeMergedJsonSection({
      io,
      targetPath: p.mcp,
      existingObj: existingMcp,
      sectionKey: 'mcpServers',
      nextSection: nextServers,
      label: 'Cursor global mcp.json',
    });
  },

  syncWorkspace(ctx: SyncContext): void {
    const p = ctx.paths.cursor.workspace;
    const { canonical, io, prevState, allManagedMcp } = ctx;

    if (canonical.rulesContent) {
      const mdc = [
        '---',
        'description: Workspace instructions synced by braid from AGENTS.md',
        'alwaysApply: true',
        '---',
        '',
        canonical.rulesContent,
        '',
      ].join('\n');
      io.writeText(p.rules, mdc, 'Cursor .cursor/rules/agents.mdc');
    }

    syncSkillsDirectory({
      ctx,
      clientName: 'cursor-ws',
      canonicalSkillsDir: canonical.skillsDir,
      canonicalSkills: canonical.skills,
      targetDir: p.skills,
      ignoredDirs: canonical.ignoredDirs,
    });

    const activeMcp = buildStandardMcpMap(canonical.mcpRegistry, 'cursor', { warnings: ctx.warnings });
    if (Object.keys(activeMcp).length > 0 || prevState.mcp.length > 0 || fs.existsSync(p.mcp)) {
      const existingMcp = readJsonSafe<{ mcpServers?: Record<string, unknown> }>(p.mcp, { mcpServers: {} }) || { mcpServers: {} };
      const nextServers = mergeManagedMap(existingMcp.mcpServers, allManagedMcp, activeMcp);
      if (Object.keys(nextServers).length > 0 || fs.existsSync(p.mcp)) {
        writeMergedJsonSection({
          io,
          targetPath: p.mcp,
          existingObj: existingMcp,
          sectionKey: 'mcpServers',
          nextSection: nextServers,
          label: 'Cursor workspace .cursor/mcp.json',
        });
      }
    }
  },

  importExisting({ paths, ignoredDirs }) {
    const p = paths.cursor.global;
    const skills: Array<{ name: string; sourceDir: string }> = [];
    if (fs.existsSync(p.skills)) {
      for (const entry of fs.readdirSync(p.skills, { withFileTypes: true })) {
        if (ignoredDirs.has(entry.name)) continue;
        const dir = path.join(p.skills, entry.name);
        if (fs.existsSync(path.join(dir, 'SKILL.md'))) skills.push({ name: entry.name, sourceDir: dir });
      }
    }
    const mcpJson = readJsonSafe<{
      mcpServers?: Record<string, { url?: string; command?: string; args?: string[]; env?: Record<string, string> }>;
    }>(p.mcp, {});
    const mcpServers: Record<string, McpServerDef> = {};
    for (const [id, def] of Object.entries(mcpJson?.mcpServers || {})) {
      if (def.url) mcpServers[id] = { enabled: true, transport: 'http', url: def.url };
      else if (def.command) mcpServers[id] = { enabled: true, transport: 'stdio', command: def.command, args: def.args || [], ...(def.env ? { env: def.env } : {}) };
    }
    return { skills, mcpServers };
  },
};
