/**
 * @module core/toml
 *
 * Reads, escapes, and safely updates `[mcp_servers.<id>]` sections inside Codex's `config.toml`
 * without disturbing user comments, formatting, or unrelated settings.
 *
 * How it fits into Onesetup:
 * - Provides {@link parseToml}, {@link tomlString}, and {@link tomlMultiline} for reading `config.toml`
 *   and generating Codex hook/agent TOML files.
 * - {@link updateCodexConfigToml} removes only the `[mcp_servers.<id>]` tables that Onesetup owns and
 *   writes the updated ones between `# >>> BEGIN ONESETUP MANAGED MCP >>>` and
 *   `# <<< END ONESETUP MANAGED MCP <<<` markers, leaving everything else in the file as the user wrote it.
 *
 * Safety rules:
 * - After rewriting the TOML text, {@link updateCodexConfigToml} parses the result back and verifies that
 *   every top-level setting and every unmanaged MCP server is identical to before. If anything else would
 *   change (for instance, because of inline `[mcp_servers]` tables), it throws an error instead of writing.
 * - {@link FENCE_LINES} still recognizes older `# >>> BEGIN BRAID MANAGED MCP >>>` and
 *   `# >>> BEGIN AGENT-SYNC MANAGED MCP >>>` markers so upgrades clean up and track ownership smoothly.
 */

import { parse, stringify } from 'smol-toml';
import { deepEqual, errorMessage, normalizeEol } from './fs-utils.js';
import { isObject, type JsonObject } from './jsonc.js';

/** Opening comment line placed before Onesetup-managed `[mcp_servers.*]` tables in Codex `config.toml`. */
export const CODEX_MCP_BEGIN = '# >>> BEGIN ONESETUP MANAGED MCP >>>';
/** Closing comment line placed after Onesetup-managed `[mcp_servers.*]` tables in Codex `config.toml`. */
export const CODEX_MCP_END = '# <<< END ONESETUP MANAGED MCP <<<';
/** Current and legacy fence comment lines (`ONESETUP`, `BRAID`, `AGENT-SYNC`) recognized when reading or cleaning up. */
const FENCE_LINES = new Set([
  CODEX_MCP_BEGIN,
  CODEX_MCP_END,
  // Written before the project was renamed.
  '# >>> BEGIN BRAID MANAGED MCP >>>',
  '# <<< END BRAID MANAGED MCP <<<',
  '# >>> BEGIN AGENT-SYNC MANAGED MCP >>>',
  '# <<< END AGENT-SYNC MANAGED MCP <<<',
]);

/**
 * Parses a TOML string (ignoring any leading UTF-8 BOM) and adds `filePath` to syntax error messages.
 * Keeps large 64-bit integers exact via `integersAsBigInt: 'asNeeded'`.
 *
 * @param text - Raw TOML text.
 * @param filePath - File path shown if parsing fails.
 * @returns Parsed top-level TOML object.
 * @throws {Error} If `text` has invalid TOML syntax.
 */
export function parseToml(text: string, filePath: string): JsonObject {
  try {
    return parse(text.replace(/^\uFEFF/, ''), { integersAsBigInt: 'asNeeded' });
  } catch (err) {
    const message = errorMessage(err).split('\n')[0]!;
    throw new Error(`Cannot parse ${filePath}: ${message}`, { cause: err });
  }
}

/**
 * Pulls the `mcp_servers` table out of a parsed Codex config object, keeping only entries that are tables/objects.
 *
 * @param config - Parsed `config.toml` object from {@link parseToml}.
 * @returns Map of server ID to server config object, or `{}` if `mcp_servers` is missing.
 */
export function getTomlServers(config: JsonObject): Record<string, JsonObject> {
  const servers = config.mcp_servers;
  if (!isObject(servers)) return {};
  return Object.fromEntries(Object.entries(servers).filter((e): e is [string, JsonObject] => isObject(e[1])));
}

/**
 * Wraps `val` in a TOML multi-line basic string (`"""\n...\n"""`) with normalized `\n` newlines,
 * escaping backslashes, triple quotes, and control characters (including DEL `0x7f`).
 *
 * @example
 * tomlMultiline('Line 1\nLine 2'); // -> '"""\nLine 1\nLine 2\n"""'
 *
 * @param val - Raw string to encode.
 * @returns Safe TOML triple-quoted string literal.
 */
export function tomlMultiline(val: string): string {
  const escaped = normalizeEol(val)
    .replace(/\\/g, '\\\\')
    .replace(/"""/g, '""\\"')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `"""\n${escaped}\n"""`;
}

/**
 * Wraps `val` as a single-line TOML string literal. Uses `JSON.stringify` plus `\u007f` escaping for DEL,
 * which TOML forbids unescaped inside basic strings.
 *
 * @param val - Raw string to encode.
 * @returns Safe single-line TOML string literal.
 */
export function tomlString(val: string): string {
  return JSON.stringify(val).replace(/\u007f/g, '\\u007f');
}

/**
 * Reads the key path from a `[table]` or `[[array]]` TOML header line by parsing that single line as TOML
 * and following the nested key chain, or returns `null` if the line is not a header.
 *
 * @example
 * parseHeader('[mcp_servers.github.env]'); // -> ['mcp_servers', 'github', 'env']
 *
 * @param line - Candidate TOML header line.
 * @returns Key path segments, or `null`.
 */
function parseHeader(line: string): string[] | null {
  let cursor: Record<string, unknown>;
  try {
    cursor = parse(line);
  } catch {
    return null;
  }
  const keys: string[] = [];
  for (let key = Object.keys(cursor)[0]; key !== undefined; key = Object.keys(cursor)[0]) {
    keys.push(key);
    const next = cursor[key];
    cursor = (Array.isArray(next) ? next[0] : next) as Record<string, unknown>;
  }
  return keys;
}

/** Line index and parsed dotted key path of a TOML `[table]` or `[[array]]` header. */
interface Header {
  /** Zero-based line number of the header. */
  line: number;
  /** Key segments inside the brackets (such as `['mcp_servers', 'github']`). */
  keys: string[];
}

/**
 * Finds all real `[table]` and `[[array]]` headers in a TOML file while keeping track of multi-line strings
 * (`"""`, `'''`), single-line strings, comments, and `[` / `{` nesting so lines like `[foo]` inside a
 * multi-line prompt or array are never mistaken for section headers.
 *
 * @param lines - LF-split lines of a TOML file.
 * @returns Ordered list of {@link Header} locations.
 */
function findHeaders(lines: string[]): Header[] {
  const headers: Header[] = [];
  let openString: string | null = null;
  let depth = 0;
  lines.forEach((line, index) => {
    if (!openString && depth === 0 && /^\s*\[/.test(line)) {
      const keys = parseHeader(line);
      if (keys) {
        headers.push({ line: index, keys });
        return;
      }
    }
    let i = 0;
    while (i < line.length) {
      const ch = line.charAt(i);
      if (openString) {
        if (openString === '"""' && ch === '\\') {
          i += 2;
        } else if (line.startsWith(openString, i)) {
          const quote = openString.charAt(0);
          i += 3;
          // Consume up to two extra closing quotes allowed at the end of a TOML triple-quoted string.
          while (line.charAt(i) === quote) i += 1;
          openString = null;
        } else {
          i += 1;
        }
      } else if (ch === '#') {
        break;
      } else if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
        openString = ch.repeat(3);
        i += 3;
      } else if (ch === '"' || ch === "'") {
        i += 1;
        while (i < line.length && line.charAt(i) !== ch) i += ch === '"' && line.charAt(i) === '\\' ? 2 : 1;
        i += 1;
      } else {
        if (ch === '[' || ch === '{') depth += 1;
        if (ch === ']' || ch === '}') depth -= 1;
        i += 1;
      }
    }
  });
  return headers;
}

/**
 * Lists server IDs found inside Onesetup's fenced block (including older `BRAID` and `AGENT-SYNC` fences),
 * so Onesetup still knows which servers it owns even if `.state` was deleted.
 *
 * @param tomlText - Raw `config.toml` content.
 * @returns Unique `mcp_servers.<id>` names found inside matching fence markers.
 */
export function fencedServerIds(tomlText: string): string[] {
  const lines = normalizeEol(tomlText).split('\n');
  const fences = lines.flatMap((l, i) => (FENCE_LINES.has(l.trim()) ? [i] : []));
  // An odd number of fence lines above a header means we are between a BEGIN and END marker.
  const insideFence = (line: number): boolean => fences.filter((f) => f < line).length % 2 === 1;
  const ids = findHeaders(lines).flatMap((h) =>
    h.keys[0] === 'mcp_servers' && h.keys[1] !== undefined && insideFence(h.line) ? [h.keys[1]] : []
  );
  return [...new Set(ids)];
}

/**
 * Removes all Onesetup fence comments and every `[mcp_servers.<id>]` table (including nested subtables
 * such as `[mcp_servers.<id>.env]`) for server IDs in `ids`, keeping comments that sit right above
 * the next kept table.
 *
 * @param text - BOM-free TOML text.
 * @param ids - Server IDs being replaced or deleted.
 * @returns Remaining TOML text with trailing blank lines trimmed.
 */
function stripServerTables(text: string, ids: ReadonlySet<string>): string {
  const lines = normalizeEol(text)
    .split('\n')
    .filter((l) => !FENCE_LINES.has(l.trim()));
  const headers = findHeaders(lines);
  const drop = new Set<number>();
  headers.forEach((h, index) => {
    if (h.keys[0] !== 'mcp_servers' || h.keys[1] === undefined || !ids.has(h.keys[1])) return;
    let end = headers[index + 1]?.line ?? lines.length;
    // Comments directly above the next table belong to that table, not to the one being removed.
    while (end - 1 > h.line && /^\s*(?:#.*)?$/.test(lines[end - 1]!)) end -= 1;
    for (let i = h.line; i < end; i += 1) drop.add(i);
  });
  return lines
    .filter((_, i) => !drop.has(i))
    .join('\n')
    .trimEnd();
}

/**
 * Updates only Onesetup-managed `[mcp_servers.<id>]` tables inside Codex's `config.toml`.
 * All other user settings and comments keep their exact text, and the result is parsed back and compared
 * with the original before returning—if any unmanaged value would change, it throws instead of corrupting the file.
 *
 * @example
 * const next = updateCodexConfigToml({
 *   existingToml: 'model = "o3"\n',
 *   filePath: '/home/alice/.codex/config.toml',
 *   managed: { github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] } },
 *   remove: [],
 * });
 *
 * @param args - Original `existingToml`, `filePath` (for errors), full `managed` server tables to write,
 *   and previously owned server IDs to `remove`.
 * @returns Verified updated `config.toml` text.
 * @throws {Error} If `existingToml` has invalid TOML or the rewrite would alter any unmanaged setting.
 */
export function updateCodexConfigToml(args: {
  existingToml: string;
  filePath: string;
  /** Full table definitions for every MCP server Onesetup manages. */
  managed: Record<string, JsonObject>;
  /** Server IDs previously owned by Onesetup that should be removed. */
  remove: string[];
}): string {
  const { existingToml, filePath, managed, remove } = args;
  const before = parseToml(existingToml, filePath);
  const stripped = stripServerTables(existingToml.replace(/^\uFEFF/, ''), new Set([...Object.keys(managed), ...remove]));

  let next = stripped ? `${stripped}\n` : '';
  if (Object.keys(managed).length > 0) {
    // `smol-toml` emits an empty `[mcp_servers]` header when stringifying `{ mcp_servers: ... }`; strip it so only `[mcp_servers.<id>]` tables remain.
    const rendered = stringify({ mcp_servers: managed })
      .replace(/^\[mcp_servers\]\n+/, '')
      .trim();
    next += `${stripped ? '\n' : ''}${CODEX_MCP_BEGIN}\n${rendered}\n${CODEX_MCP_END}\n`;
  }

  const expectedServers: JsonObject = { ...(isObject(before.mcp_servers) ? before.mcp_servers : {}), ...managed };
  for (const id of remove) delete expectedServers[id];
  const withServers = (cfg: JsonObject, servers: unknown): JsonObject => ({
    ...cfg,
    mcp_servers: isObject(servers) ? servers : {},
  });

  let after: JsonObject | null = null;
  try {
    after = parseToml(next, filePath);
  } catch {
    // Reported below together with the mismatch case: either way the edit is not safe.
  }
  if (!after || !deepEqual(withServers(after, after.mcp_servers), withServers(before, expectedServers))) {
    throw new Error(
      `Refusing to write ${filePath}: Onesetup could not update its MCP servers without changing other settings. ` +
        'Write each server as its own [mcp_servers.<id>] table and run the command again.'
    );
  }
  return next;
}

/**
 * Surgically flips `[features] hooks = false` (or top-level `features.hooks = false`) to `true`
 * inside Codex's `config.toml` while leaving every other setting and comment intact.
 * Returns `null` when hooks are not explicitly disabled.
 */
export function enableCodexHooksFeature(existingToml: string, filePath: string): string | null {
  const bom = existingToml.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = bom ? existingToml.slice(1) : existingToml;
  const before = parseToml(body, filePath);
  if (!(isObject(before.features) && before.features.hooks === false)) return null;

  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const lines = normalizeEol(body).split('\n');
  const headers = findHeaders(lines);
  let replaced = false;

  const featuresIndex = headers.findIndex((h) => h.keys.length === 1 && h.keys[0] === 'features');
  if (featuresIndex >= 0) {
    const start = headers[featuresIndex]!.line + 1;
    const end = headers[featuresIndex + 1]?.line ?? lines.length;
    for (let i = start; i < end; i += 1) {
      const nextLine = lines[i]!.replace(/^(\s*hooks\s*=\s*)false(\s*(?:#.*)?)$/, '$1true$2');
      if (nextLine !== lines[i]) {
        lines[i] = nextLine;
        replaced = true;
        break;
      }
    }
  }
  if (!replaced) {
    const rootEnd = headers[0]?.line ?? lines.length;
    for (let i = 0; i < rootEnd; i += 1) {
      const nextLine = lines[i]!.replace(/^(\s*features\.hooks\s*=\s*)false(\s*(?:#.*)?)$/, '$1true$2');
      if (nextLine !== lines[i]) {
        lines[i] = nextLine;
        replaced = true;
        break;
      }
    }
  }

  const next = bom + lines.join(eol);
  const expected: JsonObject = { ...before, features: { ...before.features, hooks: true } };
  let after: JsonObject | null = null;
  if (replaced) {
    try {
      after = parseToml(next, filePath);
    } catch {
      // Reported below with the same refusal message.
    }
  }
  if (!replaced || !after || !deepEqual(after, expected)) {
    throw new Error(
      `Refusing to write ${filePath}: Onesetup could not enable [features] hooks without changing other settings. ` +
        'Set hooks = true under [features] in config.toml and run the command again.'
    );
  }
  return next;
}
