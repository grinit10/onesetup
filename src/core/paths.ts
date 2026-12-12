import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSON5 from 'json5';
import { isObject } from './jsonc.js';
import type { ClientPathsMap, PathResolveOptions } from '../types.js';

/**
 * A per-user folder named by the environment, such as %APPDATA%, or undefined to use the default under `home`. When a
 * caller points Onesetup at another home (a test, or a tool working for another profile) but keeps this user's
 * environment, a folder of this user's own home would lead outside that home, so it is not used.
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
 * Resolve Claude Desktop config file path across macOS, Linux, and Windows (MSIX + classic).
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
    if (fs.existsSync(claudeDataDir)) {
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

/** Antigravity plugin folder. One created when the project was called braid stays in use, so agents are not listed twice. */
function resolvePluginDir(plugins: string, kind: 'agents' | 'workspace', p: typeof path.posix): string {
  const current = p.join(plugins, `onesetup-${kind}`);
  const old = p.join(plugins, `braid-${kind}`);
  return !fs.existsSync(current) && fs.existsSync(p.join(old, 'plugin.json')) ? old : current;
}

/** OpenCode reads either `opencode.json` or `opencode.jsonc`; use the one that is already there. */
function resolveOpenCodeConfig(dir: string, p: typeof path.posix): string {
  const jsonc = p.join(dir, 'opencode.jsonc');
  const json = p.join(dir, 'opencode.json');
  return !fs.existsSync(json) && fs.existsSync(jsonc) ? jsonc : json;
}

/**
 * Hermes Agent keeps everything in one home: `$HERMES_HOME`, else `%LOCALAPPDATA%\\hermes` for the native Windows
 * install, else `~/.hermes`. On Windows an existing `~/.hermes` that holds a config (from WSL-style setups) still counts.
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

function expandHome(value: string, home: string, p: typeof path.posix): string {
  return value === '~' ? home : /^~[\\/]/.test(value) ? p.join(home, value.slice(2)) : value;
}

/** OpenClaw's state folder and the workspace its agent works in, following its documented overrides. */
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

/** Resolve canonical roots and every supported client's configuration paths. */
export function getClientPaths({
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
}: PathResolveOptions = {}): ClientPathsMap {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const ws = p.resolve(workspace);
  const xdgConfig = envDir(env.XDG_CONFIG_HOME, home, p) ?? p.join(home, '.config');
  const codexHome = envDir(env.CODEX_HOME && p.resolve(expandHome(env.CODEX_HOME, home, p)), home, p) ?? p.join(home, '.codex');
  const claudeConfigDir = envDir(env.CLAUDE_CONFIG_DIR && p.resolve(expandHome(env.CLAUDE_CONFIG_DIR, home, p)), home, p);
  const claudeHome = claudeConfigDir ?? p.join(home, '.claude');
  const geminiHome = envDir(env.GEMINI_CLI_HOME && p.resolve(expandHome(env.GEMINI_CLI_HOME, home, p)), home, p) ?? home;
  const copilotHome = envDir(env.COPILOT_HOME && p.resolve(expandHome(env.COPILOT_HOME, home, p)), home, p) ?? p.join(home, '.copilot');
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
      },
      workspace: {
        rules: p.join(ws, '.cursor', 'rules', 'agents.mdc'),
        skills: p.join(ws, '.cursor', 'skills'),
        mcp: p.join(ws, '.cursor', 'mcp.json'),
        hooks: p.join(ws, '.cursor', 'hooks.json'),
        agents: p.join(ws, '.cursor', 'agents'),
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
        skills: p.join(copilotHome, 'skills'),
      },
      workspace: {
        rules: p.join(ws, '.github', 'copilot-instructions.md'),
        skills: p.join(ws, '.github', 'skills'),
        mcp: p.join(ws, '.vscode', 'mcp.json'),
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
