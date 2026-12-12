/**
 * Plain-language labels, agent capability lookup tables, and small formatting helpers shared across
 * the desktop UI.
 *
 * Centralizing display names and scope support here ensures every page refers to AI clients,
 * setup sections, backup timestamps, and folder paths consistently.
 */
import type { ActiveScope, ClientId } from './types/ipc';

/** The words the app uses for things that have a technical name in the files and the command line. */

/**
 * Human-readable display names for every supported AI client ID.
 *
 * @example
 * ```ts
 * AGENT_NAMES['claude-code']; // "Claude Code"
 * AGENT_NAMES.copilot;        // "GitHub Copilot"
 * ```
 */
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

/** Ordered list of all supported {@link ClientId} keys derived from {@link AGENT_NAMES}. */
export const ALL_AGENTS = Object.keys(AGENT_NAMES) as ClientId[];

/** Canonical parts of a Onesetup configuration that can be synced to agents. */
export type SetupPart = 'rules' | 'skills' | 'mcp' | 'hooks' | 'subagents';

/** Plain-English names for each {@link SetupPart}, used in headings and inherited-item banners. */
export const PART_NAMES: Record<SetupPart, string> = {
  rules: 'Instructions',
  skills: 'Skills',
  mcp: 'MCP servers',
  hooks: 'Hooks',
  subagents: 'Subagents',
};

/** Ordered list of all {@link SetupPart} keys derived from {@link PART_NAMES}. */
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

/**
 * Formats a comma-separated English list of every agent that reads `part` from the global scope.
 *
 * @param part - Setup part to check (for example `'skills'` or `'mcp'`).
 * @returns Formatted list of agent names, such as `"Antigravity, Claude Code, and Codex"`.
 *
 * @example
 * ```ts
 * globalReaders('hooks'); // "Antigravity, Claude Code, Codex, and Cursor"
 * ```
 */
export const globalReaders = (part: SetupPart): string =>
  new Intl.ListFormat('en').format(ALL_AGENTS.filter((id) => AGENT_READS.global[id].includes(part)).map((id) => AGENT_NAMES[id]));

/**
 * Formats a count with a singular or plural noun by appending `"s"` when `count !== 1`.
 *
 * @param count - Number of items.
 * @param one - Singular noun (for example `"change"` or `"file"`).
 * @returns Count followed by the noun, such as `"1 change"` or `"3 changes"`.
 *
 * @example
 * ```ts
 * plural(1, 'conflict'); // "1 conflict"
 * plural(0, 'conflict'); // "0 conflicts"
 * ```
 */
export const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

/**
 * Extracts the final folder name from a Windows or POSIX file path.
 *
 * @param path - Full folder path (for example `"C:\\Projects\\braid"` or `"/Users/me/braid/"`).
 * @returns The trailing segment, or `path` itself if no segments exist.
 *
 * @example
 * ```ts
 * folderName('C:\\Projects\\braid'); // "braid"
 * folderName('/home/user/repo/');   // "repo"
 * ```
 */
export const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * Parses a backup directory name shaped like `YYYYMMDD-HHMMSS` into a local `Date`.
 *
 * @param name - Backup folder name (for example `"20261211-200828"`).
 * @returns Local `Date` represented by the timestamp, or `null` for any other folder name.
 *
 * @example
 * ```ts
 * backupDate('20261211-200828'); // Date for Dec 11, 2026, 20:08:28 local time
 * backupDate('manual-backup');   // null
 * ```
 */
export function backupDate(name: string): Date | null {
  const [, y, mo, d, h, mi, s] = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/.exec(name) ?? [];
  // Month argument to Date() is 0-indexed (0 = January).
  return y ? new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)) : null;
}

/**
 * Formats a backup folder name into a localized medium date-and-time label when possible,
 * falling back to the raw folder name.
 *
 * @param name - Backup folder name (for example `"20261211-200828"`).
 * @returns Human-friendly date/time string or the original `name`.
 */
export const backupLabel = (name: string): string =>
  backupDate(name)?.toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' }) ?? name;
