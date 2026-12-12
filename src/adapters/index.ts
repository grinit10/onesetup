/**
 * @module adapters/index
 * Master list of all AI client adapters and helper that decides which clients to sync.
 *
 * What this file does:
 * Collects all 12 supported `ClientAdapter` objects into `ALL_ADAPTERS` (in display/run order)
 * and `ADAPTER_MAP` (for fast lookup by client ID), and provides `resolveSelectedAdapters` to turn
 * CLI flags and `onesetup.json` settings into the exact list of adapters to run.
 *
 * Selection priority in `resolveSelectedAdapters` (first match wins):
 * 1. `--clients all` -> every adapter in `ALL_ADAPTERS`.
 * 2. `--clients auto` -> default workspace trio (`antigravity`, `claude-code`, `codex`) for repo syncs,
 *    or whichever clients are installed on this machine for global syncs (falling back to those three
 *    plus `claude-desktop` if nothing is detected).
 * 3. Explicit comma-separated `--clients` list (for example `"claude-code,cursor"`).
 * 4. `clients` array configured in `onesetup.json` (when non-empty).
 * 5. Scope fallback -> same behavior as `--clients auto`.
 */
import type { ClientAdapter, ClientId, DetectedClient } from '../types.js';
import { antigravityAdapter } from './antigravity.js';
import { claudeCodeAdapter } from './claude-code.js';
import { claudeDesktopAdapter } from './claude-desktop.js';
import { codexAdapter } from './codex.js';
import { copilotAdapter } from './copilot.js';
import { cursorAdapter } from './cursor.js';
import { devinAdapter } from './devin.js';
import { geminiCliAdapter } from './gemini-cli.js';
import { hermesAdapter } from './hermes.js';
import { openclawAdapter } from './openclaw.js';
import { opencodeAdapter } from './opencode.js';
import { windsurfAdapter } from './windsurf.js';

/** Ordered list of all 12 AI client adapters supported by Onesetup. */
export const ALL_ADAPTERS: readonly ClientAdapter[] = [
  antigravityAdapter,
  claudeCodeAdapter,
  claudeDesktopAdapter,
  codexAdapter,
  cursorAdapter,
  windsurfAdapter,
  devinAdapter,
  copilotAdapter,
  geminiCliAdapter,
  opencodeAdapter,
  hermesAdapter,
  openclawAdapter,
];

/** Lookup map from a client ID (such as `'claude-code'`) to its `ClientAdapter`. */
export const ADAPTER_MAP = new Map<ClientId, ClientAdapter>(ALL_ADAPTERS.map((a) => [a.id, a]));

/** Default clients synced in a repository when neither `--clients` nor `onesetup.json` specifies any. */
export const DEFAULT_WORKSPACE_CLIENTS: readonly ClientId[] = ['antigravity', 'claude-code', 'codex'];

/**
 * Picks which `ClientAdapter` instances to run based on CLI flags, `onesetup.json`, and scope.
 *
 * @example
 * // Explicit list from `--clients claude-code,cursor`:
 * resolveSelectedAdapters({ clientsArg: 'claude-code,cursor', scope: 'workspace' });
 * // => [claudeCodeAdapter, cursorAdapter]
 *
 * // Workspace default when nothing is configured:
 * resolveSelectedAdapters({ scope: 'workspace' });
 * // => [antigravityAdapter, claudeCodeAdapter, codexAdapter]
 *
 * @param args - Inputs gathered from CLI flags, config, and client auto-detection.
 * @param args.clientsArg - Optional `--clients` value (`'all'`, `'auto'`, or comma-separated IDs like `'codex,cursor'`).
 * @param args.configClients - Optional `clients` array saved in `onesetup.json`.
 * @param args.detectedClients - Optional client detection results used when auto-picking global clients.
 * @param args.scope - Whether this run is `'global'` or `'workspace'`.
 * @returns Array of matching `ClientAdapter` objects in the order selected.
 * @throws {Error} If any client ID in `--clients` or `configClients` is not a recognized adapter ID.
 */
export function resolveSelectedAdapters(args: {
  clientsArg?: string;
  configClients?: ClientId[] | null;
  detectedClients?: DetectedClient[];
  scope: 'global' | 'workspace';
}): ClientAdapter[] {
  const { clientsArg, configClients, detectedClients, scope } = args;
  let ids: string[];
  if (clientsArg === 'all') {
    ids = ALL_ADAPTERS.map((a) => a.id);
  } else if (clientsArg === 'auto') {
    if (scope === 'workspace') {
      ids = [...DEFAULT_WORKSPACE_CLIENTS];
    } else {
      const installedIds = (detectedClients || []).filter((d) => d.installed).map((d) => d.id);
      // If no clients were detected on this machine yet, fall back to the core trio plus Claude Desktop.
      ids = installedIds.length > 0 ? installedIds : [...DEFAULT_WORKSPACE_CLIENTS, 'claude-desktop'];
    }
  } else if (typeof clientsArg === 'string' && clientsArg.trim()) {
    ids = clientsArg
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  } else if (Array.isArray(configClients) && configClients.length > 0) {
    ids = configClients;
  } else if (scope === 'workspace') {
    ids = [...DEFAULT_WORKSPACE_CLIENTS];
  } else {
    const installedIds = (detectedClients || []).filter((d) => d.installed).map((d) => d.id);
    ids = installedIds.length > 0 ? installedIds : [...DEFAULT_WORKSPACE_CLIENTS, 'claude-desktop'];
  }

  const adapters: ClientAdapter[] = [];
  for (const id of ids) {
    const adapter = ADAPTER_MAP.get(id as ClientId);
    if (!adapter) {
      throw new Error(`Unknown client adapter "${id}". Available: ${ALL_ADAPTERS.map((a) => a.id).join(', ')}`);
    }
    adapters.push(adapter);
  }
  return adapters;
}
