/**
 * @module core/canonical
 *
 * Reads everything inside a Onesetup source folder (`.agents/` in a project or `~/.agents/`
 * for machine-wide settings) into a single in-memory `CanonicalRootData` object that the
 * planner and sync engine work from.
 *
 * What this file handles:
 * - Finding the right files depending on scope (for example, global `AGENTS.md` lives inside
 *   `~/.agents/AGENTS.md`, while workspace `AGENTS.md` sits at the repo root next to `.agents/`).
 * - Checking inputs before anything is synced (every MCP server has a `url` or `command`,
 *   subagent names are safe filenames with no case-insensitive duplicates, and hook scripts stay
 *   inside `.agents/`).
 * - Keeping older setups working from before Onesetup was renamed from `braid`
 *   (`braid.config.json` and `"generated/synced by braid"` comments).
 */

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
  PermissionsDef,
  SubagentDef,
  CommandDef,
} from '../types.js';
import { parseFrontmatter } from './frontmatter.js';
import { assertFolderPath, followFolderPointer, isDirectory, normalizeEol, readTextFile } from './fs-utils.js';
import { isObject, readJsonFile } from './jsonc.js';
import { isRemoteServer } from './mcp.js';
import { assertSafeFileName, isInside, normalizeHookScript } from './names.js';
import { DEFAULT_INSTRUCTION_PARTS, MEMORY_TARGETS, meaningfulText, PROFILE_IDS, profilePath } from './profile.js';

/**
 * Subfolder names inside `skills/` that Onesetup skips by default when looking for skills.
 * Includes internal system folders, `.trash`, older synced folders, and macOS `.DS_Store`.
 */
export const DEFAULT_IGNORED_SKILL_DIRS: readonly string[] = ['.system', 'hatch-pet', '.trash', 'synced', '.DS_Store'];

/**
 * Returns the path to the shared `AGENTS.md` instructions file for a given scope.
 *
 * In `'global'` scope, `AGENTS.md` lives inside `~/.agents/AGENTS.md`. In `'workspace'` scope,
 * it lives one level up in the repository root (`<repo>/AGENTS.md`), because tools expect
 * `AGENTS.md` at the project root rather than inside `.agents/`.
 *
 * @example
 * getRulesPath('/home/alice/.agents', 'global')    // => '/home/alice/.agents/AGENTS.md'
 * getRulesPath('/repo/.agents', 'workspace')        // => '/repo/AGENTS.md'
 *
 * @param canonicalRoot - Path to the `.agents` folder (such as `~/.agents` or `<repo>/.agents`).
 * @param scope - Whether we are reading `'global'` or `'workspace'` settings.
 * @returns Full path to the `AGENTS.md` file for that scope.
 */
export function getRulesPath(canonicalRoot: string, scope: ActiveScope): string {
  return scope === 'global' ? path.join(canonicalRoot, 'AGENTS.md') : path.join(canonicalRoot, '..', 'AGENTS.md');
}

/**
 * Loads and validates `<canonicalRoot>/mcp.json` into a {@link McpRegistry}.
 *
 * If `mcp.json` is missing or empty, returns `{ version: 1, servers: {} }`.
 * Checks that `servers` is a plain object and that every server has the connection field
 * it needs: remote servers (HTTP/SSE) must have a non-empty `url`, and local command-line
 * servers must have a non-empty `command`.
 *
 * @example
 * // Given mcp.json: { "version": 1, "servers": { "docs": { "url": "https://example.com/mcp" } } }
 * loadMcpRegistry('/home/alice/.agents')
 * // => { version: 1, servers: { docs: { url: 'https://example.com/mcp' } } }
 *
 * @param canonicalRoot - Path to the `.agents` folder.
 * @returns Validated MCP server registry.
 * @throws {Error} If `servers` is not an object, or if any server is missing its `url` or `command`.
 */
export function loadMcpRegistry(canonicalRoot: string): McpRegistry {
  const filePath = path.join(canonicalRoot, 'mcp.json');
  const registry = readJsonFile<McpRegistry>(filePath, { version: 1, servers: {} });
  registry.servers ??= {};
  if (!isObject(registry.servers)) throw new Error(`Cannot use ${filePath}: "servers" must be an object.`);
  for (const [id, def] of Object.entries(registry.servers)) {
    // Remote MCP servers connect over HTTP/SSE (`url`), while local servers are spawned (`command`).
    const required: unknown = isRemoteServer(def) ? def.url : def.command;
    if (typeof required !== 'string' || !required) {
      throw new Error(`Cannot use ${filePath}: server "${id}" needs a "${isRemoteServer(def) ? 'url' : 'command'}".`);
    }
  }
  return registry;
}

/**
 * Loads and validates `<canonicalRoot>/hooks.manifest.json` into a {@link HooksManifest}.
 *
 * Returns `{ version: 1, hooks: [] }` if the file does not exist or is empty.
 * Cleans and checks every hook's `script` path with {@link normalizeHookScript} so a
 * malicious or broken manifest cannot point outside `.agents/` or inject shell commands.
 *
 * @example
 * // Given hooks.manifest.json: { "version": 1, "hooks": [{ "event": "SessionStart", "script": "./hooks/start.mjs" }] }
 * loadHooksManifest('/home/alice/.agents')
 * // => { version: 1, hooks: [{ event: 'SessionStart', script: 'hooks/start.mjs' }] }
 *
 * @param canonicalRoot - Path to the `.agents` folder.
 * @returns Validated hooks manifest with safe, relative `script` paths.
 * @throws {Error} If `hooks` is not an array or any `script` path fails safety checks.
 */
export function loadHooksManifest(canonicalRoot: string): HooksManifest {
  const filePath = path.join(canonicalRoot, 'hooks.manifest.json');
  const manifest = readJsonFile<HooksManifest>(filePath, { version: 1, hooks: [] });
  manifest.hooks ??= [];
  if (!Array.isArray(manifest.hooks)) throw new Error(`Cannot use ${filePath}: "hooks" must be an array.`);
  for (const hook of manifest.hooks) hook.script = normalizeHookScript(hook.script);
  return manifest;
}

/**
 * Finds and parses every subagent Markdown file under `<canonicalRoot>/subagents/*.md`.
 *
 * Files are read in alphabetical order. Each file can set `name`, `description`, and
 * `readonly` in its top `---` frontmatter block (`readonly` defaults to `true` unless set
 * to `false`; `name` defaults to the filename without `.md`). Names are checked to be safe
 * filenames and unique ignoring upper/lowercase, so two files like `Reviewer.md` and
 * `reviewer.md` will not overwrite each other on Windows or macOS.
 *
 * @example
 * // With subagents/reviewer.md containing:
 * // ---
 * // description: Reviews pull requests
 * // ---
 * // Check for bugs.
 * loadSubagents('/home/alice/.agents')
 * // => [{ name: 'reviewer', description: 'Reviews pull requests', readonly: true, body: 'Check for bugs.' }]
 *
 * @param canonicalRoot - Path to the `.agents` folder.
 * @returns Alphabetically sorted list of subagent definitions, or `[]` if `subagents/` does not exist.
 * @throws {Error} If a subagent name is unsafe or two files share the same name (ignoring case).
 */
/**
 * Ensures an existing file or folder read inside a workspace does not escape `workspace` through a symlink.
 *
 * @param target - Path inside `workspace` about to be read or linked.
 * @param workspace - Trusted repository root boundary.
 * @throws {Error} If `target` exists and its real path resolves outside `workspace`.
 */
function assertReadInside(target: string, workspace: string): void {
  if (!fs.existsSync(target)) return;
  if (!isInside(fs.realpathSync(target), fs.realpathSync(workspace))) {
    throw new Error(`Refusing to read ${target}: it resolves outside ${workspace}.`);
  }
}

/**
 * Checks whether a shared folder exists, and stops if something else has its name. Reading it as empty
 * instead would make sync remove everything it had already shared from that folder.
 *
 * @param dir - Shared folder such as `.agents/skills`.
 * @returns `true` if the folder exists, or `false` if nothing is there.
 * @throws {Error} If `dir` is a file.
 */
/**
 * Finds the skills folder, following a text file that Git left in place of a linked folder
 * (see {@link followFolderPointer}).
 *
 * @param canonicalRoot - Path to the `.agents` folder.
 * @returns The folder to read and write skills in; `<canonicalRoot>/skills` if that is not a pointer file.
 */
export function skillsFolder(canonicalRoot: string): string {
  return followFolderPointer(path.join(canonicalRoot, 'skills'));
}

function sharedFolderExists(dir: string): boolean {
  if (!fs.existsSync(dir)) return false;
  assertFolderPath(dir);
  return true;
}

export function loadSubagents(canonicalRoot: string, workspaceBoundary: string | null = null): SubagentDef[] {
  const dir = path.join(canonicalRoot, 'subagents');
  if (!sharedFolderExists(dir)) return [];
  // Compare names in lowercase so collisions are caught even on case-sensitive Linux before syncing to Windows/macOS.
  const seen = new Map<string, string>();
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((file) => {
      const filePath = path.join(dir, file);
      if (workspaceBoundary) assertReadInside(filePath, workspaceBoundary);
      const parsed = parseFrontmatter(readTextFile(filePath) ?? '');
      const name = String(parsed.meta.name || file.replace(/\.md$/, ''));
      assertSafeFileName(name, `subagent (${filePath})`);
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

/**
 * Finds and parses every slash command under `<canonicalRoot>/commands/*.md`.
 *
 * The command name is the filename without `.md` and must be a safe filename that is unique
 * ignoring upper/lowercase. `description` and `argument-hint` come from the frontmatter; the
 * description falls back to the first line of the prompt.
 *
 * @param canonicalRoot - Path to the `.agents` folder.
 * @param workspaceBoundary - Repository root; a command file that links outside it is refused. `null` for the global root.
 * @returns Alphabetically sorted commands, or `[]` if `commands/` does not exist.
 * @throws {Error} If a command name is unsafe or two files share the same name (ignoring case).
 */
export function loadCommands(canonicalRoot: string, workspaceBoundary: string | null = null): CommandDef[] {
  const dir = path.join(canonicalRoot, 'commands');
  if (!sharedFolderExists(dir)) return [];
  const seen = new Map<string, string>();
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((file) => {
      const filePath = path.join(dir, file);
      if (workspaceBoundary) assertReadInside(filePath, workspaceBoundary);
      const parsed = parseFrontmatter(readTextFile(filePath) ?? '');
      const name = file.replace(/\.md$/, '');
      assertSafeFileName(name, `command (${filePath})`);
      const other = seen.get(name.toLowerCase());
      if (other) throw new Error(`Commands ${other} and ${file} in ${dir} both use the name "${name}".`);
      seen.set(name.toLowerCase(), file);
      const hint = parsed.meta['argument-hint'];
      const firstLine = parsed.body.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 100);
      return {
        name,
        description: String(parsed.meta.description || firstLine || `${name} command`),
        ...(hint ? { argumentHint: String(hint) } : {}),
        body: parsed.body,
      };
    });
}

/** Tools a permission rule may name. Anything else is refused, so a typo cannot silently allow nothing. */
const PERMISSION_TOOLS = new Set(['Bash', 'Read', 'Edit', 'WebFetch']);

/**
 * Loads and validates `<canonicalRoot>/permissions.json` into a {@link PermissionsDef}.
 *
 * Returns empty lists if the file is missing. Every rule must be `Tool` or `Tool(specifier)` for
 * one of `Bash`, `Read`, `Edit`, or `WebFetch`, and the same rule may not appear under two decisions.
 *
 * @param canonicalRoot - Path to the `.agents` folder.
 * @returns Validated permission rules.
 * @throws {Error} If a list is not an array of strings, or a rule is malformed or contradicts another.
 */
export function loadPermissions(canonicalRoot: string): PermissionsDef {
  const filePath = path.join(canonicalRoot, 'permissions.json');
  const raw = readJsonFile<Record<string, unknown>>(filePath, {});
  const list = (key: 'allow' | 'ask' | 'deny'): string[] => {
    const value = raw[key] ?? [];
    if (!Array.isArray(value) || value.some((r) => typeof r !== 'string')) {
      throw new Error(`Cannot use ${filePath}: "${key}" must be a list of rule strings.`);
    }
    for (const rule of value as string[]) {
      const match = /^([A-Za-z]+)(?:\((.+)\))?$/.exec(rule.trim());
      if (!match || !PERMISSION_TOOLS.has(match[1]!)) {
        throw new Error(`Cannot use ${filePath}: "${rule}" is not a rule. Use Bash, Read, Edit, or WebFetch, such as "Bash(npm test:*)".`);
      }
    }
    return [...new Set((value as string[]).map((r) => r.trim()))];
  };
  const def: PermissionsDef = { version: 1, allow: list('allow'), ask: list('ask'), deny: list('deny') };
  for (const [a, b] of [['allow', 'ask'], ['allow', 'deny'], ['ask', 'deny']] as const) {
    const clash = def[a].find((r) => def[b].includes(r));
    if (clash) throw new Error(`Cannot use ${filePath}: "${clash}" is in both "${a}" and "${b}".`);
  }
  return def;
}

/**
 * Returns the path to the Onesetup config file inside a `.agents` folder.
 *
 * Uses `onesetup.config.json` by default, and falls back to the older `braid.config.json`
 * filename only if `onesetup.config.json` does not exist yet.
 *
 * @param canonicalRoot - Path to the `.agents` folder.
 * @returns Path to `onesetup.config.json` (or `braid.config.json` for older setups).
 */
export function getConfigPath(canonicalRoot: string): string {
  const current = path.join(canonicalRoot, 'onesetup.config.json');
  const old = path.join(canonicalRoot, 'braid.config.json');
  return !fs.existsSync(current) && fs.existsSync(old) ? old : current;
}

/**
 * Checks whether a file's text or header comment marks it as generated by Onesetup
 * (including files written before the project was renamed from `braid`).
 *
 * Matches `"generated by onesetup"`, `"synced by onesetup"`, `"generated by braid"`,
 * or `"synced by braid"` in any letter case.
 *
 * @example
 * isGeneratedByOnesetup('<!-- GENERATED BY Onesetup FROM ~/.agents/AGENTS.md -->') // => true
 * isGeneratedByOnesetup('<!-- generated by braid -->')                                // => true
 * isGeneratedByOnesetup('# My custom notes')                                          // => false
 *
 * @param text - File content or header line to inspect.
 * @returns `true` if a Onesetup or legacy Braid generation marker is found.
 */
export function isGeneratedByOnesetup(text: string): boolean {
  return /(?:generated|synced) by (?:onesetup|braid)/i.test(text);
}

/** Allowed section IDs that can appear in `config.profile.instructions`. */
const INSTRUCTION_PARTS = new Set<string>([...PROFILE_IDS, 'memory']);

/**
 * Fills in default values for the `profile` and `memory` sections of `onesetup.config.json`.
 *
 * Unknown entries in `config.profile.instructions` are quietly dropped; if `instructions`
 * is missing, it defaults to {@link DEFAULT_INSTRUCTION_PARTS}. `memory.sync` and every
 * individual memory target default to `true` unless set to `false`, while `memory.watch`
 * defaults to `false` unless explicitly `true`.
 *
 * @example
 * resolveSettings({})
 * // => {
 * //   profile: { instructions: ['identity', 'preferences', 'workflows', 'memory'] }, // (DEFAULT_INSTRUCTION_PARTS)
 * //   memory: { sync: true, targets: { claude: true, codex: true, ... }, watch: false }
 * // }
 *
 * @param config - Raw parsed config object from `onesetup.config.json`.
 * @returns Normalized `profile` and `memory` settings with all defaults filled in.
 */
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

/**
 * Reads the global profile Markdown documents (`PROFILE_IDS`) from `globalRoot`.
 *
 * Missing files or files that still contain only Onesetup's starter template text
 * count as empty strings (`''`), thanks to `meaningfulText`.
 *
 * @param globalRoot - Path to the global `.agents` folder (typically `~/.agents`).
 * @returns Object mapping each {@link ProfileDocId} to its user-written text (or `''`).
 */
export function loadProfile(globalRoot: string): Record<ProfileDocId, string> {
  return Object.fromEntries(
    PROFILE_IDS.map((id) => {
      const file = profilePath(globalRoot, id);
      return [id, meaningfulText(readTextFile(file) ?? '')];
    })
  ) as Record<ProfileDocId, string>;
}

/**
 * Checks whether a `.agents` folder has actually been initialized for syncing.
 *
 * Saving a handoff note alone creates `.agents/memory/`, and running hooks/backups
 * can create `.backups/` or `.state/`. The standalone context optimizer also keeps its own
 * settings and hooks here. None of those mean the user set up shared configuration,
 * so this returns `true` only if `canonicalRoot` exists and holds at least one other entry
 * (such as `onesetup.config.json`, `mcp.json`, or `skills/`).
 *
 * @param canonicalRoot - Path to the `.agents` folder.
 * @returns `true` if `canonicalRoot` contains actual config or asset files beyond runtime folders.
 */
export function isInitialized(canonicalRoot: string): boolean {
  if (!isDirectory(canonicalRoot)) return false;
  return fs.readdirSync(canonicalRoot).some((name) => {
    if (['memory', '.backups', '.state', 'context.json'].includes(name)) return false;
    const hooks = path.join(canonicalRoot, name);
    if (name !== 'hooks' || !isDirectory(hooks)) return true;
    const scripts = fs.readdirSync(hooks);
    return scripts.length !== 1 || scripts[0] !== 'onesetup-context';
  });
}

/**
 * Loads a complete snapshot of everything in a `.agents` folder: config, `AGENTS.md`,
 * profile docs, skills, MCP servers, hooks, and subagents.
 *
 * A skill is any direct subfolder or symlink inside `<canonicalRoot>/skills/` that is not
 * in the ignore list and contains a `SKILL.md` file. Profile documents are loaded only in
 * `'global'` scope (workspace scope gets empty strings).
 *
 * @example
 * const data = loadCanonicalRoot('/home/alice/.agents', 'global');
 * console.log([...data.skills.keys()]); // e.g. ['git-workflow', 'testing']
 *
 * @param canonicalRoot - Path to the `.agents` folder.
 * @param scope - Active scope (`'global'` or `'workspace'`).
 * @param options - Optional fallback settings.
 * @param options.defaultClients - Client list to use when `config.clients` is not specified.
 * @returns Full {@link CanonicalRootData} snapshot ready for the planner and adapters.
 * @throws {Error} If config JSON, `mcp.json`, `hooks.manifest.json`, or any `subagents/*.md` is invalid.
 */
export function loadCanonicalRoot(
  canonicalRoot: string,
  scope: ActiveScope,
  { defaultClients = null }: { defaultClients?: ClientId[] | null } = {}
): CanonicalRootData {
  const workspaceBoundary = scope === 'workspace' ? path.resolve(canonicalRoot, '..') : null;
  if (workspaceBoundary) {
    assertReadInside(getConfigPath(canonicalRoot), workspaceBoundary);
    assertReadInside(path.join(canonicalRoot, 'mcp.json'), workspaceBoundary);
    assertReadInside(path.join(canonicalRoot, 'hooks.manifest.json'), workspaceBoundary);
  }
  const config = readJsonFile<OnesetupConfig>(getConfigPath(canonicalRoot), {});
  const ignoredDirs = new Set([...DEFAULT_IGNORED_SKILL_DIRS, ...(config.ignoreSkillDirs ?? [])]);

  const rulesPath = getRulesPath(canonicalRoot, scope);
  if (workspaceBoundary) assertReadInside(rulesPath, workspaceBoundary);
  const rulesContent = normalizeEol(readTextFile(rulesPath) ?? '').trim();

  const skillsDir = skillsFolder(canonicalRoot);
  const skills = new Map<string, string>();
  // A pointer file must lead to a folder inside the repository, like a real link would have to.
  if (workspaceBoundary && skillsDir !== path.join(canonicalRoot, 'skills')) assertReadInside(skillsDir, workspaceBoundary);
  if (sharedFolderExists(skillsDir)) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (ignoredDirs.has(entry.name)) continue;
      // Accept symlinks to skill folders as well as normal directories.
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const dir = path.join(skillsDir, entry.name);
      if (workspaceBoundary) assertReadInside(dir, workspaceBoundary);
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
    // `agentsMdContent` starts as raw rulesContent and gets profile/memory blocks merged in later.
    rulesContent,
    agentsMdContent: rulesContent,
    profile: scope === 'global' ? loadProfile(canonicalRoot) : emptyProfile,
    skillsDir,
    skills,
    mcpRegistry: loadMcpRegistry(canonicalRoot),
    hooksManifest: loadHooksManifest(canonicalRoot),
    subagents: loadSubagents(canonicalRoot, workspaceBoundary),
    commands: loadCommands(canonicalRoot, workspaceBoundary),
    permissions: loadPermissions(canonicalRoot),
  };
}
