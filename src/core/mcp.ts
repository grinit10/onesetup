import type { ClientId, HttpMcpServerDef, McpRegistry, McpServerDef } from '../types.js';
import { deepEqual } from './fs-utils.js';
import { isObject, type JsonObject } from './jsonc.js';

/** How one client spells the fields of an MCP server entry. */
interface Dialect {
  httpUrl: string;
  /** Field for legacy SSE endpoints, or null when the client cannot connect to them. */
  sseUrl: string | null;
  /** False when the client's config file only accepts stdio servers. */
  remote: boolean;
  headers: string;
  env: string;
  /** Field that names the transport. */
  typeField: 'type' | 'transport';
  /** Values for that field, when the client uses one. Without `stdio` (or with an empty value), the field is left out. */
  types?: { stdio?: string; http: string; sse: string };
  /** The client stores `command` and `args` as one array. */
  commandArray?: boolean;
  /** Fields that are always written. */
  always?: JsonObject;
}

const BASE: Dialect = { httpUrl: 'url', sseUrl: 'url', remote: true, headers: 'headers', env: 'env', typeField: 'type' };
const TYPED = { stdio: 'stdio', http: 'http', sse: 'sse' };

const DIALECTS: Record<ClientId, Dialect> = {
  antigravity: { ...BASE, httpUrl: 'serverUrl', sseUrl: null },
  'claude-code': { ...BASE, types: TYPED },
  'claude-desktop': { ...BASE, remote: false },
  codex: { ...BASE, sseUrl: null, headers: 'http_headers' },
  cursor: BASE,
  windsurf: { ...BASE, httpUrl: 'serverUrl', sseUrl: 'serverUrl' },
  devin: { ...BASE, typeField: 'transport', types: { http: 'http', sse: 'sse' } },
  copilot: { ...BASE, types: TYPED },
  'gemini-cli': { ...BASE, httpUrl: 'httpUrl', sseUrl: 'url' },
  opencode: {
    ...BASE,
    env: 'environment',
    types: { stdio: 'local', http: 'remote', sse: 'remote' },
    commandArray: true,
    always: { enabled: true },
  },
  // Hermes: `mcp_servers` in config.yaml. A bare `url` is Streamable HTTP, and `transport: sse` the legacy one.
  hermes: { ...BASE, typeField: 'transport', types: { http: '', sse: 'sse' } },
  // OpenClaw: `mcp.servers` in openclaw.json. Without a transport it assumes SSE.
  openclaw: { ...BASE, typeField: 'transport', types: { http: 'streamable-http', sse: 'sse' } },
};

/** Fields that hold the shared part of an entry in some dialect. Anything else is client-specific. */
const SHARED_FIELDS = new Set([
  'command',
  'args',
  'env',
  'environment',
  'url',
  'httpUrl',
  'serverUrl',
  'headers',
  'http_headers',
]);

function isSharedField(clientId: ClientId, field: string): boolean {
  return SHARED_FIELDS.has(field) || field === DIALECTS[clientId].typeField;
}

export function isRemoteServer(def: McpServerDef): def is HttpMcpServerDef {
  return def.transport === 'http' || def.transport === 'sse';
}

function stringMap(value: unknown): Record<string, string> {
  if (!isObject(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, String(v)]));
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

export function filterMcpServers(registry: McpRegistry, clientId: ClientId): Record<string, McpServerDef> {
  return Object.fromEntries(
    Object.entries(registry.servers ?? {}).filter(
      ([, def]) => def.enabled !== false && (!Array.isArray(def.targets) || def.targets.includes(clientId))
    )
  );
}

/** Convert a canonical definition to the client's own format, or explain why the client cannot use it. */
export function renderMcpEntry(clientId: ClientId, def: McpServerDef): { entry: JsonObject } | { unsupported: string } {
  const d = DIALECTS[clientId];
  const native = def.native?.[clientId] ?? {};
  if (isRemoteServer(def)) {
    if (!d.remote) return { unsupported: 'this client only accepts stdio servers' };
    const urlField = def.transport === 'sse' ? d.sseUrl : d.httpUrl;
    if (!urlField) return { unsupported: 'this client does not support the legacy SSE transport' };
    return {
      entry: {
        ...(d.types?.[def.transport] ? { [d.typeField]: d.types[def.transport] } : {}),
        [urlField]: def.url,
        ...(def.headers && Object.keys(def.headers).length > 0 ? { [d.headers]: def.headers } : {}),
        ...d.always,
        ...native,
      },
    };
  }
  return {
    entry: {
      ...(d.types?.stdio ? { [d.typeField]: d.types.stdio } : {}),
      ...(d.commandArray ? { command: [def.command, ...(def.args ?? [])] } : { command: def.command, args: def.args ?? [] }),
      ...(def.env && Object.keys(def.env).length > 0 ? { [d.env]: def.env } : {}),
      ...d.always,
      ...native,
    },
  };
}

/** Convert a client's entry to a canonical definition, keeping fields Onesetup does not model under `native`. */
export function importMcpEntry(clientId: ClientId, raw: unknown): McpServerDef | null {
  if (!isObject(raw)) return null;
  const d = DIALECTS[clientId];
  const enabled = raw.enabled !== false && raw.disabled !== true;
  const extras = Object.fromEntries(
    Object.entries(raw).filter(([k]) => !isSharedField(clientId, k) && k !== 'enabled' && k !== 'disabled')
  );
  const native = Object.keys(extras).length > 0 ? { native: { [clientId]: extras } } : {};

  const url = raw.httpUrl ?? raw.serverUrl ?? raw.url;
  if (typeof url === 'string' && url) {
    // A bare `url` means SSE only for clients that have a separate field for Streamable HTTP and accept SSE.
    const bareUrlIsSse = raw.httpUrl === undefined && raw.serverUrl === undefined && d.sseUrl === 'url' && d.httpUrl !== 'url';
    const headers = stringMap(raw[d.headers]);
    return {
      enabled,
      transport: raw[d.typeField] === 'sse' || bareUrlIsSse ? 'sse' : 'http',
      url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...native,
    };
  }

  const [command, ...rest] = Array.isArray(raw.command) ? stringList(raw.command) : [raw.command];
  if (typeof command !== 'string' || !command) return null;
  const env = stringMap(raw[d.env]);
  return {
    enabled,
    transport: 'stdio',
    command,
    args: d.commandArray ? (rest as string[]) : stringList(raw.args),
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...native,
  };
}

/** The cross-client part of a definition, in a form that can be compared. */
export function mcpCore(def: McpServerDef | null): JsonObject | null {
  if (!def) return null;
  return isRemoteServer(def)
    ? { transport: def.transport, url: def.url, headers: def.headers ?? {} }
    : { transport: 'stdio', command: def.command, args: def.args ?? [], env: def.env ?? {} };
}

function withoutEmpty(entry: JsonObject): JsonObject {
  return Object.fromEntries(
    Object.entries(entry).filter(([, v]) => !(Array.isArray(v) && v.length === 0) && !(isObject(v) && Object.keys(v).length === 0))
  );
}

export interface McpMergeResult {
  /** Full entries that need to be written. */
  set: Record<string, JsonObject>;
  remove: string[];
  /** Every entry Onesetup manages after the merge, including unchanged ones. */
  managed: Record<string, JsonObject>;
  conflicts: string[];
  warnings: string[];
}

/**
 * Decide how to bring one client's servers in line with the canonical registry. Entries Onesetup did not
 * write are never changed unless they already mean the same thing or the user asked to adopt them.
 */
export function mergeMcpServers(args: {
  clientId: ClientId;
  registry: McpRegistry;
  existing: JsonObject;
  owned: readonly string[];
  adopt: boolean;
}): McpMergeResult {
  const { clientId, registry, existing, adopt } = args;
  const owned = new Set(args.owned);
  const result: McpMergeResult = { set: {}, remove: [], managed: {}, conflicts: [], warnings: [] };

  for (const [id, def] of Object.entries(filterMcpServers(registry, clientId))) {
    const rendered = renderMcpEntry(clientId, def);
    if ('unsupported' in rendered) {
      result.warnings.push(`${clientId}: skipped MCP server "${id}" because ${rendered.unsupported}.`);
      continue;
    }
    const current = existing[id];
    if (current === undefined) {
      result.set[id] = rendered.entry;
      result.managed[id] = rendered.entry;
      continue;
    }
    const sameMeaning = deepEqual(mcpCore(importMcpEntry(clientId, current)), mcpCore(importMcpEntry(clientId, rendered.entry)));
    if (!owned.has(id) && !adopt && !sameMeaning) {
      result.conflicts.push(id);
      continue;
    }
    // Keep settings the client or user added to the entry, such as Codex's per-tool approvals.
    const extras = isObject(current) ? Object.fromEntries(Object.entries(current).filter(([k]) => !isSharedField(clientId, k))) : {};
    const { typeField } = DIALECTS[clientId];
    // A transport that this client does not need may be there for another client that shares the file.
    const named = isObject(current) && sameMeaning && current[typeField] !== undefined ? { [typeField]: current[typeField] } : {};
    const next: JsonObject = { ...extras, ...named, ...rendered.entry };
    // Clients assume a local server when no transport is named, so a missing field is not a difference.
    const implied = isObject(current) && current[typeField] === undefined && !isRemoteServer(def);
    const unchanged = isObject(current) && deepEqual(withoutEmpty(current), withoutEmpty(implied ? { ...next, [typeField]: [] } : next));
    result.managed[id] = unchanged ? current : next;
    if (!unchanged) result.set[id] = next;
  }

  result.remove = [...owned].filter((id) => !(id in result.managed) && existing[id] !== undefined);
  return result;
}
