import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ClientPathsMap, PathResolveOptions } from '../types.js';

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
    const localAppData = env.LOCALAPPDATA || p.join(home, 'AppData', 'Local');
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
    const appData = env.APPDATA || p.join(home, 'AppData', 'Roaming');
    return p.join(appData, 'Claude', 'claude_desktop_config.json');
  }
  const xdgConfig = env.XDG_CONFIG_HOME || p.join(home, '.config');
  return p.join(xdgConfig, 'Claude', 'claude_desktop_config.json');
}

/** Antigravity plugin folder. One created when the project was called braid stays in use, so agents are not listed twice. */
function resolvePluginDir(plugins: string, kind: 'agents' | 'workspace', p: path.PlatformPath): string {
  const current = p.join(plugins, `onesetup-${kind}`);
  const old = p.join(plugins, `braid-${kind}`);
  return !fs.existsSync(current) && fs.existsSync(p.join(old, 'plugin.json')) ? old : current;
}

/** OpenCode reads either `opencode.json` or `opencode.jsonc`; use the one that is already there. */
function resolveOpenCodeConfig(dir: string, p: path.PlatformPath): string {
  const jsonc = p.join(dir, 'opencode.jsonc');
  const json = p.join(dir, 'opencode.json');
  return !fs.existsSync(json) && fs.existsSync(jsonc) ? jsonc : json;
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
  const xdgConfig = env.XDG_CONFIG_HOME || p.join(home, '.config');
  const devinDir =
    platform === 'win32' ? p.join(env.APPDATA || p.join(home, 'AppData', 'Roaming'), 'devin') : p.join(home, '.config', 'devin');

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
        rules: p.join(home, '.claude', 'CLAUDE.md'),
        skills: p.join(home, '.claude', 'skills'),
        mcp: p.join(home, '.claude.json'),
        settings: p.join(home, '.claude', 'settings.json'),
        agents: p.join(home, '.claude', 'agents'),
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
        rules: p.join(home, '.codex', 'AGENTS.md'),
        skills: p.join(home, '.codex', 'skills'),
        configToml: p.join(home, '.codex', 'config.toml'),
        hooks: p.join(home, '.codex', 'hooks.json'),
        agents: p.join(home, '.codex', 'agents'),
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
        skills: p.join(home, '.copilot', 'skills'),
      },
      workspace: {
        rules: p.join(ws, '.github', 'copilot-instructions.md'),
        skills: p.join(ws, '.github', 'skills'),
        mcp: p.join(ws, '.vscode', 'mcp.json'),
      },
    },
    'gemini-cli': {
      global: {
        rules: p.join(home, '.gemini', 'GEMINI.md'),
        settings: p.join(home, '.gemini', 'settings.json'),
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
  };
}
