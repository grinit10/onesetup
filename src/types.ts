/**
 * @module types
 *
 * Shared TypeScript types used across Onesetup (CLI, core engine, client adapters, and desktop app).
 *
 * What is in this file:
 * - **Client IDs and paths**: names of every supported AI coding tool ({@link ClientId}), what each
 *   tool supports ({@link ClientCapabilities}), where its files live ({@link ClientPathsMap}), and
 *   what every adapter implements ({@link ClientAdapter}).
 * - **Your central `.agents/` files**: shapes of `onesetup.config.json` ({@link OnesetupConfig}),
 *   `mcp.json` ({@link McpRegistry}), `hooks.manifest.json` ({@link HooksManifest}), `subagents/`
 *   ({@link SubagentDef}), and everything loaded together into {@link CanonicalRootData}.
 * - **Sync ownership and planning**: how `state.json` remembers what Onesetup wrote so it never
 *   overwrites your hand-written config ({@link ManagedState}, {@link ClientState}), plus the
 *   {@link SyncContext} passed to adapters during a sync.
 * - **Command inputs and outputs**: options and return shapes for `init`, `sync`, `restore`,
 *   `doctor`, `handoff`, `sessions`, `switch`, `auto-capture`, `watch`, `memory`, `audit`, and
 *   CLI argument parsing.
 */
import type { MemoryEntry } from './core/memory.js';
import type { Plan } from './core/plan.js';

/**
 * ID of every AI coding client or agent supported by Onesetup.
 *
 * For example: `'claude-code'` for Claude Code CLI, `'codex'` for OpenAI Codex, or
 * `'antigravity'` for Google Antigravity.
 */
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
 * Which level of setup a command applies to:
 * - `'global'`: your user-wide `~/.agents/` folder and global client configs.
 * - `'workspace'`: a single repository's `.agents/` folder and project client configs.
 * - `'all'`: both `'global'` and `'workspace'`.
 */
export type Scope = 'global' | 'workspace' | 'all';

/**
 * One concrete scope (`'global'` or `'workspace'`) passed to adapters and backup/restore helpers.
 */
export type ActiveScope = Exclude<Scope, 'all'>;

/**
 * Extra client-specific fields for an MCP server that have no shared cross-client equivalent
 * (for example Codex's `startup_timeout_sec`). Onesetup copies these straight into that one
 * client's config entry and leaves all other clients untouched.
 *
 * @example
 * ```json
 * {
 *   "codex": { "startup_timeout_sec": 30 },
 *   "cursor": { "disabled": false }
 * }
 * ```
 */
export type NativeMcpOptions = Partial<Record<ClientId, Record<string, unknown>>>;

/**
 * Definition in `mcp.json` for an MCP server that Onesetup starts as a local command (stdio).
 *
 * @example
 * ```json
 * {
 *   "command": "npx",
 *   "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
 *   "env": { "LOG_LEVEL": "warn" },
 *   "targets": ["claude-code", "cursor"]
 * }
 * ```
 */
export interface StdioMcpServerDef {
  /** Whether to sync this server to clients. Defaults to `true` when left out. */
  enabled?: boolean;
  /** Optional connection type. Leaving it out or setting `'stdio'` means a local command. */
  transport?: 'stdio';
  /** Program or command to run when starting the MCP server (for example `'npx'` or `'uvx'`). */
  command: string;
  /** Command-line arguments passed after {@link command}. */
  args?: string[];
  /** Extra environment variables passed to the server process. */
  env?: Record<string, string>;
  /** Only send this server to these clients. If omitted, every MCP-capable client gets it. */
  targets?: ClientId[];
  /** Extra per-client settings copied straight into that client's config entry. */
  native?: NativeMcpOptions;
}

/**
 * Definition in `mcp.json` for a remote MCP server reached over HTTP or SSE.
 *
 * @example
 * ```json
 * {
 *   "transport": "http",
 *   "url": "https://mcp.example.com/mcp",
 *   "headers": { "Authorization": "Bearer ${API_TOKEN}" }
 * }
 * ```
 */
export interface HttpMcpServerDef {
  /** Whether to sync this server to clients. Defaults to `true` when left out. */
  enabled?: boolean;
  /** `'http'` uses Streamable HTTP; `'sse'` uses the older HTTP+SSE transport. */
  transport: 'http' | 'sse';
  /** Remote endpoint URL for the MCP server. */
  url: string;
  /** Optional HTTP headers sent with each request (for example auth tokens). */
  headers?: Record<string, string>;
  /** Only send this server to these clients. If omitted, every MCP-capable client gets it. */
  targets?: ClientId[];
  /** Extra per-client settings copied straight into that client's config entry. */
  native?: NativeMcpOptions;
}

/**
 * Either a local command MCP server ({@link StdioMcpServerDef}) or a remote URL MCP server
 * ({@link HttpMcpServerDef}) inside `mcp.json`.
 */
export type McpServerDef = StdioMcpServerDef | HttpMcpServerDef;

/**
 * Shape of `~/.agents/mcp.json` (global) or `<repo>/.agents/mcp.json` (workspace).
 *
 * @example
 * ```json
 * {
 *   "version": 1,
 *   "servers": {
 *     "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] }
 *   }
 * }
 * ```
 */
export interface McpRegistry {
  /** Optional format version number for future upgrades. */
  version?: number;
  /** Map from server name (such as `'github'`) to its server settings. */
  servers: Record<string, McpServerDef>;
}

/**
 * Lifecycle events in `hooks.manifest.json` when clients can run your hook scripts.
 */
export type HookEvent = 'SessionStart' | 'PreToolUse' | 'PostToolUse' | 'PreInvocation' | 'PostInvocation' | 'PostModelRequest' | 'Stop';

/**
 * One hook entry inside `hooks.manifest.json`.
 *
 * @example
 * ```json
 * {
 *   "id": "block-destructive-git",
 *   "event": "PreToolUse",
 *   "toolCategory": "shell",
 *   "script": "block-destructive-git.mjs",
 *   "timeout": 5000
 * }
 * ```
 */
export interface HookManifestEntry {
  /** Unique ID used in `state.json` and client configs so Onesetup knows which hooks it owns. */
  id: string;
  /** Whether to sync this hook. Defaults to `true` when left out. */
  enabled?: boolean;
  /** When the client should run {@link script} (for example `'SessionStart'` or `'PreToolUse'`). */
  event: HookEvent;
  /** Shorthand category such as `'shell'`, which each adapter translates to that client's shell tool name. For other tools, use `matcher`. */
  toolCategory?: string;
  /** Custom tool-name filter passed to the client when `toolCategory` doesn't cover what you need. */
  matcher?: string;
  /** Script filename or path relative to your canonical `hooks/` folder. */
  script: string;
  /** Optional time limit before the client cancels the hook (adapters convert units as each client expects). */
  timeout?: number;
  /** Only install this hook for these clients. Defaults to every client that supports hooks. */
  targets?: ClientId[];
}

/**
 * Shape of `~/.agents/hooks.manifest.json` or `<repo>/.agents/hooks.manifest.json`.
 *
 * @example
 * ```json
 * {
 *   "version": 1,
 *   "hooks": [
 *     { "id": "session-context", "event": "SessionStart", "script": "session-context.mjs" }
 *   ]
 * }
 * ```
 */
export interface HooksManifest {
  /** Optional format version number. */
  version?: number;
  /** List of hooks to write into clients that support lifecycle hooks. */
  hooks: HookManifestEntry[];
}

/**
 * One subagent loaded from a markdown file inside `subagents/` (with YAML frontmatter at the top).
 *
 * @example
 * A file `subagents/reviewer.md`:
 * ```markdown
 * ---
 * description: Reviews diffs for bugs before committing
 * readonly: true
 * ---
 * Check every changed file for edge cases and missing tests.
 * ```
 */
export interface SubagentDef {
  /** Subagent name, taken from its filename without `.md` (for example `'reviewer'`). */
  name: string;
  /** Short note telling the main agent when it should hand off work to this subagent. */
  description: string;
  /** If true, ask clients that support read-only subagents not to let it edit files. */
  readonly: boolean;
  /** Optional allowlist of clients that should receive this subagent. */
  targets?: ClientId[];
  /** Optional denylist of clients that should skip this subagent. */
  excludeTargets?: ClientId[];
  /** The prompt instructions below the YAML frontmatter block. */
  body: string;
}

/**
 * One slash command loaded from a markdown file inside `commands/` (with YAML frontmatter at the top).
 *
 * @example
 * A file `commands/review.md`:
 * ```markdown
 * ---
 * description: Review the staged changes
 * argument-hint: [focus area]
 * ---
 * Review the staged changes, paying attention to $ARGUMENTS.
 * ```
 */
export interface CommandDef {
  /** Command name, taken from its filename without `.md` (so `review.md` becomes `/review`). */
  name: string;
  /** One-line summary shown in the client's command picker. */
  description: string;
  /** Optional hint about the arguments the command takes (for example `[focus area]`). */
  argumentHint?: string;
  /** Optional allowlist of clients that should receive this command. */
  targets?: ClientId[];
  /** Optional denylist of clients that should skip this command. */
  excludeTargets?: ClientId[];
  /** The prompt below the frontmatter. `$ARGUMENTS` stands for whatever the user types after the command. */
  body: string;
}

/**
 * Target filtering metadata extracted from a skill's `SKILL.md` frontmatter (`targets` / `excludeTargets`).
 */
export interface SkillTargetFilter {
  /** Optional allowlist of clients that should link this skill. */
  targets?: ClientId[];
  /** Optional denylist of clients that should skip linking this skill. */
  excludeTargets?: ClientId[];
}

/**
 * One modular scoped rule loaded from `<canonicalRoot>/rules/<name>.md` (or `<repo>/.agents/<name>.md` in workspace scope).
 */
export interface ScopedRuleDef {
  /** Rule name derived from the filename without `.md`. */
  name: string;
  /** Optional display title used when inlining the rule into single-file clients. */
  title?: string;
  /** Human-readable description used by clients that support rule selection (Cursor, Copilot, Windsurf). */
  description: string;
  /** Optional glob patterns limiting which files this rule applies to. */
  globs?: string[];
  /** Optional override controlling whether the rule applies on every request instead of only matching files. */
  alwaysApply?: boolean;
  /** Optional allowlist of clients that should receive this rule. */
  targets?: ClientId[];
  /** Optional denylist of clients that should skip this rule. */
  excludeTargets?: ClientId[];
  /** Rule Markdown body below the YAML frontmatter block. */
  body: string;
}

/**
 * Shape of `~/.agents/permissions.json` or `<repo>/.agents/permissions.json`.
 *
 * Rules use Claude Code's syntax: `Tool` or `Tool(specifier)`, with the tools `Bash`, `Read`, `Edit`
 * and `WebFetch`. For a command prefix write `Bash(npm test:*)`; for a path write `Read(./.env)`.
 *
 * @example
 * ```json
 * { "version": 1, "allow": ["Bash(npm test:*)"], "ask": ["Bash(git push:*)"], "deny": ["Read(./.env)"] }
 * ```
 */
export interface PermissionsDef {
  /** Config format version number. */
  version?: number;
  /** Rules the agent may use without asking. */
  allow: string[];
  /** Rules the agent must ask about first. */
  ask: string[];
  /** Rules the agent must never use. */
  deny: string[];
}

/** Central profile files in `~/.agents/` (`SOUL.md`, `IDENTITY.md`, `USER.md`, `TOOLS.md`) describing the agent and who it works for. */
export type ProfileDocId = 'soul' | 'identity' | 'user' | 'tools';

/** Built-in sections that can be appended to the instructions file Onesetup writes for every agent. */
export type BuiltinInstructionPart = ProfileDocId | 'memory';

/** Pieces that can be appended to shared agent instructions (built-in parts plus custom `~/.agents/<name>.md` doc IDs). */
export type InstructionPart = BuiltinInstructionPart | (string & {});

/** One custom global instruction document discovered at `~/.agents/<name>.md`. */
export interface CustomProfileDoc {
  /** Document ID derived from the filename without `.md` (for example `'key-job'`). */
  id: string;
  /** Exact filename inside `~/.agents/` (for example `'key-job.md'`). */
  file: string;
  /** Display title derived from frontmatter `title`, leading `# Heading`, or humanized filename. */
  title: string;
  /** Optional allowlist of clients that should receive this document. */
  targets?: ClientId[];
  /** Optional denylist of clients that should skip this document. */
  excludeTargets?: ClientId[];
  /** Meaningful Markdown body (frontmatter stripped), or `''` when comment/template-only. */
  body: string;
}

/** Agents and memory stores whose memories Onesetup keeps in sync with `~/.agents/memory/`. */
export type MemoryTargetId = 'hermes' | 'openclaw' | 'gemini' | 'claude-code';

/**
 * Settings controlling which central profile docs and memory notes get included in shared instructions.
 */
export interface ProfileSettings {
  /**
   * Profile docs (built-in, custom `~/.agents/<name>.md`, and `'memory'`) appended to instructions
   * for agents that don't have their own dedicated files.
   */
  instructions?: InstructionPart[];
  /**
   * Optional per-client override specifying exactly which profile docs and `'memory'` sections
   * a client should receive. When omitted for a client, Onesetup uses `instructions`.
   */
  perClient?: Partial<Record<ClientId, InstructionPart[]>>;
  /**
   * Strip foreign agent identity sentences (such as "You are Hermes Agent...") when rendering
   * instructions for persona-sensitive coding tools. Defaults to `true`.
   */
  sanitizePersona?: boolean;
}

/**
 * Settings for syncing memories across agents and running the background file watcher.
 */
export interface MemorySettings {
  /** Keep memory in sync across agents. Defaults to `true`. */
  sync?: boolean;
  /** Turn individual memory stores off (`false`). Every store is on by default. */
  targets?: Partial<Record<MemoryTargetId, boolean>>;
  /** Run `onesetup watch` in the background and start it automatically at login. */
  watch?: boolean;
}

/**
 * Shape of `onesetup.config.json` inside `~/.agents/` or `<repo>/.agents/`.
 *
 * @example
 * ```json
 * {
 *   "version": 1,
 *   "clients": ["claude-code", "codex", "cursor"],
 *   "ignoreSkillDirs": [".git", "node_modules"],
 *   "memory": { "sync": true, "watch": true }
 * }
 * ```
 */
export interface OnesetupConfig {
  /** Optional config format version number. */
  version?: number;
  /** Explicit list of client IDs to sync in this scope, or `null` to auto-detect / use defaults. */
  clients?: ClientId[] | null;
  /** Folder names to skip when reading or importing `skills/` (for example `node_modules`). */
  ignoreSkillDirs?: string[];
  /** Which profile docs and memory notes to append to agent instructions (global scope). */
  profile?: ProfileSettings;
  /** Cross-agent memory sync and background watcher settings. */
  memory?: MemorySettings;
}

/**
 * Everything loaded from `~/.agents/` (global) or `<repo>/.agents/` (workspace), with defaults
 * already filled in and ready for adapters to read.
 */
export interface CanonicalRootData {
  /** Full path to the canonical folder (`~/.agents` or `<repo>/.agents`). */
  root: string;
  /** Normalized config with all default values applied. */
  config: {
    /** Selected client IDs, or `null` to auto-detect. */
    clients: ClientId[] | null;
    /** List of folder names skipped when scanning `skills/`. */
    ignoreSkillDirs: string[];
    /** Profile settings with default `instructions` list, optional `perClient` overrides, and `sanitizePersona` flag. */
    profile: { instructions: InstructionPart[]; perClient?: Partial<Record<ClientId, InstructionPart[]>>; sanitizePersona?: boolean };
    /** Memory settings with `sync`, every target flag, and `watch` filled in. */
    memory: { sync: boolean; targets: Record<MemoryTargetId, boolean>; watch: boolean };
  };
  /** Set version of `config.ignoreSkillDirs` for fast folder-skip checks while scanning skills. */
  ignoredDirs: Set<string>;
  /** Full path to `AGENTS.md` for this scope. */
  rulesPath: string;
  /** Combined instructions written to agents: `AGENTS.md`, plus any global profile/memory sections turned on in config. */
  rulesContent: string;
  /** Contents of `AGENTS.md` on its own, without appended profile or memory sections. */
  agentsMdContent: string;
  /** Text of each profile file (`soul`, `identity`, `user`, `tools`). Empty in workspace scope, or when a file still only contains the untouched starter template. */
  profile: Record<ProfileDocId, string>;
  /** Optional target filters parsed from frontmatter on built-in and custom global profile documents. */
  profileTargets?: Partial<Record<string, SkillTargetFilter>>;
  /** Custom global instruction documents discovered at `~/.agents/<name>.md`. */
  customProfileDocs?: CustomProfileDoc[];
  /** Full path to the canonical `skills/` folder. */
  skillsDir: string;
  /** Map from skill folder name (for example `'deploy'`) to its full directory path. */
  skills: Map<string, string>;
  /** Optional per-skill target filters parsed from `SKILL.md` frontmatter. */
  skillTargets?: Map<string, SkillTargetFilter>;
  /** Parsed modular scoped rules from `rules/*.md`. */
  scopedRules?: ScopedRuleDef[];
  /** Parsed servers from `mcp.json`. */
  mcpRegistry: McpRegistry;
  /** Parsed hooks from `hooks.manifest.json`. */
  hooksManifest: HooksManifest;
  /** Parsed subagents from `subagents/*.md`. */
  subagents: SubagentDef[];
  /** Parsed slash commands from `commands/*.md`. */
  commands: CommandDef[];
  /** Parsed permission rules from `permissions.json`. */
  permissions: PermissionsDef;
}

/**
 * Record of what Onesetup itself wrote into one client's config files.
 * Onesetup checks this list before updating or removing entries so it never touches your own manual entries.
 */
export interface ClientState {
  /** Names of MCP servers Onesetup wrote to this client. */
  mcp: string[];
  /** IDs of hooks Onesetup wrote to this client. */
  hooks: string[];
  /** Names of subagent files Onesetup wrote to this client. */
  agents: string[];
  /** Exact hook command strings, used for clients whose hook format has no ID field. */
  hookCommands: string[];
  /** Names of slash command files Onesetup wrote to this client. */
  commands?: string[];
  /** Permission rules Onesetup wrote to this client, as `<decision>:<rule>` (for example `deny:Read(.env)`). */
  permissions?: string[];
  /** Names of scoped rule files Onesetup wrote to this client from `.agents/rules/`. */
  rules?: string[];
}

/**
 * Shape of `state.json`, which tracks what Onesetup wrote per client so user-added entries in
 * shared client config files are preserved across syncs.
 *
 * @example
 * ```json
 * {
 *   "version": 2,
 *   "clients": {
 *     "claude-code": { "mcp": ["github"], "hooks": ["session-context"], "agents": [], "hookCommands": [] }
 *   }
 * }
 * ```
 */
export interface ManagedState {
  /** Format version (`2` stores ownership separately per client). */
  version: 2;
  /** Ownership records keyed by client ID. */
  clients: Partial<Record<ClientId, ClientState>>;
  /** Ownership IDs carried over from an older v1 `state.json`, which didn't record which client owned each ID. */
  legacy?: ClientState;
}

/**
 * Which features and scopes a {@link ClientAdapter} supports.
 */
export interface ClientCapabilities {
  /** Client supports instruction/rules files (such as `CLAUDE.md`, `AGENTS.md`, or `.cursor/rules`). */
  rules: boolean;
  /** Client supports skill folders or skill symlinks/junctions. */
  skills: boolean;
  /** Client supports MCP server definitions. */
  mcp: boolean;
  /** Client supports lifecycle hooks. */
  hooks: boolean;
  /** Client supports subagent definitions. */
  subagents: boolean;
  /** Client supports slash commands. Left out by adapters that do not sync them. */
  commands?: boolean;
  /** Client supports permission rules. Left out by adapters that do not sync them. */
  permissions?: boolean;
  /** Adapter can sync user-wide (`global`) configuration. */
  global: boolean;
  /** Adapter can sync repository-level (`workspace`) configuration. */
  workspace: boolean;
}

/**
 * Every file and folder path Onesetup reads or writes—both for your central `.agents/` folders
 * and for each supported AI coding client—in both global and workspace scopes.
 *
 * Built by {@link getClientPaths} for the current OS, home directory, and repository path.
 */
export interface ClientPathsMap {
  /** Central Onesetup folders (`~/.agents` and `<repo>/.agents`). */
  canonical: {
    /** Global central folder (`~/.agents`). */
    globalRoot: string;
    /** Global shared skills folder (`~/.agents/skills`). */
    globalSkills: string;
    /** Workspace central folder (`<repo>/.agents`). */
    workspaceRoot: string;
    /** Workspace instructions file (`<repo>/AGENTS.md`). */
    workspaceAgentsMd: string;
  };
  /** Antigravity (Gemini desktop/IDE agent) global and workspace paths. */
  antigravity: {
    global: {
      rules: string;
      skills: string;
      mcp: string;
      hooks: string;
      pluginDir: string;
      /** Older Antigravity plugin path checked or cleaned up for backwards compatibility. */
      legacyPluginDir: string;
    };
    workspace: {
      rules: string;
      skills: string;
      hooks: string;
      pluginDir: string;
    };
  };
  /** Claude Code CLI global and workspace paths. */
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
  /** Claude Desktop global MCP config path (`workspace` is `null` because Claude Desktop has no per-repo config). */
  'claude-desktop': {
    global: {
      mcp: string;
    };
    workspace: null;
  };
  /** OpenAI Codex CLI/IDE global and workspace paths. */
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
  /** Cursor global and workspace paths. */
  cursor: {
    global: {
      skills: string;
      mcp: string;
      hooks: string;
      agents: string;
      /** Cursor CLI settings file, where its `permissions` live. */
      cliConfig: string;
    };
    workspace: {
      rules: string;
      skills: string;
      mcp: string;
      hooks: string;
      agents: string;
      /** Cursor CLI project settings file (only `permissions` can be set here). */
      cliConfig: string;
    };
  };
  /** Windsurf global MCP and workspace rules paths. */
  windsurf: {
    global: {
      mcp: string;
    };
    workspace: {
      rules: string;
    };
  };
  /** Devin global and workspace paths. */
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
  /** GitHub Copilot CLI/VS Code global and workspace paths. */
  copilot: {
    global: {
      rules: string;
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
  /** Google Gemini CLI global and workspace paths. */
  'gemini-cli': {
    global: {
      rules: string;
      settings: string;
    };
    workspace: {
      rules: string;
    };
  };
  /** OpenCode global and workspace paths. */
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
      /** SQLite session/state database path inside the Hermes home folder. */
      stateDb: string;
      profiles: string;
    };
    workspace: {
      rules: string;
    };
  };
  /** OpenClaw: state in `~/.openclaw` (or `$OPENCLAW_STATE_DIR`), and the agent's own files inside its workspace (`workspace` is `null` here because OpenClaw uses one global agent workspace). */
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
      /** Folder holding OpenClaw's daily memory markdown logs. */
      daily: string;
      skills: string;
      agents: string;
    };
    workspace: null;
  };
}

/**
 * Detection summary for one AI client returned by {@link detectInstalledClients} / `onesetup detect`.
 */
export interface DetectedClient {
  /** Client ID (for example `'claude-code'`). */
  id: ClientId;
  /** Friendly display name (for example `'Claude Code'`). */
  label: string;
  /** True if Onesetup found the client's executable on PATH or its config files/folders on disk. */
  installed: boolean;
  /** Which scopes this client supports (`'global'`, `'workspace'`, or both). */
  scopeSupport: Array<'global' | 'workspace'>;
  /** Main config file or folder path for this client. */
  primaryPath: string;
  /** Exact files, folders, or executables found on disk that caused Onesetup to mark it installed. */
  detectedPaths: string[];
}

/**
 * Workspace passed to every {@link ClientAdapter} during a sync or check.
 *
 * Adapters do not edit files on disk directly—instead, they read and stage changes through
 * `ctx.io` (a {@link Plan}). That way, if any adapter throws or fails, nothing is written to disk.
 */
export interface SyncContext {
  /** Paths and recovery guidance for conflicts reported to the user. */
  conflictDetails?: SyncConflictDetail[];
  /** Scope currently being synced (`'global'` or `'workspace'`). */
  scope: ActiveScope;
  /** Host OS platform (`process.platform`, or an override in tests). */
  platform: NodeJS.Platform;
  /** All resolved paths for central `.agents/` folders and every client. */
  paths: ClientPathsMap;
  /** Loaded central files (`AGENTS.md`, skills, MCP servers, hooks, subagents) for {@link scope}. */
  canonical: CanonicalRootData;
  /** True during `onesetup check` (read-only mode that only looks for out-of-sync files). */
  check: boolean;
  /** When true, Onesetup is allowed to overwrite conflicting config that the user created outside Onesetup. */
  adopt: boolean;
  /** Staged file reader/writer; all adapters read and queue writes here before anything touches disk. */
  io: Plan;
  /** Returns what Onesetup wrote to this client in past syncs (from `state.json`). */
  owned(client: ClientId): ClientState;
  /** Saves what Onesetup owns in this client after the current sync finishes. */
  record(client: ClientId, patch: Partial<ClientState>): void;
  /** User-edited files or entries that were skipped because they differ from the central version and `adopt` was false. */
  conflicts: string[];
  /** Non-fatal problems noticed while planning the sync. */
  warnings: string[];
  /** Informational notes about harmless local differences that don't count as drift. */
  notes: string[];
  /** Merged memory entries for clients (like Gemini CLI) that store memory inside a Onesetup-generated file, or `null` to leave memory out. */
  memory: { gemini: MemoryEntry[] | null };
}

/**
 * Existing skills and MCP servers found in a client's config during `onesetup init --import`.
 */
export interface ImportResult {
  /** Skill folders found in the client's existing directory. */
  skills: Array<{ name: string; sourceDir: string }>;
  /** MCP server definitions read from the client's existing config files. */
  mcpServers: Record<string, McpServerDef>;
}

/**
 * Contract that every AI coding client adapter in `src/adapters/` implements.
 */
export interface ClientAdapter {
  /** Unique client ID (for example `'codex'`). */
  id: ClientId;
  /** Friendly display name used in terminal output, logs, and the desktop app. */
  label: string;
  /** Which features (`rules`, `skills`, `mcp`, `hooks`, `subagents`) and scopes this adapter supports. */
  capabilities: ClientCapabilities;
  /** Stage global-scope updates for this client into `ctx.io`. */
  syncGlobal(ctx: SyncContext): void;
  /** Syncs user hooks alone when a command changes an optional global hook. */
  syncGlobalHooks?(ctx: SyncContext): void;
  /** Stage workspace-scope updates for this client into `ctx.io`. */
  syncWorkspace(ctx: SyncContext): void;
  /** Return file paths that may hold hand-written instructions before Onesetup takes over (used by `init --import`). */
  rulesFiles?(paths: ClientPathsMap, scope: ActiveScope): string[];
  /** Read existing global skills and MCP servers from this client for `init --import`. */
  importExisting?(args: { paths: ClientPathsMap; ignoredDirs: Set<string> }): ImportResult;
  /** Read existing profile files (such as `SOUL.md` or `USER.md`) that this client already has, for `init --import`. */
  profileFiles?(paths: ClientPathsMap): Partial<Record<ProfileDocId, string>>;
  /** Return the repo-level MCP config file path and a loader for servers defined there (used by `init --import` in workspace scope). */
  importWorkspaceMcp?(paths: ClientPathsMap): { filePath: string; servers: () => Record<string, McpServerDef> };
}

/**
 * Optional overrides for home folder, OS platform, environment variables, and repository path.
 * Mostly used in tests and the desktop app so callers don't have to mutate `process.env` or `process.cwd()`.
 */
export interface PathResolveOptions {
  /** Override the user home folder (`os.homedir()`). */
  home?: string;
  /** Override the OS platform (`process.platform`, for example `'win32'` or `'darwin'`). */
  platform?: NodeJS.Platform;
  /** Override environment variable lookup (`process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Override the workspace repository path (`process.cwd()`). */
  workspace?: string;
}

/**
 * Options passed to {@link runInit}.
 *
 * @example
 * ```ts
 * runInit({ scope: 'workspace', workspace: '/path/to/repo', importExisting: true });
 * ```
 */
export interface InitOptions extends PathResolveOptions {
  /** Which scope to set up (`'global'`, `'workspace'`, or `'all'`). Defaults to `'global'`. */
  scope?: Scope;
  /** Comma-separated client selection (`'auto'`, `'all'`, or IDs like `'claude-code,codex'`). */
  clientsArg?: string;
  /** Pull in existing client rules, skills, and MCP servers. Defaults to `true` the first time a repository is initialized. */
  importExisting?: boolean;
  /** In global scope, start the background watcher and enable it at login. Defaults to `true` in the CLI. */
  watch?: boolean;
  /** Reset existing canonical files back to starter templates (saving backups of overwritten files). */
  force?: boolean;
  /** Don't print progress messages to the console. */
  quiet?: boolean;
}

/**
 * Summary returned by {@link runInit}.
 */
export interface InitResult {
  /** Canonical files or folders created or updated during `init`. */
  created: string[];
  /** Names of skills copied into `.agents/skills/` from existing clients. */
  importedSkills: string[];
  /** Names of MCP servers imported into `mcp.json` from existing clients. */
  importedMcps: string[];
  /** Paths of instruction or profile files imported into `.agents/`. */
  importedRules: string[];
  /** Non-fatal warnings encountered while importing or setting up the watcher. */
  warnings: string[];
  /** Existing client config that Onesetup left untouched, plus hints on what to do next. */
  notes: string[];
  /** Client IDs selected for each initialized scope. */
  clients: Partial<Record<ActiveScope, ClientId[]>>;
  /** Backup folder paths created for any overwritten files. */
  backups: string[];
}

/**
 * Options passed to {@link runSync}.
 *
 * @example
 * ```ts
 * // Preview changes with a unified diff without touching disk:
 * const preview = runSync({ scope: 'all', dryRun: true, diff: true });
 * ```
 */
export interface SyncOptions extends PathResolveOptions {
  /** Scope to sync (`'global'`, `'workspace'`, or `'all'`). */
  scope?: Scope;
  /** Comma-separated client filter (`'auto'`, `'all'`, or explicit IDs like `'codex,cursor'`). */
  clientsArg?: string;
  /** Check whether clients are out of sync without writing any files; sets `exitCode: 1` if drift is found. */
  check?: boolean;
  /** Plan changes and detect conflicts without writing anything to disk. */
  dryRun?: boolean;
  /** Let sync overwrite conflicting entries that Onesetup didn't originally create. */
  adopt?: boolean;
  /** Include a unified diff string of every planned file change in the returned result. */
  diff?: boolean;
  /** Don't print progress messages to the console. */
  quiet?: boolean;
}

/**
 * Summary returned by {@link runSync}.
 */
export interface SyncResult {
  /** Conflicts with a client path and a shared source the user can review. */
  conflictDetails?: SyncConflictDetail[];
  /** True when everything already matches (no pending changes and no conflicts). */
  inSync: boolean;
  /** Paths or short descriptions of files changed (or planned in dry-run/check mode). */
  changes: string[];
  /** Existing user-edited targets skipped because `--adopt` was not enabled. */
  conflicts: string[];
  /** Non-fatal warnings emitted while planning or applying changes. */
  warnings: string[];
  /** Harmless local differences that do not count as out-of-sync drift. */
  notes: string[];
  /** Unified diff text when `diff: true` was passed. */
  diff?: string;
  /** Paths of backup folders created during this sync (pass a folder name to {@link runRestore} to undo). */
  backups: string[];
  /** Client IDs synced in each scope. */
  syncedAdapters: Partial<Record<'global' | 'workspace', ClientId[]>>;
  /** Exit code (`0` when clean/in sync, `1` when `check` finds drift or sync fails). */
  exitCode: number;
}

/** File locations and recovery type for a sync conflict. */
export interface SyncConflictDetail {
  message: string;
  clientPath: string;
  sourcePath: string;
  kind: 'text' | 'mcp' | 'hook' | 'skill' | 'subagent' | 'command';
  /** True for text that can be appended as plain Markdown. */
  autoMerge?: boolean;
  /** Adapter that reported the conflict. */
  clientId?: ClientId;
}

/**
 * Options passed to {@link runDoctor}.
 */
export interface DoctorOptions extends PathResolveOptions {
  /** Don't print diagnostic output to the console. */
  quiet?: boolean;
}

/**
 * Health-check report returned by {@link runDoctor}.
 */
export interface DoctorResult {
  /** True if all canonical files, client JSON/TOML files, and skill symlinks/junctions look healthy. */
  ok: boolean;
  /** High-level checks that passed or describe the current setup. */
  summary: string[];
  /** Concrete problems found in canonical or client configs that need attention. */
  issues: string[];
  /** Exit code (`0` when `ok` is true, `1` otherwise). */
  exitCode: number;
}

/**
 * Options passed to {@link runRestore}.
 */
export interface RestoreOptions extends PathResolveOptions {
  /** Which backup store to restore from (`'global'` or `'workspace'`). */
  scope: ActiveScope;
  /** Backup folder name (defaults to the most recent backup in that scope). */
  id?: string;
  /** Preview what restore would put back without editing files on disk. */
  dryRun?: boolean;
  /** Include a unified diff of planned restore edits. */
  diff?: boolean;
  /** Overwrite files even if someone edited them after Onesetup created the backup. */
  force?: boolean;
  /** Don't print restore output to the console. */
  quiet?: boolean;
}

/**
 * Result returned by {@link runRestore}.
 */
export interface RestoreResult {
  /** Folder name/ID of the backup snapshot that was restored (or previewed). */
  id: string;
  /** Files restored or removed during rollback. */
  changes: string[];
  /** Files skipped because they were modified after the backup and `force` was false. */
  conflicts: string[];
  /** Unified diff text when `diff: true` was passed. */
  diff?: string;
  /** Safety backups created before overwriting current files during restore. */
  backups: string[];
  /** Exit code (`0` on a clean restore, `1` if conflicts remain or the backup doesn't exist). */
  exitCode: number;
}

/**
 * Metadata summary for one saved backup snapshot folder.
 */
export interface BackupSummary {
  /** Backup folder name (typically a timestamp + command name, such as `'2026-04-01T12-00-00Z-sync'`). */
  id: string;
  /** ISO-8601 timestamp when the backup was created. */
  createdAt: string;
  /** Command that created the backup (`'sync'`, `'init'`, `'restore'`, etc.). */
  command: string;
  /** Original file paths saved inside this backup snapshot. */
  paths: string[];
}

/**
 * Options passed to {@link runHandoff}.
 */
export interface HandoffOptions {
  /** Action to run: `'status'` (default), `'init'`, `'capture'`, or `'archive'`. Use {@link runSwitch} to capture and open another client. */
  subcommand?: string;
  /** Short name suffix added when archiving the current handoff note. */
  slug?: string;
  /** For `capture`: which client session to read (`'auto'` for the latest, `'claude-code'`, `'codex'`, etc.). */
  from?: string;
  /** For `capture`: exact session ID (or starting prefix) instead of picking the latest. Use {@link runSessions} to list IDs. */
  session?: string;
  /** For `capture`: build and return the note without writing it to disk. */
  dryRun?: boolean;
  /** For `capture`: only update an earlier auto-captured note; never overwrite a handoff note written by hand. */
  auto?: boolean;
  /** Override the user home folder. */
  home?: string;
  /** Override environment variables. */
  env?: NodeJS.ProcessEnv;
  /** Override the workspace repository path. */
  workspace?: string;
  /** Don't print handoff output to the console. */
  quiet?: boolean;
}

/**
 * Result returned by {@link runHandoff}.
 */
export interface HandoffResult {
  /** Path of the handoff note file operated on (for example `<repo>/.agents/memory/local/HANDOFF.md`). */
  handoffPath?: string;
  /** Markdown text of the captured or inspected handoff note. */
  content?: string;
  /** For `capture`: whether a new note was written (`'captured'`), an existing manual note was left alone (`'kept'`), or no session was found (`'no-session'`). */
  outcome?: 'captured' | 'kept' | 'no-session';
  /** Metadata for the session that `capture` read from. */
  session?: { client: ClientId; id: string; updatedAt: string };
  /** Archive file path when `archive` moved an active handoff note, or `null` if there was nothing to archive. */
  archivedTo?: string | null;
  /** Path to the global active-context file (`~/.agents/memory/active-context.md`). */
  globalActivePath?: string;
  /** Contents of the global active-context file, if it exists. */
  globalContent?: string;
  /** Contents of the workspace `HANDOFF.md` file, if it exists. */
  wsContent?: string;
}

/**
 * Options passed to {@link runSwitch} to capture the current session and continue in another AI client.
 *
 * @example
 * ```ts
 * runSwitch({ to: 'codex', from: 'claude-code', open: 'here' });
 * ```
 */
export interface SwitchOptions extends PathResolveOptions {
  /** Client to continue in (for example `'codex'` or `'claude-code'`). */
  to: string;
  /** Client to read the session from (`'auto'` picks the newest session from any *other* client). */
  from?: string;
  /** Exact session ID (or starting prefix) to capture instead of the latest one. */
  session?: string;
  /** Sync the target client's configuration before launching it. Defaults to `true`. */
  sync?: boolean;
  /** How to open the target client: `'here'` (this terminal), `'window'` (a new terminal window), or `'no'` (prepare only). */
  open?: 'here' | 'window' | 'no';
  /** Open the client's desktop app (Claude, Codex, Hermes Desktop, or Antigravity) instead of its CLI. */
  app?: boolean;
  /** Preview capture and sync changes without writing files or opening the target client. */
  dryRun?: boolean;
  /** Include a unified diff of setup changes in the returned {@link SwitchResult}. */
  diff?: boolean;
  /**
   * Used by interactive UIs after a `dryRun` + `diff` preview: runs with the user's edited `note`,
   * and aborts if the pending config diff changed since the user reviewed it.
   */
  reviewed?: { note: string; diff: string };
  /** Don't print output to the console. */
  quiet?: boolean;
}

/** Sync outcome for the target client in one scope during `runSwitch`. */
export interface SetupReport {
  /** Scope checked or updated (`'global'` or `'workspace'`). */
  scope: ActiveScope;
  /**
   * Outcome for this scope:
   * - `'applied'`: files were written.
   * - `'pending'`: files would be written (shown in dry-run mode).
   * - `'matched'`: everything already matched.
   * - `'conflict'`: skipped because existing files were edited outside Onesetup.
   * - `'skipped'` / `'failed'`: not synced (see `reason` for details).
   * Note that `conflicts` can also appear alongside `'applied'` or `'pending'` when some files succeeded and others conflicted.
   */
  status: 'applied' | 'pending' | 'matched' | 'conflict' | 'skipped' | 'failed';
  /** Files modified (or planned) in this scope. */
  changes: string[];
  /** Conflicting files left untouched in this scope. */
  conflicts: string[];
  /** Explanation when status is `'skipped'`, `'failed'`, or `'conflict'`. */
  reason?: string;
}

/**
 * Summary of one readable AI coding session found on disk.
 */
export interface SessionInfo {
  /** Which client wrote this session log. */
  client: ClientId;
  /** Session ID (usually a UUID or log filename without extension). */
  id: string;
  /** ISO-8601 timestamp of the last activity in this session. */
  updatedAt: string;
  /** The client's session title, or the latest user message, with known API keys/tokens stripped out. */
  title: string;
  /** Most recent user request found in the session, with known secret formats redacted. */
  latestRequest: string;
  /** True if the agent appeared to still be mid-task when the session stopped. */
  unfinished: boolean;
}

/**
 * Options passed to {@link runSessions} to list recent sessions for a workspace.
 */
export interface SessionsOptions {
  /** Filter by source client (`'auto'` reads every supported client, or pass `'claude-code'`, `'codex'`, etc.). */
  from?: string;
  /** Maximum number of recent sessions to return. */
  limit?: number;
  /** Override the user home folder. */
  home?: string;
  /** Override environment variables. */
  env?: NodeJS.ProcessEnv;
  /** Override the workspace repository path. */
  workspace?: string;
  /** Don't print the session table to the console. */
  quiet?: boolean;
}

/**
 * Full result returned by {@link runSwitch}.
 */
export interface SwitchResult {
  /** Target client ID that was prepared or opened. */
  to: ClientId;
  /** Path where the handoff note was written (or would be written on dry run). */
  handoffPath: string;
  /** How the handoff note was chosen: `'captured'` from a session, `'kept'` an existing manual note, or `'reviewed'` from user edits. */
  outcome: 'captured' | 'kept' | 'reviewed';
  /** Source session details when a session was captured. */
  session?: { client: ClientId; id: string; updatedAt: string };
  /** Final markdown contents of the handoff note. */
  content: string;
  /** Per-scope config sync reports for the target client. */
  setup: SetupReport[];
  /** Combined list of changed (or planned) files across all scopes. */
  changes: string[];
  /** Combined list of conflicting files across all scopes. */
  conflicts: string[];
  /** Unified diff of setup changes when `diff: true` was passed. */
  diff?: string;
  /** Non-fatal warnings that didn't stop the handoff. */
  warnings: string[];
  /** True if the target CLI or desktop app was actually launched. */
  opened: boolean;
  /** Command or instruction telling the user what to do when the client couldn't be launched automatically. */
  nextStep: string;
  /** Ready-to-paste prompt to continue the work in clients that don't accept an initial prompt on launch. */
  prompt: string;
  /** Exit code (`0` on success). */
  exitCode: number;
}

/**
 * Info about one client that `onesetup switch` can target, returned by {@link listSwitchTargets}.
 */
export interface SwitchTarget {
  /** Client ID (for example `'codex'`). */
  id: ClientId;
  /** Friendly display name (for example `'Codex'`). */
  label: string;
  /** True if the client's CLI command is installed and found on PATH. */
  available: boolean;
  /** True if Onesetup can pass the continuation prompt directly on launch; otherwise the client just opens and you paste the prompt. */
  takesPrompt: boolean;
  /** True if Onesetup knows how to read this client's session logs so you can switch away from it later. */
  readable: boolean;
  /** Which config parts Onesetup can sync for this client. */
  capabilities: ClientCapabilities;
  /** Display name of the client's desktop app if installed and launchable, or `null`. */
  app: string | null;
}

/**
 * Options passed to {@link runAutoCapture} (`onesetup handoff auto`).
 */
export interface AutoCaptureOptions extends PathResolveOptions {
  /** Pass `true` to turn auto-capture hooks on, `false` to turn them off, or leave out to check current status. */
  enable?: boolean;
  /** Replace a session hook script even if the user edited it by hand (a backup is saved first). */
  force?: boolean;
  /** Don't print status output to the console. */
  quiet?: boolean;
}

/**
 * Result returned by {@link runAutoCapture}.
 */
export interface AutoCaptureResult {
  /** Whether automatic session-capture hooks are currently turned on. */
  enabled: boolean;
  /** Canonical or client files changed while turning auto-capture on or off. */
  changes: string[];
  /** Reasons why auto-capture won't work or only works partially. */
  problems: string[];
}

/**
 * Options passed to watch helpers (`runWatchLoop`, `startBackgroundWatcher`, `setWatchEnabled`, `getWatchStatus`, etc.).
 */
export interface WatchOptions extends PathResolveOptions {
  /** Don't print watcher output to the console (used in background mode and tests). */
  quiet?: boolean;
  /** Fallback polling interval in milliseconds for catching file edits missed by OS file events. */
  pollMs?: number;
  /** Executable and args used when spawning the background watcher process. Defaults to the current Onesetup binary. */
  command?: { file: string; args: string[] };
  /** For `setWatchEnabled(true)`: also start the background watcher immediately. Defaults to `true`. */
  startNow?: boolean;
  /** When `true`, replace an already-running watcher whose lease version is older than the current version. */
  replaceOlder?: boolean;
  /** Optional version override used for deterministic upgrade/downgrade tests. */
  version?: string;
}

/**
 * Current status of the Onesetup background watcher returned by {@link getWatchStatus}.
 */
export interface WatchStatus {
  /** True if the PID file points to a currently running watcher process. */
  running: boolean;
  /** Process ID of the running watcher, or `null` if it isn't running. */
  pid: number | null;
  /** Version reported by the running watcher's lease, or `null` when stopped or running a legacy pre-versioned watcher. */
  version?: string | null;
  /** True if the watcher is registered to start automatically when you log in. */
  atLogin: boolean;
  /** Value of `memory.watch` in `~/.agents/onesetup.config.json`. */
  enabled: boolean;
  /** OS-specific login startup entry (macOS LaunchAgent plist, Windows Startup shortcut, or Linux systemd unit). */
  loginEntry: string;
  /** Details of the last sync run by the watcher, or `null` if none has been recorded yet. */
  lastSync: { at: string; changes: string[]; conflicts: string[]; error: string | null } | null;
  /** Repository paths registered with `onesetup watch add` to watch alongside `~/.agents/`. */
  workspaces: string[];
  /** Full path to the watcher's log file. */
  log: string;
  /** Last few lines read from {@link log}. */
  logTail: string[];
}

/**
 * Options passed to {@link runMemory}.
 */
export interface MemoryOptions extends PathResolveOptions {
  /** Don't print the memory status table to the console. */
  quiet?: boolean;
}

/**
 * Sync status of one memory store returned inside {@link MemoryResult}.
 */
export interface MemoryLocation {
  /** Store identifier (`'canonical'`, `'hermes'`, `'openclaw'`, `'gemini'`, `'claude-code'`, etc.). */
  agent: string;
  /** Friendly display name for this memory location. */
  label: string;
  /** File path or descriptive location for this store. */
  path: string;
  /**
   * How this store relates to `~/.agents/memory/`:
   * - `'canonical'`: the main copy in `~/.agents/` that you edit.
   * - `'synced'`: kept in sync with the canonical copy.
   * - `'off'`: can be synced, but is turned off in config.
   * - `'agent-only'`: managed only by the agent itself.
   * - `'per-repository'`: synced separately inside each repo.
   * - `'cloud'`: stored remotely by the provider.
   */
  mode: 'canonical' | 'synced' | 'off' | 'agent-only' | 'per-repository' | 'cloud';
  /** True if the file or folder exists on disk. */
  exists: boolean;
  /** Number of memory entries parsed from disk, or `null` if unreadable or non-local. */
  entries: number | null;
  /** For `'synced'` stores: `true` if a sync would make no changes, `false` if out of sync, or `null` otherwise. */
  inSync: boolean | null;
  /** Extra explanation (for example why a store is turned off or couldn't be read). */
  note?: string;
}

/**
 * Cross-agent memory status report returned by {@link runMemory}.
 */
export interface MemoryResult {
  /** Status of the canonical memory folder and each client's memory store. */
  locations: MemoryLocation[];
  /** True if `~/.agents/` has already been initialized. */
  initialized: boolean;
  /** Error message if the check couldn't run (for example invalid JSON in `onesetup.config.json`), or `null`. */
  problem: string | null;
  /** Exit code (`0` when clean, `1` if uninitialized or a problem was hit). */
  exitCode: number;
}

/**
 * Severity level for `onesetup audit`. Any `'high'` finding causes `onesetup audit` to exit with code `1`.
 */
export type Severity = 'high' | 'medium' | 'low';

/**
 * One security or config hygiene issue found by {@link runAudit}.
 */
export interface AuditFinding {
  /** How serious the issue is (`'high'`, `'medium'`, or `'low'`). */
  severity: Severity;
  /** Short rule ID, such as `'hardcoded-secret'`. */
  rule: string;
  /** Plain summary of what was found. */
  title: string;
  /** Suggested way to fix it. */
  fix: string;
  /** File paths where this issue appeared. */
  files: string[];
}

/**
 * Options passed to {@link runAudit}.
 */
export interface AuditOptions extends PathResolveOptions {
  /** Which scope to scan (`'global'`, `'workspace'`, or `'all'`). */
  scope?: Scope;
  /** Don't print findings to the console. */
  quiet?: boolean;
}

/**
 * Security and hygiene audit report returned by {@link runAudit}.
 */
export interface AuditResult {
  /** Findings grouped and sorted by severity and rule. */
  findings: AuditFinding[];
  /** Number of files scanned during the audit. */
  filesChecked: number;
  /** Files that couldn't be read and therefore couldn't be checked. */
  unreadable: string[];
  /** Exit code (`1` if any `'high'` severity finding was found, otherwise `0`). */
  exitCode: number;
}

/**
 * Structured CLI options produced by {@link parseCliArgs} and passed to {@link runCli}.
 */
export interface CliOptions {
  /** Main command name (`'sync'`, `'init'`, `'check'`, `'restore'`, `'doctor'`, `'detect'`, `'audit'`, `'switch'`, `'handoff'`, `'watch'`, `'memory'`, `'help'`, or `'version'`). */
  command: string;
  /** Subcommand for `handoff` or `watch` (for example `'status'`, `'capture'`, `'auto'`, `'run'`, or `'start'`). */
  subcommand: string;
  /** Extra positional word after the command/subcommand (such as `'on'` in `handoff auto on`, or `'codex'` in `switch codex`). */
  value: string;
  /** Target scope from `--scope` (defaults to `'all'`, or `'global'` for `init`). */
  scope: Scope;
  /** Raw string passed to `--clients`. */
  clientsArg: string;
  /** Full path to the workspace repository (defaults to `process.cwd()`). */
  workspace: string;
  /** Explicit `--import` (`true`) or `--no-import` (`false`), or `undefined` to use the scope default. */
  importExisting: boolean | undefined;
  /** `--force`: overwrite templates in `init`, overwrite edited files in `restore`, or replace edited hooks in `handoff auto on`. */
  force: boolean;
  /** `--dry-run`: preview what would happen without writing to disk. */
  dryRun: boolean;
  /** `--diff`: show a unified diff of planned changes (also implies `dryRun` on `sync`, `restore`, and `switch`). */
  diff: boolean;
  /** `--check`: read-only drift check (also turned on by `onesetup check`). */
  check: boolean;
  /** `--adopt`: allow `sync` to overwrite conflicting config not originally written by Onesetup. */
  adopt: boolean;
  /** `--list`: list available backups in `onesetup restore`. */
  list: boolean;
  /** `--auto`: in `handoff capture`, only refresh an earlier auto-captured note and leave manual notes untouched. */
  auto: boolean;
  /** In `switch`, whether to run `sync` before opening the client (`--no-sync` sets `false`). */
  sync: boolean;
  /** In `switch`, whether to launch the target client (`--no-open` sets `false`). */
  open: boolean;
  /** Backup ID passed to `--id` for `onesetup restore`. */
  id: string;
  /** Archive name suffix passed to `--slug` for `onesetup handoff archive`. */
  slug: string;
  /** Source client filter passed to `--from` for `switch`, `handoff capture`, and `handoff sessions`. */
  from: string;
  /** Session ID (or starting prefix) passed to `--session` for `switch` and `handoff capture`. */
  session: string;
  /** Internal flag (`--background`) set when `onesetup watch start` spawns the background worker process. */
  background: boolean;
  /** In `init`, whether to start the background watcher (`--no-watch` sets `false`). */
  watch: boolean;
  /** In `switch` (`--app`), open the client's desktop app instead of its terminal CLI. */
  app: boolean;
}

/**
 * Best-practice specification and safety constraints for one AI coding client.
 */
export interface ClientBestPracticeSpec {
  /** Official documentation URLs tracked by the upstream spec checker. */
  docsUrls: readonly string[];
  /** True when injecting another vendor's identity prompt can degrade or reject requests. */
  personaSensitive: boolean;
  /** Vendor/product names that belong natively to this client (never flagged as foreign personas). */
  nativeVendorTokens: readonly string[];
  /** Recommended character limit per generated rules file, or `null` for MCP-only clients. */
  maxRuleFileChars: number | null;
  /** True when exceeding `maxRuleFileChars` causes client-side truncation and should warn during `sync`. */
  hardRuleCharLimit: boolean;
  /** True when the client reads repository `AGENTS.md` natively. */
  nativeWorkspaceAgentsMd: boolean;
  /** True when the client also loads `~/.claude/CLAUDE.md` globally. */
  alsoReadsGlobalClaudeMd: boolean;
  /** True when Onesetup compiles `.agents/rules/*.md` into this client's native scoped-rules format. */
  supportsScopedRules: boolean;
}

/**
 * One warning or finding produced by the client best-practice linter.
 */
export interface BestPracticeFinding {
  /** Stable rule identifier (`'persona-override'`, `'rule-size-limit'`, `'invalid-directive'`). */
  rule: 'persona-override' | 'rule-size-limit' | 'invalid-directive';
  /** Audit severity for this finding. */
  severity: Severity;
  /** Short plain-English description of what was detected. */
  title: string;
  /** Suggested remediation step. */
  fix: string;
  /** Whether `onesetup sync` should emit this finding as a warning. */
  syncWarning: boolean;
}

/** Keys exposed on `getRulesPreview().previews` and `getRulesPreview().warnings`. */
export type RulesPreviewKey =
  | 'claude'
  | 'cursor'
  | 'copilot'
  | 'windsurf'
  | 'antigravity'
  | 'codex'
  | 'devin'
  | 'geminiCli'
  | 'opencode'
  | 'hermes'
  | 'openclaw';

/** Return shape of {@link getRulesPreview}. */
export interface RulesPreviewResult {
  /** Path to the canonical `AGENTS.md` file read for this preview. */
  filePath: string;
  /** Normalized raw Markdown contents of `AGENTS.md`. */
  content: string;
  /** Rendered instruction previews keyed by client preview tab. */
  previews: Record<RulesPreviewKey, string>;
  /** Best-practice and directive warnings for each rendered preview. */
  warnings: Record<RulesPreviewKey, string[]>;
}
