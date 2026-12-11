import { parse, stringify } from 'smol-toml';
import { deepEqual, normalizeEol } from './fs-utils.js';
import { isObject, type JsonObject } from './jsonc.js';

export const CODEX_MCP_BEGIN = '# >>> BEGIN ONESETUP MANAGED MCP >>>';
export const CODEX_MCP_END = '# <<< END ONESETUP MANAGED MCP <<<';
const FENCE_LINES = new Set([
  CODEX_MCP_BEGIN,
  CODEX_MCP_END,
  // Written before the project was renamed.
  '# >>> BEGIN BRAID MANAGED MCP >>>',
  '# <<< END BRAID MANAGED MCP <<<',
  '# >>> BEGIN AGENT-SYNC MANAGED MCP >>>',
  '# <<< END AGENT-SYNC MANAGED MCP <<<',
]);

export function parseToml(text: string, filePath: string): JsonObject {
  try {
    return parse(text.replace(/^\uFEFF/, ''), { integersAsBigInt: 'asNeeded' });
  } catch (err) {
    const message = err instanceof Error ? (err.message.split('\n')[0] ?? '') : String(err);
    throw new Error(`Cannot parse ${filePath}: ${message}`, { cause: err });
  }
}

export function getTomlServers(config: JsonObject): Record<string, JsonObject> {
  const servers = config.mcp_servers;
  if (!isObject(servers)) return {};
  return Object.fromEntries(Object.entries(servers).filter((e): e is [string, JsonObject] => isObject(e[1])));
}

/** A TOML multi-line basic string that decodes back to exactly `val` plus a trailing newline. */
export function tomlMultiline(val: string): string {
  const escaped = normalizeEol(val)
    .replace(/\\/g, '\\\\')
    .replace(/"""/g, '""\\"')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `"""\n${escaped}\n"""`;
}

/** A single-line TOML basic string. JSON string escapes are a subset of TOML's, except for DEL. */
export function tomlString(val: string): string {
  return JSON.stringify(val).replace(/\u007f/g, '\\u007f');
}

/** Parse the dotted key inside a `[table]` or `[[array]]` header, or return null for any other line. */
function parseHeader(line: string): string[] | null {
  let cursor: unknown;
  try {
    cursor = parse(line);
  } catch {
    return null;
  }
  const keys: string[] = [];
  for (;;) {
    if (Array.isArray(cursor)) cursor = cursor[0];
    if (!isObject(cursor)) return keys;
    const key = Object.keys(cursor)[0];
    if (key === undefined) return keys;
    keys.push(key);
    cursor = cursor[key];
  }
}

interface Header {
  line: number;
  keys: string[];
}

/** Find table headers, ignoring bracketed lines that are really part of a multi-line string or array. */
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

/** Server IDs written inside Onesetup's fenced block. These are Onesetup's even if its state file was lost. */
export function fencedServerIds(tomlText: string): string[] {
  const lines = normalizeEol(tomlText).split('\n');
  const fences = lines.flatMap((l, i) => (FENCE_LINES.has(l.trim()) ? [i] : []));
  const insideFence = (line: number): boolean => fences.filter((f) => f < line).length % 2 === 1;
  const ids = findHeaders(lines).flatMap((h) =>
    h.keys[0] === 'mcp_servers' && h.keys[1] !== undefined && insideFence(h.line) ? [h.keys[1]] : []
  );
  return [...new Set(ids)];
}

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
    while (end - 1 > h.line && /^\s*(?:#.*)?$/.test(lines[end - 1] ?? '')) end -= 1;
    for (let i = h.line; i < end; i += 1) drop.add(i);
  });
  return lines
    .filter((_, i) => !drop.has(i))
    .join('\n')
    .trimEnd();
}

/**
 * Rewrite Onesetup's MCP servers in a Codex config.toml. Everything else keeps its text, and the result is
 * parsed and compared with the original: if any unmanaged value would change, nothing is written.
 */
export function updateCodexConfigToml(args: {
  existingToml: string;
  filePath: string;
  /** Complete desired tables for every server Onesetup manages. */
  managed: Record<string, JsonObject>;
  /** Previously managed servers to delete. */
  remove: string[];
}): string {
  const { existingToml, filePath, managed, remove } = args;
  const before = parseToml(existingToml, filePath);
  const stripped = stripServerTables(existingToml.replace(/^\uFEFF/, ''), new Set([...Object.keys(managed), ...remove]));

  let next = stripped ? `${stripped}\n` : '';
  if (Object.keys(managed).length > 0) {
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
