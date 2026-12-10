import type { McpServerDef } from '../types.js';

export const CODEX_MCP_BEGIN = '# >>> BEGIN BRAID MANAGED MCP >>>';
export const CODEX_MCP_END = '# <<< END BRAID MANAGED MCP <<<';
const LEGACY_CODEX_MCP_BEGIN = '# >>> BEGIN AGENT-SYNC MANAGED MCP >>>';
const LEGACY_CODEX_MCP_END = '# <<< END AGENT-SYNC MANAGED MCP <<<';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function tomlString(val: string): string {
  const s = String(val);
  if (!s.includes("'") && !s.includes('\n') && !s.includes('\r')) {
    return `'${s}'`;
  }
  return JSON.stringify(s);
}

export function tomlMultiline(val: string): string {
  const clean = String(val).replace(/\r\n/g, '\n').replace(/"""/g, '\\"""');
  return `"""\n${clean}\n"""`;
}

export function stripTomlTableSection(tomlText: string, tableHeader: string): string {
  const lines = tomlText.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[/.test(trimmed)) {
      if (trimmed === tableHeader) {
        skipping = true;
        continue;
      }
      skipping = false;
    }
    if (!skipping) {
      out.push(line);
    }
  }
  return out.join('\n');
}

export function stripManagedTomlBlock(tomlText: string): string {
  let out = tomlText.replace(/\r\n/g, '\n');
  for (const [b, e] of [
    [CODEX_MCP_BEGIN, CODEX_MCP_END],
    [LEGACY_CODEX_MCP_BEGIN, LEGACY_CODEX_MCP_END],
  ] as const) {
    const re = new RegExp(`\\n?${escapeRegExp(b)}[\\s\\S]*?${escapeRegExp(e)}\\n?`, 'g');
    out = out.replace(re, '\n');
  }
  return out;
}

export function renderCodexMcpBlock(servers: Record<string, McpServerDef>): string {
  const lines: string[] = [CODEX_MCP_BEGIN];
  for (const [id, def] of Object.entries(servers)) {
    lines.push(`[mcp_servers.${id}]`);
    if (def.transport === 'http') {
      lines.push(`url = ${tomlString(def.url)}`);
    } else {
      lines.push(`command = ${tomlString(def.command)}`);
      const argsList = (def.args || []).map((a) => tomlString(a)).join(', ');
      lines.push(`args = [${argsList}]`);
      if (def.env && Object.keys(def.env).length > 0) {
        lines.push('');
        lines.push(`[mcp_servers.${id}.env]`);
        for (const [ek, ev] of Object.entries(def.env)) {
          lines.push(`${ek} = ${tomlString(ev)}`);
        }
      }
    }
    lines.push('');
  }
  lines.push(CODEX_MCP_END);
  return lines.join('\n');
}

export function updateCodexConfigToml(args: {
  existingToml: string;
  allManagedIds: Set<string>;
  activeServers: Record<string, McpServerDef>;
}): string {
  const { existingToml, allManagedIds, activeServers } = args;
  let toml = stripManagedTomlBlock(existingToml || '');
  for (const id of allManagedIds) {
    toml = stripTomlTableSection(toml, `[mcp_servers.${id}]`);
    toml = stripTomlTableSection(toml, `[mcp_servers.${id}.env]`);
  }
  toml = toml.replace(/\n{3,}$/g, '\n').trimEnd();

  if (Object.keys(activeServers).length === 0) {
    return toml ? `${toml}\n` : '';
  }

  const block = renderCodexMcpBlock(activeServers);
  return toml ? `${toml}\n\n${block}\n` : `${block}\n`;
}

export interface ParsedTomlServer {
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
}

/**
 * Minimal TOML [mcp_servers.<id>] parser for --import from Codex config.toml.
 */
export function parseTomlMcpServers(tomlText: string): Record<string, ParsedTomlServer> {
  const servers: Record<string, ParsedTomlServer> = {};
  const lines = String(tomlText || '').replace(/\r\n/g, '\n').split('\n');
  let curId: string | null = null;
  let inEnv = false;

  const parseScalar = (raw: string): string => {
    const v = raw.trim();
    if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) {
      return v.slice(1, -1);
    }
    return v;
  };

  const parseValue = (raw: string): string | string[] => {
    const v = raw.trim();
    if (v.startsWith('[') && v.endsWith(']')) {
      const inner = v.slice(1, -1).trim();
      if (!inner) return [];
      return inner.split(',').map((item) => parseScalar(item));
    }
    return parseScalar(v);
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const sec = trimmed.match(/^\[([^\]]+)\]$/);
    if (sec && sec[1]) {
      const name = sec[1];
      const envMatch = name.match(/^mcp_servers\.([^\s.]+)\.env$/);
      const srvMatch = name.match(/^mcp_servers\.([^\s.]+)$/);
      if (envMatch && envMatch[1]) {
        curId = envMatch[1];
        inEnv = true;
        const entry = servers[curId] ?? (servers[curId] = {});
        if (!entry.env) entry.env = {};
      } else if (srvMatch && srvMatch[1]) {
        curId = srvMatch[1];
        inEnv = false;
        if (!servers[curId]) servers[curId] = {};
      } else {
        curId = null;
        inEnv = false;
      }
      continue;
    }
    if (!curId) continue;
    const target = servers[curId];
    if (!target) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const k = trimmed.slice(0, eqIdx).trim();
    const v = parseValue(trimmed.slice(eqIdx + 1));
    if (inEnv) {
      if (!target.env) target.env = {};
      if (typeof v === 'string') target.env[k] = v;
    } else if (k === 'command' && typeof v === 'string') {
      target.command = v;
    } else if (k === 'url' && typeof v === 'string') {
      target.url = v;
    } else if (k === 'args' && Array.isArray(v)) {
      target.args = v;
    }
  }
  return servers;
}
