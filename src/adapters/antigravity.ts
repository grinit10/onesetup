/**
 * @module adapters/antigravity
 * Client adapter for Antigravity across both global (`~/.gemini/`) and repository scopes.
 *
 * What this adapter writes and reads:
 * - Rules: Global `~/.gemini/GEMINI.md` (using `renderGeminiRules` so Gemini/Antigravity's
 *   `## Gemini Added Memories` list isn't erased). No workspace rules file is written because
 *   Antigravity reads `AGENTS.md` in a repository directly.
 * - Skills: Global `skills` directory; workspace skills already live in `.agents/skills`.
 * - MCP servers: Global `mcp_config.json` and workspace plugin `mcp_config.json`, under `mcpServers`.
 * - Hooks: Global `hooks.json` and workspace `.agents/hooks.json`, where each top-level key is a hook ID.
 * - Subagents: A generated Antigravity plugin folder (`plugin.json` plus `agents/*.md`), created
 *   whenever you have subagents (or workspace MCP servers) or Onesetup managed one previously.
 */
import path from 'node:path';
import { matchesClientTarget } from '../core/best-practices.js';
import { renderFrontmatter } from '../core/frontmatter.js';
import { deepEqual } from '../core/fs-utils.js';
import { parseJsonObject, type JsonObject } from '../core/jsonc.js';
import { findImportableSkills, syncSkillsDirectory } from '../core/skills.js';
import type { ClientAdapter, SubagentDef, SyncContext } from '../types.js';
import {
  activeHooks,
  editJson,
  globalHookCommand,
  importMcpJson,
  instructionsForClient,
  renderGeminiRules,
  syncAgents,
  syncMcpJson,
  syncRules,
} from './_helpers.js';

/**
 * Syncs hook definitions into Antigravity's `hooks.json`, where each top-level property is a hook ID.
 *
 * Safety & formatting rules:
 * - If `hooks.json` already has a different hook with the same ID that Onesetup didn't create,
 *   it is left untouched and reported to `ctx.conflicts` (unless `ctx.adopt` is true).
 * - Old hook IDs that Onesetup owned earlier but are no longer active for `'antigravity'` are deleted.
 * - Hooks with `toolCategory === 'shell'` map to Antigravity's `'run_command'` tool matcher.
 *
 * @example
 * // Resulting shape in hooks.json for a PreToolUse shell hook:
 * // {
 * //   "guard-git": {
 * //     "enabled": true,
 * //     "PreToolUse": [{ "matcher": "run_command", "hooks": [{ "type": "command", "command": "node ...", "timeout": 15 }] }]
 * //   }
 * // }
 *
 * @param ctx - Active sync context.
 * @param filePath - Path to Antigravity's global `hooks.json` or workspace `.agents/hooks.json`.
 * @param buildCommand - Function that turns a script path into the command Antigravity should run.
 * @param label - Short description shown in dry-run/plan output.
 */
function syncHooks(ctx: SyncContext, filePath: string, buildCommand: (script: string) => string, label: string): void {
  const existing = parseJsonObject(ctx.io.read(filePath), filePath);
  const owned = new Set(ctx.owned('antigravity').hooks);
  const set: JsonObject = {};
  const managed: string[] = [];

  for (const h of activeHooks(ctx, 'antigravity')) {
    const handler = { type: 'command', command: buildCommand(h.script), timeout: h.timeout ?? 15 };
    const isToolEvent = h.event === 'PreToolUse' || h.event === 'PostToolUse';
    const matcher = h.toolCategory === 'shell' ? 'run_command' : (h.matcher ?? '*');
    const entry = { enabled: true, [h.event]: [isToolEvent ? { matcher, hooks: [handler] } : handler] };
    const current = existing[h.id];
    if (current !== undefined && !owned.has(h.id) && !ctx.adopt && !deepEqual(current, entry)) {
      const message = `antigravity already has a different hook called "${h.id}" in ${filePath}`;
      ctx.conflicts.push(message);
      ctx.conflictDetails?.push({ message, kind: 'hook', clientPath: filePath, sourcePath: path.join(ctx.canonical.root, 'hooks.manifest.json') });
      continue;
    }
    managed.push(h.id);
    if (!deepEqual(current, entry)) set[h.id] = entry;
  }
  const active = new Set(activeHooks(ctx, 'antigravity').map((h) => h.id));
  const remove = [...owned].filter((id) => !active.has(id) && existing[id] !== undefined);
  editJson(ctx, filePath, { section: [], set, remove }, label);
  ctx.record('antigravity', { hooks: managed });
}

/**
 * Converts a shared subagent definition into an Antigravity `.md` agent file with YAML frontmatter.
 *
 * Read-only subagents (`a.readonly === true`) omit file-editing tools (`write_to_file` and
 * `replace_file_content`). Every generated agent sets `subagent: true` and `inheritMcp: true`.
 *
 * @param a - Subagent definition parsed from `.agents/subagents/`.
 * @returns Markdown file text with Antigravity frontmatter and a Onesetup header comment.
 */
function renderAgent(a: SubagentDef): string {
  const tools = a.readonly
    ? ['view_file', 'run_command', 'search_web', 'send_message']
    : ['view_file', 'write_to_file', 'replace_file_content', 'run_command', 'search_web', 'send_message'];
  return renderFrontmatter({ name: a.name, description: a.description, subagent: true, inheritMcp: true, tools }, a.body, {
    comment: `Generated by Onesetup from .agents/subagents (${a.name})`,
  });
}

/**
 * Writes Antigravity's `plugin.json` and fills its dedicated `agents/` folder with subagent `.md` files.
 *
 * Because this plugin folder belongs exclusively to Onesetup (`exclusiveDir: true`), existing files
 * in `agents/` don't raise hand-written subagent conflicts.
 *
 * @param ctx - Active sync context.
 * @param pluginDir - Root folder of the generated Antigravity plugin.
 * @param description - Description written inside `plugin.json`.
 */
function syncPlugin(ctx: SyncContext, pluginDir: string, description: string): void {
  const name = path.basename(pluginDir);
  ctx.io.writeText(
    path.join(pluginDir, 'plugin.json'),
    JSON.stringify({ name, description }, null, 2) + '\n',
    `Antigravity ${name} plugin.json`
  );
  syncAgents(ctx, 'antigravity', path.join(pluginDir, 'agents'), '.md', renderAgent, { exclusiveDir: true });
}

function syncGlobalHooks(ctx: SyncContext): void {
  syncHooks(ctx, ctx.paths.antigravity.global.hooks, (script) => globalHookCommand(ctx, script), 'Antigravity global hooks.json');
}

/**
 * Antigravity client adapter for Onesetup.
 * Manages global `GEMINI.md` (with memories preserved), global skills, global/workspace MCP servers,
 * hook configs, and generated subagent plugins.
 */
export const antigravityAdapter: ClientAdapter = {
  id: 'antigravity',
  label: 'Antigravity',
  capabilities: { rules: true, skills: true, mcp: true, hooks: true, subagents: true, global: true, workspace: true },
  syncGlobalHooks,

  /** Syncs global `GEMINI.md`, global skills, `mcp_config.json`, `hooks.json`, and subagent plugin. */
  syncGlobal(ctx: SyncContext): void {
    const p = ctx.paths.antigravity.global;
    const rules = instructionsForClient(ctx, 'antigravity');
    syncRules(ctx, p.rules, renderGeminiRules(ctx, p.rules, 'antigravity'), 'Antigravity global GEMINI.md', {
      client: 'antigravity',
      sourceText: rules,
    });
    syncSkillsDirectory(ctx, 'antigravity', p.skills);
    syncMcpJson(ctx, 'antigravity', p.mcp, 'mcpServers', 'Antigravity global mcp_config.json');
    syncGlobalHooks(ctx);
    const activeAgents = ctx.canonical.subagents.filter((a) => matchesClientTarget(a, 'antigravity'));
    if (activeAgents.length > 0 || ctx.owned('antigravity').agents.length > 0) {
      syncPlugin(ctx, p.pluginDir, 'Managed by Onesetup from ~/.agents/subagents');
    }
  },

  /** Syncs workspace `.agents/hooks.json`, plus the workspace plugin (`agents/` and `mcp_config.json`) when needed. */
  syncWorkspace(ctx: SyncContext): void {
    const p = ctx.paths.antigravity.workspace;
    const owned = ctx.owned('antigravity');
    // Antigravity runs workspace hooks with `.agents/` (where hooks.json lives) as the working directory.
    const command = (script: string): string => (/\s/.test(script) ? `node "./${script}"` : `node ./${script}`);
    syncHooks(ctx, p.hooks, command, 'Antigravity workspace .agents/hooks.json');

    const activeAgents = ctx.canonical.subagents.filter((a) => matchesClientTarget(a, 'antigravity'));
    const hasServers = Object.keys(ctx.canonical.mcpRegistry.servers).length > 0 || owned.mcp.length > 0;
    if (activeAgents.length > 0 || owned.agents.length > 0 || hasServers) {
      syncPlugin(ctx, p.pluginDir, 'Managed by Onesetup from .agents/');
    }
    if (hasServers) {
      syncMcpJson(
        ctx,
        'antigravity',
        path.join(p.pluginDir, 'mcp_config.json'),
        'mcpServers',
        'Antigravity workspace plugin mcp_config.json'
      );
    }
  },

  /** Returns global `GEMINI.md` for `init --import`; in a repo Antigravity already reads `AGENTS.md`. */
  rulesFiles(paths, scope) {
    return scope === 'global' ? [paths.antigravity.global.rules] : [];
  },

  /** Collects existing global Antigravity skills and `mcpServers` entries for `onesetup init --import`. */
  importExisting({ paths, ignoredDirs }) {
    const p = paths.antigravity.global;
    return {
      skills: findImportableSkills(p.skills, paths.canonical.globalSkills, ignoredDirs),
      mcpServers: importMcpJson('antigravity', p.mcp, 'mcpServers'),
    };
  },
};
