/**
 * @module core/state
 *
 * Reads and writes Onesetup's ownership tracking files:
 * `.state/managed-global.json` and `.state/managed-workspace.json`.
 *
 * Why Onesetup keeps this list:
 * - Each client config file can hold both items you added yourself and items Onesetup synced.
 * - By remembering which MCP servers, hooks, hook commands, and subagent files Onesetup
 *   wrote for each client, Onesetup can cleanly remove them if you later delete them from
 *   `.agents/` — without ever touching your own entries.
 *
 * Safety & git rules:
 * - A workspace's `.state/` file may come from a cloned git repo, so {@link parseClientState}
 *   drops any subagent name that fails {@link isSafeFileName} (preventing `../` deletions).
 * - {@link renderState} deduplicates and sorts every list and client ID with no timestamps, so
 *   committing `.state/managed-workspace.json` to git never creates noisy diffs.
 * - Older v1 state files (which did not separate entries by client) are kept under `legacy`
 *   so {@link ownedBy} can still clean up old items on the next sync.
 */

import path from 'node:path';
import type { ActiveScope, ClientId, ClientState, ManagedState } from '../types.js';
import { isObject, readJsonFile, type JsonObject } from './jsonc.js';
import { isSafeFileName } from './names.js';

/** Empty ownership record used when a client has no previously synced items. */
export const EMPTY_CLIENT_STATE: ClientState = { mcp: [], hooks: [], agents: [], hookCommands: [] };

/**
 * Returns the path to the managed-state JSON file for a `.agents` folder and scope.
 *
 * @example
 * getStatePath('/repo/.agents', 'workspace'); // => '/repo/.agents/.state/managed-workspace.json'
 *
 * @param canonicalRoot - Path to the `.agents` folder.
 * @param scope - Active scope (`'global'` or `'workspace'`).
 * @returns Full path to `.state/managed-<scope>.json`.
 */
export function getStatePath(canonicalRoot: string, scope: ActiveScope): string {
  return path.join(canonicalRoot, '.state', `managed-${scope}.json`);
}

/** Keeps only string items from an unknown JSON field, returning `[]` if it is not an array. */
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * Sanitizes one client's state object read from disk.
 * Because workspace state files can be committed to a cloned repo, any subagent name that
 * looks like a path traversal (`../...`) is dropped by {@link isSafeFileName}.
 *
 * @param raw - Unchecked JSON object for a single client.
 * @returns Clean {@link ClientState} with only safe subagent names.
 */
function parseClientState(raw: JsonObject): ClientState {
  return {
    mcp: strings(raw.mcp),
    hooks: strings(raw.hooks),
    agents: strings(raw.agents).filter(isSafeFileName),
    hookCommands: strings(raw.hookCommands),
    ...(raw.commands === undefined ? {} : { commands: strings(raw.commands).filter(isSafeFileName) }),
    ...(raw.permissions === undefined ? {} : { permissions: strings(raw.permissions) }),
    ...(raw.rules === undefined ? {} : { rules: strings(raw.rules).filter(isSafeFileName) }),
  };
}

/**
 * Loads `.state/managed-<scope>.json` and upgrades older v1 files into the v2 shape.
 *
 * Returns `{ version: 2, clients: {} }` if the file does not exist or is empty. If the file
 * is an older v1 state file (`version !== 2`), its entries are placed under `legacy` so each
 * client can migrate smoothly the next time you sync.
 *
 * @example
 * const state = loadManagedState('/home/alice/.agents/.state/managed-global.json');
 *
 * @param stateFile - Path to `.state/managed-<scope>.json`.
 * @returns Sanitized v2 {@link ManagedState}.
 */
export function loadManagedState(stateFile: string): ManagedState {
  const raw = readJsonFile<JsonObject>(stateFile, {});
  if (Object.keys(raw).length === 0) return { version: 2, clients: {} };
  if (raw.version !== 2) return { version: 2, clients: {}, legacy: parseClientState(raw) };
  const clients: ManagedState['clients'] = {};
  for (const [id, value] of Object.entries(isObject(raw.clients) ? raw.clients : {})) {
    if (isObject(value)) clients[id as ClientId] = parseClientState(value);
  }
  return { version: 2, clients, ...(isObject(raw.legacy) ? { legacy: parseClientState(raw.legacy) } : {}) };
}

/**
 * Looks up the items currently owned by `client`, falling back to `state.legacy` (for clients
 * that have not synced since v2) or {@link EMPTY_CLIENT_STATE}.
 *
 * @example
 * const owned = ownedBy(state, 'claude-code');
 * console.log(owned.mcp); // e.g. ['github', 'docs']
 *
 * @param state - Loaded managed state.
 * @param client - Client ID to look up.
 * @returns That client's {@link ClientState}.
 */
export function ownedBy(state: ManagedState, client: ClientId): ClientState {
  return state.clients[client] ?? state.legacy ?? EMPTY_CLIENT_STATE;
}

/**
 * Serializes a {@link ManagedState} to formatted JSON with sorted keys, sorted unique arrays,
 * and no timestamps — keeping git diffs clean when workspace state is committed.
 *
 * @example
 * renderState({ version: 2, clients: { codex: { mcp: ['b', 'a', 'a'], hooks: [], agents: [], hookCommands: [] } } });
 * // Formats `mcp` as `["a", "b"]` under sorted client keys, ending with a newline.
 *
 * @param state - Managed state to format.
 * @returns Pretty-printed JSON string ending with `\n`.
 */
export function renderState(state: ManagedState): string {
  const clean = (s: ClientState): ClientState => ({
    mcp: [...new Set(s.mcp)].sort(),
    hooks: [...new Set(s.hooks)].sort(),
    agents: [...new Set(s.agents)].sort(),
    hookCommands: [...new Set(s.hookCommands)].sort(),
    // Written only when used, so setups without these features keep their existing state file unchanged.
    ...(s.commands?.length ? { commands: [...new Set(s.commands)].sort() } : {}),
    ...(s.permissions?.length ? { permissions: [...new Set(s.permissions)].sort() } : {}),
    ...(s.rules?.length ? { rules: [...new Set(s.rules)].sort() } : {}),
  });
  const clients = Object.fromEntries(
    Object.entries(state.clients)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, s]) => [id, clean(s)])
  );
  return JSON.stringify({ version: 2, clients, ...(state.legacy ? { legacy: clean(state.legacy) } : {}) }, null, 2) + '\n';
}
