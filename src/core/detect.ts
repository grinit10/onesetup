import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ClientId, DetectedClient, PathResolveOptions } from '../types.js';
import { getClientPaths } from './paths.js';

interface ClientDetectionSpec {
  id: ClientId;
  label: string;
  scopeSupport: Array<'global' | 'workspace'>;
  markers: string[];
  primaryPath: string;
}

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

/** Files and folders that show a repository already uses a client. `AGENTS.md` is shared, so it identifies none. */
const WORKSPACE_MARKERS: Partial<Record<ClientId, string[]>> = {
  antigravity: ['.agents/hooks.json', '.agents/plugins'],
  'claude-code': ['CLAUDE.md', '.claude', '.mcp.json'],
  codex: ['.codex'],
  cursor: ['.cursor', '.cursorrules'],
  windsurf: ['.windsurf', '.windsurfrules'],
  devin: ['.devin'],
  copilot: ['.github/copilot-instructions.md', '.github/instructions', '.github/skills', '.vscode/mcp.json'],
  'gemini-cli': ['GEMINI.md', '.gemini'],
  opencode: ['opencode.json', 'opencode.jsonc', '.opencode'],
  hermes: ['.hermes.md', 'HERMES.md', '.hermes'],
};

export function detectWorkspaceClients(workspace: string): ClientId[] {
  return (Object.keys(WORKSPACE_MARKERS) as ClientId[]).filter((id) =>
    WORKSPACE_MARKERS[id]?.some((marker) => fs.existsSync(path.join(workspace, marker)))
  );
}
