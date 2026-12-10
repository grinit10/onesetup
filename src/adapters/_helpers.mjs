import path from 'node:path';
import { filterMcpServers } from '../core/canonical.mjs';
import { deepEqual, toPosix } from '../core/fs-utils.mjs';

export function mergeManagedMap(existingMap, allManagedIds, nextEntries) {
  const merged = { ...(existingMap || {}) };
  for (const id of allManagedIds) {
    delete merged[id];
  }
  for (const [id, val] of Object.entries(nextEntries)) {
    merged[id] = val;
  }
  return merged;
}

export function buildStandardMcpMap(mcpRegistry, clientId, { includeType = false, emptyEnv = false, stdioOnly = false, warnings = [] } = {}) {
  const active = filterMcpServers(mcpRegistry, clientId);
  const out = {};
  for (const [id, def] of Object.entries(active)) {
    if (def.transport === 'http') {
      if (stdioOnly) {
        warnings.push(`${clientId}: skipped HTTP MCP "${id}" (stdio-only config).`);
        continue;
      }
      out[id] = {
        ...(includeType ? { type: 'http' } : {}),
        url: def.url,
        ...(def.headers ? { headers: def.headers } : {}),
      };
    } else {
      out[id] = {
        ...(includeType ? { type: 'stdio' } : {}),
        command: def.command,
        args: def.args || [],
        ...(def.env ? { env: def.env } : emptyEnv ? { env: {} } : {}),
      };
    }
  }
  return out;
}

export function buildHookCommand(canonicalRoot, scriptRel, { relativeToDotAgents = false } = {}) {
  const clean = scriptRel.replace(/^\.?\//, '');
  if (relativeToDotAgents) {
    return `node ./${clean}`;
  }
  if (canonicalRoot.endsWith(`${path.sep}.agents`) || path.basename(canonicalRoot) === '.agents') {
    const abs = path.join(canonicalRoot, clean);
    // Use portable repo-relative path for workspace Claude/Codex hooks if canonicalRoot is workspace/.agents
    return `node "${toPosix(abs)}"`;
  }
  return `node "${toPosix(path.join(canonicalRoot, clean))}"`;
}

export function normalizeClaudeCodexHooks({ activeHooks, commandBuilder, existingHooks = {} }) {
  const nextHooks = { ...(existingHooks || {}) };
  const isManaged = (entry) =>
    Array.isArray(entry?.hooks) &&
    entry.hooks.some((hh) => {
      const c = String(hh?.command || '');
      return c.includes('/.agents/hooks/') || c.includes('.agents/hooks/');
    });

  for (const evt of Object.keys(nextHooks)) {
    if (Array.isArray(nextHooks[evt])) {
      nextHooks[evt] = nextHooks[evt].filter((e) => !isManaged(e));
      if (nextHooks[evt].length === 0) delete nextHooks[evt];
    }
  }

  for (const h of activeHooks) {
    const cmd = commandBuilder(h.script);
    const timeout = h.timeout || 15;
    if (!Array.isArray(nextHooks[h.event])) nextHooks[h.event] = [];
    if (h.event === 'PreToolUse' || h.event === 'PostToolUse') {
      const matcher = h.toolCategory === 'shell' ? 'Bash' : (h.matcher || '*');
      nextHooks[h.event].push({ matcher, hooks: [{ type: 'command', command: cmd, timeout }] });
    } else {
      nextHooks[h.event].push({ hooks: [{ type: 'command', command: cmd, timeout }] });
    }
  }
  return nextHooks;
}

export function writeMergedJsonSection({ io, targetPath, existingObj, sectionKey, nextSection, label, backup = true }) {
  const prevSection = existingObj?.[sectionKey];
  if (existingObj && deepEqual(prevSection, nextSection)) {
    return false;
  }
  const nextObj = { ...(existingObj || {}), [sectionKey]: nextSection };
  return io.writeText(targetPath, JSON.stringify(nextObj, null, 2) + '\n', label, { backup });
}
