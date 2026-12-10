export type ClientId =
  | 'antigravity'
  | 'claude-code'
  | 'claude-desktop'
  | 'codex'
  | 'cursor'
  | 'windsurf'
  | 'copilot'
  | 'gemini-cli'
  | 'opencode';

export type ActiveScope = 'global' | 'workspace';

export type NavTab = 'overview' | 'mcp' | 'rules' | 'skills' | 'hooks' | 'handoff' | 'backups';

export interface StdioMcpDef {
  enabled?: boolean;
  transport?: 'stdio';
  command: string;
  args?: string[];
  env?: Record<string, string>;
  targets?: ClientId[];
}

export interface HttpMcpDef {
  enabled?: boolean;
  transport: 'http';
  url: string;
  headers?: Record<string, string>;
  targets?: ClientId[];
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
  warnings: string[];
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
  counts: {
    rulesChars: number;
    skills: number;
    mcpServers: number;
    hooks: number;
    subagents: number;
  };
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

export interface BraidApi {
  getDashboard(opts: BaseOpts): Promise<DashboardData>;
  syncNow(opts: BaseOpts & { dryRun?: boolean; clientsArg?: string; scopeAll?: 'global' | 'workspace' | 'all' }): Promise<SyncResult>;
  initScope(opts: BaseOpts & { importExisting?: boolean; clientsArg?: string; force?: boolean }): Promise<{
    created: string[];
    importedSkills: string[];
    importedMcps: string[];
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
  archiveHandoff(opts: { workspace?: string; slug?: string }): Promise<{ archivedTo: string | null }>;
  listBackups(opts: BaseOpts): Promise<BackupEntry[]>;
  readBackupFile(opts: BaseOpts & { filePath: string }): Promise<string>;
  restoreBackupFile(opts: BaseOpts & { backupFilePath: string; targetPath: string }): Promise<{ restoredTo: string }>;
  pickWorkspaceFolder(): Promise<string | null>;
  openPathInExplorer(targetPath: string): Promise<void>;
}

declare global {
  interface Window {
    braidApi: BraidApi;
  }
}
