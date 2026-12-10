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

export type Scope = 'global' | 'workspace' | 'all';

export interface StdioMcpServerDef {
  enabled?: boolean;
  transport?: 'stdio';
  command: string;
  args?: string[];
  env?: Record<string, string>;
  targets?: ClientId[];
}

export interface HttpMcpServerDef {
  enabled?: boolean;
  transport: 'http';
  url: string;
  headers?: Record<string, string>;
  targets?: ClientId[];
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
  toolCategory?: 'shell' | string;
  matcher?: string;
  script: string;
  timeout?: number;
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

export interface BraidConfig {
  version?: number;
  clients?: ClientId[] | null;
  ignoreSkillDirs?: string[];
}

export interface CanonicalRootData {
  root: string;
  config: {
    clients: ClientId[] | null;
    ignoreSkillDirs: string[];
  };
  ignoredDirs: Set<string>;
  rulesContent: string;
  skillsDir: string;
  skills: Map<string, string>;
  mcpRegistry: McpRegistry;
  hooksManifest: HooksManifest;
  subagents: SubagentDef[];
}

export interface ManagedState {
  mcp: string[];
  hooks: string[];
  agents: string[];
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
    };
    workspace: {
      rules: string;
      skills: string;
      mcp: string;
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
}

export interface DetectedClient {
  id: ClientId;
  label: string;
  installed: boolean;
  scopeSupport: Array<'global' | 'workspace'>;
  primaryPath: string;
  detectedPaths: string[];
}

export interface BackupManager {
  backupFile(targetPath: string): void;
  backupDir(targetPath: string, label: string): void;
}

export interface TextWriter {
  writeText(targetPath: string, nextContent: string, label: string, options?: { backup?: boolean }): boolean;
  writeJsonSection(
    targetPath: string,
    existingObj: Record<string, unknown> | null,
    sectionKey: string,
    nextSectionVal: unknown,
    label: string,
    options?: { backup?: boolean }
  ): boolean;
  deleteFile(targetPath: string, label: string): boolean;
}

export interface SyncContext {
  scope: 'global' | 'workspace';
  home: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  workspace: string;
  paths: ClientPathsMap;
  canonical: CanonicalRootData;
  prevState: ManagedState;
  allManagedMcp: Set<string>;
  allManagedHooks: Set<string>;
  allManagedAgents: Set<string>;
  backups: BackupManager;
  check: boolean;
  dryRun: boolean;
  changes: string[];
  warnings: string[];
  io: TextWriter;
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
  importExisting?(args: { paths: ClientPathsMap; ignoredDirs: Set<string> }): ImportResult;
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
  importExisting?: boolean;
  force?: boolean;
  quiet?: boolean;
}

export interface InitResult {
  created: string[];
  importedSkills: string[];
  importedMcps: string[];
}

export interface SyncOptions extends PathResolveOptions {
  scope?: Scope;
  clientsArg?: string;
  check?: boolean;
  dryRun?: boolean;
  quiet?: boolean;
}

export interface SyncResult {
  inSync: boolean;
  changes: string[];
  warnings: string[];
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

export interface HandoffOptions {
  subcommand?: 'status' | 'init' | 'archive' | string;
  slug?: string;
  home?: string;
  workspace?: string;
  quiet?: boolean;
}

export interface HandoffResult {
  handoffPath?: string;
  archivedTo?: string | null;
  globalActivePath?: string;
  globalContent?: string;
  wsContent?: string;
}

export interface CliOptions {
  command: string;
  subcommand: string;
  scope: Scope;
  clientsArg: string;
  workspace: string;
  importExisting: boolean;
  force: boolean;
  dryRun: boolean;
  check: boolean;
  slug: string;
}
