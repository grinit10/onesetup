import fs from 'node:fs';
import path from 'node:path';
import type {
  BraidConfig,
  CanonicalRootData,
  ClientId,
  HooksManifest,
  ManagedState,
  McpRegistry,
  McpServerDef,
  SubagentDef,
} from '../types.js';
import { parseFrontmatter } from './frontmatter.js';
import { readJsonSafe } from './fs-utils.js';

export const DEFAULT_IGNORED_SKILL_DIRS: readonly string[] = ['.system', 'hatch-pet', '.trash', 'synced', '.DS_Store'];

export function loadCanonicalRoot(
  canonicalRoot: string,
  { defaultClients = null }: { defaultClients?: ClientId[] | null } = {}
): CanonicalRootData {
  const config = readJsonSafe<BraidConfig>(path.join(canonicalRoot, 'braid.config.json'), {}) || {};
  const ignoredDirs = new Set([...DEFAULT_IGNORED_SKILL_DIRS, ...(config.ignoreSkillDirs || [])]);

  const agentsMdPath = path.join(canonicalRoot, '..', 'AGENTS.md');
  const globalAgentsMdPath = path.join(canonicalRoot, 'AGENTS.md');
  const rulesPath = fs.existsSync(globalAgentsMdPath) ? globalAgentsMdPath : agentsMdPath;
  const rulesContent = fs.existsSync(rulesPath)
    ? fs.readFileSync(rulesPath, 'utf8').replace(/\r\n/g, '\n').trim()
    : '';

  const skillsDir = path.join(canonicalRoot, 'skills');
  const skills = new Map<string, string>();
  if (fs.existsSync(skillsDir)) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (ignoredDirs.has(entry.name)) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const dir = path.join(skillsDir, entry.name);
      if (!fs.existsSync(path.join(dir, 'SKILL.md'))) continue;
      skills.set(entry.name, dir);
    }
  }

  const mcpRegistry = readJsonSafe<McpRegistry>(path.join(canonicalRoot, 'mcp.json'), { version: 1, servers: {} }) || {
    version: 1,
    servers: {},
  };

  const hooksManifest = readJsonSafe<HooksManifest>(path.join(canonicalRoot, 'hooks.manifest.json'), {
    version: 1,
    hooks: [],
  }) || { version: 1, hooks: [] };

  const subagentsDir = path.join(canonicalRoot, 'subagents');
  const subagents: SubagentDef[] = [];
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

export function loadManagedState(stateFile: string): ManagedState {
  return (
    readJsonSafe<ManagedState>(stateFile, {
      mcp: [],
      hooks: [],
      agents: [],
    }) || { mcp: [], hooks: [], agents: [] }
  );
}

export function filterMcpServers(mcpRegistry: McpRegistry, clientId: ClientId): Record<string, McpServerDef> {
  const out: Record<string, McpServerDef> = {};
  for (const [id, def] of Object.entries(mcpRegistry?.servers || {})) {
    if (def.enabled === false) continue;
    if (Array.isArray(def.targets) && !def.targets.includes(clientId)) continue;
    out[id] = def;
  }
  return out;
}
