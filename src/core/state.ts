import path from 'node:path';
import type { ActiveScope, ClientId, ClientState, ManagedState } from '../types.js';
import { isObject, readJsonFile, type JsonObject } from './jsonc.js';
import { isSafeFileName } from './names.js';

export const EMPTY_CLIENT_STATE: ClientState = { mcp: [], hooks: [], agents: [], hookCommands: [] };

export function getStatePath(canonicalRoot: string, scope: ActiveScope): string {
  return path.join(canonicalRoot, '.state', `managed-${scope}.json`);
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** State files can arrive with a cloned repository, so agent names that could escape a directory are dropped. */
function parseClientState(raw: JsonObject): ClientState {
  return {
    mcp: strings(raw.mcp),
    hooks: strings(raw.hooks),
    agents: strings(raw.agents).filter(isSafeFileName),
    hookCommands: strings(raw.hookCommands),
  };
}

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

export function ownedBy(state: ManagedState, client: ClientId): ClientState {
  return state.clients[client] ?? state.legacy ?? EMPTY_CLIENT_STATE;
}

/** Sorted and timestamp-free, so the workspace state file can be committed without noisy diffs. */
export function renderState(state: ManagedState): string {
  const clean = (s: ClientState): ClientState => ({
    mcp: [...new Set(s.mcp)].sort(),
    hooks: [...new Set(s.hooks)].sort(),
    agents: [...new Set(s.agents)].sort(),
    hookCommands: [...new Set(s.hookCommands)].sort(),
  });
  const clients = Object.fromEntries(
    Object.entries(state.clients)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, s]) => [id, clean(s)])
  );
  return JSON.stringify({ version: 2, clients, ...(state.legacy ? { legacy: clean(state.legacy) } : {}) }, null, 2) + '\n';
}
