/**
 * @module core/detect
 *
 * Checks the user's computer and project folders to see which AI coding tools (Claude Code,
 * Codex, Cursor, Antigravity, etc.) are installed or already set up.
 *
 * How it works:
 * - It only checks whether each tool's expected config files or folders exist on disk
 *   (using OS-specific paths from {@link getClientPaths}); it never runs any client apps.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ClientId, DetectedClient, PathResolveOptions } from '../types.js';
import { getClientPaths } from './paths.js';

/** Describes what files or folders on disk show that a given client is installed globally. */
interface ClientDetectionSpec {
  /** Internal client ID (for example, `'claude-code'` or `'cursor'`). */
  id: ClientId;
  /** Friendly display name shown in the CLI and desktop UI. */
  label: string;
  /** Which sync scopes this client supports (`'global'`, `'workspace'`, or both). */
  scopeSupport: Array<'global' | 'workspace'>;
  /** Paths on disk; if any one of these exists, we consider the client installed. */
  markers: string[];
  /** Main config file path shown to the user in status and detection summaries. */
  primaryPath: string;
}

/**
 * Scans the local machine for installed AI coding clients.
 *
 * Checks known config folders and files for all 12 supported clients using OS-aware paths
 * from {@link getClientPaths} (for Windows, macOS, and Linux). A client has `installed: true`
 * if at least one of its `markers` exists on disk.
 *
 * @example
 * const clients = detectInstalledClients();
 * const installedNames = clients.filter((c) => c.installed).map((c) => c.label);
 * // => ['Antigravity', 'Claude Code', 'Codex CLI & Desktop']
 *
 * @param options - Optional overrides (`home`, `platform`, `env`, `workspace`), handy for tests.
 * @returns One {@link DetectedClient} entry per supported client, including which marker paths were found.
 */
export function detectInstalledClients({
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
}: PathResolveOptions = {}): DetectedClient[] {
  const paths = getClientPaths({ home, platform, env, workspace });

  const checks: ClientDetectionSpec[] = [
    {
      id: 'antigravity',
      label: 'Antigravity',
      scopeSupport: ['global', 'workspace'],
      markers: [path.join(home, '.gemini', 'config'), path.join(home, '.gemini', 'antigravity')],
      primaryPath: paths.antigravity.global.mcp,
    },
    {
      id: 'claude-code',
      label: 'Claude Code',
      scopeSupport: ['global', 'workspace'],
      markers: [path.dirname(paths['claude-code'].global.settings), paths['claude-code'].global.mcp],
      primaryPath: paths['claude-code'].global.mcp,
    },
    {
      id: 'claude-desktop',
      label: 'Claude Desktop',
      scopeSupport: ['global'],
      markers: [
        paths['claude-desktop'].global.mcp,
        path.dirname(paths['claude-desktop'].global.mcp),
      ],
      primaryPath: paths['claude-desktop'].global.mcp,
    },
    {
      id: 'codex',
      label: 'Codex CLI & Desktop',
      scopeSupport: ['global', 'workspace'],
      markers: [path.dirname(paths.codex.global.configToml)],
      primaryPath: paths.codex.global.configToml,
    },
    {
      id: 'cursor',
      label: 'Cursor',
      scopeSupport: ['global', 'workspace'],
      markers: [path.join(home, '.cursor')],
      primaryPath: paths.cursor.global.mcp,
    },
    {
      id: 'windsurf',
      label: 'Windsurf',
      scopeSupport: ['global', 'workspace'],
      markers: [path.join(home, '.codeium', 'windsurf')],
      primaryPath: paths.windsurf.global.mcp,
    },
    {
      id: 'devin',
      label: 'Devin',
      scopeSupport: ['global', 'workspace'],
      markers: [path.dirname(paths.devin.global.mcp), path.join(home, '.devin')],
      primaryPath: paths.devin.global.mcp,
    },
    {
      id: 'copilot',
      label: 'GitHub Copilot',
      scopeSupport: ['global', 'workspace'],
      markers: [path.dirname(paths.copilot.global.skills)],
      primaryPath: paths.copilot.global.skills,
    },
    {
      id: 'gemini-cli',
      label: 'Gemini CLI',
      scopeSupport: ['global', 'workspace'],
      markers: [paths['gemini-cli'].global.settings],
      primaryPath: paths['gemini-cli'].global.settings,
    },
    {
      id: 'opencode',
      label: 'OpenCode',
      scopeSupport: ['global', 'workspace'],
      markers: [path.dirname(paths.opencode.global.config)],
      primaryPath: paths.opencode.global.config,
    },
    {
      id: 'hermes',
      label: 'Hermes Agent',
      scopeSupport: ['global', 'workspace'],
      markers: [paths.hermes.global.config, paths.hermes.global.soul, path.dirname(paths.hermes.global.memory)],
      primaryPath: paths.hermes.global.config,
    },
    {
      id: 'openclaw',
      label: 'OpenClaw',
      scopeSupport: ['global'],
      markers: [paths.openclaw.global.config, paths.openclaw.global.workspace],
      primaryPath: paths.openclaw.global.config,
    },
  ];

  return checks.map((c) => {
    const detectedPaths = c.markers.filter((m) => fs.existsSync(m));
    return {
      id: c.id,
      label: c.label,
      installed: detectedPaths.length > 0,
      scopeSupport: c.scopeSupport,
      primaryPath: c.primaryPath,
      detectedPaths,
    };
  });
}

/**
 * Files and folders inside a repository that indicate a specific client is already configured.
 * Shared `AGENTS.md` is intentionally left out because many clients read it and it would not
 * tell us which specific tool the repo uses.
 */
const WORKSPACE_MARKERS: Partial<Record<ClientId, string[]>> = {
  antigravity: ['.agents/hooks.json', '.agents/plugins'],
  'claude-code': ['CLAUDE.md', '.claude', '.mcp.json'],
  codex: ['.codex'],
  cursor: ['.cursor', '.cursorrules'],
  windsurf: ['.windsurf', '.windsurfrules'],
  devin: ['.devin'],
  copilot: ['.github/copilot-instructions.md', '.github/instructions', '.github/skills', '.github/hooks', '.github/agents', '.vscode/mcp.json'],
  'gemini-cli': ['GEMINI.md', '.gemini'],
  opencode: ['opencode.json', 'opencode.jsonc', '.opencode'],
  hermes: ['.hermes.md', 'HERMES.md', '.hermes'],
};

/**
 * Finds which AI clients already have client-specific config files or folders in a project.
 *
 * Shared files such as `AGENTS.md` are ignored because multiple clients use them.
 *
 * @example
 * // In a repo containing `CLAUDE.md` and `.cursorrules`:
 * detectWorkspaceClients('/projects/my-app'); // => ['claude-code', 'cursor']
 *
 * @param workspace - Path to the project/repository root folder.
 * @returns List of client IDs that have at least one matching marker file or folder in `workspace`.
 */
export function detectWorkspaceClients(workspace: string): ClientId[] {
  return (Object.keys(WORKSPACE_MARKERS) as ClientId[]).filter((id) =>
    WORKSPACE_MARKERS[id]?.some((marker) => fs.existsSync(path.join(workspace, marker)))
  );
}
