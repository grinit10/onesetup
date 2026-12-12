import type { ActiveScope, ClientId } from './types/ipc';

/** The words the app uses for things that have a technical name in the files and the command line. */

export const AGENT_NAMES: Record<ClientId, string> = {
  antigravity: 'Antigravity',
  'claude-code': 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  codex: 'Codex',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
  devin: 'Devin',
  copilot: 'GitHub Copilot',
  'gemini-cli': 'Gemini CLI',
  opencode: 'OpenCode',
  hermes: 'Hermes',
  openclaw: 'OpenClaw',
};

export const ALL_AGENTS = Object.keys(AGENT_NAMES) as ClientId[];

export type SetupPart = 'rules' | 'skills' | 'mcp' | 'hooks' | 'subagents';

export const PART_NAMES: Record<SetupPart, string> = {
  rules: 'Instructions',
  skills: 'Skills',
  mcp: 'MCP servers',
  hooks: 'Hooks',
  subagents: 'Subagents',
};

export const ALL_PARTS = Object.keys(PART_NAMES) as SetupPart[];

/** What each agent reads in each scope. The same as the table in docs/clients.md. */
export const AGENT_READS: Record<ActiveScope, Record<ClientId, readonly SetupPart[]>> = {
  global: {
    antigravity: ALL_PARTS,
    'claude-code': ALL_PARTS,
    'claude-desktop': ['mcp'],
    codex: ALL_PARTS,
    cursor: ['skills', 'mcp', 'hooks', 'subagents'],
    windsurf: ['mcp'],
    devin: ['rules', 'skills', 'mcp'],
    copilot: ['skills'],
    'gemini-cli': ['rules', 'mcp'],
    opencode: ['skills', 'mcp'],
    hermes: ['rules', 'skills', 'mcp'],
    openclaw: ['rules', 'skills', 'mcp'],
  },
  workspace: {
    antigravity: ALL_PARTS,
    'claude-code': ALL_PARTS,
    'claude-desktop': [],
    codex: ALL_PARTS,
    cursor: ALL_PARTS,
    windsurf: ['rules'],
    devin: ['rules', 'skills', 'mcp'],
    copilot: ['rules', 'skills', 'mcp'],
    'gemini-cli': ['rules'],
    opencode: ['rules', 'mcp'],
    hermes: ['rules'],
    openclaw: [],
  },
};

/** "Codex, Cursor, and Devin": the agents that read one part of the setup for all projects. */
export const globalReaders = (part: SetupPart): string =>
  new Intl.ListFormat('en').format(ALL_AGENTS.filter((id) => AGENT_READS.global[id].includes(part)).map((id) => AGENT_NAMES[id]));

export const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

export const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Backups are named after the moment they were made, like 20261211-200828. Null for any other name. */
export function backupDate(name: string): Date | null {
  const [, y, mo, d, h, mi, s] = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/.exec(name) ?? [];
  return y ? new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)) : null;
}

export const backupLabel = (name: string): string =>
  backupDate(name)?.toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' }) ?? name;
