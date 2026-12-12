import fs from 'node:fs';
import path from 'node:path';
import type {
  ActiveScope,
  InstructionPart,
  MemoryTargetId,
  ProfileDocId,
  OnesetupConfig,
  CanonicalRootData,
  ClientId,
  HooksManifest,
  McpRegistry,
  SubagentDef,
} from '../types.js';
import { parseFrontmatter } from './frontmatter.js';
import { normalizeEol } from './fs-utils.js';
import { isObject, readJsonFile } from './jsonc.js';
import { isRemoteServer } from './mcp.js';
import { assertSafeFileName, normalizeHookScript } from './names.js';
import { DEFAULT_INSTRUCTION_PARTS, MEMORY_TARGETS, meaningfulText, PROFILE_IDS, profilePath } from './profile.js';

export const DEFAULT_IGNORED_SKILL_DIRS: readonly string[] = ['.system', 'hatch-pet', '.trash', 'synced', '.DS_Store'];

export function getRulesPath(canonicalRoot: string, scope: ActiveScope): string {
  return scope === 'global' ? path.join(canonicalRoot, 'AGENTS.md') : path.join(canonicalRoot, '..', 'AGENTS.md');
}

export function loadMcpRegistry(canonicalRoot: string): McpRegistry {
  const filePath = path.join(canonicalRoot, 'mcp.json');
  const registry = readJsonFile<McpRegistry>(filePath, { version: 1, servers: {} });
  registry.servers ??= {};
  if (!isObject(registry.servers)) throw new Error(`Cannot use ${filePath}: "servers" must be an object.`);
  for (const [id, def] of Object.entries(registry.servers)) {
    const required: unknown = isRemoteServer(def) ? def.url : def.command;
    if (typeof required !== 'string' || !required) {
      throw new Error(`Cannot use ${filePath}: server "${id}" needs a "${isRemoteServer(def) ? 'url' : 'command'}".`);
    }
  }
  return registry;
}

export function loadHooksManifest(canonicalRoot: string): HooksManifest {
  const filePath = path.join(canonicalRoot, 'hooks.manifest.json');
  const manifest = readJsonFile<HooksManifest>(filePath, { version: 1, hooks: [] });
  manifest.hooks ??= [];
  if (!Array.isArray(manifest.hooks)) throw new Error(`Cannot use ${filePath}: "hooks" must be an array.`);
  for (const hook of manifest.hooks) hook.script = normalizeHookScript(hook.script);
  return manifest;
}

export function loadSubagents(canonicalRoot: string): SubagentDef[] {
  const dir = path.join(canonicalRoot, 'subagents');
  if (!fs.existsSync(dir)) return [];
  const seen = new Map<string, string>();
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((file) => {
      const parsed = parseFrontmatter(fs.readFileSync(path.join(dir, file), 'utf8'));
      const name = String(parsed.meta.name || file.replace(/\.md$/, ''));
      assertSafeFileName(name, `subagent (${path.join(dir, file)})`);
      const other = seen.get(name.toLowerCase());
      if (other) throw new Error(`Subagents ${other} and ${file} in ${dir} both use the name "${name}".`);
      seen.set(name.toLowerCase(), file);
      return {
        name,
        description: String(parsed.meta.description || `${name} subagent`),
        readonly: parsed.meta.readonly !== false,
        body: parsed.body,
      };
    });
}

/** The config file of a canonical root. One created when the project was called braid keeps its name. */
export function getConfigPath(canonicalRoot: string): string {
  const current = path.join(canonicalRoot, 'onesetup.config.json');
  const old = path.join(canonicalRoot, 'braid.config.json');
  return !fs.existsSync(current) && fs.existsSync(old) ? old : current;
}

const INSTRUCTION_PARTS = new Set<string>([...PROFILE_IDS, 'memory']);

/** The profile and memory settings, with every default filled in. */
export function resolveSettings(config: OnesetupConfig): Pick<CanonicalRootData['config'], 'profile' | 'memory'> {
  const parts = config.profile?.instructions;
  const instructions = Array.isArray(parts)
    ? parts.filter((p): p is InstructionPart => typeof p === 'string' && INSTRUCTION_PARTS.has(p))
    : [...DEFAULT_INSTRUCTION_PARTS];
  const targets = Object.fromEntries(MEMORY_TARGETS.map((t) => [t, config.memory?.targets?.[t] !== false])) as Record<MemoryTargetId, boolean>;
  return {
    profile: { instructions },
    memory: { sync: config.memory?.sync !== false, targets, watch: config.memory?.watch === true },
  };
}

/** The central profile documents of the global scope. A document that only holds the template counts as empty. */
export function loadProfile(globalRoot: string): Record<ProfileDocId, string> {
  return Object.fromEntries(
    PROFILE_IDS.map((id) => {
      const file = profilePath(globalRoot, id);
      return [id, meaningfulText(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')];
    })
  ) as Record<ProfileDocId, string>;
}

/** A handoff note alone also creates `.agents/`, which does not make it a setup to sync. */
export function isInitialized(canonicalRoot: string): boolean {
  if (!fs.existsSync(canonicalRoot)) return false;
  return fs.readdirSync(canonicalRoot).some((name) => !['memory', '.backups', '.state'].includes(name));
}

export function loadCanonicalRoot(
  canonicalRoot: string,
  scope: ActiveScope,
  { defaultClients = null }: { defaultClients?: ClientId[] | null } = {}
): CanonicalRootData {
  const config = readJsonFile<OnesetupConfig>(getConfigPath(canonicalRoot), {});
  const ignoredDirs = new Set([...DEFAULT_IGNORED_SKILL_DIRS, ...(config.ignoreSkillDirs ?? [])]);

  const rulesPath = getRulesPath(canonicalRoot, scope);
  const rulesContent = fs.existsSync(rulesPath) ? normalizeEol(fs.readFileSync(rulesPath, 'utf8')).trim() : '';

  const skillsDir = path.join(canonicalRoot, 'skills');
  const skills = new Map<string, string>();
  if (fs.existsSync(skillsDir)) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (ignoredDirs.has(entry.name)) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const dir = path.join(skillsDir, entry.name);
      if (fs.existsSync(path.join(dir, 'SKILL.md'))) skills.set(entry.name, dir);
    }
  }

  const settings = resolveSettings(config);
  const emptyProfile = Object.fromEntries(PROFILE_IDS.map((id) => [id, ''])) as Record<ProfileDocId, string>;
  return {
    root: canonicalRoot,
    config: {
      clients: Array.isArray(config.clients) ? config.clients : defaultClients,
      ignoreSkillDirs: Array.from(ignoredDirs),
      ...settings,
    },
    ignoredDirs,
    rulesPath,
    // The profile is added once memory has been merged, because memory can be part of it.
    rulesContent,
    agentsMdContent: rulesContent,
    profile: scope === 'global' ? loadProfile(canonicalRoot) : emptyProfile,
    skillsDir,
    skills,
    mcpRegistry: loadMcpRegistry(canonicalRoot),
    hooksManifest: loadHooksManifest(canonicalRoot),
    subagents: loadSubagents(canonicalRoot),
  };
}
