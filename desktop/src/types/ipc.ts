/**
 * Shared TypeScript contract between the Electron preload bridge (`window.onesetupApi`) and the
 * React renderer UI.
 *
 * Every interface and method here mirrors an IPC channel exposed by `desktop/electron/`. Keeping
 * these types in plain terms helps renderer pages stay in sync with the main-process service
 * without importing Node.js or Electron APIs into browser code.
 */

import type { ContextSavingsReport, ContextSettingsView } from 'onesetup';

/** Identifiers for all AI coding clients supported by Onesetup. */
export type ClientId =
  | 'antigravity'
  | 'claude-code'
  | 'claude-desktop'
  | 'codex'
  | 'cursor'
  | 'windsurf'
  | 'devin'
  | 'copilot'
  | 'gemini-cli'
  | 'opencode'
  | 'hermes'
  | 'openclaw';

/**
 * Which configuration layer is being viewed or edited:
 * - `'global'`: Machine-wide setup under `~/.agents/` ("All projects").
 * - `'workspace'`: Repository-specific setup under `<repo>/.agents/` ("Only <project>").
 */
export type ActiveScope = 'global' | 'workspace';

/** Which tool's latest session to capture. `auto` picks the most recent one. */
export type CaptureSource = 'auto' | 'claude-code' | 'codex' | 'copilot' | 'gemini-cli' | 'cursor' | 'hermes' | 'antigravity';

/** Navigation tab identifiers used by the sidebar and top-level `App` router. */
export type NavTab = 'overview' | 'mcp' | 'rules' | 'skills' | 'hooks' | 'memory' | 'handoff' | 'security' | 'backups';

/**
 * A destination agent shown in the "Agent that takes over" dropdown when switching tasks.
 *
 * @example
 * ```ts
 * // Codex CLI is on PATH and accepts an initial prompt, while Claude Desktop only has a GUI app:
 * { id: 'codex', label: 'Codex', available: true, takesPrompt: true, readable: true, capabilities: ..., app: 'Codex' }
 * ```
 */
export interface SwitchTarget {
  /** Agent identifier. */
  id: ClientId;
  /** Display name for the agent. */
  label: string;
  /** `true` if the agent's CLI command was found on `PATH`. */
  available: boolean;
  /** `true` if launching the CLI can pass the handoff prompt directly without manual pasting. */
  takesPrompt: boolean;
  /** `true` if Onesetup can automatically read sessions back from this agent later. */
  readable: boolean;
  /** Which Onesetup configuration parts this agent supports. */
  capabilities: ClientCapabilities;
  /** Its desktop app, when one is installed and Onesetup can open it. */
  app: string | null;
}

/** Summary of a recent conversation session discovered for a tool in the current workspace. */
export interface SessionInfo {
  /** Which AI client owns this session. */
  client: ClientId;
  /** Client-specific session ID passed back to `switchAgent` if the user picks it explicitly. */
  id: string;
  /** ISO timestamp when the session was last updated. */
  updatedAt: string;
  /** Short human-readable title derived from the session. */
  title: string;
  /** Most recent user request found in the session. */
  latestRequest: string;
  /** `true` if the session appears to have stopped mid-task (for example after hitting a limit). */
  unfinished: boolean;
}

/** Sync outcome for one scope (`'global'` or `'workspace'`) produced during an agent switch. */
export interface SetupReport {
  /** Configuration scope that was checked or synced. */
  scope: 'global' | 'workspace';
  /** Overall result for this scope (`'applied'`, `'pending'` in dry-run, `'matched'`, `'conflict'`, `'skipped'`, or `'failed'`). */
  status: 'applied' | 'pending' | 'matched' | 'conflict' | 'skipped' | 'failed';
  /** Files or entries written (or planned in a preview). */
  changes: string[];
  /** Files left alone because they had unmerged external edits. */
  conflicts: string[];
  /** Optional explanation when `status` is `'skipped'` or `'failed'`. */
  reason?: string;
}

/**
 * Result returned by `onesetupApi.switchAgent`, both in preview (`dryRun: true`) and when actually
 * executing the handoff.
 */
export interface SwitchResult {
  /** Destination agent receiving the task. */
  to: ClientId;
  /** Absolute path to the workspace handoff file (`HANDOFF.md`). */
  handoffPath: string;
  /** How the handoff note was produced: freshly `'captured'`, `'kept'` as-is, or `'reviewed'` by the user. */
  outcome: 'captured' | 'kept' | 'reviewed';
  /** Source session metadata when the note was captured from an earlier session. */
  session?: { client: ClientId; id: string; updatedAt: string };
  /** Full Markdown text of the handoff note. */
  content: string;
  /** Per-scope sync results (global and workspace) when setup sync was requested. */
  setup: SetupReport[];
  /** Unified diff showing any setup file changes that will be or were written. */
  diff?: string;
  /** Flattened list of setup file changes across scopes. */
  changes: string[];
  /** Flattened list of conflicts that prevented overwriting external changes. */
  conflicts: string[];
  /** Non-fatal warnings to surface to the user. */
  warnings: string[];
  /** `true` if the target terminal or desktop app was launched. */
  opened: boolean;
  /** Suggested next instruction for the user after the switch finishes. */
  nextStep: string;
  /** What to ask the agent when it could not be started with the request. */
  prompt: string;
  /** Process-style status code (`0` on success, non-zero if sync/launch hit problems). */
  exitCode: number;
}

/** Status of the automatic session-capture hook installed for Claude Code and Codex. */
export interface AutoCaptureState {
  /** `true` when auto-capture hooks are enabled in the global setup. */
  enabled: boolean;
  /** Changes made when toggling auto-capture. */
  changes: string[];
  /** Conflicts or warnings (for example an existing hook requiring `--force` to replace). */
  problems: string[];
}

/** A single security finding reported by `onesetupApi.audit`. */
export interface AuditFinding {
  /** Risk level of the finding. */
  severity: 'high' | 'medium' | 'low';
  /** Rule identifier (for example `'hardcoded-secret'`). */
  rule: string;
  /** Short plain-English summary of what was detected. */
  title: string;
  /** Recommended remediation step. */
  fix: string;
  /** File paths where this issue was found. */
  files: string[];
}

/** Output of the security check scan across canonical and client config files. */
export interface AuditResult {
  /** All issues found during the scan. */
  findings: AuditFinding[];
  /** Total number of files inspected. */
  filesChecked: number;
  /** Paths that could not be opened or read during the scan. */
  unreadable: string[];
  /** Non-zero when high-severity findings or read errors were encountered. */
  exitCode: number;
}

/**
 * Definition for a local command-line MCP server started over stdin/stdout.
 *
 * @example
 * ```ts
 * const server: StdioMcpDef = {
 *   command: 'npx',
 *   args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
 *   env: { LOG_LEVEL: 'info' },
 * };
 * ```
 */
export interface StdioMcpDef {
  /** Whether the server is synced to agents (`false` keeps it saved in `mcp.json` but disabled). */
  enabled?: boolean;
  /** Transport type; omitted or `'stdio'` means Onesetup launches `command`. */
  transport?: 'stdio';
  /** Executable name or path to run. */
  command: string;
  /** Optional command-line arguments passed to `command`. */
  args?: string[];
  /** Optional environment variables injected into the server process. */
  env?: Record<string, string>;
  /** Optional allowlist of clients that should receive this server; omitted means all compatible clients. */
  targets?: ClientId[];
  /** Per-client raw fields merged into the generated client config. */
  native?: Partial<Record<ClientId, Record<string, unknown>>>;
}

/**
 * Definition for a remote MCP server reached over HTTP or Server-Sent Events (SSE).
 *
 * @example
 * ```ts
 * const server: HttpMcpDef = {
 *   transport: 'http',
 *   url: 'https://mcp.example.com/sse',
 *   headers: { Authorization: 'Bearer ${MY_TOKEN}' },
 * };
 * ```
 */
export interface HttpMcpDef {
  /** Whether the server is synced to agents (`false` disables syncing without deleting the entry). */
  enabled?: boolean;
  /** Network transport protocol (`'http'` or `'sse'`). */
  transport: 'http' | 'sse';
  /** Endpoint URL of the remote MCP server. */
  url: string;
  /** Optional HTTP headers sent with requests. */
  headers?: Record<string, string>;
  /** Optional allowlist of clients that should receive this server. */
  targets?: ClientId[];
  /** Per-client raw fields merged into the generated client config. */
  native?: Partial<Record<ClientId, Record<string, unknown>>>;
}

/** Canonical MCP server entry stored in `mcp.json` (either local `stdio` or remote `http`/`sse`). */
export type McpServerDef = StdioMcpDef | HttpMcpDef;

/** Detection details for a single AI client on the user's machine or inside the workspace. */
export interface DetectedClient {
  /** Client identifier. */
  id: ClientId;
  /** Human-readable name. */
  label: string;
  /** `true` if the tool or its config folder was found on this machine/workspace. */
  installed: boolean;
  /** Scopes supported by this client (`'global'`, `'workspace'`, or both). */
  scopeSupport: Array<'global' | 'workspace'>;
  /** Primary config file or folder path for this client. */
  primaryPath: string;
  /** All config paths detected for this client. */
  detectedPaths: string[];
}

/** Result of running a sync check (`dryRun: true`) or applying changes (`dryRun: false`). */
export interface SyncResult {
  /** Conflicts with a client path and a shared source the user can review. */
  conflictDetails?: Array<{ message: string; clientPath: string; sourcePath: string; kind: 'text' | 'mcp' | 'hook' | 'skill' | 'subagent' | 'command'; autoMerge?: boolean }>;
  /** `true` when all target files already match the canonical setup with no conflicts. */
  inSync: boolean;
  /** Paths written (or that would be written in dry-run mode). */
  changes: string[];
  /** Paths skipped because they were modified outside Onesetup since the last sync. */
  conflicts: string[];
  /** Non-fatal warnings produced during sync. */
  warnings: string[];
  /** Informational notes (for example, why an adapter skipped an item). */
  notes: string[];
  /** Optional unified diff of pending or applied changes. */
  diff?: string;
  /** Paths of backup snapshots created before overwriting files. */
  backups: string[];
  /** Adapters that ran, grouped by scope. */
  syncedAdapters: Partial<Record<'global' | 'workspace', ClientId[]>>;
  /** `0` when clean; non-zero when conflicts or errors occurred. */
  exitCode: number;
}

/** Outcome of a manual memory sync across the global setup and watched projects. */
export interface MemorySyncResult {
  changes: string[];
  conflicts: string[];
  conflictGroups: Array<{ workspace: string | null; messages: string[] }>;
  error: string | null;
}

/** Output of `onesetup doctor` checks verifying environment health and link integrity. */
export interface DoctorResult {
  /** `true` if no blocking issues were found. */
  ok: boolean;
  /** Informational check lines. */
  summary: string[];
  /** Problems discovered that need attention. */
  issues: string[];
  /** `0` when healthy; non-zero otherwise. */
  exitCode: number;
}

/** Boolean feature matrix describing what each AI client adapter can consume. */
export interface ClientCapabilities {
  /** Supports shared instructions (`AGENTS.md` / client rules files). */
  rules: boolean;
  /** Supports skill directories (`SKILL.md`). */
  skills: boolean;
  /** Supports MCP server definitions. */
  mcp: boolean;
  /** Supports lifecycle hooks. */
  hooks: boolean;
  /** Supports subagent definitions. */
  subagents: boolean;
  /** Supports machine-wide global config. */
  global: boolean;
  /** Supports per-repository workspace config. */
  workspace: boolean;
}

/** Item counts displayed in sidebar badges and inherited-setup summaries. */
export interface SetupCounts {
  /** Character length of `AGENTS.md`. */
  rulesChars: number;
  /** Number of canonical skills. */
  skills: number;
  /** Number of configured MCP servers. */
  mcpServers: number;
  /** Number of hooks in `hooks.manifest.json`. */
  hooks: number;
  /** Number of subagent `.md` files. */
  subagents: number;
}

/** Aggregated state used to render the Home (Overview) page, Sidebar badges, and Topbar status. */
export interface DashboardData {
  /** User home directory path. */
  home: string;
  /** Node.js `process.platform` string (for example `'win32'`, `'darwin'`, `'linux'`). */
  platform: string;
  /** Active workspace folder path. */
  workspace: string;
  /** Whether `~/.agents/` has been initialized. */
  globalInitialized: boolean;
  /** Whether `<workspace>/.agents/` has been initialized. */
  workspaceInitialized: boolean;
  /** Path to the global canonical directory (`~/.agents`). */
  globalRoot: string;
  /** Path to the workspace canonical directory (`<workspace>/.agents`). */
  workspaceRoot: string;
  /** Detection status for every supported AI client. */
  clients: DetectedClient[];
  /** Capability matrix keyed by client ID. */
  capabilities: Record<ClientId, ClientCapabilities>;
  /** Dry-run sync check showing pending changes and conflicts. */
  check: SyncResult;
  /** Health-check results for the selected scope. */
  doctor: DoctorResult;
  /** Counts of items configured in the selected scope. */
  counts: SetupCounts;
  /** What the global setup adds to a workspace. Null in the global scope. */
  inherited: SetupCounts | null;
  /** Clients explicitly configured or enabled in the setup. */
  configuredClients: ClientId[];
}

/** Metadata and per-client link status for a single skill folder. */
export interface SkillEntry {
  /** Skill directory name (for example `'deploy-check'`). */
  name: string;
  /** Full path to the skill folder. */
  path: string;
  /** Full path to the skill's `SKILL.md` file. */
  skillMdPath: string;
  /** Short description parsed from `SKILL.md` frontmatter. */
  description: string;
  /** Whether each client's skills folder currently links to this skill. */
  clientLinks: Array<{ clientId: ClientId; linked: boolean; targetPath: string }>;
}

/** Single hook rule stored in `hooks.manifest.json`. */
export interface HookManifestEntry {
  /** Unique identifier for this hook entry. */
  id: string;
  /** Whether the hook is active (`false` disables syncing it without deleting it). */
  enabled?: boolean;
  /** Lifecycle event name (for example `'PreToolUse'` or `'Stop'`). */
  event: string;
  /** Optional tool category filter. */
  toolCategory?: string;
  /** Optional matcher pattern restricting which tools trigger the hook. */
  matcher?: string;
  /** Script filename or command executed when the hook triggers. */
  script: string;
  /** Optional timeout in milliseconds. */
  timeout?: number;
}

/** Subagent definition parsed from a Markdown file under `subagents/`. */
export interface SubagentItem {
  /** Subagent name (from filename/frontmatter). */
  name: string;
  /** Short description of when agents should delegate to this subagent. */
  description: string;
  /** When `true`, the subagent is configured for read-only/research tasks. */
  readonly: boolean;
  /** Markdown prompt body describing the subagent's role and rules. */
  body: string;
  /** Full path to the canonical `.md` file. */
  filePath: string;
}

/** A timestamped backup directory created before Onesetup modified files on disk. */
export interface BackupEntry {
  /** Folder timestamp name, such as `'20261211-200828'`. */
  timestamp: string;
  /** Full path to the backup folder. */
  path: string;
  /** `true` if the snapshot contains a manifest allowing a full one-click restore. */
  restorable: boolean;
  /** Individual backed-up files inside this snapshot. */
  files: Array<{
    /** Base filename. */
    name: string;
    /** Path relative to the backup folder. */
    relPath: string;
    /** Full path to the backed-up copy on disk. */
    fullPath: string;
    /** File size in bytes. */
    size: number;
    /** ISO last-modified timestamp. */
    mtime: string;
    /** Best-guess original file path this backup came from, or `null` if unknown. */
    guessedTarget: string | null;
  }>;
}

/** Common scope and workspace options accepted by most `onesetupApi` calls. */
export interface BaseOpts {
  /** Target scope (`'global'` or `'workspace'`). */
  scope?: ActiveScope;
  /** Workspace folder path; defaults to the main process's current workspace if omitted. */
  workspace?: string;
}

/** Canonical profile documents managed on the Memory & Soul page. */
export type ProfileDocId = 'soul' | 'identity' | 'user' | 'tools';

/** Profile parts that can be included when generating client instructions (built-in plus custom `~/.agents/<name>.md` IDs). */
export type InstructionPart = ProfileDocId | 'memory' | (string & {});

/** AI clients that support syncing canonical memory/profile documents. */
export type MemoryTargetId = 'hermes' | 'openclaw' | 'gemini' | 'claude-code';

/** Any editable document displayed on the Memory & Soul page (built-in plus custom `~/.agents/<name>.md` IDs). */
export type ProfileDocKind = ProfileDocId | 'memory' | (string & {});

/** User-configurable settings controlling how shared memory and profile docs sync. */
export interface MemorySettings {
  /** Which profile/memory sections are woven into synced instructions. */
  instructions: InstructionPart[];
  /** Whether foreign agent identity lines are automatically stripped for persona-sensitive tools. */
  sanitizePersona?: boolean;
  /** Master toggle for syncing shared memory files to enabled targets. */
  sync: boolean;
  /** Per-target toggles controlling which agents receive shared memory. */
  targets: Record<MemoryTargetId, boolean>;
  /** Whether background watching is enabled for memory changes. */
  watch: boolean;
}

/** Describes where an agent reads or stores its memory relative to Onesetup's canonical store. */
export interface MemoryLocation {
  /** Agent identifier or name. */
  agent: string;
  /** Human-readable label for this memory location. */
  label: string;
  /** File or folder path on disk. */
  path: string;
  /** How this path relates to Onesetup (`'canonical'`, `'synced'`, `'off'`, `'agent-only'`, `'per-repository'`, or `'cloud'`). */
  mode: 'canonical' | 'synced' | 'off' | 'agent-only' | 'per-repository' | 'cloud';
  /** `true` if the file currently exists on disk. */
  exists: boolean;
  /** Number of entries/bullets detected, or `null` if not applicable. */
  entries: number | null;
  /** `true` if aligned with the canonical file, `false` if drifted, or `null` when not synced. */
  inSync: boolean | null;
  /** Optional explanatory note shown next to this location. */
  note?: string;
}

/** Status of the background memory-sync watcher process and login autostart entry. */
export interface WatchStatus {
  /** `true` if the background watcher process is currently running. */
  running: boolean;
  /** OS process ID when running, or `null`. */
  pid: number | null;
  /** Version reported by the running watcher's lease, or `null` when stopped or unversioned. */
  version?: string | null;
  /** `true` if the watcher is registered to start automatically at OS login. */
  atLogin: boolean;
  /** `true` if watching is enabled in settings. */
  enabled: boolean;
  /** Description/path of the OS login autostart entry. */
  loginEntry: string;
  /** Outcome of the most recent automatic sync run, or `null` if none yet. */
  lastSync: { at: string; changes: string[]; conflicts: string[]; error: string | null } | null;
  /** Workspace paths currently registered for background watching. */
  workspaces: string[];
  /** Full path to the watcher log file. */
  log: string;
  /** Last few lines from the watcher log for quick inspection in the UI. */
  logTail: string[];
}

/** Mirrors MemoryPageData in electron/service.ts. */
export interface MemoryPageData {
  /** Whether the global `~/.agents/` setup exists yet. */
  initialized: boolean;
  /** Path to the global `~/.agents` directory. */
  globalRoot: string;
  /** Path to the memory settings config file. */
  configPath: string;
  /** Current memory sync settings. */
  settings: MemorySettings;
  /** Display labels for each instruction part toggle. */
  partLabels: Record<InstructionPart, string>;
  /** Display labels for each memory sync target. */
  targetLabels: Record<MemoryTargetId, string>;
  /** Editable Markdown documents (`soul`, `identity`, `user`, `tools`, `memory`). */
  docs: Array<{ id: ProfileDocKind; label: string; path: string; content: string }>;
  /** Live inventory of every agent's memory file and whether it matches canonical memory. */
  inventory: { locations: MemoryLocation[]; initialized: boolean; problem: string | null; exitCode: number };
  /** Current background watcher status. */
  watcher: WatchStatus;
  /** `true` if the active workspace is included in the watcher's watched list. */
  workspaceWatched: boolean;
}

/** Mirrors TerminalCommandStatus in electron/terminal-command.ts. */
export interface TerminalCommandStatus {
  /** Installed version string if Onesetup's own terminal command is installed, otherwise `null`. */
  installed: string | null;
  /** Path to an existing external `onesetup` binary (e.g. installed via npm), if found. */
  other: string | null;
  /** Description of where the PATH entry is stored (for example `'User PATH'` or `'~/.zshrc'`). */
  pathSetting: string;
  /** Folder where the terminal shim/command lives. */
  folder: string;
}

/** Mirrors DesktopAnalytics in electron/adoption.ts: PostHog settings while detailed usage is on (opt-in), null otherwise. */
export type DesktopAnalytics = { id: string; token: string; host: string; version: string } | null;

/**
 * Bridge API exposed on `window.onesetupApi` by the Electron preload script.
 * All methods invoke IPC handlers in the main process and return Promises.
 */
export interface OnesetupApi {
  /** Reads local context savings and available provider token counts across agents. */
  getContextSavings(): Promise<ContextSavingsReport>;
  /** Reads the main context-optimization switch, its parts, and which command groups are on. */
  getContextSettings(): Promise<ContextSettingsView>;
  /** Turns one context setting on or off: `enabled`, `shell`, `native`, `metrics`, `auto-mode`, an agent (`claude-code`, `codex`, `cursor`, `antigravity`, `copilot`), or a command group such as `tests`. */
  setContextSetting(opts: { name: string; enabled: boolean }): Promise<{ settings: ContextSettingsView; messages: string[] }>;
  /** Copies `/hooks` and opens Codex CLI or Desktop so the user can review and approve Onesetup's hooks. */
  openCodexForHooks(): Promise<{ copied: boolean; launched: 'cli' | 'app' | 'none' }>;
  /** Reads overall setup status, detected clients, counts, and pending sync/doctor checks. */
  getDashboard(opts: BaseOpts): Promise<DashboardData>;
  /** Applies (or previews with `dryRun: true`) canonical configuration to agent config files. */
  syncNow(opts: BaseOpts & { dryRun?: boolean; clientsArg?: string; scopeAll?: 'global' | 'workspace' | 'all' }): Promise<SyncResult>;
  mergeTextConflict(opts: BaseOpts & { message: string }): Promise<{ resolved: boolean; warnings: string[] }>;
  /** Initializes the global or workspace `.agents` directory, optionally importing existing configs. */
  initScope(opts: BaseOpts & { importExisting?: boolean; clientsArg?: string; force?: boolean }): Promise<{
    created: string[];
    importedSkills: string[];
    importedMcps: string[];
    importedRules: string[];
    warnings: string[];
  }>;
  /** Reads all MCP servers from `mcp.json` for the given scope. */
  getMcpServers(opts: BaseOpts): Promise<Record<string, McpServerDef>>;
  /** Adds or updates an MCP server entry in `mcp.json` and returns the updated map. */
  upsertMcpServer(opts: BaseOpts & { id: string; def: McpServerDef }): Promise<Record<string, McpServerDef>>;
  /** Enables or disables an MCP server in `mcp.json` without deleting its definition. */
  toggleMcpServer(opts: BaseOpts & { id: string; enabled: boolean }): Promise<Record<string, McpServerDef>>;
  /** Removes an MCP server entry from `mcp.json` and returns the remaining servers. */
  deleteMcpServer(opts: BaseOpts & { id: string }): Promise<Record<string, McpServerDef>>;
  /** Reads `AGENTS.md` and client-specific rendered instruction previews and warnings. */
  getRules(opts: BaseOpts): Promise<{
    filePath: string;
    content: string;
    previews: {
      claude: string;
      cursor: string;
      copilot: string;
      windsurf: string;
      antigravity?: string;
      codex?: string;
      devin?: string;
      geminiCli?: string;
      opencode?: string;
      hermes?: string;
      openclaw?: string;
    };
    warnings?: Partial<Record<string, string[]>>;
  }>;
  /** Writes updated content to `AGENTS.md` for the given scope. */
  saveRules(opts: BaseOpts & { content: string }): Promise<{ filePath: string; saved: boolean }>;
  /** Lists all skills in the given scope and whether each client links to them. */
  getSkills(opts: BaseOpts): Promise<SkillEntry[]>;
  /** Reads the Markdown content of a specific `SKILL.md` file. */
  readSkill(opts: { scope?: ActiveScope; workspace?: string; skillMdPath: string }): Promise<string>;
  /** Creates a new skill folder with `SKILL.md` and returns the updated skill list. */
  createSkill(opts: BaseOpts & { name: string; description: string; body: string }): Promise<SkillEntry[]>;
  /** Reads hook manifest entries and subagent definitions for the given scope. */
  getHooksAndSubagents(opts: BaseOpts): Promise<{ hooks: HookManifestEntry[]; subagents: SubagentItem[] }>;
  /** Enables or disables a hook in `hooks.manifest.json`. */
  toggleHook(opts: BaseOpts & { id: string; enabled: boolean }): Promise<HookManifestEntry[]>;
  /** Creates or updates a subagent Markdown file. */
  saveSubagent(opts: BaseOpts & { name: string; description: string; readonly: boolean; body: string }): Promise<SubagentItem[]>;
  /** Deletes a subagent Markdown file (after backing it up). */
  deleteSubagent(opts: BaseOpts & { name: string }): Promise<SubagentItem[]>;
  /** Loads workspace handoff notes, decisions, global memory files, session log, and archived handoffs. */
  getHandoffAndMemory(opts: { workspace?: string }): Promise<{
    handoff: string;
    decisions: string;
    globalMemory: string;
    globalActive: string;
    sessionLog: string;
    archives: Array<{ name: string; fullPath: string; mtime: string }>;
  }>;
  /** Saves edits to one of the handoff or memory Markdown files. */
  saveMemoryFile(opts: {
    kind: 'handoff' | 'decisions' | 'global-memory' | 'global-active';
    content: string;
    workspace?: string;
  }): Promise<{ savedPath: string }>;
  /** Creates an initial `HANDOFF.md` template in the workspace. */
  initHandoff(opts: { workspace?: string }): Promise<void>;
  /** Captures a handoff summary from an agent's latest session into `HANDOFF.md`. */
  captureHandoff(opts: { workspace?: string; from?: CaptureSource }): Promise<{ archivedTo: string | null }>;
  /** Lists all agents that can receive a switched task along with CLI/desktop-app availability. */
  getSwitchTargets(opts: { workspace?: string }): Promise<SwitchTarget[]>;
  /** Lists recent sessions discovered across supported agents in the workspace. */
  getSessions(opts: { workspace?: string }): Promise<SessionInfo[]>;
  /** Previews (`dryRun: true`) or executes (`reviewed` provided) handing a task over to another agent. */
  switchAgent(opts: {
    workspace?: string;
    to: ClientId;
    session?: string;
    sync?: boolean;
    open?: boolean;
    app?: boolean;
    dryRun?: boolean;
    reviewed?: { note: string; diff: string };
  }): Promise<SwitchResult>;
  /** Checks whether automatic handoff-capture hooks are enabled. */
  getAutoCapture(opts: { workspace?: string }): Promise<AutoCaptureState>;
  /** Enables or disables automatic handoff-capture hooks (`force: true` replaces conflicting hooks). */
  setAutoCapture(opts: { workspace?: string; enable: boolean; force?: boolean }): Promise<AutoCaptureState>;
  /** Scans canonical and client configuration files for leaked secrets or security risks. */
  audit(opts: { workspace?: string }): Promise<AuditResult>;
  /** Moves the current `HANDOFF.md` into the timestamped archive folder. */
  archiveHandoff(opts: { workspace?: string; slug?: string }): Promise<{ archivedTo: string | null }>;
  /** Lists available backup snapshots for the given scope. */
  listBackups(opts: BaseOpts): Promise<BackupEntry[]>;
  /** Reads the text content of a backed-up file for preview before restoring. */
  readBackupFile(opts: BaseOpts & { filePath: string }): Promise<string>;
  /** Restores an entire backup snapshot by ID, skipping files that have newer external edits. */
  restoreSnapshot(opts: BaseOpts & { id: string }): Promise<{ id: string; changes: string[]; conflicts: string[] }>;
  /** Restores a single backed-up file back to `targetPath`. */
  restoreBackupFile(opts: BaseOpts & { backupFilePath: string; targetPath: string }): Promise<{ restoredTo: string }>;
  /** Loads all data needed by the Memory & Soul page. */
  getMemoryPage(opts: { workspace?: string }): Promise<MemoryPageData>;
  /** Saves updated memory sync preferences and runs sync. */
  saveMemorySettings(opts: { workspace?: string; settings: Partial<Omit<MemorySettings, 'watch'>> }): Promise<SyncResult>;
  /** Saves edits to a canonical profile or memory document (`soul`, `identity`, `user`, `tools`, or `memory`). */
  saveProfileDoc(opts: { workspace?: string; id: ProfileDocKind; content: string }): Promise<SyncResult>;
  /** Triggers an immediate sync of shared memory documents across enabled agents. */
  syncMemoryNow(opts: { workspace?: string }): Promise<MemorySyncResult>;
  /** Enables, disables, starts, or stops the background memory watcher service. */
  setWatcher(opts: { workspace?: string; action: 'enable' | 'disable' | 'start' | 'stop' }): Promise<WatchStatus>;
  /** Adds or removes the current workspace from the background memory watcher's list. */
  setWorkspaceWatched(opts: { workspace?: string; watched: boolean }): Promise<WatchStatus>;
  /** Null in a development build, which cannot install the command. */
  getTerminalCommand(): Promise<TerminalCommandStatus | null>;
  /**
   * Called once the UI has loaded. On the first launch it shows the usage-counts notice, then returns
   * the PostHog settings for `posthog-js`, or null unless the user turned on detailed usage.
   */
  startAnalytics(): Promise<DesktopAnalytics>;
  /** Shows the usage reporting dialog from Home and returns the settings that apply after the answer. */
  showAdoption(): Promise<DesktopAnalytics>;
  /** Installs the `onesetup` command onto the user's PATH from the packaged desktop app. */
  installTerminalCommand(): Promise<TerminalCommandStatus>;
  /** Removes the desktop-installed `onesetup` command from the user's PATH. */
  removeTerminalCommand(): Promise<TerminalCommandStatus>;
  /** Opens a native OS folder chooser dialog and returns the selected path, or `null` if cancelled. */
  pickWorkspaceFolder(): Promise<string | null>;
  /** Copies a short plain-text string using the main-process clipboard. */
  copyText(text: string): Promise<boolean>;
  /** Light or dark window frame; "system" follows the computer. */
  setTheme(theme: 'system' | 'light' | 'dark'): Promise<void>;
  /** Reveals a file or opens a folder in the OS file manager (Explorer / Finder). */
  openPathInExplorer(targetPath: string): Promise<void>;
  /** Watches `~/.agents/` plus this project's `AGENTS.md` and `.agents/` for changes; false if the folder is not usable. */
  watchWorkspace(workspace: string): Promise<boolean>;
  /** Calls `listener` when the watched files change on disk. Returns a function that stops listening. */
  onChanged(listener: () => void): () => void;
}

declare global {
  interface Window {
    /** Preload-injected bridge to the Electron main process. */
    onesetupApi: OnesetupApi;
  }
}
