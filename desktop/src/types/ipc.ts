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

export type ActiveScope = 'global' | 'workspace';

/** Which tool's latest session to capture. `auto` picks the most recent one. */
export type CaptureSource = 'auto' | 'claude-code' | 'codex' | 'copilot' | 'gemini-cli' | 'cursor' | 'hermes';

export type NavTab = 'overview' | 'mcp' | 'rules' | 'skills' | 'hooks' | 'memory' | 'handoff' | 'security' | 'backups';

export interface SwitchTarget {
  id: ClientId;
  label: string;
  available: boolean;
  takesPrompt: boolean;
  readable: boolean;
  capabilities: ClientCapabilities;
  /** Its desktop app, when one is installed and Onesetup can open it. */
  app: string | null;
}

export interface SessionInfo {
  client: ClientId;
  id: string;
  updatedAt: string;
  title: string;
  latestRequest: string;
  unfinished: boolean;
}

export interface SetupReport {
  scope: 'global' | 'workspace';
  status: 'applied' | 'pending' | 'matched' | 'conflict' | 'skipped' | 'failed';
  changes: string[];
  conflicts: string[];
  reason?: string;
}

export interface SwitchResult {
  to: ClientId;
  handoffPath: string;
  outcome: 'captured' | 'kept' | 'reviewed';
  session?: { client: ClientId; id: string; updatedAt: string };
  content: string;
  setup: SetupReport[];
  diff?: string;
  changes: string[];
  conflicts: string[];
  warnings: string[];
  opened: boolean;
  nextStep: string;
  /** What to ask the agent when it could not be started with the request. */
  prompt: string;
  exitCode: number;
}

export interface AutoCaptureState {
  enabled: boolean;
  changes: string[];
  problems: string[];
}

export interface AuditFinding {
  severity: 'high' | 'medium' | 'low';
  rule: string;
  title: string;
  fix: string;
  files: string[];
}

export interface AuditResult {
  findings: AuditFinding[];
  filesChecked: number;
  unreadable: string[];
  exitCode: number;
}

export interface StdioMcpDef {
  enabled?: boolean;
  transport?: 'stdio';
  command: string;
  args?: string[];
  env?: Record<string, string>;
  targets?: ClientId[];
  native?: Partial<Record<ClientId, Record<string, unknown>>>;
}

export interface HttpMcpDef {
  enabled?: boolean;
  transport: 'http' | 'sse';
  url: string;
  headers?: Record<string, string>;
  targets?: ClientId[];
  native?: Partial<Record<ClientId, Record<string, unknown>>>;
}

export type McpServerDef = StdioMcpDef | HttpMcpDef;

export interface DetectedClient {
  id: ClientId;
  label: string;
  installed: boolean;
  scopeSupport: Array<'global' | 'workspace'>;
  primaryPath: string;
  detectedPaths: string[];
}

export interface SyncResult {
  inSync: boolean;
  changes: string[];
  conflicts: string[];
  warnings: string[];
  notes: string[];
  diff?: string;
  backups: string[];
  syncedAdapters: Partial<Record<'global' | 'workspace', ClientId[]>>;
  exitCode: number;
}

export interface DoctorResult {
  ok: boolean;
  summary: string[];
  issues: string[];
  exitCode: number;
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

export interface SetupCounts {
  rulesChars: number;
  skills: number;
  mcpServers: number;
  hooks: number;
  subagents: number;
}

export interface DashboardData {
  home: string;
  platform: string;
  workspace: string;
  globalInitialized: boolean;
  workspaceInitialized: boolean;
  globalRoot: string;
  workspaceRoot: string;
  clients: DetectedClient[];
  capabilities: Record<ClientId, ClientCapabilities>;
  check: SyncResult;
  doctor: DoctorResult;
  counts: SetupCounts;
  /** What the global setup adds to a workspace. Null in the global scope. */
  inherited: SetupCounts | null;
  configuredClients: ClientId[];
}

export interface SkillEntry {
  name: string;
  path: string;
  skillMdPath: string;
  description: string;
  clientLinks: Array<{ clientId: ClientId; linked: boolean; targetPath: string }>;
}

export interface HookManifestEntry {
  id: string;
  enabled?: boolean;
  event: string;
  toolCategory?: string;
  matcher?: string;
  script: string;
  timeout?: number;
}

export interface SubagentItem {
  name: string;
  description: string;
  readonly: boolean;
  body: string;
  filePath: string;
}

export interface BackupEntry {
  timestamp: string;
  path: string;
  restorable: boolean;
  files: Array<{
    name: string;
    relPath: string;
    fullPath: string;
    size: number;
    mtime: string;
    guessedTarget: string | null;
  }>;
}

export interface BaseOpts {
  scope?: ActiveScope;
  workspace?: string;
}

export type ProfileDocId = 'soul' | 'identity' | 'user' | 'tools';
export type InstructionPart = ProfileDocId | 'memory';
export type MemoryTargetId = 'hermes' | 'openclaw' | 'gemini' | 'claude-code';
export type ProfileDocKind = ProfileDocId | 'memory';

export interface MemorySettings {
  instructions: InstructionPart[];
  sync: boolean;
  targets: Record<MemoryTargetId, boolean>;
  watch: boolean;
}

export interface MemoryLocation {
  agent: string;
  label: string;
  path: string;
  mode: 'canonical' | 'synced' | 'off' | 'agent-only' | 'per-repository' | 'cloud';
  exists: boolean;
  entries: number | null;
  inSync: boolean | null;
  note?: string;
}

export interface WatchStatus {
  running: boolean;
  pid: number | null;
  atLogin: boolean;
  enabled: boolean;
  loginEntry: string;
  lastSync: { at: string; changes: string[]; conflicts: string[]; error: string | null } | null;
  workspaces: string[];
  log: string;
  logTail: string[];
}

/** Mirrors MemoryPageData in electron/service.ts. */
export interface MemoryPageData {
  initialized: boolean;
  globalRoot: string;
  configPath: string;
  settings: MemorySettings;
  partLabels: Record<InstructionPart, string>;
  targetLabels: Record<MemoryTargetId, string>;
  docs: Array<{ id: ProfileDocKind; label: string; path: string; content: string }>;
  inventory: { locations: MemoryLocation[]; initialized: boolean; problem: string | null; exitCode: number };
  watcher: WatchStatus;
  workspaceWatched: boolean;
}

/** Mirrors TerminalCommandStatus in electron/terminal-command.ts. */
export interface TerminalCommandStatus {
  installed: string | null;
  other: string | null;
  pathSetting: string;
  folder: string;
}

export interface OnesetupApi {
  getDashboard(opts: BaseOpts): Promise<DashboardData>;
  syncNow(opts: BaseOpts & { dryRun?: boolean; clientsArg?: string; scopeAll?: 'global' | 'workspace' | 'all' }): Promise<SyncResult>;
  initScope(opts: BaseOpts & { importExisting?: boolean; clientsArg?: string; force?: boolean }): Promise<{
    created: string[];
    importedSkills: string[];
    importedMcps: string[];
    importedRules: string[];
    warnings: string[];
  }>;
  getMcpServers(opts: BaseOpts): Promise<Record<string, McpServerDef>>;
  upsertMcpServer(opts: BaseOpts & { id: string; def: McpServerDef }): Promise<Record<string, McpServerDef>>;
  toggleMcpServer(opts: BaseOpts & { id: string; enabled: boolean }): Promise<Record<string, McpServerDef>>;
  deleteMcpServer(opts: BaseOpts & { id: string }): Promise<Record<string, McpServerDef>>;
  getRules(opts: BaseOpts): Promise<{
    filePath: string;
    content: string;
    previews: { claude: string; cursor: string; copilot: string; windsurf: string };
  }>;
  saveRules(opts: BaseOpts & { content: string }): Promise<{ filePath: string; saved: boolean }>;
  getSkills(opts: BaseOpts): Promise<SkillEntry[]>;
  readSkill(opts: { skillMdPath: string }): Promise<string>;
  createSkill(opts: BaseOpts & { name: string; description: string; body: string }): Promise<SkillEntry[]>;
  getHooksAndSubagents(opts: BaseOpts): Promise<{ hooks: HookManifestEntry[]; subagents: SubagentItem[] }>;
  toggleHook(opts: BaseOpts & { id: string; enabled: boolean }): Promise<HookManifestEntry[]>;
  saveSubagent(opts: BaseOpts & { name: string; description: string; readonly: boolean; body: string }): Promise<SubagentItem[]>;
  deleteSubagent(opts: BaseOpts & { name: string }): Promise<SubagentItem[]>;
  getHandoffAndMemory(opts: { workspace?: string }): Promise<{
    handoff: string;
    decisions: string;
    globalMemory: string;
    globalActive: string;
    sessionLog: string;
    archives: Array<{ name: string; fullPath: string; mtime: string }>;
  }>;
  saveMemoryFile(opts: {
    kind: 'handoff' | 'decisions' | 'global-memory' | 'global-active';
    content: string;
    workspace?: string;
  }): Promise<{ savedPath: string }>;
  initHandoff(opts: { workspace?: string }): Promise<void>;
  captureHandoff(opts: { workspace?: string; from?: CaptureSource }): Promise<{ archivedTo: string | null }>;
  getSwitchTargets(opts: { workspace?: string }): Promise<SwitchTarget[]>;
  getSessions(opts: { workspace?: string }): Promise<SessionInfo[]>;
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
  getAutoCapture(opts: { workspace?: string }): Promise<AutoCaptureState>;
  setAutoCapture(opts: { workspace?: string; enable: boolean; force?: boolean }): Promise<AutoCaptureState>;
  audit(opts: { workspace?: string }): Promise<AuditResult>;
  archiveHandoff(opts: { workspace?: string; slug?: string }): Promise<{ archivedTo: string | null }>;
  listBackups(opts: BaseOpts): Promise<BackupEntry[]>;
  readBackupFile(opts: BaseOpts & { filePath: string }): Promise<string>;
  restoreSnapshot(opts: BaseOpts & { id: string }): Promise<{ id: string; changes: string[]; conflicts: string[] }>;
  restoreBackupFile(opts: BaseOpts & { backupFilePath: string; targetPath: string }): Promise<{ restoredTo: string }>;
  getMemoryPage(opts: { workspace?: string }): Promise<MemoryPageData>;
  saveMemorySettings(opts: { workspace?: string; settings: Partial<Omit<MemorySettings, 'watch'>> }): Promise<SyncResult>;
  saveProfileDoc(opts: { workspace?: string; id: ProfileDocKind; content: string }): Promise<SyncResult>;
  syncMemoryNow(opts: { workspace?: string }): Promise<{ changes: string[]; conflicts: string[]; error: string | null }>;
  setWatcher(opts: { workspace?: string; action: 'enable' | 'disable' | 'start' | 'stop' }): Promise<WatchStatus>;
  setWorkspaceWatched(opts: { workspace?: string; watched: boolean }): Promise<WatchStatus>;
  /** Null in a development build, which cannot install the command. */
  getTerminalCommand(): Promise<TerminalCommandStatus | null>;
  installTerminalCommand(): Promise<TerminalCommandStatus>;
  removeTerminalCommand(): Promise<TerminalCommandStatus>;
  pickWorkspaceFolder(): Promise<string | null>;
  /** Light or dark window frame; "system" follows the computer. */
  setTheme(theme: 'system' | 'light' | 'dark'): Promise<void>;
  openPathInExplorer(targetPath: string): Promise<void>;
}

declare global {
  interface Window {
    onesetupApi: OnesetupApi;
  }
}
