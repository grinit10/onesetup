/**
 * Desktop backend service layer for Onesetup.
 *
 * In plain terms, this file is the "workhorse" behind every screen in the Electron app.
 * Whenever a button, toggle, or editor in the React UI calls `window.onesetupApi.*`,
 * `main.ts` routes that call to a function in this module.
 *
 * How it fits into Onesetup:
 * - Wraps the core `onesetup` engine (`runSync`, `runInit`, `runDoctor`, `runHandoff`,
 *   `runSwitch`, `runMemory`, `runRestore`, etc.) in plain-object calls suitable for IPC.
 * - Accepts optional `home`, `workspace`, `platform`, and `env` overrides on every function
 *   so tests can run against temporary folders without touching the real user profile.
 *
 * Important safety rules and quirks:
 * - Fault tolerance (`orElse`): Dashboard and Memory pages still open even if a config JSON
 *   file is malformed; `Doctor` reports the syntax problem separately instead of crashing the UI.
 * - Undoable deletes (`planChange`): Deleting an MCP server or subagent runs through
 *   `createScopePlan`, saving a snapshot in `.agents/.backups/` so the change can be undone.
 * - Path & filename guards: `readSkill` refuses anything not named `SKILL.md`, `readBackupFile`
 *   verifies the path stays inside `.agents/.backups/`, and `deleteSubagent` validates filenames.
 * - Preserving CLI-only fields: `upsertMcpServer` keeps hidden `native` and `headers` fields
 *   that the GUI form does not expose, and rule/memory saves normalize CRLF (`\r\n`) to LF (`\n`).
 */

import {
  ALL_ADAPTERS,
  assertResolvesInside,
  atomicWriteFile,
  canMergeMarkdown,
  createScopePlan,
  discoverCustomDocs,
  findExecutable,
  getClientPaths,
  hasDesktopApp,
  changeContext,
  contextSwitchNames,
  getContextSavings as readContextSavings,
  isDirectory,
  isInitialized,
  isInside,
  listSwitchTargets,
  isSafeFileName,
  openDesktopApp,
  openTerminal,
  parseFrontmatter,
  readContextSettings,
  readBackupManifest,
  restoreBackupFile as restoreFile,
  readJsonFile,
  readTextIfFile,
  renderFrontmatter,
  getRulesPreview,
  runAudit,
  runAutoCapture,
  runDetect,
  runDoctor,
  getConfigPath,
  editJsonSection,
  getWatchStatus,
  MEMORY_TARGETS,
  MEMORY_TARGET_LABELS,
  PROFILE_FILES,
  PROFILE_IDS,
  PROFILE_LABELS,
  PROFILE_TEMPLATES,
  resolveSettings,
  runMemory,
  setWatchEnabled,
  setWatchedWorkspace,
  startBackgroundWatcher,
  stopBackgroundWatcher,
  syncEverything,
  runHandoff,
  runInit,
  runRestore,
  runSessions,
  runSwitch,
  runSync,
  uniquePath,
  type AuditResult,
  type AutoCaptureResult,
  type ClientId,
  type DetectedClient,
  type DoctorResult,
  type HookManifestEntry,
  type HooksManifest,
  type InstructionPart,
  type MemoryResult,
  type MemoryTargetId,
  type OnesetupConfig,
  type ProfileDocId,
  type WatchStatus,
  type WatchOptions,
  type InitResult,
  type McpRegistry,
  type McpServerDef,
  type RestoreResult,
  type Scope,
  type SessionInfo,
  type SwitchResult,
  type SwitchTarget,
  type SyncResult,
} from 'onesetup';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** Only local counts are returned to the renderer. The app never accepts a stats file path. */
export function getContextSavings(opts: Pick<BaseServiceOpts, 'home' | 'platform' | 'env'> = {}) {
  return readContextSavings(opts);
}

/** Reads which context optimization parts and command groups are on. Context settings are user-level only. */
export function getContextSettings(opts: Pick<BaseServiceOpts, 'home' | 'platform' | 'env'> = {}) {
  return readContextSettings({ ...opts, workspace: opts.home ?? os.homedir() });
}

const CODEX_APP = { label: 'Codex', scheme: 'codex', macName: 'Codex' } as const;

/**
 * Opens Codex CLI (in a new terminal window) or the Codex desktop app so the user can run `/hooks`
 * and approve the Onesetup hooks natively.
 */
export function openCodexForHooks(opts: Pick<BaseServiceOpts, 'home' | 'platform' | 'env'> = {}): { launched: 'cli' | 'app' | 'none' } {
  const home = opts.home ?? os.homedir();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const codexExe = findExecutable('codex', env, home);
  if (codexExe) {
    openTerminal({ file: codexExe, args: [], cwd: home }, env);
    return { launched: 'cli' };
  }
  if (hasDesktopApp(CODEX_APP, { home, platform })) {
    openDesktopApp(CODEX_APP, platform);
    return { launched: 'app' };
  }
  return { launched: 'none' };
}

/**
 * Turns one context setting on or off. `name` is `enabled` for the main switch, or one of the names that
 * `onesetup context enable` accepts (`shell`, `native`, `metrics`, `auto-mode`, agent IDs, or command groups).
 * Anything else is rejected before it reaches the settings file.
 */
export async function setContextSetting(
  opts: Pick<BaseServiceOpts, 'home' | 'platform' | 'env'> & { name: string; enabled: boolean },
) {
  const { name, enabled, ...paths } = opts;
  if (typeof enabled !== 'boolean') throw new Error('Choose on or off.');
  const master = name === 'enabled';
  if (!master && !contextSwitchNames().includes(name)) throw new Error(`Unknown context setting: ${String(name)}`);
  const pathOptions = { ...paths, workspace: paths.home ?? os.homedir() };
  const result = await changeContext({
    subcommand: master ? (enabled ? 'on' : 'off') : (enabled ? 'enable' : 'disable'),
    value: master ? '' : name, clientsArg: '', dryRun: false, diff: false, scope: 'global',
  }, pathOptions);
  return { settings: readContextSettings(pathOptions), messages: result.lines };
}

/**
 * Common scope and environment options accepted by almost every desktop service call.
 *
 * @example
 * { scope: 'workspace', workspace: 'C:/Projects/my-app' }
 */
export interface BaseServiceOpts {
  /** Which Onesetup layer to read or modify: machine-wide (`'global'`) or repo-local (`'workspace'`). */
  scope?: 'global' | 'workspace';
  /** Repository folder path used when `scope === 'workspace'` (defaults to `process.cwd()`). */
  workspace?: string;
  /** Override for the user's home folder, mainly used in tests (defaults to `os.homedir()`). */
  home?: string;
  /** Override for OS platform detection, mainly used in tests (defaults to `process.platform`). */
  platform?: NodeJS.Platform;
  /** Override for environment variables, mainly used in tests (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
}

/**
 * Summary counts of what is currently configured in one Onesetup scope (`global` or `workspace`).
 */
export interface SetupCounts {
  /** Character count of the scope's canonical rules file (`AGENTS.md`). */
  rulesChars: number;
  /** Number of valid skill folders (directories containing a `SKILL.md`). */
  skills: number;
  /** Number of entries in `mcp.json`. */
  mcpServers: number;
  /** Number of hook entries in `hooks.manifest.json`. */
  hooks: number;
  /** Number of subagent markdown files in `subagents/*.md`. */
  subagents: number;
}

/**
 * Complete snapshot rendered by the desktop Home/Dashboard page.
 */
export interface DashboardData {
  /** Resolved user home directory. */
  home: string;
  /** Active OS platform identifier (for example, `'win32'`, `'darwin'`, `'linux'`). */
  platform: NodeJS.Platform;
  /** Absolute path of the currently selected repository folder. */
  workspace: string;
  /** Whether `~/.agents/` has been initialized. */
  globalInitialized: boolean;
  /** Whether `<workspace>/.agents/` has been initialized. */
  workspaceInitialized: boolean;
  /** Path to the canonical global root (`~/.agents`). */
  globalRoot: string;
  /** Path to the canonical workspace root (`<workspace>/.agents`). */
  workspaceRoot: string;
  /** All supported AI coding clients and whether each is installed on this machine. */
  clients: DetectedClient[];
  /** Per-client feature support matrix (rules, skills, MCP, hooks, subagents, global, workspace). */
  capabilities: Record<ClientId, {
    rules: boolean;
    skills: boolean;
    mcp: boolean;
    hooks: boolean;
    subagents: boolean;
    global: boolean;
    workspace: boolean;
  }>;
  /** Dry-run sync check showing whether clients are currently in sync or have drift/conflicts. */
  check: SyncResult;
  /** Diagnostic checks covering symlinks, configs, and broken files. */
  doctor: DoctorResult;
  /** Item counts inside the active scope. */
  counts: SetupCounts;
  /** What the global setup adds to a workspace. Null in the global scope. */
  inherited: SetupCounts | null;
  /** Client IDs explicitly enabled in the active scope's `config.json`. */
  configuredClients: ClientId[];
}

/**
 * A canonical skill folder discovered under `<canonicalRoot>/skills/<name>/` along with
 * whether each supported AI client's skills folder links to it.
 */
export interface SkillEntry {
  /** Folder name of the skill (for example, `'playwright-cli'`). */
  name: string;
  /** Absolute path to the skill directory. */
  path: string;
  /** Absolute path to the skill's `SKILL.md` file. */
  skillMdPath: string;
  /** `description` field parsed from `SKILL.md` frontmatter, or `''` if absent. */
  description: string;
  /** Link status for each client that supports skills in the active scope. */
  clientLinks: Array<{ clientId: ClientId; linked: boolean; targetPath: string }>;
}

/**
 * A canonical subagent definition loaded from `<canonicalRoot>/subagents/*.md`.
 */
export interface SubagentItem {
  /** Display name from frontmatter (falls back to the filename without `.md`). */
  name: string;
  /** Short description of when agents should delegate to this subagent. */
  description: string;
  /** When `true`, the subagent is intended for read-only inspection without editing files. */
  readonly: boolean;
  /** Markdown instruction body below the frontmatter block. */
  body: string;
  /** Absolute path to the `.md` file on disk. */
  filePath: string;
}

/**
 * One timestamped backup snapshot folder stored under `.agents/.backups/<timestamp>/`.
 */
export interface BackupEntry {
  /** Folder timestamp name (for example, `'2026-04-01T12-30-00-000Z'`). */
  timestamp: string;
  /** Absolute path to this snapshot directory. */
  path: string;
  /** The whole run can be undone, because it recorded where everything came from. */
  restorable: boolean;
  /** Individual backed-up files inside this snapshot (excluding `manifest.json`). */
  files: Array<{
    /** Base filename (for example, `'CLAUDE.md'`). */
    name: string;
    /** Path relative to the snapshot directory using forward slashes. */
    relPath: string;
    /** Absolute path to the backed-up copy on disk. */
    fullPath: string;
    /** File size in bytes. */
    size: number;
    /** Last-modified timestamp as an ISO string. */
    mtime: string;
    /** Original file path before Onesetup modified it, or `null` if no manifest entry matches. */
    guessedTarget: string | null;
  }>;
}

/** Writes pretty-printed JSON atomically with owner-only permissions (`0600`) because configs may hold tokens. */
function writeJson(filePath: string, data: unknown): void {
  atomicWriteFile(filePath, JSON.stringify(data, null, 2) + '\n', 0o600);
}

/**
 * Runs `fn()` and returns `fallback(errorMessage)` if it throws.
 *
 * The dashboard must still open when a config file is broken; Doctor reports the actual problem.
 */
function orElse<T>(fn: () => T, fallback: (message: string) => T): T {
  try {
    return fn();
  } catch (err) {
    return fallback(err instanceof Error ? err.message : String(err));
  }
}

/** Resolves either `~/.agents` (global) or `<workspace>/.agents` (workspace). */
function getCanonicalRoot(opts: BaseServiceOpts): string {
  const home = opts.home || os.homedir();
  const workspace = opts.workspace || process.cwd();
  const paths = getClientPaths({ home, platform: opts.platform, env: opts.env, workspace });
  return opts.scope === 'workspace' ? paths.canonical.workspaceRoot : paths.canonical.globalRoot;
}

/**
 * Folders whose contents the desktop window shows: the global `~/.agents/`, and for a workspace
 * the repository folder (for `AGENTS.md`) and its `.agents/`.
 *
 * @example
 * getChangeRoots({ workspace: '/repo' });
 * // => { globalRoot: '/home/ada/.agents', workspace: '/repo', workspaceRoot: '/repo/.agents' }
 */
export function getChangeRoots(opts: BaseServiceOpts = {}): {
  globalRoot: string;
  workspace: string;
  workspaceRoot: string;
  codexConfigDir: string;
  codexConfigFile: string;
} {
  const home = opts.home ?? os.homedir();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const workspace = path.resolve(opts.workspace || process.cwd());
  const paths = getClientPaths({ home, platform, env, workspace });
  return {
    globalRoot: getCanonicalRoot({ ...opts, scope: 'global' }),
    workspace,
    workspaceRoot: getCanonicalRoot({ ...opts, workspace, scope: 'workspace' }),
    codexConfigDir: path.dirname(paths.codex.global.configToml),
    codexConfigFile: path.basename(paths.codex.global.configToml),
  };
}

/**
 * Creates a backup-backed file plan for destructive GUI edits (like deleting an MCP server or subagent).
 *
 * Changes to the canonical files go through a backup, so they can be undone from the Backups page.
 */
function planChange(opts: BaseServiceOpts, command: string): ReturnType<typeof createScopePlan> {
  return createScopePlan({
    scope: opts.scope ?? 'global',
    command,
    canonicalRoot: getCanonicalRoot(opts),
    workspace: opts.workspace || process.cwd(),
    platform: opts.platform || process.platform,
  });
}

/** Resolves the canonical rules file (`~/.agents/AGENTS.md` for global, `<workspace>/AGENTS.md` for workspace). */
function getRulesFilePath(opts: BaseServiceOpts): string {
  const home = opts.home || os.homedir();
  const workspace = opts.workspace || process.cwd();
  const paths = getClientPaths({ home, platform: opts.platform, env: opts.env, workspace });
  return opts.scope === 'workspace'
    ? paths.canonical.workspaceAgentsMd
    : path.join(paths.canonical.globalRoot, 'AGENTS.md');
}

/** Counts subdirectories in `dirPath` that actually contain a `SKILL.md` file. */
function countDirEntries(dirPath: string): number {
  if (!isDirectory(dirPath)) return 0;
  return fs.readdirSync(dirPath, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(dirPath, e.name, 'SKILL.md'))).length;
}

/** Counts rules, skills, MCP servers, hooks, and subagents stored directly inside one scope. */
function countSetup(opts: BaseServiceOpts): SetupCounts {
  const canonicalRoot = getCanonicalRoot(opts);
  const rulesPath = getRulesFilePath(opts);
  const mcpReg = orElse(
    () => readJsonFile<McpRegistry>(path.join(canonicalRoot, 'mcp.json'), { servers: {} }),
    () => ({ servers: {} })
  );
  const hooksReg = orElse(
    () => readJsonFile<HooksManifest>(path.join(canonicalRoot, 'hooks.manifest.json'), { hooks: [] }),
    () => ({ hooks: [] })
  );
  const subagentsDir = path.join(canonicalRoot, 'subagents');
  return {
    rulesChars: readTextIfFile(rulesPath)?.length ?? 0,
    skills: countDirEntries(path.join(canonicalRoot, 'skills')),
    mcpServers: Object.keys(mcpReg.servers || {}).length,
    hooks: (hooksReg.hooks || []).length,
    subagents: isDirectory(subagentsDir) ? fs.readdirSync(subagentsDir).filter((f) => f.endsWith('.md')).length : 0,
  };
}

/**
 * Loads everything needed to render the Home/Dashboard screen for the selected scope and workspace.
 *
 * Runs client detection, a quiet dry-run sync check (if the active scope is initialized), and `runDoctor`.
 * If `config.json` or `mcp.json` is corrupted, broken pieces fall back safely so the UI still renders
 * and Doctor can show the exact file error.
 *
 * @example
 * const data = getDashboard({ scope: 'workspace', workspace: 'C:/Projects/braid' });
 * console.log(data.check.inSync, data.counts.skills);
 */
export function getDashboard(opts: BaseServiceOpts = {}): DashboardData {
  const home = opts.home || os.homedir();
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const workspace = path.resolve(opts.workspace || process.cwd());
  const scope = opts.scope || 'global';

  const paths = getClientPaths({ home, platform, env, workspace });
  const globalInitialized = isInitialized(paths.canonical.globalRoot);
  const workspaceInitialized = isInitialized(paths.canonical.workspaceRoot);

  const clients = runDetect({ home, platform, env, workspace, quiet: true });
  const capabilities = Object.fromEntries(
    ALL_ADAPTERS.map((a) => [a.id, a.capabilities])
  ) as DashboardData['capabilities'];

  const activeScopeInit = scope === 'workspace' ? workspaceInitialized : globalInitialized;
  const emptyCheck: SyncResult = {
    inSync: true,
    changes: [],
    conflicts: [],
    warnings: [],
    notes: [],
    backups: [],
    syncedAdapters: {},
    exitCode: 0,
  };
  const check = activeScopeInit
    ? orElse(
        () => runSync({ scope, check: true, home, platform, env, workspace, quiet: true }),
        (message) => ({ ...emptyCheck, inSync: false, conflicts: [message], exitCode: 1 })
      )
    : emptyCheck;

  const doctor = runDoctor({ home, platform, env, workspace, quiet: true });

  const fullOpts = { ...opts, home, platform, env, workspace };
  const canonicalRoot = getCanonicalRoot({ ...fullOpts, scope });
  const cfg = orElse(
    () => readJsonFile<{ clients?: ClientId[] }>(getConfigPath(canonicalRoot), {}),
    (): { clients?: ClientId[] } => ({})
  );

  return {
    home,
    platform,
    workspace,
    globalInitialized,
    workspaceInitialized,
    globalRoot: paths.canonical.globalRoot,
    workspaceRoot: paths.canonical.workspaceRoot,
    clients,
    capabilities,
    check,
    doctor,
    counts: countSetup({ ...fullOpts, scope }),
    inherited: scope === 'workspace' ? countSetup({ ...fullOpts, scope: 'global' }) : null,
    configuredClients: cfg.clients || [],
  };
}

/**
 * Runs a Onesetup sync (or dry-run preview) across the chosen scope and clients.
 *
 * @example
 * // Preview changes without writing to disk:
 * const preview = syncNow({ scope: 'global', dryRun: true });
 *
 * @param opts Scope, client filter (`clientsArg`), and `dryRun` flag.
 */
export function syncNow(
  opts: BaseServiceOpts & { dryRun?: boolean; clientsArg?: string; scopeAll?: Scope } = {}
): SyncResult {
  return runSync({
    scope: opts.scopeAll || opts.scope || 'all',
    clientsArg: opts.clientsArg || '',
    dryRun: Boolean(opts.dryRun),
    diff: Boolean(opts.dryRun),
    home: opts.home || os.homedir(),
    platform: opts.platform || process.platform,
    env: opts.env || process.env,
    workspace: opts.workspace || process.cwd(),
    quiet: true,
  });
}

/** Appends reviewed plain Markdown from a current conflict, then syncs its adapter with normal ownership checks. */
export function mergeTextConflict(opts: BaseServiceOpts & { message: string }): { resolved: boolean; warnings: string[] } {
  const { home, platform, env, workspace, scope = 'global' } = opts;
  if (scope !== 'global' && scope !== 'workspace') throw new Error('Choose one setup to merge.');
  const check = runSync({ home, platform, env, workspace, scope, check: true, quiet: true });
  const conflict = check.conflictDetails?.find((detail) => detail.message === opts.message && detail.kind === 'text');
  if (!conflict?.autoMerge || !conflict.clientId) {
    throw new Error('This conflict has changed or requires a manual merge. Refresh Home and compare the files.');
  }

  const boundary = scope === 'workspace' ? workspace || process.cwd() : home || os.homedir();
  assertResolvesInside(conflict.sourcePath, boundary);
  assertResolvesInside(conflict.clientPath, boundary);
  const plan = planChange(opts, 'merge text conflict');
  const clientText = plan.read(conflict.clientPath);
  const shared = plan.read(conflict.sourcePath) ?? '';
  const incoming = clientText?.replace(/^\uFEFF/, '');
  if (!incoming?.trim() || !canMergeMarkdown(incoming) || shared.includes('\0') || shared.includes('\uFFFD')) {
    throw new Error('These files require a manual merge. Compare them from Home.');
  }
  const separator = shared.length === 0 || shared.endsWith('\n\n') ? '' : shared.endsWith('\n') ? '\n' : '\n\n';
  plan.writeText(conflict.sourcePath, shared + separator + incoming, 'shared Markdown');
  plan.apply();

  try {
    const result = syncNow({ home, platform, env, workspace, scope, clientsArg: conflict.clientId });
    return { resolved: !result.conflicts.includes(conflict.message), warnings: result.warnings };
  } catch (err) {
    throw new Error(`The merge was saved and backed up, but syncing failed. ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

/**
 * Initializes the canonical `.agents` directory for `'global'` or `'workspace'` scope.
 *
 * Optionally imports existing rules, skills, or MCP servers already configured in installed clients.
 */
export function initScope(
  opts: BaseServiceOpts & { importExisting?: boolean; clientsArg?: string; force?: boolean } = {}
): InitResult {
  return runInit({
    scope: opts.scope || 'global',
    clientsArg: opts.clientsArg || '',
    ...(opts.importExisting ? { importExisting: true } : {}),
    force: Boolean(opts.force),
    home: opts.home || os.homedir(),
    platform: opts.platform || process.platform,
    env: opts.env || process.env,
    workspace: opts.workspace || process.cwd(),
    quiet: true,
  });
}

/** Reads the canonical `mcp.json` registry for the selected scope and returns its server map. */
export function getMcpServers(opts: BaseServiceOpts = {}): Record<string, McpServerDef> {
  const root = getCanonicalRoot(opts);
  const reg = readJsonFile<McpRegistry>(path.join(root, 'mcp.json'), { version: 1, servers: {} });
  return reg.servers || {};
}

/**
 * Adds or updates an MCP server entry in `mcp.json`.
 *
 * Sanitizes the server ID to safe characters (`[a-zA-Z0-9._-]`) and preserves hidden fields
 * (`native` and remote `headers`) from an existing entry if the UI editor did not resend them.
 *
 * @example
 * upsertMcpServer({
 *   scope: 'global',
 *   id: 'github',
 *   def: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], enabled: true },
 * });
 *
 * @throws {Error} When the sanitized server ID is empty.
 */
/** Prototype-polluting or path-traversal keys rejected for MCP server IDs. */
const FORBIDDEN_SERVER_IDS = new Set(['.', '..', '__proto__', 'constructor', 'prototype']);

/** Ensures a workspace-scoped write stays inside the workspace even when a target is a symlink. */
function assertWorkspaceWrite(opts: BaseServiceOpts, target: string): void {
  if (opts.scope === 'workspace') {
    assertResolvesInside(target, path.resolve(opts.workspace || process.cwd()));
  }
}

/** Ensures an MCP server ID is non-empty and cannot pollute object prototypes or act as `.` / `..`. */
function assertSafeServerId(id: string): void {
  if (!id || FORBIDDEN_SERVER_IDS.has(id)) {
    throw new Error(`Invalid MCP server ID ${JSON.stringify(id)}.`);
  }
}

export function upsertMcpServer(
  opts: BaseServiceOpts & { id: string; def: McpServerDef }
): Record<string, McpServerDef> {
  const cleanId = opts.id.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!cleanId) throw new Error('Server ID cannot be empty.');
  assertSafeServerId(cleanId);
  const root = getCanonicalRoot(opts);
  const mcpPath = path.join(root, 'mcp.json');
  assertWorkspaceWrite(opts, mcpPath);
  const reg = readJsonFile<McpRegistry>(mcpPath, { version: 1, servers: {} });
  const servers = reg.servers || {};
  const previous = Object.hasOwn(servers, cleanId) ? servers[cleanId] : undefined;
  const next: McpServerDef = { ...opts.def };
  // The editor does not show these fields, so carry them over instead of silently dropping them.
  if (previous?.native && !next.native) next.native = previous.native;
  if (previous && 'url' in previous && 'url' in next && previous.headers && !next.headers) next.headers = previous.headers;
  reg.servers = { ...servers, [cleanId]: next };
  writeJson(mcpPath, reg);
  return reg.servers;
}

/**
 * Enables or disables an existing MCP server in `mcp.json`.
 *
 * @throws {Error} When no server with `opts.id` exists in `mcp.json`.
 */
export function toggleMcpServer(
  opts: BaseServiceOpts & { id: string; enabled: boolean }
): Record<string, McpServerDef> {
  assertSafeServerId(opts.id);
  const root = getCanonicalRoot(opts);
  const mcpPath = path.join(root, 'mcp.json');
  assertWorkspaceWrite(opts, mcpPath);
  const reg = readJsonFile<McpRegistry>(mcpPath, { version: 1, servers: {} });
  const existing = reg.servers && Object.hasOwn(reg.servers, opts.id) ? reg.servers[opts.id] : undefined;
  if (!existing) throw new Error(`MCP server "${opts.id}" not found.`);
  reg.servers[opts.id] = { ...existing, enabled: opts.enabled };
  writeJson(mcpPath, reg);
  return reg.servers;
}

/**
 * Removes an MCP server from `mcp.json` using a backup-backed plan so it can be restored later.
 */
export function deleteMcpServer(opts: BaseServiceOpts & { id: string }): Record<string, McpServerDef> {
  assertSafeServerId(opts.id);
  const root = getCanonicalRoot(opts);
  const mcpPath = path.join(root, 'mcp.json');
  assertWorkspaceWrite(opts, mcpPath);
  const reg = readJsonFile<McpRegistry>(mcpPath, { version: 1, servers: {} });
  const current = reg.servers || {};
  if (!Object.hasOwn(current, opts.id)) return current;
  const servers = { ...current };
  delete servers[opts.id];
  const plan = planChange(opts, `delete MCP server ${opts.id}`);
  plan.writeText(mcpPath, JSON.stringify({ ...reg, servers }, null, 2) + '\n', 'mcp.json');
  plan.apply();
  return servers;
}

/** Reads the canonical rules file plus the per-client rendered previews (re-exported from `onesetup`). */
export const getRules = getRulesPreview;

/**
 * Saves the canonical rules file (`~/.agents/AGENTS.md` or `<workspace>/AGENTS.md`) with LF line endings.
 */
export function saveRules(opts: BaseServiceOpts & { content: string }): { filePath: string; saved: boolean } {
  const filePath = getRulesFilePath(opts);
  assertWorkspaceWrite(opts, filePath);
  atomicWriteFile(filePath, opts.content.replace(/\r\n/g, '\n'));
  return { filePath, saved: true };
}

/**
 * Lists all skills in `<canonicalRoot>/skills/` and checks whether each supported AI client's
 * skills folder has a valid symlink/junction pointing to each skill.
 */
export function getSkills(opts: BaseServiceOpts = {}): SkillEntry[] {
  const home = opts.home || os.homedir();
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const workspace = opts.workspace || process.cwd();
  const paths = getClientPaths({ home, platform, env, workspace });
  const root = getCanonicalRoot({ ...opts, home, platform, env, workspace });
  const skillsDir = path.join(root, 'skills');
  if (!isDirectory(skillsDir)) return [];

  const linkTargets: Array<{ clientId: ClientId; dir: string }> =
    opts.scope === 'workspace'
      ? [
          { clientId: 'claude-code', dir: paths['claude-code'].workspace.skills },
          { clientId: 'cursor', dir: paths.cursor.workspace.skills },
          { clientId: 'copilot', dir: paths.copilot.workspace.skills },
        ]
      : [
          { clientId: 'antigravity', dir: paths.antigravity.global.skills },
          { clientId: 'claude-code', dir: paths['claude-code'].global.skills },
          { clientId: 'codex', dir: paths.codex.global.skills },
          { clientId: 'cursor', dir: paths.cursor.global.skills },
          { clientId: 'copilot', dir: paths.copilot.global.skills },
          { clientId: 'opencode', dir: paths.opencode.global.skills },
          { clientId: 'hermes', dir: paths.hermes.global.skills },
        ];

  const entries: SkillEntry[] = [];
  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const skillPath = path.join(skillsDir, entry.name);
    const skillMdPath = path.join(skillPath, 'SKILL.md');
    const text = readTextIfFile(skillMdPath);
    if (text === null) continue;
    const parsed = parseFrontmatter(text);
    const clientLinks = linkTargets.map((lt) => {
      const targetPath = path.join(lt.dir, entry.name);
      let linked = false;
      try {
        // Resolve both paths through realpathSync + lowercase so Windows junctions and case differences still match.
        if (fs.lstatSync(targetPath).isSymbolicLink() && fs.existsSync(targetPath)) {
          linked = path.resolve(fs.realpathSync(targetPath)).toLowerCase() === path.resolve(skillPath).toLowerCase();
        }
      } catch {
        linked = false;
      }
      return { clientId: lt.clientId, linked, targetPath };
    });
    entries.push({
      name: entry.name,
      path: skillPath,
      skillMdPath,
      description: String(parsed.meta.description || ''),
      clientLinks,
    });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Reads the contents of a `SKILL.md` file inside a canonical `.agents/skills/` directory.
 *
 * @throws {Error} When `skillMdPath` is not named `SKILL.md` or resolves outside `.agents/skills/`.
 */
export function readSkill(opts: BaseServiceOpts & { skillMdPath: string }): string {
  if (path.basename(opts.skillMdPath) !== 'SKILL.md') throw new Error('Access denied: only SKILL.md files can be read.');
  const resolved = path.resolve(opts.skillMdPath);
  const allowedDirs = opts.scope
    ? [path.join(getCanonicalRoot(opts), 'skills')]
    : [
        path.join(getCanonicalRoot({ ...opts, scope: 'global' }), 'skills'),
        path.join(getCanonicalRoot({ ...opts, scope: 'workspace' }), 'skills'),
      ];
  const matchedDir = allowedDirs.find((dir) => isInside(resolved, dir));
  if (!matchedDir) throw new Error('Access denied: skill file must reside inside .agents/skills.');
  if (!fs.existsSync(resolved)) return '';
  assertResolvesInside(resolved, matchedDir);
  if (!isInside(fs.realpathSync(resolved), fs.realpathSync(matchedDir))) {
    throw new Error('Access denied: skill file resolves outside .agents/skills.');
  }
  return fs.readFileSync(resolved, 'utf8');
}

/**
 * Creates a new canonical skill directory (`skills/<slug>/SKILL.md`) with YAML frontmatter.
 *
 * @example
 * createSkill({
 *   scope: 'global',
 *   name: 'Release Checklist',
 *   description: 'Steps before tagging a release',
 *   body: '# Release Checklist\n\n1. Run tests.',
 * });
 * // Creates ~/.agents/skills/release-checklist/SKILL.md
 *
 * @throws {Error} If the name produces an empty slug or a skill with that slug already exists.
 */
export function createSkill(
  opts: BaseServiceOpts & { name: string; description: string; body: string }
): SkillEntry[] {
  const slug = opts.name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
  if (!slug) throw new Error('Skill name must contain letters or digits.');
  const root = getCanonicalRoot(opts);
  const skillDir = path.join(root, 'skills', slug);
  if (fs.existsSync(skillDir)) throw new Error(`A skill called "${slug}" already exists.`);
  const md = renderFrontmatter(
    { name: slug, description: opts.description.trim() || `Skill instructions for ${slug}` },
    opts.body.trim() || `# ${slug}\n\nDescribe steps here.`
  );
  const target = path.join(skillDir, 'SKILL.md');
  assertWorkspaceWrite(opts, target);
  atomicWriteFile(target, md);
  return getSkills(opts);
}

/**
 * Loads lifecycle hooks from `hooks.manifest.json` and subagent markdown files from `subagents/*.md`.
 */
export function getHooksAndSubagents(opts: BaseServiceOpts = {}): {
  hooks: HookManifestEntry[];
  subagents: SubagentItem[];
} {
  const root = getCanonicalRoot(opts);
  const hooksReg = readJsonFile<HooksManifest>(path.join(root, 'hooks.manifest.json'), { version: 1, hooks: [] });
  const subagentsDir = path.join(root, 'subagents');
  const subagents: SubagentItem[] = [];
  if (isDirectory(subagentsDir)) {
    for (const f of fs.readdirSync(subagentsDir)) {
      if (!f.endsWith('.md')) continue;
      const fp = path.join(subagentsDir, f);
      const text = readTextIfFile(fp);
      if (text === null) continue;
      const parsed = parseFrontmatter(text);
      subagents.push({
        name: String(parsed.meta.name || f.replace(/\.md$/, '')),
        description: String(parsed.meta.description || ''),
        // Default to read-only unless frontmatter explicitly sets `readonly: false`.
        readonly: parsed.meta.readonly !== false,
        body: parsed.body,
        filePath: fp,
      });
    }
  }
  return {
    hooks: hooksReg.hooks || [],
    subagents: subagents.sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Enables or disables a hook entry in `hooks.manifest.json` by its `id`. */
export function toggleHook(
  opts: BaseServiceOpts & { id: string; enabled: boolean }
): HookManifestEntry[] {
  const root = getCanonicalRoot(opts);
  const manifestPath = path.join(root, 'hooks.manifest.json');
  assertWorkspaceWrite(opts, manifestPath);
  const reg = readJsonFile<HooksManifest>(manifestPath, { version: 1, hooks: [] });
  reg.hooks = (reg.hooks || []).map((h) => (h.id === opts.id ? { ...h, enabled: opts.enabled } : h));
  writeJson(manifestPath, reg);
  return reg.hooks;
}

/**
 * Creates or updates a subagent markdown definition under `subagents/`.
 *
 * If a subagent with the same name already exists (even if its `.md` filename differs from its
 * frontmatter `name`), that existing file is updated in place so duplicate files never break sync.
 *
 * @throws {Error} When the sanitized subagent name is empty.
 */
export function saveSubagent(
  opts: BaseServiceOpts & { name: string; description: string; readonly: boolean; body: string }
): SubagentItem[] {
  const slug = opts.name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
  if (!slug) throw new Error('Subagent name cannot be empty.');
  const root = getCanonicalRoot(opts);
  // The file can have another name than the subagent. Two files for one subagent would stop every sync.
  const known = getHooksAndSubagents(opts).subagents;
  const existing = known.find((s) => s.name === opts.name.trim()) ?? known.find((s) => s.name.toLowerCase() === slug);
  const filePath = existing?.filePath ?? uniquePath(path.join(root, 'subagents'), slug, '.md');
  assertWorkspaceWrite(opts, filePath);
  const md = renderFrontmatter({ name: existing?.name ?? slug, description: opts.description.trim(), readonly: opts.readonly }, opts.body);
  atomicWriteFile(filePath, md);
  return getHooksAndSubagents(opts).subagents;
}

/**
 * Deletes a subagent `.md` file through a backup-backed plan so it can be restored if needed.
 *
 * @throws {Error} When `opts.name` contains unsafe path characters.
 */
export function deleteSubagent(opts: BaseServiceOpts & { name: string }): SubagentItem[] {
  if (!isSafeFileName(opts.name)) throw new Error(`Invalid subagent name ${JSON.stringify(opts.name)}.`);
  // The displayed name comes from frontmatter and can differ from the file name.
  const match = getHooksAndSubagents(opts).subagents.find((s) => s.name === opts.name);
  if (match) {
    const plan = planChange(opts, `delete subagent ${opts.name}`);
    plan.deleteFile(match.filePath, `subagent ${opts.name}`);
    plan.apply();
  }
  return getHooksAndSubagents(opts).subagents;
}

/**
 * Resolves the active `HANDOFF.md` path for a repository.
 *
 * The active handoff belongs to the repository root, even when the selected folder is a subfolder inside it.
 */
function activeHandoffPath(workspace: string, home: string): string {
  return runHandoff({ workspace, home, quiet: true }).handoffPath ?? path.join(workspace, '.agents', 'memory', 'local', 'HANDOFF.md');
}

/**
 * Reads all workspace and global handoff/memory markdown files plus archived handoff snapshots.
 */
export function getHandoffAndMemory(opts: { workspace?: string; home?: string } = {}): {
  handoff: string;
  decisions: string;
  globalMemory: string;
  globalActive: string;
  sessionLog: string;
  archives: Array<{ name: string; fullPath: string; mtime: string }>;
} {
  const home = opts.home || os.homedir();
  const ws = path.resolve(opts.workspace || process.cwd());
  const readText = (p: string): string => readTextIfFile(p) ?? '';
  const archiveDir = path.join(home, '.agents', 'memory', 'handoffs');
  const archives = isDirectory(archiveDir)
    ? fs
        .readdirSync(archiveDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.md'))
        .map((e) => {
          const fp = path.join(archiveDir, e.name);
          return { name: e.name, fullPath: fp, mtime: fs.statSync(fp).mtime.toISOString() };
        })
        .sort((a, b) => b.name.localeCompare(a.name))
    : [];

  return {
    handoff: readText(activeHandoffPath(ws, home)),
    decisions: readText(path.join(ws, '.agents', 'memory', 'DECISIONS.md')),
    globalMemory: readText(path.join(home, '.agents', 'memory', 'MEMORY.md')),
    globalActive: readText(path.join(home, '.agents', 'memory', 'active-context.md')),
    sessionLog: readText(path.join(ws, '.agents', 'memory', 'local', 'SESSION_LOG.md')),
    archives,
  };
}

/**
 * Writes one of the four editable handoff/memory markdown files (`handoff`, `decisions`,
 * `global-memory`, or `global-active`), normalizing CRLF line endings to LF.
 */
export function saveMemoryFile(opts: {
  kind: 'handoff' | 'decisions' | 'global-memory' | 'global-active';
  content: string;
  workspace?: string;
  home?: string;
}): { savedPath: string } {
  const home = opts.home || os.homedir();
  const ws = path.resolve(opts.workspace || process.cwd());
  let target: string;
  let workspaceBoundary: string | null = null;
  switch (opts.kind) {
    case 'handoff':
      target = activeHandoffPath(ws, home);
      workspaceBoundary = path.resolve(target, '..', '..', '..', '..');
      break;
    case 'decisions':
      target = path.join(ws, '.agents', 'memory', 'DECISIONS.md');
      workspaceBoundary = ws;
      break;
    case 'global-memory':
      target = path.join(home, '.agents', 'memory', 'MEMORY.md');
      break;
    case 'global-active':
      target = path.join(home, '.agents', 'memory', 'active-context.md');
      break;
    default:
      throw new Error(`Unknown memory file kind "${String(opts.kind)}".`);
  }
  if (workspaceBoundary) assertResolvesInside(target, workspaceBoundary);
  atomicWriteFile(target, opts.content.replace(/\r\n/g, '\n'), opts.kind === 'handoff' ? 0o600 : 0o644);
  return { savedPath: target };
}

/** Creates the starter `.agents/memory/` files (`HANDOFF.md`, `DECISIONS.md`, etc.) in the workspace. */
export function initHandoff(opts: { workspace?: string; home?: string } = {}): void {
  runHandoff({
    subcommand: 'init',
    workspace: opts.workspace || process.cwd(),
    home: opts.home || os.homedir(),
    quiet: true,
  });
}

/** Write the handoff from the latest session in the repository. */
export function captureHandoff(
  opts: { workspace?: string; home?: string; env?: NodeJS.ProcessEnv; from?: string } = {}
): { archivedTo: string | null } {
  const res = runHandoff({
    subcommand: 'capture',
    from: opts.from || 'auto',
    workspace: opts.workspace || process.cwd(),
    home: opts.home || os.homedir(),
    env: opts.env || process.env,
    quiet: true,
  });
  return { archivedTo: res.archivedTo ?? null };
}

/** Lists available agent/app targets that the user can hand a session off to. */
export function getSwitchTargets(opts: BaseServiceOpts = {}): SwitchTarget[] {
  return listSwitchTargets({ home: opts.home, env: opts.env });
}

/** The sessions of the selected checkout that can be handed over, newest first (capped at 15). */
export function getSessions(opts: BaseServiceOpts = {}): SessionInfo[] {
  return runSessions({ home: opts.home, env: opts.env, workspace: opts.workspace, limit: 15, quiet: true });
}

/**
 * Hand the work over to another agent, in a new terminal window (or its desktop app).
 *
 * A dry run returns the generated handoff note and exact setup changes without writing anything;
 * passing those back as `reviewed` hands over precisely what the user reviewed.
 *
 * @example
 * const preview = switchAgent({ to: 'claude-code', workspace: 'C:/Projects/braid', dryRun: true });
 * switchAgent({
 *   to: 'claude-code',
 *   workspace: 'C:/Projects/braid',
 *   reviewed: { note: preview.note, diff: preview.diff },
 * });
 */
export function switchAgent(
  opts: BaseServiceOpts & {
    to: string;
    session?: string;
    sync?: boolean;
    open?: boolean;
    /** Open the agent's desktop app instead of its terminal command. */
    app?: boolean;
    dryRun?: boolean;
    reviewed?: { note: string; diff: string };
  }
): SwitchResult {
  return runSwitch({
    to: opts.to,
    session: opts.session,
    sync: opts.sync,
    open: opts.open === false ? 'no' : 'window',
    app: opts.app,
    dryRun: opts.dryRun,
    diff: opts.dryRun,
    reviewed: opts.reviewed,
    home: opts.home,
    platform: opts.platform,
    env: opts.env,
    workspace: opts.workspace,
    quiet: true,
  });
}

/** Checks whether automatic handoff-capture hooks are installed and enabled. */
export function getAutoCapture(opts: BaseServiceOpts = {}): AutoCaptureResult {
  return runAutoCapture({ home: opts.home, env: opts.env, workspace: opts.workspace, quiet: true });
}

/** Turn automatic capture on or off, and bring the agents' hooks in line right away. */
export function setAutoCapture(opts: BaseServiceOpts & { enable: boolean; force?: boolean }): AutoCaptureResult {
  const common = { home: opts.home, env: opts.env, workspace: opts.workspace, quiet: true };
  runAutoCapture({ ...common, enable: opts.enable, force: opts.force });
  runSync({ ...common, scope: 'global' });
  return runAutoCapture(common);
}

/** Runs a security and secret-leak audit across canonical configs and client files. */
export function audit(opts: BaseServiceOpts = {}): AuditResult {
  return runAudit({ scope: 'all', home: opts.home, env: opts.env, workspace: opts.workspace, quiet: true });
}

/** Archives the current `HANDOFF.md` into `~/.agents/memory/handoffs/` with the given slug label. */
export function archiveHandoff(opts: { workspace?: string; home?: string; slug?: string } = {}): { archivedTo: string | null } {
  const res = runHandoff({
    subcommand: 'archive',
    slug: opts.slug || 'session',
    workspace: opts.workspace || process.cwd(),
    home: opts.home || os.homedir(),
    quiet: true,
  });
  return { archivedTo: res.archivedTo ?? null };
}

/**
 * Lists all backup snapshots under `<canonicalRoot>/.backups/`, sorted newest first.
 *
 * Snapshots that include a `manifest.json` are marked `restorable: true` because Onesetup knows
 * the exact original path of every backed-up file.
 *
 * @example
 * const snapshots = listBackups({ scope: 'global' });
 * if (snapshots[0]?.restorable) restoreSnapshot({ scope: 'global', id: snapshots[0].timestamp });
 */
export function listBackups(opts: BaseServiceOpts = {}): BackupEntry[] {
  const root = getCanonicalRoot(opts);
  const backupsDir = path.join(root, '.backups');
  if (!isDirectory(backupsDir)) return [];

  const result: BackupEntry[] = [];
  for (const stamp of fs.readdirSync(backupsDir, { withFileTypes: true })) {
    if (!stamp.isDirectory()) continue;
    const stampPath = path.join(backupsDir, stamp.name);
    const files: BackupEntry['files'] = [];
    const entries = orElse(() => readBackupManifest(stampPath)?.entries ?? [], () => []);
    const originalPath = (rel: string): string | null => {
      const [top = '', ...rest] = rel.split('/');
      const entry = entries.find((e) => e.backup === top);
      return entry ? path.join(entry.path, ...rest) : null;
    };
    const walk = (dir: string, prefix: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fp = path.join(dir, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          walk(fp, rel);
        } else if (entry.isFile() && rel !== 'manifest.json') {
          const st = fs.statSync(fp);
          files.push({
            name: entry.name,
            relPath: rel,
            fullPath: fp,
            size: st.size,
            mtime: st.mtime.toISOString(),
            guessedTarget: originalPath(rel),
          });
        }
      }
    };
    walk(stampPath, '');
    result.push({ timestamp: stamp.name, path: stampPath, files, restorable: entries.length > 0 });
  }
  return result.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

/**
 * Reads a backed-up file for preview in the Backups viewer.
 *
 * @throws {Error} When `filePath` is outside `<canonicalRoot>/.backups/`.
 */
export function readBackupFile(opts: BaseServiceOpts & { filePath: string }): string {
  const root = getCanonicalRoot(opts);
  const backupsDir = path.resolve(root, '.backups');
  const resolved = path.resolve(opts.filePath);
  if (!isInside(resolved, backupsDir)) {
    throw new Error('Access denied: backup file must reside inside .agents/.backups.');
  }
  if (!fs.existsSync(resolved)) return '';
  assertResolvesInside(resolved, backupsDir);
  if (!isInside(fs.realpathSync(resolved), fs.realpathSync(backupsDir))) {
    throw new Error('Access denied: backup file resolves outside .agents/.backups.');
  }
  return fs.readFileSync(resolved, 'utf8');
}

/** Undo one whole Onesetup run. Files edited since then are skipped and reported as conflicts. */
export function restoreSnapshot(opts: BaseServiceOpts & { id: string }): RestoreResult {
  return runRestore({
    scope: opts.scope || 'global',
    id: opts.id,
    home: opts.home || os.homedir(),
    platform: opts.platform || process.platform,
    env: opts.env || process.env,
    workspace: opts.workspace || process.cwd(),
    quiet: true,
  });
}

/** Restores a single file from a backup snapshot back to `opts.targetPath`. */
export function restoreBackupFile(
  opts: BaseServiceOpts & { backupFilePath: string; targetPath: string }
): { restoredTo: string } {
  return restoreFile({ ...opts, scope: opts.scope ?? 'global' });
}

// ---------------------------------------------------------------------------------------------------------------
// Memory, the central profile (SOUL.md and the rest), and the background watcher

/** Identifier for any editable global profile/memory document shown on the Memory & Profile page. */
export type ProfileDocKind = ProfileDocId | 'memory' | (string & {});

/**
 * User-configurable profile & shared memory settings stored in `~/.agents/config.json`.
 */
export interface MemorySettings {
  /** The central documents that are added to every agent's instructions. */
  instructions: InstructionPart[];
  /** Whether foreign agent identity lines are automatically stripped for persona-sensitive tools. */
  sanitizePersona?: boolean;
  /** Keep the agents' memories in step with ~/.agents/memory/MEMORY.md. */
  sync: boolean;
  /** Per-client toggle showing which clients receive synced memory files. */
  targets: Record<MemoryTargetId, boolean>;
  /** Whether the background file watcher is enabled. */
  watch: boolean;
}

/**
 * One central profile or memory document shown in the Memory & Profile editor.
 */
export interface ProfileDoc {
  /** Document key (for example, `'soul'`, `'identity'`, `'user'`, `'tools'`, or `'memory'`). */
  id: ProfileDocKind;
  /** Human-readable display label matching the CLI. */
  label: string;
  /** Canonical file path under `~/.agents/`. */
  path: string;
  /** File contents (or the starter template when the file does not exist yet). */
  content: string;
}

/**
 * Complete payload rendered by the desktop Memory & Profile page.
 */
export interface MemoryPageData {
  /** Whether global `~/.agents/` is initialized. */
  initialized: boolean;
  /** Path to `~/.agents`. */
  globalRoot: string;
  /** Path to `~/.agents/config.json`. */
  configPath: string;
  /** Current profile and memory sync settings. */
  settings: MemorySettings;
  /** Labels for the settings, so the page uses the same words as the command line. */
  partLabels: Record<InstructionPart, string>;
  /** Labels for each memory sync target (for example, Claude Code, Codex, OpenCode). */
  targetLabels: Record<MemoryTargetId, string>;
  /** Editable central profile documents (`SOUL.md`, `IDENTITY.md`, `USER.md`, `TOOLS.md`, `MEMORY.md`). */
  docs: ProfileDoc[];
  /** Inventory of client memory files and their sync status. */
  inventory: MemoryResult;
  /** Current state of the background memory/profile watcher process. */
  watcher: WatchStatus;
  /** Whether the selected folder is synced by the watcher too. */
  workspaceWatched: boolean;
}

/** Always resolves `~/.agents` regardless of `opts.scope`, because profile & memory settings are global. */
function globalRootOf(opts: BaseServiceOpts): string {
  return getCanonicalRoot({ ...opts, scope: 'global' });
}

/** Resolves the canonical file path for a built-in or custom `ProfileDocKind` inside `globalRoot`. */
function profileDocPath(globalRoot: string, id: ProfileDocKind): string {
  if (id === 'memory') return path.join(globalRoot, 'memory', 'MEMORY.md');
  if (Object.hasOwn(PROFILE_FILES, id)) return path.join(globalRoot, PROFILE_FILES[id as ProfileDocId]);
  const match = discoverCustomDocs(globalRoot, 'global', null).find((d) => d.id === id);
  return path.join(globalRoot, match ? match.file : `${id}.md`);
}

/** Ordered list of built-in profile/memory document IDs displayed on the Memory & Profile page. */
const PROFILE_DOC_IDS: readonly ProfileDocKind[] = [...PROFILE_IDS, 'memory'];

/** Lists built-in plus discovered custom global doc IDs and their display metadata. */
function allGlobalDocs(globalRoot: string): {
  ids: string[];
  partLabels: Record<InstructionPart, string>;
  customDocs: ReturnType<typeof discoverCustomDocs>;
} {
  const customDocs = orElse(() => discoverCustomDocs(globalRoot, 'global', null), () => []);
  const partLabels: Record<InstructionPart, string> = { ...PROFILE_LABELS };
  for (const doc of customDocs) {
    partLabels[doc.id] = `${doc.title} (${doc.file})`;
  }
  return {
    ids: [...PROFILE_DOC_IDS, ...customDocs.map((d) => d.id)],
    partLabels,
    customDocs,
  };
}

/** Reads and resolves `profile` and `memory` settings from `~/.agents/config.json`. */
function readSettings(globalRoot: string, customDocIds: readonly string[]): MemorySettings {
  const config = readJsonFile<OnesetupConfig>(getConfigPath(globalRoot), {});
  const { profile, memory } = resolveSettings(config, customDocIds);
  return {
    instructions: profile.instructions,
    sanitizePersona: profile.sanitizePersona !== false,
    sync: memory.sync,
    targets: memory.targets,
    watch: memory.watch,
  };
}

/**
 * Loads settings, central profile documents (built-in and custom `~/.agents/<name>.md`), memory
 * inventory, and watcher status for the Memory & Profile page.
 */
export function getMemoryPage(opts: BaseServiceOpts = {}): MemoryPageData {
  const home = opts.home || os.homedir();
  const common = { home, platform: opts.platform, env: opts.env, workspace: opts.workspace };
  const globalRoot = globalRootOf(opts);
  const watcher = getWatchStatus(common);
  const workspace = path.resolve(opts.workspace || process.cwd());
  const { partLabels, customDocs } = allGlobalDocs(globalRoot);
  const customDocIds = customDocs.map((d) => d.id);
  const docs: ProfileDoc[] = [
    ...PROFILE_DOC_IDS.map((id) => {
      const filePath = profileDocPath(globalRoot, id);
      const isBuiltin = Object.hasOwn(PROFILE_FILES, id);
      return {
        id,
        label: id === 'memory' ? 'Shared memory' : PROFILE_LABELS[id as ProfileDocId],
        path: filePath,
        content: readTextIfFile(filePath) ?? (isBuiltin ? PROFILE_TEMPLATES[id as ProfileDocId] : ''),
      };
    }),
    ...customDocs.map((doc) => {
      const filePath = path.join(globalRoot, doc.file);
      return {
        id: doc.id,
        label: `${doc.title} (${doc.file})`,
        path: filePath,
        content: readTextIfFile(filePath) ?? '',
      };
    }),
  ];
  return {
    initialized: isInitialized(globalRoot),
    globalRoot,
    configPath: getConfigPath(globalRoot),
    // A broken config file still opens the page with the defaults; Home reports the problem.
    settings: orElse(
      () => readSettings(globalRoot, customDocIds),
      () => {
        const { profile, memory } = resolveSettings({}, customDocIds);
        return { instructions: profile.instructions, sanitizePersona: profile.sanitizePersona !== false, ...memory };
      }
    ),
    partLabels,
    targetLabels: MEMORY_TARGET_LABELS,
    docs,
    inventory: runMemory({ ...common, quiet: true }),
    watcher,
    workspaceWatched: watcher.workspaces.some((w) => path.resolve(w).toLowerCase() === workspace.toLowerCase()),
  };
}

/**
 * Changes the profile and memory settings in `~/.agents/config.json`, then brings every agent in line with them.
 *
 * Uses `editJsonSection` so unrelated sections of `config.json` (like `clients` or custom keys)
 * remain untouched.
 *
 * @example
 * saveMemorySettings({
 *   settings: { sync: true, instructions: ['soul', 'user'] },
 * });
 *
 * @throws {Error} If global `~/.agents/` is not initialized or an unknown part/target ID is passed.
 */
export function saveMemorySettings(opts: BaseServiceOpts & { settings: Partial<Omit<MemorySettings, 'watch'>> }): SyncResult {
  const globalRoot = globalRootOf(opts);
  if (!isInitialized(globalRoot)) throw new Error('Set up "All projects" first; the settings are kept there.');
  const { instructions, sanitizePersona, sync, targets } = opts.settings;
  const { ids: allowedIds } = allGlobalDocs(globalRoot);
  if (instructions && !instructions.every((p) => allowedIds.includes(p))) {
    throw new Error('Unknown instruction part.');
  }
  if (targets && !Object.keys(targets).every((t) => (MEMORY_TARGETS as readonly string[]).includes(t))) {
    throw new Error('Unknown memory target.');
  }
  const configPath = getConfigPath(globalRoot);
  let text = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null;
  if (instructions) text = editJsonSection(text, configPath, { section: ['profile'], set: { instructions }, remove: [] });
  if (sanitizePersona !== undefined) {
    text = editJsonSection(text, configPath, { section: ['profile'], set: { sanitizePersona }, remove: [] });
  }
  if (sync !== undefined) text = editJsonSection(text, configPath, { section: ['memory'], set: { sync }, remove: [] });
  if (targets) text = editJsonSection(text, configPath, { section: ['memory', 'targets'], set: targets, remove: [] });
  if (text !== null) atomicWriteFile(configPath, text);
  return runSync({ home: opts.home, env: opts.env, workspace: opts.workspace, scope: 'global', quiet: true });
}

/**
 * Saves `SOUL.md`, `IDENTITY.md`, `USER.md`, `TOOLS.md`, shared `MEMORY.md`, or a custom
 * `~/.agents/<name>.md` document, then syncs it to every agent.
 *
 * @example
 * saveProfileDoc({ id: 'user', content: '# User\n\nPrefer TypeScript.' });
 *
 * @throws {Error} If `opts.id` is unknown/unsafe or global `~/.agents/` is not initialized.
 */
export function saveProfileDoc(opts: BaseServiceOpts & { id: ProfileDocKind; content: string }): SyncResult {
  const globalRoot = globalRootOf(opts);
  if (!isInitialized(globalRoot)) throw new Error('Set up "All projects" first; these documents are kept there.');
  const isBuiltin = (PROFILE_DOC_IDS as readonly string[]).includes(opts.id);
  if (!isBuiltin) {
    if (!isSafeFileName(opts.id)) throw new Error(`Unknown document "${String(opts.id)}".`);
    const customExists = discoverCustomDocs(globalRoot, 'global', null).some((d) => d.id === opts.id);
    if (!customExists) throw new Error(`Unknown document "${String(opts.id)}".`);
  }
  const filePath = profileDocPath(globalRoot, opts.id);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  atomicWriteFile(filePath, opts.content.endsWith('\n') ? opts.content : `${opts.content}\n`);
  return runSync({ home: opts.home, env: opts.env, workspace: opts.workspace, scope: 'global', quiet: true });
}

/** Sync memory now: everything in `~/.agents/`, and every project the watcher keeps in step. */
export function syncMemoryNow(opts: BaseServiceOpts = {}) {
  const { changes, conflicts, conflictGroups, error } = syncEverything({ home: opts.home, platform: opts.platform, env: opts.env, workspace: opts.workspace });
  return { changes, conflicts, conflictGroups, error };
}

/**
 * Enables, disables, starts, or stops the background watcher, then polls up to 5 seconds
 * for the watcher process to register or acknowledge the stop request.
 *
 * @example
 * const status = await setWatcher({ action: 'enable' }, { file: process.execPath, args: [] });
 */
export async function setWatcher(
  opts: BaseServiceOpts & { action: 'enable' | 'disable' | 'start' | 'stop' },
  command?: WatchOptions['command']
): Promise<WatchStatus> {
  const common = { home: opts.home, platform: opts.platform, env: opts.env, workspace: opts.workspace, command };
  switch (opts.action) {
    case 'enable':
      setWatchEnabled(true, common);
      break;
    case 'disable':
      setWatchEnabled(false, common);
      break;
    case 'start':
      startBackgroundWatcher(common);
      break;
    case 'stop':
      stopBackgroundWatcher(common);
      break;
  }
  const shouldRun = opts.action === 'enable' || opts.action === 'start';
  const deadline = Date.now() + 5000;
  let status = getWatchStatus(common);
  while (status.running !== shouldRun && Date.now() < deadline) {
    await delay(100);
    status = getWatchStatus(common);
  }
  return status;
}

/** Adds or removes the selected workspace folder from the background watcher's watched-workspaces list. */
export function setWorkspaceWatched(opts: BaseServiceOpts & { watched: boolean }): WatchStatus {
  const workspace = opts.workspace || process.cwd();
  const common = { home: opts.home, platform: opts.platform, env: opts.env, workspace };
  setWatchedWorkspace(workspace, opts.watched, common);
  return getWatchStatus(common);
}
