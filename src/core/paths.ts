/**
 * @module core/paths
 *
 * Figures out where Onesetup's shared `.agents` folders live and where each of the 12 supported
 * AI clients stores its global and per-repo files on Windows, macOS, and Linux.
 *
 * How it fits into Onesetup:
 * - Centralizes every file path in one place ({@link getClientPaths}) so adapters, session readers,
 *   and `doctor` never hardcode OS-specific locations.
 * - Honors each tool's environment variable overrides (`LOCALAPPDATA`, `APPDATA`, `XDG_CONFIG_HOME`,
 *   `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME`, `COPILOT_HOME`, `HERMES_HOME`, `OPENCLAW_*`).
 *
 * Safety rules & OS quirks:
 * - {@link envDir} ignores environment variables that point into the real user's home folder when Onesetup
 *   was given a different `home` path (for example in tests or another profile), so tests never touch real files.
 * - {@link resolvePluginDir} keeps an existing `braid-agents` or `braid-workspace` Antigravity plugin folder
 *   in place if `onesetup-*` does not exist yet, preventing duplicate agent entries after the rename from `braid`.
 * - {@link resolveClaudeDesktopConfig} checks Windows Store (MSIX) folders under `%LOCALAPPDATA%\Claude-Data\claude_*`
 *   (picking the most recently edited config) before falling back to classic `%APPDATA%\Claude\claude_desktop_config.json`.
 * - {@link resolveHermesHome} checks both native Windows `%LOCALAPPDATA%\hermes` and `~/.hermes` (for WSL/dotfile users).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSON5 from 'json5';
import { isDirectory } from './fs-utils.js';
import { isObject } from './jsonc.js';
import type { ActiveScope, ClientId, ClientPathsMap, PathResolveOptions } from '../types.js';

/** Personal consent is kept outside repository-controlled configuration. */
export function getAdoptionConsentPath(home: string, surface: 'cli' | 'desktop' = 'cli'): string {
  return path.join(home, '.onesetup', surface === 'desktop' ? 'adoption-desktop.json' : 'adoption.json');
}

/**
 * Checks whether an environment-variable folder (such as `APPDATA` or `CODEX_HOME`) is safe to use for `home`.
 * If the caller asked Onesetup to work against a different home folder (for example, a temporary test home),
 * an env var pointing back into the real user's `os.homedir()` is ignored so real files are never touched.
 *
 * @example
 * // Real os.homedir() is 'C:\\Users\\Alice', test home is 'C:\\Temp\\fake-home':
 * envDir('C:\\Users\\Alice\\AppData\\Roaming', 'C:\\Temp\\fake-home', path.win32); // -> undefined
 * envDir('C:\\Temp\\fake-home\\custom', 'C:\\Temp\\fake-home', path.win32); // -> 'C:\\Temp\\fake-home\\custom'
 *
 * @param value - Folder path read from an environment variable.
 * @param home - Target home folder Onesetup is currently resolving for.
 * @param p - Platform path helper (`path.win32` or `path.posix`).
 * @returns `value` if safe to use, or `undefined` to fall back to the default path under `home`.
 */
export function envDir(value: string | undefined, home: string, p: typeof path.posix = path): string | undefined {
  if (!value) return undefined;
  const within = (child: string, parent: string): boolean => {
    const rel = p.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel));
  };
  return within(value, os.homedir()) && !within(value, home) ? undefined : value;
}

/**
 * Finds Claude Desktop's `claude_desktop_config.json` path on macOS, Linux, and Windows.
 * On Windows, checks Microsoft Store (MSIX) folders under `%LOCALAPPDATA%\Claude-Data\claude_*` first
 * (picking the newest `claude_desktop_config.json` if more than one exists) before falling back to
 * `%APPDATA%\Claude\claude_desktop_config.json`.
 *
 * @param options - Optional `home`, `platform`, and `env` overrides.
 * @returns Path where Claude Desktop's config file lives (or should be created).
 */
export function resolveClaudeDesktopConfig({
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
}: Omit<PathResolveOptions, 'workspace'> = {}): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (platform === 'darwin') {
    return p.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  }
  if (platform === 'win32') {
    const localAppData = envDir(env.LOCALAPPDATA, home, p) ?? p.join(home, 'AppData', 'Local');
    const claudeDataDir = p.join(localAppData, 'Claude-Data');
    const candidates: Array<{ path: string; mtimeMs: number }> = [];
    if (isDirectory(claudeDataDir)) {
      for (const entry of fs.readdirSync(claudeDataDir, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name.startsWith('claude_')) {
          const cfg = p.join(claudeDataDir, entry.name, 'claude_desktop_config.json');
          if (fs.existsSync(cfg)) {
            candidates.push({ path: cfg, mtimeMs: fs.statSync(cfg).mtimeMs });
          }
        }
      }
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const newest = candidates[0];
      if (newest) return newest.path;
    }
    const appData = envDir(env.APPDATA, home, p) ?? p.join(home, 'AppData', 'Roaming');
    return p.join(appData, 'Claude', 'claude_desktop_config.json');
  }
  const xdgConfig = envDir(env.XDG_CONFIG_HOME, home, p) ?? p.join(home, '.config');
  return p.join(xdgConfig, 'Claude', 'claude_desktop_config.json');
}

/**
 * Picks the Antigravity plugin folder (`onesetup-agents` or `onesetup-workspace`).
 * If an older `braid-agents` / `braid-workspace` folder already has a `plugin.json` and the new
 * `onesetup-*` folder does not exist yet, the old folder is kept so Antigravity does not show duplicates.
 *
 * @param plugins - Parent `plugins` folder.
 * @param kind - `'agents'` for global plugins or `'workspace'` for repo plugins.
 * @param p - Platform path helper.
 * @returns Path to the active plugin folder.
 */
function resolvePluginDir(plugins: string, kind: 'agents' | 'workspace', p: typeof path.posix): string {
  const current = p.join(plugins, `onesetup-${kind}`);
  const old = p.join(plugins, `braid-${kind}`);
  return !fs.existsSync(current) && fs.existsSync(p.join(old, 'plugin.json')) ? old : current;
}

/**
 * Picks the Cursor CLI settings file: `$CURSOR_CONFIG_DIR/cli-config.json`, then `$XDG_CONFIG_HOME/cursor/cli-config.json`
 * on Linux and BSD, otherwise `~/.cursor/cli-config.json`.
 *
 * @param home - Home folder.
 * @param platform - Platform the paths are built for.
 * @param env - Environment variables.
 * @param p - Path flavour (`win32` or `posix`) matching `platform`.
 * @returns Path to the global `cli-config.json`.
 */
function resolveCursorCliConfig(home: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv, p: typeof path.posix): string {
  const custom = envDir(env.CURSOR_CONFIG_DIR, home, p);
  if (custom) return p.join(custom, 'cli-config.json');
  const xdg = platform === 'linux' || platform === 'freebsd' ? envDir(env.XDG_CONFIG_HOME, home, p) : undefined;
  return xdg ? p.join(xdg, 'cursor', 'cli-config.json') : p.join(home, '.cursor', 'cli-config.json');
}

/**
 * Picks OpenCode's config file (`opencode.json` or `opencode.jsonc`).
 * Uses `opencode.jsonc` if it already exists without `opencode.json`; otherwise defaults to `opencode.json`.
 *
 * @param dir - Folder holding OpenCode's config.
 * @param p - Platform path helper.
 * @returns Path to `opencode.json` or `opencode.jsonc`.
 */
function resolveOpenCodeConfig(dir: string, p: typeof path.posix): string {
  const jsonc = p.join(dir, 'opencode.jsonc');
  const json = p.join(dir, 'opencode.json');
  return !fs.existsSync(json) && fs.existsSync(jsonc) ? jsonc : json;
}

/**
 * Folder where Antigravity keeps one SQLite database per conversation. Antigravity always uses
 * `~/.gemini/antigravity`, whatever `GEMINI_CLI_HOME` says.
 *
 * @param home - Home folder.
 * @returns `~/.gemini/antigravity/conversations`.
 */
export function resolveAntigravityConversations(home: string = os.homedir()): string {
  return path.join(home, '.gemini', 'antigravity', 'conversations');
}

/**
 * Finds Hermes Agent's home directory: `$HERMES_HOME` if set and safe, otherwise `%LOCALAPPDATA%\hermes` on
 * native Windows (unless `~/.hermes/config.yaml` already exists without a native config), or `~/.hermes`
 * on macOS and Linux.
 *
 * @param options - Optional `home`, `platform`, and `env` overrides.
 * @returns Resolved Hermes home folder path.
 */
export function resolveHermesHome({
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
}: Omit<PathResolveOptions, 'workspace'> = {}): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const hermesHome = envDir(env.HERMES_HOME && p.resolve(expandHome(env.HERMES_HOME, home, p)), home, p);
  if (hermesHome) return hermesHome;
  const dotHermes = p.join(home, '.hermes');
  if (platform !== 'win32') return dotHermes;
  const native = p.join(envDir(env.LOCALAPPDATA, home, p) ?? p.join(home, 'AppData', 'Local'), 'hermes');
  return !fs.existsSync(p.join(native, 'config.yaml')) && fs.existsSync(p.join(dotHermes, 'config.yaml')) ? dotHermes : native;
}

/**
 * Replaces a leading `~` or `~/` / `~\` in a path string with `home`.
 *
 * @example
 * expandHome('~/my-workspace', '/home/alice', path.posix); // -> '/home/alice/my-workspace'
 *
 * @param value - Raw path string (for instance from an env var or OpenClaw config).
 * @param home - Home directory to substitute for `~`.
 * @param p - Platform path helper.
 * @returns Expanded path string.
 */
function expandHome(value: string, home: string, p: typeof path.posix): string {
  return value === '~' ? home : /^~[\\/]/.test(value) ? p.join(home, value.slice(2)) : value;
}

/**
 * Finds OpenClaw's state folder, config file (`openclaw.json`), and workspace folder.
 * Checks `OPENCLAW_PROFILE`, `OPENCLAW_STATE_DIR`, `OPENCLAW_CONFIG_PATH`, `OPENCLAW_WORKSPACE_DIR`,
 * and `agents.defaults.workspace` inside `openclaw.json`.
 *
 * @param options - Optional `home`, `platform`, and `env` overrides.
 * @returns Resolved `stateDir`, `config`, and `workspace` paths.
 */
export function resolveOpenClaw({
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
}: Omit<PathResolveOptions, 'workspace'> = {}): { stateDir: string; config: string; workspace: string } {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const profile = env.OPENCLAW_PROFILE && env.OPENCLAW_PROFILE !== 'default' ? env.OPENCLAW_PROFILE : '';
  const fromEnv = (value: string | undefined): string | undefined => envDir(value && p.resolve(expandHome(value, home, p)), home, p);
  const stateDir = fromEnv(env.OPENCLAW_STATE_DIR) ?? p.join(home, profile ? `.openclaw-${profile}` : '.openclaw');
  const config = fromEnv(env.OPENCLAW_CONFIG_PATH) ?? p.join(stateDir, 'openclaw.json');
  let workspace = fromEnv(env.OPENCLAW_WORKSPACE_DIR) ?? '';
  if (!workspace) {
    try {
      // OpenClaw allows JSON5 (comments, trailing commas) and `~` paths in `agents.defaults.workspace`.
      const parsed: unknown = JSON5.parse(fs.readFileSync(config, 'utf8'));
      const agents = isObject(parsed) ? parsed.agents : undefined;
      const defaults = isObject(agents) ? agents.defaults : undefined;
      const value = isObject(defaults) ? defaults.workspace : undefined;
      if (typeof value === 'string' && value.trim()) workspace = expandHome(value.trim(), home, p);
    } catch {
      // No config yet, or one that does not parse: the default applies.
    }
  }
  return { stateDir, config, workspace: p.resolve(workspace || p.join(stateDir, 'workspace')) };
}

/**
 * Resolves home directories for Claude Code, Codex, Gemini CLI, and Copilot CLI, honoring safe
 * overrides (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME`, `COPILOT_HOME`).
 * Shared by both {@link getClientPaths} and session discovery in `core/sessions`.
 *
 * @param options - Optional `home`, `platform`, and `env` overrides.
 * @returns Resolved home folders plus `claudeConfigDir` (which also relocates `.claude.json` when set).
 */
export function resolveAgentHomes({
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
}: PathResolveOptions = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const override = (value: string | undefined) => envDir(value && p.resolve(expandHome(value, home, p)), home, p);
  const claudeConfigDir = override(env.CLAUDE_CONFIG_DIR);
  return {
    claudeHome: claudeConfigDir ?? p.join(home, '.claude'),
    claudeConfigDir,
    codexHome: override(env.CODEX_HOME) ?? p.join(home, '.codex'),
    geminiHome: override(env.GEMINI_CLI_HOME) ?? home,
    copilotHome: override(env.COPILOT_HOME) ?? p.join(home, '.copilot'),
  };
}

/**
 * Builds the complete map of shared `.agents` paths and every supported AI client's global and
 * workspace paths for the current OS and environment.
 *
 * @example
 * const paths = getClientPaths({ home: '/home/alice', platform: 'linux', workspace: '/src/my-app' });
 * // paths.canonical.globalRoot -> '/home/alice/.agents'
 * // paths['claude-code'].workspace.mcp -> '/src/my-app/.mcp.json'
 *
 * @param options - Optional `home`, `platform`, `env`, and `workspace` overrides.
 * @returns Full {@link ClientPathsMap} for `canonical` and all 12 clients.
 */
export function getClientPaths({
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
}: PathResolveOptions = {}): ClientPathsMap {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const ws = p.resolve(workspace);
  const xdgConfig = envDir(env.XDG_CONFIG_HOME, home, p) ?? p.join(home, '.config');
  const { claudeConfigDir, claudeHome, codexHome, geminiHome, copilotHome } = resolveAgentHomes({ home, platform, env });
  const hermesHome = resolveHermesHome({ home, platform, env });
  const openclaw = resolveOpenClaw({ home, platform, env });
  const devinDir =
    platform === 'win32' ? p.join(envDir(env.APPDATA, home, p) ?? p.join(home, 'AppData', 'Roaming'), 'devin') : p.join(home, '.config', 'devin');

  return {
    canonical: {
      globalRoot: p.join(home, '.agents'),
      globalSkills: p.join(home, '.agents', 'skills'),
      workspaceRoot: p.join(ws, '.agents'),
      workspaceAgentsMd: p.join(ws, 'AGENTS.md'),
    },
    antigravity: {
      global: {
        rules: p.join(home, '.gemini', 'GEMINI.md'),
        skills: p.join(home, '.gemini', 'config', 'skills'),
        mcp: p.join(home, '.gemini', 'config', 'mcp_config.json'),
        hooks: p.join(home, '.gemini', 'config', 'hooks.json'),
        pluginDir: resolvePluginDir(p.join(home, '.gemini', 'config', 'plugins'), 'agents', p),
        legacyPluginDir: p.join(home, '.gemini', 'config', 'plugins', 'unified-agents'),
      },
      workspace: {
        rules: p.join(ws, 'AGENTS.md'),
        skills: p.join(ws, '.agents', 'skills'),
        hooks: p.join(ws, '.agents', 'hooks.json'),
        pluginDir: resolvePluginDir(p.join(ws, '.agents', 'plugins'), 'workspace', p),
      },
    },
    'claude-code': {
      global: {
        rules: p.join(claudeHome, 'CLAUDE.md'),
        skills: p.join(claudeHome, 'skills'),
        mcp: p.join(claudeConfigDir ?? home, '.claude.json'),
        settings: p.join(claudeHome, 'settings.json'),
        agents: p.join(claudeHome, 'agents'),
      },
      workspace: {
        rules: p.join(ws, 'CLAUDE.md'),
        skills: p.join(ws, '.claude', 'skills'),
        mcp: p.join(ws, '.mcp.json'),
        settings: p.join(ws, '.claude', 'settings.json'),
        agents: p.join(ws, '.claude', 'agents'),
      },
    },
    'claude-desktop': {
      global: {
        mcp: resolveClaudeDesktopConfig({ home, platform, env }),
      },
      workspace: null,
    },
    codex: {
      global: {
        rules: p.join(codexHome, 'AGENTS.md'),
        skills: p.join(codexHome, 'skills'),
        configToml: p.join(codexHome, 'config.toml'),
        hooks: p.join(codexHome, 'hooks.json'),
        agents: p.join(codexHome, 'agents'),
      },
      workspace: {
        rules: p.join(ws, 'AGENTS.md'),
        configToml: p.join(ws, '.codex', 'config.toml'),
        hooks: p.join(ws, '.codex', 'hooks.json'),
        agents: p.join(ws, '.codex', 'agents'),
      },
    },
    cursor: {
      global: {
        skills: p.join(home, '.cursor', 'skills'),
        mcp: p.join(home, '.cursor', 'mcp.json'),
        hooks: p.join(home, '.cursor', 'hooks.json'),
        agents: p.join(home, '.cursor', 'agents'),
        cliConfig: resolveCursorCliConfig(home, platform, env, p),
      },
      workspace: {
        rules: p.join(ws, '.cursor', 'rules', 'agents.mdc'),
        skills: p.join(ws, '.cursor', 'skills'),
        mcp: p.join(ws, '.cursor', 'mcp.json'),
        hooks: p.join(ws, '.cursor', 'hooks.json'),
        agents: p.join(ws, '.cursor', 'agents'),
        cliConfig: p.join(ws, '.cursor', 'cli.json'),
      },
    },
    windsurf: {
      global: {
        mcp: p.join(home, '.codeium', 'windsurf', 'mcp_config.json'),
      },
      workspace: {
        rules: p.join(ws, '.windsurf', 'rules', 'agents.md'),
      },
    },
    devin: {
      global: {
        rules: p.join(devinDir, 'AGENTS.md'),
        mcp: p.join(devinDir, 'mcp_config.json'),
      },
      workspace: {
        rules: p.join(ws, 'AGENTS.md'),
        mcp: p.join(ws, '.devin', 'mcp_config.json'),
      },
    },
    copilot: {
      global: {
        rules: p.join(copilotHome, 'copilot-instructions.md'),
        skills: p.join(copilotHome, 'skills'),
        mcp: p.join(copilotHome, 'mcp-config.json'),
        hooks: p.join(copilotHome, 'hooks', 'onesetup.json'),
        agents: p.join(copilotHome, 'agents'),
      },
      workspace: {
        rules: p.join(ws, '.github', 'copilot-instructions.md'),
        skills: p.join(ws, '.github', 'skills'),
        mcp: p.join(ws, '.vscode', 'mcp.json'),
        hooks: p.join(ws, '.github', 'hooks', 'onesetup.json'),
        agents: p.join(ws, '.github', 'agents'),
      },
    },
    'gemini-cli': {
      global: {
        rules: p.join(geminiHome, '.gemini', 'GEMINI.md'),
        settings: p.join(geminiHome, '.gemini', 'settings.json'),
      },
      workspace: {
        rules: p.join(ws, 'GEMINI.md'),
      },
    },
    opencode: {
      global: {
        config: resolveOpenCodeConfig(p.join(xdgConfig, 'opencode'), p),
        skills: p.join(xdgConfig, 'opencode', 'skills'),
      },
      workspace: {
        rules: p.join(ws, 'AGENTS.md'),
        config: resolveOpenCodeConfig(ws, p),
      },
    },
    hermes: {
      global: {
        home: hermesHome,
        config: p.join(hermesHome, 'config.yaml'),
        soul: p.join(hermesHome, 'SOUL.md'),
        memory: p.join(hermesHome, 'memories', 'MEMORY.md'),
        user: p.join(hermesHome, 'memories', 'USER.md'),
        skills: p.join(hermesHome, 'skills'),
        stateDb: p.join(hermesHome, 'state.db'),
        profiles: p.join(hermesHome, 'profiles'),
      },
      workspace: {
        // Hermes reads AGENTS.md from the folder it works in, so nothing else is written for a repository.
        rules: p.join(ws, 'AGENTS.md'),
      },
    },
    openclaw: {
      global: {
        stateDir: openclaw.stateDir,
        config: openclaw.config,
        workspace: openclaw.workspace,
        agentsMd: p.join(openclaw.workspace, 'AGENTS.md'),
        soul: p.join(openclaw.workspace, 'SOUL.md'),
        identity: p.join(openclaw.workspace, 'IDENTITY.md'),
        user: p.join(openclaw.workspace, 'USER.md'),
        tools: p.join(openclaw.workspace, 'TOOLS.md'),
        memory: p.join(openclaw.workspace, 'MEMORY.md'),
        daily: p.join(openclaw.workspace, 'memory'),
        skills: p.join(openclaw.stateDir, 'skills'),
        agents: p.join(openclaw.stateDir, 'agents'),
      },
      workspace: null,
    },
  };
}

/**
 * Returns the folder where a client looks for slash commands, or `null` if it has none in that scope
 * (or Onesetup does not sync them for it).
 *
 * Each folder sits next to a file Onesetup already knows about, so overrides such as `CLAUDE_CONFIG_DIR`,
 * `CODEX_HOME`, and `XDG_CONFIG_HOME` apply without being resolved a second time.
 *
 * - Claude Code: `commands/` beside `settings.json`.
 * - Cursor: `commands/` beside `hooks.json`.
 * - Codex: custom prompts in `prompts/` beside `hooks.json` (global only, Codex has no repository prompts).
 * - OpenCode: `commands/` beside the global config, or `.opencode/commands/` in a repository.
 * - Gemini CLI: `commands/*.toml` beside `settings.json`, or `.gemini/commands/` in a repository.
 * - Copilot: prompt files in `.github/prompts/` (repository only).
 *
 * @param paths - Paths from {@link getClientPaths}.
 * @param client - Client to look up.
 * @param scope - `'global'` or `'workspace'`.
 * @param platform - Platform the paths were built for, so Windows and POSIX paths are joined correctly.
 * @returns Folder path, or `null`.
 */
export function getCommandsDir(paths: ClientPathsMap, client: ClientId, scope: ActiveScope, platform: NodeJS.Platform): string | null {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const ws = p.dirname(paths.canonical.workspaceRoot);
  switch (client) {
    case 'claude-code':
      return p.join(p.dirname(paths['claude-code'][scope].settings), 'commands');
    case 'cursor':
      return p.join(p.dirname(paths.cursor[scope].hooks), 'commands');
    case 'codex':
      return scope === 'global' ? p.join(p.dirname(paths.codex.global.hooks), 'prompts') : null;
    case 'opencode':
      return scope === 'global' ? p.join(p.dirname(paths.opencode.global.config), 'commands') : p.join(ws, '.opencode', 'commands');
    case 'gemini-cli':
      return scope === 'global' ? p.join(p.dirname(paths['gemini-cli'].global.settings), 'commands') : p.join(ws, '.gemini', 'commands');
    case 'copilot':
      return scope === 'workspace' ? p.join(p.dirname(paths.copilot.workspace.rules), 'prompts') : null;
    default:
      return null;
  }
}

/**
 * Returns the folder where a client reads modular scoped rules synced from `.agents/rules/`,
 * or `null` if the client has no scoped-rules directory in that scope.
 *
 * - Claude Code: `rules/` beside `settings.json` (both global and workspace).
 * - Cursor: `.cursor/rules/` (workspace only).
 * - Copilot: `.github/instructions/` (workspace only).
 * - Windsurf: `.windsurf/rules/` (workspace only).
 *
 * @param paths - Paths from {@link getClientPaths}.
 * @param client - Client to look up.
 * @param scope - `'global'` or `'workspace'`.
 * @param platform - Platform the paths were built for.
 * @returns Folder path, or `null`.
 */
export function getScopedRulesDir(paths: ClientPathsMap, client: ClientId, scope: ActiveScope, platform: NodeJS.Platform): string | null {
  const p = platform === 'win32' ? path.win32 : path.posix;
  switch (client) {
    case 'claude-code':
      return p.join(p.dirname(paths['claude-code'][scope].settings), 'rules');
    case 'cursor':
      return scope === 'workspace' ? p.dirname(paths.cursor.workspace.rules) : null;
    case 'copilot':
      return scope === 'workspace' ? p.join(p.dirname(paths.copilot.workspace.rules), 'instructions') : null;
    case 'windsurf':
      return scope === 'workspace' ? p.dirname(paths.windsurf.workspace.rules) : null;
    default:
      return null;
  }
}
