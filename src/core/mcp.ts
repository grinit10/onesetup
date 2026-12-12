/**
 * @module core/mcp
 *
 * Converts MCP (Model Context Protocol) server definitions between Onesetup's shared `mcp.json` format
 * and each AI client's native config format, and plans safe merges into existing client config files.
 *
 * How it fits into Onesetup:
 * - Onesetup stores one shared list of MCP servers in `~/.agents/mcp.json` (or `<repo>/.agents/mcp.json`).
 * - Every AI client writes MCP servers a little differently—for instance, `url` vs. `serverUrl` vs. `httpUrl`,
 *   `headers` vs. `http_headers`, `env` vs. `environment`, or `command` + `args` vs. one combined array.
 * - Client adapters call {@link renderMcpEntry}, {@link importMcpEntry}, and {@link mergeMcpServers} so
 *   users can write a server once and sync it everywhere without losing client-specific tweaks.
 *
 * Safety rules:
 * - Servers already in a client's config that Onesetup did not put there are never overwritten unless
 *   `adopt` is enabled or {@link mcpCore} sees that the existing server already means the exact same thing.
 * - If a client cannot run a certain server type (for example, Claude Desktop only supports local `stdio`
 *   commands, and Codex/Antigravity do not support legacy `sse`), that server is skipped with a warning
 *   instead of failing the whole sync.
 */

import type { ClientId, HttpMcpServerDef, McpRegistry, McpServerDef } from '../types.js';
import { deepEqual } from './fs-utils.js';
import { isObject, type JsonObject } from './jsonc.js';

/**
 * Describes the field names and rules a single AI client uses when writing MCP servers to its config file.
 *
 * For example, OpenCode writes `{ type: "local", command: ["npx", "-y", "pkg"], environment: {...}, enabled: true }`,
 * whereas Claude Desktop writes `{ command: "npx", args: ["-y", "pkg"], env: {...} }` and rejects remote URLs.
 */
interface Dialect {
  /** Key name used for Streamable HTTP URLs (such as `url`, `httpUrl`, or `serverUrl`). */
  httpUrl: string;
  /** Key name used for legacy SSE URLs, or `null` when the client cannot connect to SSE servers. */
  sseUrl: string | null;
  /** `false` when the client only accepts local `stdio` commands (like Claude Desktop). */
  remote: boolean;
  /** Key name used for custom HTTP request headers (for example, `headers` or `http_headers` in Codex). */
  headers: string;
  /** Key name used for environment variables passed to local commands (`env`, or `environment` in OpenCode). */
  env: string;
  /** Key name that tells the client which transport to use (`type` or `transport`). */
  typeField: 'type' | 'transport';
  /** Exact values written into `typeField`. If `stdio` is omitted or empty, local servers omit that field. */
  types?: { stdio?: string; http: string; sse: string };
  /** `true` when the client packs `command` and `args` into a single array (like OpenCode). */
  commandArray?: boolean;
  /** Extra fields that must always be included on every entry for this client (such as `{ enabled: true }`). */
  always?: JsonObject;
}

/** Default JSON dialect used as a starting point by most clients (`url`, `headers`, `env`, `type`). */
const BASE: Dialect = { httpUrl: 'url', sseUrl: 'url', remote: true, headers: 'headers', env: 'env', typeField: 'type' };
/** Standard `type` values for clients that expect explicit `'stdio'`, `'http'`, and `'sse'` labels. */
const TYPED = { stdio: 'stdio', http: 'http', sse: 'sse' };

/**
 * Formatting rules for all 12 supported AI clients, keyed by {@link ClientId}.
 *
 * For example, `codex` uses `http_headers` instead of `headers` and sets `sseUrl: null` because Codex
 * only supports Streamable HTTP for remote servers.
 */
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

/**
 * Checks whether a property name in a client's MCP entry is part of the shared cross-client fields
 * (command, args, env, url, headers, or that client's transport field).
 * Anything else—like timeouts or per-tool approvals—is treated as client-specific so Onesetup keeps it untouched.
 *
 * @param clientId - Client whose dialect names the transport field (`type` vs. `transport`).
 * @param field - Property key from a raw client server entry.
 * @returns `true` if the field belongs to the shared server definition.
 */
function isSharedField(clientId: ClientId, field: string): boolean {
  return SHARED_FIELDS.has(field) || field === DIALECTS[clientId].typeField;
}

/**
 * Checks whether a shared MCP server connects over HTTP/SSE rather than running a local command (`stdio`).
 *
 * @param def - Shared MCP server definition to check.
 * @returns `true` if `def.transport` is `'http'` or `'sse'`.
 */
export function isRemoteServer(def: McpServerDef): def is HttpMcpServerDef {
  return def.transport === 'http' || def.transport === 'sse';
}

/**
 * Turns an unknown object (such as `env` or `headers` from a config file) into a flat `{ key: "value" }` map,
 * converting every value to a string. Returns `{}` if `value` is not a plain object.
 *
 * @param value - Raw value to normalize.
 * @returns Plain string-to-string dictionary.
 */
function stringMap(value: unknown): Record<string, string> {
  if (!isObject(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, String(v)]));
}

/**
 * Turns an unknown value (such as `args` or a packed `command` array) into a `string[]`,
 * or `[]` if it is not an array.
 *
 * @param value - Raw value to normalize.
 * @returns Array of strings.
 */
function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

/**
 * Picks out only the servers from `mcp.json` that are enabled and meant for `clientId`.
 * Disabled servers (`enabled: false`) are left out, and servers without a `targets` list apply everywhere.
 *
 * @example
 * filterMcpServers({
 *   servers: {
 *     github: { transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] },
 *     localOnly: { enabled: false, transport: 'stdio', command: 'node', args: ['srv.js'] },
 *     codexOnly: { transport: 'http', url: 'https://example.com/mcp', targets: ['codex'] },
 *   },
 * }, 'cursor');
 * // Returns only `{ github: ... }`
 *
 * @param registry - Parsed contents of `mcp.json`.
 * @param clientId - Client to filter servers for.
 * @returns Map of server ID to shared {@link McpServerDef} for that client.
 */
export function filterMcpServers(registry: McpRegistry, clientId: ClientId): Record<string, McpServerDef> {
  return Object.fromEntries(
    Object.entries(registry.servers ?? {}).filter(
      ([, def]) => def.enabled !== false && (!Array.isArray(def.targets) || def.targets.includes(clientId))
    )
  );
}

/**
 * Formats one shared MCP server definition into the JSON object that `clientId` expects,
 * or explains why that client cannot use it.
 *
 * Any per-client defaults (`dialect.always`) and `def.native[clientId]` overrides are layered on top.
 *
 * @example
 * renderMcpEntry('opencode', {
 *   transport: 'stdio',
 *   command: 'npx',
 *   args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
 * });
 * // Returns: { entry: { type: 'local', command: ['npx', '-y', '@modelcontextprotocol/server-filesystem', '.'], enabled: true } }
 *
 * @example
 * renderMcpEntry('claude-desktop', { transport: 'http', url: 'https://example.com/mcp' });
 * // Returns: { unsupported: 'this client only accepts stdio servers' }
 *
 * @param clientId - Target client whose format rules shape the output.
 * @param def - Shared MCP server definition.
 * @returns `{ entry }` with the client-ready JSON object, or `{ unsupported }` with a plain-English reason.
 */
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

/**
 * Reads one server entry from a client's config file and turns it back into Onesetup's shared format.
 * Any extra client-only fields (such as timeouts or tool allowlists) are tucked under `native[clientId]`
 * so importing and re-syncing does not lose them.
 *
 * @example
 * importMcpEntry('gemini-cli', { httpUrl: 'https://example.com/mcp', timeout: 5000 });
 * // Returns: { enabled: true, transport: 'http', url: 'https://example.com/mcp', native: { 'gemini-cli': { timeout: 5000 } } }
 *
 * @param clientId - Source client whose dialect rules explain how to read the fields.
 * @param raw - Raw parsed server object from the client's config.
 * @returns Shared {@link McpServerDef}, or `null` if `raw` is not an object or has neither a URL nor a command.
 */
export function importMcpEntry(clientId: ClientId, raw: unknown): McpServerDef | null {
  if (!isObject(raw)) return null;
  const d = DIALECTS[clientId];
  const enabled = raw.enabled !== false && raw.disabled !== true;
  // Preserve client-specific settings (e.g. timeouts, tool allowlists) excluding enablement flags and shared fields.
  const extras = Object.fromEntries(
    Object.entries(raw).filter(([k]) => !isSharedField(clientId, k) && k !== 'enabled' && k !== 'disabled')
  );
  const native = Object.keys(extras).length > 0 ? { native: { [clientId]: extras } } : {};

  // Check remote URL fields in specificity order: httpUrl (Gemini) > serverUrl (Antigravity/Windsurf) > url.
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

  // Handle both packed `command: [bin, ...args]` (OpenCode) and split `command` + `args`.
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

/**
 * Pulls out only the core meaning of a server (transport, URL/command, args, headers, env) so two entries
 * can be compared across clients. Flags like `enabled`, `targets`, and `native` extras are ignored.
 *
 * For example, `{ command: 'npx', args: [], native: { codex: { startup_timeout_sec: 10 } } }` has the
 * same `mcpCore` as `{ command: 'npx' }`.
 *
 * @param def - Shared server definition, or `null`.
 * @returns Normalized object for comparison with {@link deepEqual}, or `null`.
 */
export function mcpCore(def: McpServerDef | null): JsonObject | null {
  if (!def) return null;
  return isRemoteServer(def)
    ? { transport: def.transport, url: def.url, headers: def.headers ?? {} }
    : { transport: 'stdio', command: def.command, args: def.args ?? [], env: def.env ?? {} };
}

/**
 * Drops empty arrays (`args: []`) and empty objects (`env: {}`) before comparing current vs. planned entries,
 * so Onesetup does not rewrite a file just because a client omitted an empty `args` or `env` field.
 *
 * @param entry - Client MCP server object to clean up for comparison.
 * @returns Shallow copy without empty array or empty object properties.
 */
function withoutEmpty(entry: JsonObject): JsonObject {
  return Object.fromEntries(
    Object.entries(entry).filter(([, v]) => !(Array.isArray(v) && v.length === 0) && !(isObject(v) && Object.keys(v).length === 0))
  );
}

/**
 * Result of planning how to update one client's MCP servers.
 */
export interface McpMergeResult {
  /** Entries that actually changed (or are brand new) and need to be written to the client's config. */
  set: Record<string, JsonObject>;
  /** Server IDs that Onesetup added earlier but should now delete because they were removed, disabled, or untargeted. */
  remove: string[];
  /** Every server entry Onesetup is responsible for after this merge, including ones that did not change. */
  managed: Record<string, JsonObject>;
  /** Server IDs that already exist in the client with different settings and belong to the user (unless `adopt` is true). */
  conflicts: string[];
  /** Non-fatal warnings, such as servers skipped because the client does not support their transport. */
  warnings: string[];
}

/**
 * Figures out what needs to be added, updated, kept, or removed in one client's MCP config file.
 * Entries that Onesetup did not write are left alone unless they already mean the same thing or `adopt` is true.
 *
 * @example
 * // If `existing` already has `github` with the exact same command/args from a manual setup,
 * // `mergeMcpServers` treats it as matching (`sameMeaning`) instead of flagging a conflict,
 * // and preserves any client-only extras already on that entry.
 *
 * @param args - Target `clientId`, shared `registry`, `existing` entries currently in the client config,
 *   list of `owned` server IDs from Onesetup's state, and whether `adopt` allows taking over conflicts.
 * @returns Changes to apply (`set`, `remove`), full `managed` snapshot, plus `conflicts` and `warnings`.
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
    // Compare cross-client semantic cores so syntactic differences (e.g., omitted `type: stdio`) do not trigger conflicts.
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
    // Inject an empty array placeholder for `typeField` when comparing against `current` so `withoutEmpty` drops it on both sides.
    const unchanged = isObject(current) && deepEqual(withoutEmpty(current), withoutEmpty(implied ? { ...next, [typeField]: [] } : next));
    result.managed[id] = unchanged ? current : next;
    if (!unchanged) result.set[id] = next;
  }

  // Any previously owned server that is no longer in `managed` (removed, disabled, untargeted, or unsupported) is scheduled for deletion.
  result.remove = [...owned].filter((id) => !(id in result.managed) && existing[id] !== undefined);
  return result;
}
