import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe, syncSkillsDirectory } from '../core/fs-utils.mjs';
import { buildStandardMcpMap, mergeManagedMap, writeMergedJsonSection } from './_helpers.mjs';

export const cursorAdapter = {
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

  syncGlobal(ctx) {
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

    const existingMcp = readJsonSafe(p.mcp, { mcpServers: {} }) || { mcpServers: {} };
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

  syncWorkspace(ctx) {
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
      const existingMcp = readJsonSafe(p.mcp, { mcpServers: {} }) || { mcpServers: {} };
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
    const skills = [];
    if (fs.existsSync(p.skills)) {
      for (const entry of fs.readdirSync(p.skills, { withFileTypes: true })) {
        if (ignoredDirs.has(entry.name)) continue;
        const dir = path.join(p.skills, entry.name);
        if (fs.existsSync(path.join(dir, 'SKILL.md'))) skills.push({ name: entry.name, sourceDir: dir });
      }
    }
    const mcpJson = readJsonSafe(p.mcp, {});
    const mcpServers = {};
    for (const [id, def] of Object.entries(mcpJson?.mcpServers || {})) {
      if (def.url) mcpServers[id] = { enabled: true, transport: 'http', url: def.url };
      else if (def.command) mcpServers[id] = { enabled: true, transport: 'stdio', command: def.command, args: def.args || [], ...(def.env ? { env: def.env } : {}) };
    }
    return { skills, mcpServers };
  },
};
