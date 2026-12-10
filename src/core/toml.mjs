export const CODEX_MCP_BEGIN = '# >>> BEGIN BRAID MANAGED MCP >>>';
export const CODEX_MCP_END = '# <<< END BRAID MANAGED MCP <<<';
const LEGACY_CODEX_MCP_BEGIN = '# >>> BEGIN AGENT-SYNC MANAGED MCP >>>';
const LEGACY_CODEX_MCP_END = '# <<< END AGENT-SYNC MANAGED MCP <<<';

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function tomlString(val) {
  const s = String(val);
  if (!s.includes("'") && !s.includes('\n') && !s.includes('\r')) {
    return `'${s}'`;
  }
  return JSON.stringify(s);
}

export function tomlMultiline(val) {
  const clean = String(val).replace(/\r\n/g, '\n').replace(/"""/g, '\\"""');
  return `"""\n${clean}\n"""`;
}

export function stripTomlTableSection(tomlText, tableHeader) {
  const lines = tomlText.replace(/\r\n/g, '\n').split('\n');
  const out = [];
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

export function stripManagedTomlBlock(tomlText) {
  let out = tomlText.replace(/\r\n/g, '\n');
  for (const [b, e] of [
    [CODEX_MCP_BEGIN, CODEX_MCP_END],
    [LEGACY_CODEX_MCP_BEGIN, LEGACY_CODEX_MCP_END],
  ]) {
    const re = new RegExp(`\\n?${escapeRegExp(b)}[\\s\\S]*?${escapeRegExp(e)}\\n?`, 'g');
    out = out.replace(re, '\n');
  }
  return out;
}

export function renderCodexMcpBlock(servers) {
  const lines = [CODEX_MCP_BEGIN];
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

export function updateCodexConfigToml({ existingToml, allManagedIds, activeServers }) {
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

/**
 * Minimal TOML [mcp_servers.<id>] parser for --import from Codex config.toml.
 */
export function parseTomlMcpServers(tomlText) {
  const servers = {};
  const lines = String(tomlText || '').replace(/\r\n/g, '\n').split('\n');
  let curId = null;
  let inEnv = false;

  const parseValue = (raw) => {
    const v = raw.trim();
    if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) {
      return v.slice(1, -1);
    }
    if (v.startsWith('[') && v.endsWith(']')) {
      const inner = v.slice(1, -1).trim();
      if (!inner) return [];
      return inner.split(',').map((item) => parseValue(item));
    }
    return v;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const sec = trimmed.match(/^\[([^\]]+)\]$/);
    if (sec) {
      const name = sec[1];
      const envMatch = name.match(/^mcp_servers\.([^\s.]+)\.env$/);
      const srvMatch = name.match(/^mcp_servers\.([^\s.]+)$/);
      if (envMatch) {
        curId = envMatch[1];
        inEnv = true;
        if (!servers[curId]) servers[curId] = {};
        if (!servers[curId].env) servers[curId].env = {};
      } else if (srvMatch) {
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
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const k = trimmed.slice(0, eqIdx).trim();
    const v = parseValue(trimmed.slice(eqIdx + 1));
    if (inEnv) {
      servers[curId].env[k] = v;
    } else {
      servers[curId][k] = v;
    }
  }
  return servers;
}
