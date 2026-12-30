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
  CustomProfileDoc,
  InstructionPart,
  MemoryTargetId,
  ProfileDocId,
  OnesetupConfig,
  CanonicalRootData,
  ClientId,
  HooksManifest,
  McpRegistry,
  PermissionsDef,
  ScopedRuleDef,
  SkillTargetFilter,
  SubagentDef,
  CommandDef,
} from '../types.js';
import { CLIENT_IDS, parseClientList } from './best-practices.js';
import { parseYamlFrontmatter } from './frontmatter.js';
import { assertFolderPath, followFolderPointer, isDirectory, normalizeEol, readTextFile } from './fs-utils.js';
import { isObject, readJsonFile } from './jsonc.js';
import { isRemoteServer } from './mcp.js';
import { assertSafeFileName, isInside, normalizeHookScript } from './names.js';
import { DEFAULT_INSTRUCTION_PARTS, MEMORY_TARGETS, meaningfulText, parseInstructionDoc, PROFILE_FILES, PROFILE_IDS, profilePath } from './profile.js';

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

/** Safely reads a scalar string/boolean frontmatter value without stringifying nested objects. */
function metaString(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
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
      const parsed = parseYamlFrontmatter(readTextFile(filePath) ?? '');
      const name = metaString(parsed.meta.name) || file.replace(/\.md$/, '');
      assertSafeFileName(name, `subagent (${filePath})`);
      const other = seen.get(name.toLowerCase());
      if (other) throw new Error(`Subagents ${other} and ${file} in ${dir} both use the name "${name}".`);
      seen.set(name.toLowerCase(), file);
      const targets = parseClientList(parsed.meta.targets, `subagent (${filePath}) targets`);
      const excludeTargets = parseClientList(parsed.meta.excludeTargets, `subagent (${filePath}) excludeTargets`);
      return {
        name,
        description: metaString(parsed.meta.description) || `${name} subagent`,
        readonly: parsed.meta.readonly !== false,
        ...(targets !== undefined ? { targets } : {}),
        ...(excludeTargets !== undefined ? { excludeTargets } : {}),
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
      const parsed = parseYamlFrontmatter(readTextFile(filePath) ?? '');
      const name = file.replace(/\.md$/, '');
      assertSafeFileName(name, `command (${filePath})`);
      const other = seen.get(name.toLowerCase());
      if (other) throw new Error(`Commands ${other} and ${file} in ${dir} both use the name "${name}".`);
      seen.set(name.toLowerCase(), file);
      const hint = metaString(parsed.meta['argument-hint']);
      const firstLine = parsed.body.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 100);
      const targets = parseClientList(parsed.meta.targets, `command (${filePath}) targets`);
      const excludeTargets = parseClientList(parsed.meta.excludeTargets, `command (${filePath}) excludeTargets`);
      return {
        name,
        description: metaString(parsed.meta.description) || firstLine || `${name} command`,
        ...(hint ? { argumentHint: hint } : {}),
        ...(targets !== undefined ? { targets } : {}),
        ...(excludeTargets !== undefined ? { excludeTargets } : {}),
        body: parsed.body,
      };
    });
}

/**
 * Parses a rule's optional `globs` frontmatter field into an array of non-empty glob strings.
 *
 * @param raw - Value from YAML frontmatter (`string`, `string[]`, or `undefined`).
 * @param where - Human-readable label used in error messages.
 */
function parseGlobs(raw: unknown, where: string): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? [trimmed] : undefined;
  }
  if (Array.isArray(raw) && raw.every((v) => typeof v === 'string')) {
    const list = raw.map((s) => s.trim()).filter(Boolean);
    return list.length > 0 ? list : undefined;
  }
  throw new Error(`Cannot use ${where}: "globs" must be a glob string or list of strings.`);
}

/** Built-in top-level filenames skipped when discovering custom Markdown docs in global scope. */
const RESERVED_PROFILE_FILES = new Set(Object.values(PROFILE_FILES).map((f) => f.toUpperCase()));
/** Top-level filenames skipped when discovering custom Markdown docs in either scope. */
const RESERVED_TOP_LEVEL_FILES = new Set(['AGENTS.MD', 'README.MD']);

/**
 * Discovers arbitrary top-level instruction Markdown files inside `canonicalRoot` (`~/.agents/<name>.md`
 * or `<repo>/.agents/<name>.md`), skipping `AGENTS.md`, `README.md`, and (in global scope) built-in
 * `PROFILE_FILES`.
 *
 * Validates filenames with {@link assertSafeFileName}, enforces the workspace symlink boundary, and
 * rejects case-insensitive duplicate IDs plus `'memory'` (global) / `'agents'` (workspace).
 */
export function discoverCustomDocs(
  canonicalRoot: string,
  scope: ActiveScope,
  workspaceBoundary: string | null = null
): CustomProfileDoc[] {
  if (!isDirectory(canonicalRoot)) return [];
  const entries = fs
    .readdirSync(canonicalRoot, { withFileTypes: true })
    .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && /\.md$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  const seen = new Map<string, string>();
  const out: CustomProfileDoc[] = [];
  for (const file of entries) {
    const upper = file.toUpperCase();
    if (RESERVED_TOP_LEVEL_FILES.has(upper)) continue;
    if (scope === 'global' && RESERVED_PROFILE_FILES.has(upper)) continue;
    const filePath = path.join(canonicalRoot, file);
    if (workspaceBoundary) assertReadInside(filePath, workspaceBoundary);
    if (!fs.existsSync(filePath) || isDirectory(filePath)) continue;
    const id = file.replace(/\.md$/i, '');
    assertSafeFileName(id, `instruction doc (${filePath})`);
    const lower = id.toLowerCase();
    if (scope === 'global' && lower === 'memory') {
      throw new Error(`Cannot use ${filePath}: "memory.md" is reserved for ~/.agents/memory/MEMORY.md.`);
    }
    if (scope === 'workspace' && lower === 'agents') {
      throw new Error(`Cannot use ${filePath}: "agents.md" is reserved for AGENTS.md.`);
    }
    const other = seen.get(lower);
    if (other) throw new Error(`Instruction docs ${other} and ${file} in ${canonicalRoot} both use the name "${id}".`);
    seen.set(lower, file);
    const parsed = parseInstructionDoc(readTextFile(filePath) ?? '', id, `instruction doc (${filePath})`);
    out.push({
      id,
      file,
      title: parsed.title,
      ...(parsed.targets !== undefined ? { targets: parsed.targets } : {}),
      ...(parsed.excludeTargets !== undefined ? { excludeTargets: parsed.excludeTargets } : {}),
      body: parsed.body,
    });
  }
  return out;
}

/** Parses one rule Markdown file into a {@link ScopedRuleDef}. */
function parseScopedRuleFile(filePath: string, name: string): ScopedRuleDef {
  const parsed = parseYamlFrontmatter(readTextFile(filePath) ?? '');
  assertSafeFileName(name, `rule (${filePath})`);
  if (name.toLowerCase() === 'agents') {
    throw new Error(`Cannot use ${filePath}: rule cannot be named "agents.md" because Onesetup uses that filename for AGENTS.md.`);
  }
  const globs = parseGlobs(parsed.meta.globs, `rule (${filePath})`);
  const targets = parseClientList(parsed.meta.targets, `rule (${filePath}) targets`);
  const excludeTargets = parseClientList(parsed.meta.excludeTargets, `rule (${filePath}) excludeTargets`);
  const title = typeof parsed.meta.title === 'string' && parsed.meta.title.trim() ? parsed.meta.title.trim() : undefined;
  return {
    name,
    ...(title ? { title } : {}),
    description: typeof parsed.meta.description === 'string' ? parsed.meta.description : '',
    ...(globs ? { globs } : {}),
    ...(typeof parsed.meta.alwaysApply === 'boolean' ? { alwaysApply: parsed.meta.alwaysApply } : {}),
    ...(targets !== undefined ? { targets } : {}),
    ...(excludeTargets !== undefined ? { excludeTargets } : {}),
    body: normalizeEol(parsed.body).trim(),
  };
}

/**
 * Finds and parses every modular scoped rule under `<canonicalRoot>/rules/*.md`.
 * In workspace scope, top-level `<repo>/.agents/<name>.md` files (excluding `AGENTS.md` and
 * `README.md`) are also merged in as scoped rules, rejecting case-insensitive duplicate names across
 * both locations.
 *
 * @param canonicalRoot - Path to the `.agents` folder.
 * @param workspaceBoundary - Repository root for untrusted symlink checks, or `null` for global scope.
 * @returns Alphabetically sorted scoped rule definitions.
 */
export function loadScopedRules(canonicalRoot: string, workspaceBoundary: string | null = null): ScopedRuleDef[] {
  const dir = path.join(canonicalRoot, 'rules');
  const seen = new Map<string, string>();
  const rules: ScopedRuleDef[] = [];

  if (sharedFolderExists(dir)) {
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()) {
      const filePath = path.join(dir, file);
      if (workspaceBoundary) assertReadInside(filePath, workspaceBoundary);
      const name = file.replace(/\.md$/, '');
      const other = seen.get(name.toLowerCase());
      if (other) throw new Error(`Rules ${other} and ${file} in ${dir} both use the name "${name}".`);
      seen.set(name.toLowerCase(), file);
      rules.push(parseScopedRuleFile(filePath, name));
    }
  }

  if (workspaceBoundary !== null && isDirectory(canonicalRoot)) {
    const topLevel = fs
      .readdirSync(canonicalRoot, { withFileTypes: true })
      .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && /\.md$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    for (const file of topLevel) {
      if (RESERVED_TOP_LEVEL_FILES.has(file.toUpperCase())) continue;
      const filePath = path.join(canonicalRoot, file);
      assertReadInside(filePath, workspaceBoundary);
      if (!fs.existsSync(filePath) || isDirectory(filePath)) continue;
      const name = file.replace(/\.md$/i, '');
      const other = seen.get(name.toLowerCase());
      if (other) throw new Error(`Rules ${other} and ${file} in ${canonicalRoot} both use the name "${name}".`);
      seen.set(name.toLowerCase(), file);
      rules.push(parseScopedRuleFile(filePath, name));
    }
  }

  return rules.sort((a, b) => a.name.localeCompare(b.name));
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

const VALID_CLIENT_IDS = new Set<string>(CLIENT_IDS);

/** Filters a list to valid {@link InstructionPart} IDs (built-ins plus discovered custom doc IDs). */
function filterInstructionParts(value: unknown[], allowed: Set<string>): InstructionPart[] {
  return value.filter((p): p is InstructionPart => typeof p === 'string' && allowed.has(p));
}

/**
 * Fills in default values for the `profile` and `memory` sections of `onesetup.config.json`.
 *
 * Unknown entries in `config.profile.instructions` or `config.profile.perClient` are quietly
 * dropped (only built-in parts and existing `customDocIds` are kept). If `instructions` is missing,
 * it defaults to `[...DEFAULT_INSTRUCTION_PARTS, ...customDocIds]`. `sanitizePersona` defaults to
 * `true`. `memory.sync` and every individual memory target default to `true` unless set to `false`,
 * while `memory.watch` defaults to `false` unless explicitly `true`.
 *
 * @param config - Raw parsed config object from `onesetup.config.json`.
 * @param customDocIds - Discovered custom global doc IDs (e.g. `['key-job']`).
 * @returns Normalized `profile` and `memory` settings with all defaults filled in.
 */
export function resolveSettings(
  config: OnesetupConfig,
  customDocIds: readonly string[] = []
): Pick<CanonicalRootData['config'], 'profile' | 'memory'> {
  const allowed = new Set<string>([...PROFILE_IDS, 'memory', ...customDocIds]);
  const parts = config.profile?.instructions;
  const instructions = Array.isArray(parts)
    ? filterInstructionParts(parts, allowed)
    : [...DEFAULT_INSTRUCTION_PARTS, ...customDocIds];
  const perClient: Partial<Record<ClientId, InstructionPart[]>> = {};
  for (const [id, list] of Object.entries(config.profile?.perClient ?? {})) {
    if (VALID_CLIENT_IDS.has(id) && Array.isArray(list)) {
      perClient[id as ClientId] = filterInstructionParts(list, allowed);
    }
  }
  const targets = Object.fromEntries(MEMORY_TARGETS.map((t) => [t, config.memory?.targets?.[t] !== false])) as Record<MemoryTargetId, boolean>;
  return {
    profile: { instructions, perClient, sanitizePersona: config.profile?.sanitizePersona !== false },
    memory: { sync: config.memory?.sync !== false, targets, watch: config.memory?.watch === true },
  };
}

/**
 * Reads optional `targets`/`excludeTargets` frontmatter filters from built-in global profile docs
 * (`PROFILE_IDS`) and any discovered custom docs.
 */
export function loadProfileTargets(
  globalRoot: string,
  customDocs: readonly CustomProfileDoc[] = []
): Partial<Record<string, SkillTargetFilter>> {
  const out: Partial<Record<string, SkillTargetFilter>> = {};
  for (const id of PROFILE_IDS) {
    const file = profilePath(globalRoot, id);
    const raw = readTextFile(file);
    if (raw === null) continue;
    const parsed = parseYamlFrontmatter(raw);
    const targets = parseClientList(parsed.meta.targets, `profile (${file}) targets`);
    const excludeTargets = parseClientList(parsed.meta.excludeTargets, `profile (${file}) excludeTargets`);
    if (targets !== undefined || excludeTargets !== undefined) {
      out[id] = {
        ...(targets !== undefined ? { targets } : {}),
        ...(excludeTargets !== undefined ? { excludeTargets } : {}),
      };
    }
  }
  for (const doc of customDocs) {
    if (doc.targets !== undefined || doc.excludeTargets !== undefined) {
      out[doc.id] = {
        ...(doc.targets !== undefined ? { targets: doc.targets } : {}),
        ...(doc.excludeTargets !== undefined ? { excludeTargets: doc.excludeTargets } : {}),
      };
    }
  }
  return out;
}

/**
 * Reads the global profile Markdown documents (`PROFILE_IDS`) from `globalRoot`, stripping any
 * optional YAML frontmatter before checking {@link meaningfulText}.
 *
 * Missing files or files that still contain only Onesetup's starter template text
 * count as empty strings (`''`).
 *
 * @param globalRoot - Path to the global `.agents` folder (typically `~/.agents`).
 * @returns Object mapping each {@link ProfileDocId} to its user-written text (or `''`).
 */
export function loadProfile(globalRoot: string): Record<ProfileDocId, string> {
  return Object.fromEntries(
    PROFILE_IDS.map((id) => {
      const file = profilePath(globalRoot, id);
      const parsed = parseYamlFrontmatter(readTextFile(file) ?? '');
      return [id, meaningfulText(parsed.body)];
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
  const skillTargets = new Map<string, SkillTargetFilter>();
  // A pointer file must lead to a folder inside the repository, like a real link would have to.
  if (workspaceBoundary && skillsDir !== path.join(canonicalRoot, 'skills')) assertReadInside(skillsDir, workspaceBoundary);
  if (sharedFolderExists(skillsDir)) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (ignoredDirs.has(entry.name)) continue;
      // Accept symlinks to skill folders as well as normal directories.
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const dir = path.join(skillsDir, entry.name);
      if (workspaceBoundary) assertReadInside(dir, workspaceBoundary);
      const skillMd = path.join(dir, 'SKILL.md');
      if (fs.existsSync(skillMd)) {
        skills.set(entry.name, dir);
        const parsed = parseYamlFrontmatter(readTextFile(skillMd) ?? '');
        const targets = parseClientList(parsed.meta.targets, `skill (${skillMd}) targets`);
        const excludeTargets = parseClientList(parsed.meta.excludeTargets, `skill (${skillMd}) excludeTargets`);
        if (targets !== undefined || excludeTargets !== undefined) {
          skillTargets.set(entry.name, {
            ...(targets !== undefined ? { targets } : {}),
            ...(excludeTargets !== undefined ? { excludeTargets } : {}),
          });
        }
      }
    }
  }

  const customProfileDocs = scope === 'global' ? discoverCustomDocs(canonicalRoot, 'global', null) : [];
  const customDocIds = customProfileDocs.map((d) => d.id);
  const settings = resolveSettings(config, customDocIds);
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
    profileTargets: scope === 'global' ? loadProfileTargets(canonicalRoot, customProfileDocs) : {},
    customProfileDocs,
    skillsDir,
    skills,
    skillTargets,
    scopedRules: loadScopedRules(canonicalRoot, workspaceBoundary),
    mcpRegistry: loadMcpRegistry(canonicalRoot),
    hooksManifest: loadHooksManifest(canonicalRoot),
    subagents: loadSubagents(canonicalRoot, workspaceBoundary),
    commands: loadCommands(canonicalRoot, workspaceBoundary),
    permissions: loadPermissions(canonicalRoot),
  };
}
