import fs from 'node:fs';
import path from 'node:path';
import { parseFrontmatter } from './frontmatter.mjs';
import { readJsonSafe } from './fs-utils.mjs';

export const DEFAULT_IGNORED_SKILL_DIRS = ['.system', 'hatch-pet', '.trash', 'synced', '.DS_Store'];

export function loadCanonicalRoot(canonicalRoot, { defaultClients = [] } = {}) {
  const config = readJsonSafe(path.join(canonicalRoot, 'braid.config.json'), {}) || {};
  const ignoredDirs = new Set([...DEFAULT_IGNORED_SKILL_DIRS, ...(config.ignoreSkillDirs || [])]);

  const agentsMdPath = path.join(canonicalRoot, '..', 'AGENTS.md');
  const globalAgentsMdPath = path.join(canonicalRoot, 'AGENTS.md');
  const rulesPath = fs.existsSync(globalAgentsMdPath) ? globalAgentsMdPath : agentsMdPath;
  const rulesContent = fs.existsSync(rulesPath)
    ? fs.readFileSync(rulesPath, 'utf8').replace(/\r\n/g, '\n').trim()
    : '';

  // Skills
  const skillsDir = path.join(canonicalRoot, 'skills');
  const skills = new Map();
  if (fs.existsSync(skillsDir)) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (ignoredDirs.has(entry.name)) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const dir = path.join(skillsDir, entry.name);
      if (!fs.existsSync(path.join(dir, 'SKILL.md'))) continue;
      skills.set(entry.name, dir);
    }
  }

  // MCP
  const mcpRegistry = readJsonSafe(path.join(canonicalRoot, 'mcp.json'), { version: 1, servers: {} }) || { version: 1, servers: {} };

  // Hooks
  const hooksManifest = readJsonSafe(path.join(canonicalRoot, 'hooks.manifest.json'), { version: 1, hooks: [] }) || { version: 1, hooks: [] };

  // Subagents
  const subagentsDir = path.join(canonicalRoot, 'subagents');
  const subagents = [];
  if (fs.existsSync(subagentsDir)) {
    for (const f of fs.readdirSync(subagentsDir)) {
      if (!f.endsWith('.md')) continue;
      const parsed = parseFrontmatter(fs.readFileSync(path.join(subagentsDir, f), 'utf8'));
      const name = String(parsed.meta.name || f.replace(/\.md$/, ''));
      subagents.push({
        name,
        description: String(parsed.meta.description || `${name} subagent`),
        readonly: parsed.meta.readonly !== false,
        body: parsed.body,
      });
    }
  }

  return {
    root: canonicalRoot,
    config: {
      clients: Array.isArray(config.clients) ? config.clients : defaultClients,
      ignoreSkillDirs: Array.from(ignoredDirs),
    },
    ignoredDirs,
    rulesContent,
    skillsDir,
    skills,
    mcpRegistry,
    hooksManifest,
    subagents,
  };
}

export function loadManagedState(stateFile) {
  return (
    readJsonSafe(stateFile, {
      mcp: [],
      hooks: [],
      agents: [],
    }) || { mcp: [], hooks: [], agents: [] }
  );
}

export function filterMcpServers(mcpRegistry, clientId) {
  const out = {};
  for (const [id, def] of Object.entries(mcpRegistry?.servers || {})) {
    if (def.enabled === false) continue;
    if (Array.isArray(def.targets) && !def.targets.includes(clientId)) continue;
    out[id] = def;
  }
  return out;
}
