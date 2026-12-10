import { filterMcpServers } from '../core/canonical.js';
import { deepEqual } from '../core/fs-utils.js';
import type { ClientId, HookManifestEntry, McpRegistry, TextWriter } from '../types.js';

export function mergeManagedMap<T>(
  existingMap: Record<string, T> | undefined,
  allManagedIds: Set<string>,
  nextEntries: Record<string, T>
): Record<string, T> {
  const merged: Record<string, T> = { ...(existingMap || {}) };
  for (const id of allManagedIds) {
    delete merged[id];
  }
  for (const [id, val] of Object.entries(nextEntries)) {
    merged[id] = val;
  }
  return merged;
}

export function buildStandardMcpMap(
  mcpRegistry: McpRegistry,
  clientId: ClientId,
  options: { includeType?: boolean; emptyEnv?: boolean; stdioOnly?: boolean; warnings?: string[] } = {}
): Record<string, Record<string, unknown>> {
  const { includeType = false, emptyEnv = false, stdioOnly = false, warnings = [] } = options;
  const active = filterMcpServers(mcpRegistry, clientId);
  const out: Record<string, Record<string, unknown>> = {};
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

export interface HookEntryGroup {
  matcher?: string;
  hooks: Array<{ type: 'command'; command: string; timeout: number }>;
}

export function normalizeClaudeCodexHooks(args: {
  activeHooks: HookManifestEntry[];
  commandBuilder: (script: string) => string;
  existingHooks?: Record<string, HookEntryGroup[]>;
}): Record<string, HookEntryGroup[]> {
  const { activeHooks, commandBuilder, existingHooks = {} } = args;
  const nextHooks: Record<string, HookEntryGroup[]> = { ...existingHooks };
  const isManaged = (entry: HookEntryGroup): boolean =>
    Array.isArray(entry?.hooks) &&
    entry.hooks.some((hh) => {
      const c = String(hh?.command || '');
      return c.includes('/.agents/hooks/') || c.includes('.agents/hooks/');
    });

  for (const evt of Object.keys(nextHooks)) {
    const arr = nextHooks[evt];
    if (Array.isArray(arr)) {
      const filtered = arr.filter((e) => !isManaged(e));
      if (filtered.length === 0) delete nextHooks[evt];
      else nextHooks[evt] = filtered;
    }
  }

  for (const h of activeHooks) {
    const cmd = commandBuilder(h.script);
    const timeout = h.timeout || 15;
    let bucket = nextHooks[h.event];
    if (!Array.isArray(bucket)) {
      bucket = [];
      nextHooks[h.event] = bucket;
    }
    if (h.event === 'PreToolUse' || h.event === 'PostToolUse') {
      const matcher = h.toolCategory === 'shell' ? 'Bash' : (h.matcher || '*');
      bucket.push({ matcher, hooks: [{ type: 'command', command: cmd, timeout }] });
    } else {
      bucket.push({ hooks: [{ type: 'command', command: cmd, timeout }] });
    }
  }
  return nextHooks;
}

export function writeMergedJsonSection(args: {
  io: TextWriter;
  targetPath: string;
  existingObj: Record<string, unknown> | null;
  sectionKey: string;
  nextSection: unknown;
  label: string;
  backup?: boolean;
}): boolean {
  const { io, targetPath, existingObj, sectionKey, nextSection, label, backup = true } = args;
  const prevSection = existingObj?.[sectionKey];
  if (existingObj && deepEqual(prevSection, nextSection)) {
    return false;
  }
  const nextObj = { ...(existingObj || {}), [sectionKey]: nextSection };
  return io.writeText(targetPath, JSON.stringify(nextObj, null, 2) + '\n', label, { backup });
}
