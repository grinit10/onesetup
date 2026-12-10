import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALL_ADAPTERS, DEFAULT_WORKSPACE_CLIENTS, resolveSelectedAdapters } from '../adapters/index.js';
import { DEFAULT_IGNORED_SKILL_DIRS } from '../core/canonical.js';
import { detectInstalledClients } from '../core/detect.js';
import { ensureDir, readJsonSafe } from '../core/fs-utils.js';
import { getClientPaths } from '../core/paths.js';
import { readTemplate } from '../templates/index.js';
import type { InitOptions, InitResult, McpRegistry } from '../types.js';

function writeIfAbsent(filePath: string, content: string, force: boolean, created: string[]): boolean {
  if (!force && fs.existsSync(filePath)) return false;
  ensureDir(path.dirname(filePath), false);
  fs.writeFileSync(filePath, content, 'utf8');
  created.push(filePath);
  return true;
}

export function runInit({
  scope = 'global',
  clientsArg = '',
  importExisting = false,
  force = false,
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
  quiet = false,
}: InitOptions = {}): InitResult {
  const paths = getClientPaths({ home, platform, env, workspace });
  const detected = detectInstalledClients({ home, platform, env, workspace });
  const created: string[] = [];
  const importedSkills: string[] = [];
  const importedMcps: string[] = [];

  if (scope === 'global' || scope === 'all') {
    const gRoot = paths.canonical.globalRoot;
    const selected = resolveSelectedAdapters({
      clientsArg: clientsArg || 'auto',
      configClients: null,
      detectedClients: detected,
      scope: 'global',
    });

    writeIfAbsent(path.join(gRoot, 'AGENTS.md'), readTemplate('global-agents.md'), force, created);
    writeIfAbsent(
      path.join(gRoot, 'braid.config.json'),
      JSON.stringify({ version: 1, clients: selected.map((a) => a.id), ignoreSkillDirs: [] }, null, 2) + '\n',
      force,
      created
    );
    writeIfAbsent(path.join(gRoot, 'mcp.json'), JSON.stringify({ version: 1, servers: {} }, null, 2) + '\n', force, created);
    writeIfAbsent(
      path.join(gRoot, 'hooks.manifest.json'),
      JSON.stringify(
        {
          version: 1,
          hooks: [
            { id: 'braid-git-guardrails', enabled: true, event: 'PreToolUse', toolCategory: 'shell', script: 'hooks/guard-dangerous-git.mjs', timeout: 10 },
            { id: 'braid-session-memory', enabled: true, event: 'SessionStart', script: 'hooks/session-memory-inject.mjs', timeout: 10 },
          ],
        },
        null,
        2
      ) + '\n',
      force,
      created
    );
    writeIfAbsent(path.join(gRoot, 'hooks', 'guard-dangerous-git.mjs'), readTemplate('guard-dangerous-git.mjs'), force, created);
    writeIfAbsent(path.join(gRoot, 'hooks', 'session-memory-inject.mjs'), readTemplate('session-memory-inject.mjs'), force, created);
    writeIfAbsent(path.join(gRoot, 'subagents', 'code-reviewer.md'), readTemplate('subagent-reviewer.md'), force, created);
    writeIfAbsent(path.join(gRoot, 'subagents', 'architecture-auditor.md'), readTemplate('subagent-architect.md'), force, created);
    writeIfAbsent(path.join(gRoot, 'skills', 'agent-handoff', 'SKILL.md'), readTemplate('agent-handoff-skill.md'), force, created);
    writeIfAbsent(path.join(gRoot, 'memory', 'MEMORY.md'), '# Global Agent Memory\n\nDurable machine-wide preferences and context.\n', force, created);
    writeIfAbsent(path.join(gRoot, 'memory', 'active-context.md'), '# Active Cross-Project Context\n\n<!-- Populate when working across repos. Clear when finished. -->\n', force, created);
    writeIfAbsent(path.join(gRoot, 'memory', 'handoffs', '.gitkeep'), '', force, created);

    if (importExisting) {
      const ignoredDirs = new Set(DEFAULT_IGNORED_SKILL_DIRS);
      const mcpPath = path.join(gRoot, 'mcp.json');
      const mcpReg = readJsonSafe<McpRegistry>(mcpPath, { version: 1, servers: {} }) || { version: 1, servers: {} };
      let mcpChanged = false;

      for (const adapter of ALL_ADAPTERS) {
        if (typeof adapter.importExisting !== 'function') continue;
        const found = adapter.importExisting({ paths, ignoredDirs });

        for (const s of found.skills || []) {
          const dest = path.join(gRoot, 'skills', s.name);
          if (force || !fs.existsSync(dest)) {
            if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
            ensureDir(path.dirname(dest), false);
            fs.cpSync(s.sourceDir, dest, { recursive: true, force: true, dereference: true });
            importedSkills.push(`${adapter.id}:${s.name}`);
          }
        }

        for (const [id, def] of Object.entries(found.mcpServers || {})) {
          if (force || !mcpReg.servers[id]) {
            mcpReg.servers[id] = def;
            importedMcps.push(`${adapter.id}:${id}`);
            mcpChanged = true;
          }
        }
      }

      if (mcpChanged) {
        fs.writeFileSync(mcpPath, JSON.stringify(mcpReg, null, 2) + '\n', 'utf8');
      }
    }
  }

  if (scope === 'workspace' || scope === 'all') {
    const wsRoot = paths.canonical.workspaceRoot;
    const selected = resolveSelectedAdapters({
      clientsArg: clientsArg || '',
      configClients: [...DEFAULT_WORKSPACE_CLIENTS],
      detectedClients: detected,
      scope: 'workspace',
    });

    writeIfAbsent(paths.canonical.workspaceAgentsMd, readTemplate('workspace-agents.md'), force, created);
    writeIfAbsent(
      path.join(wsRoot, 'braid.config.json'),
      JSON.stringify({ version: 1, clients: selected.map((a) => a.id), ignoreSkillDirs: [] }, null, 2) + '\n',
      force,
      created
    );
    writeIfAbsent(path.join(wsRoot, 'mcp.json'), JSON.stringify({ version: 1, servers: {} }, null, 2) + '\n', force, created);
    writeIfAbsent(
      path.join(wsRoot, 'hooks.manifest.json'),
      JSON.stringify(
        {
          version: 1,
          hooks: [
            { id: 'workspace-git-guardrails', enabled: true, event: 'PreToolUse', toolCategory: 'shell', script: 'hooks/guard-dangerous-git.mjs', timeout: 10 },
            { id: 'workspace-session-memory', enabled: true, event: 'SessionStart', script: 'hooks/session-memory-inject.mjs', timeout: 10 },
          ],
        },
        null,
        2
      ) + '\n',
      force,
      created
    );
    writeIfAbsent(path.join(wsRoot, 'hooks', 'guard-dangerous-git.mjs'), readTemplate('guard-dangerous-git.mjs'), force, created);
    writeIfAbsent(path.join(wsRoot, 'hooks', 'session-memory-inject.mjs'), readTemplate('session-memory-inject.mjs'), force, created);
    writeIfAbsent(path.join(wsRoot, 'subagents', 'code-reviewer.md'), readTemplate('subagent-reviewer.md'), force, created);
    writeIfAbsent(path.join(wsRoot, 'skills', 'agent-handoff', 'SKILL.md'), readTemplate('agent-handoff-skill.md'), force, created);
    writeIfAbsent(path.join(wsRoot, 'memory', 'DECISIONS.md'), '# Architectural & Agentic Decisions\n\nRecord durable project decisions here.\n', force, created);
    writeIfAbsent(path.join(wsRoot, 'memory', 'local', 'HANDOFF.md'), '# Active Cross-Agent Handoff\n\n<!-- Populate when handing off in-progress work between agents. Leave template-only when idle. -->\n', force, created);
    writeIfAbsent(path.join(wsRoot, 'memory', 'local', 'SESSION_LOG.md'), '# Session Log\n\n', force, created);

    const gitignorePath = path.join(path.resolve(workspace), '.gitignore');
    if (fs.existsSync(gitignorePath)) {
      const existingGi = fs.readFileSync(gitignorePath, 'utf8');
      const needed = ['.agents/memory/local/', '.agents/.state/', '.claude/skills/', '.claude/settings.local.json'];
      const missing = needed.filter((line) => !existingGi.includes(line));
      if (missing.length > 0) {
        const suffix = (existingGi.endsWith('\n') ? '' : '\n') + '\n# braid unified agent layer (local/generated state)\n' + missing.join('\n') + '\n';
        fs.writeFileSync(gitignorePath, existingGi + suffix, 'utf8');
        created.push(`${gitignorePath} (updated)`);
      }
    }
  }

  if (!quiet) {
    console.log(`Initialized braid (${scope}): ${created.length} file(s) created.`);
    if (importedSkills.length > 0) console.log(`Imported skills (${importedSkills.length}): ${importedSkills.join(', ')}`);
    if (importedMcps.length > 0) console.log(`Imported MCP servers (${importedMcps.length}): ${importedMcps.join(', ')}`);
  }

  return { created, importedSkills, importedMcps };
}
