import type { MemoryEntry } from './core/memory.js';
import type { Plan } from './core/plan.js';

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

export type Scope = 'global' | 'workspace' | 'all';

export type ActiveScope = Exclude<Scope, 'all'>;

/**
 * Client-specific settings that have no cross-client equivalent (for example Codex's `startup_timeout_sec`).
 * They are written verbatim into that client's entry and nowhere else.
 */
export type NativeMcpOptions = Partial<Record<ClientId, Record<string, unknown>>>;

export interface StdioMcpServerDef {
  enabled?: boolean;
  transport?: 'stdio';
  command: string;
  args?: string[];
  env?: Record<string, string>;
  targets?: ClientId[];
  native?: NativeMcpOptions;
}

export interface HttpMcpServerDef {
  enabled?: boolean;
  /** `http` is Streamable HTTP; `sse` is the legacy HTTP+SSE transport. */
  transport: 'http' | 'sse';
  url: string;
  headers?: Record<string, string>;
  targets?: ClientId[];
  native?: NativeMcpOptions;
}

export type McpServerDef = StdioMcpServerDef | HttpMcpServerDef;

export interface McpRegistry {
  version?: number;
  servers: Record<string, McpServerDef>;
}

export type HookEvent = 'SessionStart' | 'PreToolUse' | 'PostToolUse' | 'PreInvocation' | 'PostInvocation' | 'Stop';

export interface HookManifestEntry {
  id: string;
  enabled?: boolean;
  event: HookEvent;
  /** `shell` maps to each client's shell tool. For other tools, set `matcher`. */
  toolCategory?: string;
  matcher?: string;
  script: string;
  timeout?: number;
  /** Clients that get this hook. Defaults to every client with hooks. */
  targets?: ClientId[];
}

export interface HooksManifest {
  version?: number;
  hooks: HookManifestEntry[];
}

export interface SubagentDef {
  name: string;
  description: string;
  readonly: boolean;
  body: string;
}

/** Central profile documents in `~/.agents/`, which describe who the agent is and who it works for. */
export type ProfileDocId = 'soul' | 'identity' | 'user' | 'tools';

/** What can be added to the instructions Onesetup writes for every agent. */
export type InstructionPart = ProfileDocId | 'memory';

/** Agents and stores whose memory Onesetup keeps in step with `~/.agents/memory/`. */
export type MemoryTargetId = 'hermes' | 'openclaw' | 'gemini' | 'claude-code';

export interface ProfileSettings {
  /**
   * Profile documents (and memory) added to the instructions of agents that have no file of their own for them.
   * Hermes and OpenClaw always get their own SOUL.md, USER.md, and the rest.
   */
  instructions?: InstructionPart[];
}

export interface MemorySettings {
  /** Keep memory in step across agents. Defaults to true. */
  sync?: boolean;
  /** Turn single stores off. Every store is on by default. */
  targets?: Partial<Record<MemoryTargetId, boolean>>;
  /** Run `onesetup watch` in the background, and start it when you log in. */
  watch?: boolean;
}

export interface OnesetupConfig {
  version?: number;
  clients?: ClientId[] | null;
  ignoreSkillDirs?: string[];
  profile?: ProfileSettings;
  memory?: MemorySettings;
}

export interface CanonicalRootData {
  root: string;
  config: {
    clients: ClientId[] | null;
    ignoreSkillDirs: string[];
    profile: Required<ProfileSettings>;
    memory: { sync: boolean; targets: Record<MemoryTargetId, boolean>; watch: boolean };
  };
  ignoredDirs: Set<string>;
  rulesPath: string;
  /** What every agent is told: AGENTS.md, and in the global scope the profile parts chosen in the config. */
  rulesContent: string;
  /** AGENTS.md alone. */
  agentsMdContent: string;
  /** Central profile documents. Empty in a workspace, and for documents that only hold the template. */
  profile: Record<ProfileDocId, string>;
  skillsDir: string;
  skills: Map<string, string>;
  mcpRegistry: McpRegistry;
  hooksManifest: HooksManifest;
  subagents: SubagentDef[];
}

/** What Onesetup wrote into one client's configuration. Only these items may ever be changed or removed. */
export interface ClientState {
  mcp: string[];
  hooks: string[];
  agents: string[];
  /** Exact hook commands, for clients whose hook entries have no ID. */
  hookCommands: string[];
}

export interface ManagedState {
  version: 2;
  clients: Partial<Record<ClientId, ClientState>>;
  /** IDs from a v1 state file, which did not record which client they were written to. */
  legacy?: ClientState;
}

export interface ClientCapabilities {
  rules: boolean;
  skills: boolean;
  mcp: boolean;
  hooks: boolean;
  subagents: boolean;
  global: boolean;
  workspace: boolean;
}

export interface ClientPathsMap {
  canonical: {
    globalRoot: string;
    globalSkills: string;
    workspaceRoot: string;
    workspaceAgentsMd: string;
  };
  antigravity: {
    global: {
      rules: string;
      skills: string;
      mcp: string;
      hooks: string;
      pluginDir: string;
      legacyPluginDir: string;
    };
    workspace: {
      rules: string;
      skills: string;
      hooks: string;
      pluginDir: string;
    };
  };
  'claude-code': {
    global: {
      rules: string;
      skills: string;
      mcp: string;
      settings: string;
      agents: string;
    };
    workspace: {
      rules: string;
      skills: string;
      mcp: string;
      settings: string;
      agents: string;
    };
  };
  'claude-desktop': {
    global: {
      mcp: string;
    };
    workspace: null;
  };
  codex: {
    global: {
      rules: string;
      skills: string;
      configToml: string;
      hooks: string;
      agents: string;
    };
    workspace: {
      rules: string;
      configToml: string;
      hooks: string;
      agents: string;
    };
  };
  cursor: {
    global: {
      skills: string;
      mcp: string;
      hooks: string;
      agents: string;
    };
    workspace: {
      rules: string;
      skills: string;
      mcp: string;
      hooks: string;
      agents: string;
    };
  };
  windsurf: {
    global: {
      mcp: string;
    };
    workspace: {
      rules: string;
    };
  };
  devin: {
    global: {
      rules: string;
      mcp: string;
    };
    workspace: {
      rules: string;
      mcp: string;
    };
  };
  copilot: {
    global: {
      skills: string;
    };
    workspace: {
      rules: string;
      skills: string;
      mcp: string;
    };
  };
  'gemini-cli': {
    global: {
      rules: string;
      settings: string;
    };
    workspace: {
      rules: string;
    };
  };
  opencode: {
    global: {
      config: string;
      skills: string;
    };
    workspace: {
      rules: string;
      config: string;
    };
  };
  /** Hermes Agent (Nous Research): `~/.hermes`, `%LOCALAPPDATA%\\hermes` on Windows, or `$HERMES_HOME`. */
  hermes: {
    global: {
      home: string;
      config: string;
      soul: string;
      memory: string;
      user: string;
      skills: string;
      stateDb: string;
      profiles: string;
    };
    workspace: {
      rules: string;
    };
  };
  /** OpenClaw: state in `~/.openclaw` (or `$OPENCLAW_STATE_DIR`), and the agent's own files in its workspace. */
  openclaw: {
    global: {
      stateDir: string;
      config: string;
      workspace: string;
      agentsMd: string;
      soul: string;
      identity: string;
      user: string;
      tools: string;
      memory: string;
      daily: string;
      skills: string;
      agents: string;
    };
    workspace: null;
  };
}

export interface DetectedClient {
  id: ClientId;
  label: string;
  installed: boolean;
  scopeSupport: Array<'global' | 'workspace'>;
  primaryPath: string;
  detectedPaths: string[];
}

export interface SyncContext {
  scope: ActiveScope;
  platform: NodeJS.Platform;
  paths: ClientPathsMap;
  canonical: CanonicalRootData;
  check: boolean;
  /** Take over entries that exist in a client but were not written by Onesetup. */
  adopt: boolean;
  /** Every read and write goes through the plan, so nothing touches the disk until all adapters succeed. */
  io: Plan;
  /** What Onesetup previously wrote to this client. */
  owned(client: ClientId): ClientState;
  /** Record what Onesetup manages in this client after the sync. */
  record(client: ClientId, patch: Partial<ClientState>): void;
  /** Existing user content that was left alone because it differs from the canonical version. */
  conflicts: string[];
  warnings: string[];
  /** Local-only differences that do not count as drift. */
  notes: string[];
  /** Memory after this run's merge, for clients that keep it inside a file Onesetup generates. Null leaves it out. */
  memory: { gemini: MemoryEntry[] | null };
}

export interface ImportResult {
  skills: Array<{ name: string; sourceDir: string }>;
  mcpServers: Record<string, McpServerDef>;
}

export interface ClientAdapter {
  id: ClientId;
  label: string;
  capabilities: ClientCapabilities;
  syncGlobal(ctx: SyncContext): void;
  syncWorkspace(ctx: SyncContext): void;
  /** Files that hold hand-written instructions before Onesetup takes over, for `init --import`. */
  rulesFiles?(paths: ClientPathsMap, scope: ActiveScope): string[];
  importExisting?(args: { paths: ClientPathsMap; ignoredDirs: Set<string> }): ImportResult;
  /** Profile documents (SOUL.md and the like) the client already has, for `init --import`. */
  profileFiles?(paths: ClientPathsMap): Partial<Record<ProfileDocId, string>>;
  /** MCP servers a repository already defines for this client. */
  importWorkspaceMcp?(paths: ClientPathsMap): { filePath: string; servers: () => Record<string, McpServerDef> };
}

export interface PathResolveOptions {
  home?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  workspace?: string;
}

export interface InitOptions extends PathResolveOptions {
  scope?: Scope;
  clientsArg?: string;
  /** Bring in existing configuration. Defaults to true the first time a repository is initialized. */
  importExisting?: boolean;
  /** Global scope: start the background watcher and have it start at login. The CLI turns this on. */
  watch?: boolean;
  force?: boolean;
  quiet?: boolean;
}

export interface InitResult {
  created: string[];
  importedSkills: string[];
  importedMcps: string[];
  importedRules: string[];
  warnings: string[];
  /** Existing configuration that was left where it is, and what to do about it. */
  notes: string[];
  /** Clients chosen for each initialized scope. */
  clients: Partial<Record<ActiveScope, ClientId[]>>;
  /** Backup folders holding anything that was overwritten. */
  backups: string[];
}

export interface SyncOptions extends PathResolveOptions {
  scope?: Scope;
  clientsArg?: string;
  check?: boolean;
  dryRun?: boolean;
  adopt?: boolean;
  /** Include a unified diff of every planned file change in the result. */
  diff?: boolean;
  quiet?: boolean;
}

export interface SyncResult {
  inSync: boolean;
  changes: string[];
  conflicts: string[];
  warnings: string[];
  notes: string[];
  diff?: string;
  /** Backup folders created by this run; pass one to `runRestore` to undo it. */
  backups: string[];
  syncedAdapters: Partial<Record<'global' | 'workspace', ClientId[]>>;
  exitCode: number;
}

export interface DoctorOptions extends PathResolveOptions {
  quiet?: boolean;
}

export interface DoctorResult {
  ok: boolean;
  summary: string[];
  issues: string[];
  exitCode: number;
}

export interface RestoreOptions extends PathResolveOptions {
  scope: ActiveScope;
  /** Backup folder name; defaults to the most recent one. */
  id?: string;
  dryRun?: boolean;
  diff?: boolean;
  /** Also restore files that were edited after Onesetup wrote them. */
  force?: boolean;
  quiet?: boolean;
}

export interface RestoreResult {
  id: string;
  changes: string[];
  conflicts: string[];
  diff?: string;
  backups: string[];
  exitCode: number;
}

export interface BackupSummary {
  id: string;
  createdAt: string;
  command: string;
  paths: string[];
}

export interface HandoffOptions {
  /** `status` (default), `init`, `capture`, or `archive`. To hand over and open another agent, use `runSwitch`. */
  subcommand?: string;
  slug?: string;
  /** For `capture`: `auto` (the most recent session), `claude-code`, or `codex`. */
  from?: string;
  /** For `capture`: the id of a session, or the start of it, instead of the latest one. `runSessions` lists them. */
  session?: string;
  /** For `capture`: return the note without writing it. */
  dryRun?: boolean;
  /** For `capture`: only refresh a note that was captured before, and never touch one written by hand. */
  auto?: boolean;
  home?: string;
  env?: NodeJS.ProcessEnv;
  workspace?: string;
  quiet?: boolean;
}

export interface HandoffResult {
  handoffPath?: string;
  /** The captured note. */
  content?: string;
  /** For `capture`: whether the note was written, left as it is, or there was no session to read. */
  outcome?: 'captured' | 'kept' | 'no-session';
  /** For `capture`: the session that was read. */
  session?: { client: ClientId; id: string; updatedAt: string };
  archivedTo?: string | null;
  globalActivePath?: string;
  globalContent?: string;
  wsContent?: string;
}

export interface SwitchOptions extends PathResolveOptions {
  /** The client to continue in. */
  to: string;
  /** `auto` (the most recent session in another client), `claude-code`, or `codex`. */
  from?: string;
  /** The id of a session, or the start of it, instead of the latest one. `runSessions` lists them. */
  session?: string;
  /** Bring the client's configuration up to date first. Defaults to true. */
  sync?: boolean;
  /** Start the client in this terminal, in a new terminal window, or not at all. */
  open?: 'here' | 'window' | 'no';
  /** Open the client's desktop app (Claude, Codex, Hermes Desktop, Antigravity) instead of its terminal command. */
  app?: boolean;
  dryRun?: boolean;
  /** Include a diff of the setup changes in the result. */
  diff?: boolean;
  /**
   * What a person approved after a dry run with `diff`. The note is used as it is, including their edits, and
   * nothing happens at all if the setup changes are no longer the ones they saw.
   */
  reviewed?: { note: string; diff: string };
  quiet?: boolean;
}

/** What happened to the next client's configuration in one scope. */
export interface SetupReport {
  scope: ActiveScope;
  /**
   * `applied`: files were changed. `pending`: they would be, in a dry run. `matched`: nothing needed to change.
   * `conflict`: nothing was changed, because what is there was written by someone else. `skipped` and `failed`
   * come with a reason. Conflicts can also accompany `applied` and `pending`.
   */
  status: 'applied' | 'pending' | 'matched' | 'conflict' | 'skipped' | 'failed';
  changes: string[];
  conflicts: string[];
  reason?: string;
}

export interface SessionInfo {
  client: ClientId;
  id: string;
  updatedAt: string;
  /** The client's own title, or the latest request. Known credential formats are removed. */
  title: string;
  latestRequest: string;
  /** The agent was still working when it stopped. */
  unfinished: boolean;
}

export interface SessionsOptions {
  /** `auto` (every client that can be read), `claude-code`, or `codex`. */
  from?: string;
  limit?: number;
  home?: string;
  env?: NodeJS.ProcessEnv;
  workspace?: string;
  quiet?: boolean;
}

export interface SwitchResult {
  to: ClientId;
  handoffPath: string;
  outcome: 'captured' | 'kept' | 'reviewed';
  session?: { client: ClientId; id: string; updatedAt: string };
  content: string;
  setup: SetupReport[];
  /** The changes and conflicts of all scopes together. */
  changes: string[];
  conflicts: string[];
  diff?: string;
  /** Anything else that did not work but does not stop the handoff. */
  warnings: string[];
  opened: boolean;
  /** What to type or run when the client was not opened with a prompt. */
  nextStep: string;
  /** The request that continues the work, for pasting into a client that could not be given it. */
  prompt: string;
  exitCode: number;
}

export interface SwitchTarget {
  id: ClientId;
  label: string;
  /** Its command is on PATH. */
  available: boolean;
  /** It continues the work by itself. Otherwise it only opens, and you ask it to. */
  takesPrompt: boolean;
  /** Onesetup can read its sessions, so the work can also be picked up from it later. */
  readable: boolean;
  /** The parts of a setup that Onesetup can write for it. */
  capabilities: ClientCapabilities;
  /** Its desktop app, when one is installed and Onesetup can open it. */
  app: string | null;
}

export interface AutoCaptureOptions extends PathResolveOptions {
  /** Turn it on or off. Leave out to only read the current state. */
  enable?: boolean;
  /** Replace a session hook script that was changed by hand. A backup is kept. */
  force?: boolean;
  quiet?: boolean;
}

export interface AutoCaptureResult {
  enabled: boolean;
  changes: string[];
  /** Reasons why it will not work, or not fully. */
  problems: string[];
}

export interface WatchOptions extends PathResolveOptions {
  quiet?: boolean;
  /** How often to look for changes that the file system did not report, in milliseconds. */
  pollMs?: number;
  /** The command that runs Onesetup, for the background process. Defaults to this one. */
  command?: { file: string; args: string[] };
  /** For `setWatchEnabled`: also start it right away. Defaults to true. */
  startNow?: boolean;
}

export interface WatchStatus {
  running: boolean;
  pid: number | null;
  /** It starts when you log in. */
  atLogin: boolean;
  /** The setting in ~/.agents/onesetup.config.json. */
  enabled: boolean;
  loginEntry: string;
  lastSync: { at: string; changes: string[]; conflicts: string[]; error: string | null } | null;
  workspaces: string[];
  log: string;
  logTail: string[];
}

export interface MemoryOptions extends PathResolveOptions {
  quiet?: boolean;
}

export interface MemoryLocation {
  agent: string;
  label: string;
  path: string;
  /**
   * `canonical`: the copy in ~/.agents/ that you edit. `synced`: kept in step with it. `off`: could be, but is turned
   * off. `agent-only`: only the agent can write it. `per-repository`: synced from inside each repository. `cloud`: online.
   */
  mode: 'canonical' | 'synced' | 'off' | 'agent-only' | 'per-repository' | 'cloud';
  exists: boolean;
  entries: number | null;
  /** For synced stores: whether a sync would leave it as it is. */
  inSync: boolean | null;
  note?: string;
}

export interface MemoryResult {
  locations: MemoryLocation[];
  initialized: boolean;
  /** Why the check could not run, such as a config file that does not parse. */
  problem: string | null;
  exitCode: number;
}

export type Severity = 'high' | 'medium' | 'low';

export interface AuditFinding {
  severity: Severity;
  /** Stable identifier, such as `hardcoded-secret`. */
  rule: string;
  title: string;
  fix: string;
  files: string[];
}

export interface AuditOptions extends PathResolveOptions {
  scope?: Scope;
  quiet?: boolean;
}

export interface AuditResult {
  findings: AuditFinding[];
  filesChecked: number;
  /** Files that could not be read, so nothing is known about them. */
  unreadable: string[];
  exitCode: number;
}

export interface CliOptions {
  command: string;
  subcommand: string;
  /** Second positional argument of a subcommand, such as `on` in `handoff auto on`. */
  value: string;
  scope: Scope;
  clientsArg: string;
  workspace: string;
  /** Undefined means the default for the scope. */
  importExisting: boolean | undefined;
  force: boolean;
  dryRun: boolean;
  diff: boolean;
  check: boolean;
  adopt: boolean;
  list: boolean;
  auto: boolean;
  sync: boolean;
  open: boolean;
  id: string;
  slug: string;
  from: string;
  session: string;
  /** watch: this is the background process. */
  background: boolean;
  /** init: do not start the background watcher. */
  watch: boolean;
  /** switch: open the desktop app instead of the terminal agent. */
  app: boolean;
}
