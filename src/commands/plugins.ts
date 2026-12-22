/**
 * @module commands/plugins
 *
 * `onesetup plugins list` and `onesetup plugins import`: bring the skills, slash commands, subagents, and MCP
 * servers of the plugins Claude Code has installed into `.agents/`, so the next sync carries them to every client.
 *
 * Hooks are never imported (see {@link module:core/plugins}). Nothing already in `.agents/` is replaced unless
 * `--force` is passed, and every write goes through a {@link Plan}, so `--dry-run`, `--diff`, backups, and
 * `onesetup restore` work as they do for sync.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInitialized, skillsFolder } from '../core/canonical.js';
import { getClientPaths } from '../core/paths.js';
import { applyPlans } from '../core/plan.js';
import { listInstalledPlugins, type PluginBundle } from '../core/plugins.js';
import type { ActiveScope, PathResolveOptions } from '../types.js';
import { importServers } from './init.js';
import { createScopePlan } from './sync.js';

/** Options for {@link runPlugins}. */
export interface PluginsOptions extends PathResolveOptions {
  /** `'list'` shows what is installed; `'import'` brings it into `.agents/`. */
  subcommand?: string;
  /** Plugins to import, by full ID (`supabase@claude-plugins-official`) or name (`supabase`). Empty means every plugin. */
  names?: string[];
  /** Where to import to. Defaults to `'global'` (`~/.agents/`). */
  scope?: ActiveScope | 'all';
  /** Replace skills, commands, subagents, and MCP servers that already exist in `.agents/`. */
  force?: boolean;
  /** Show what would change without writing. */
  dryRun?: boolean;
  /** Also print a diff of every change. Implies `dryRun`. */
  diff?: boolean;
  /** Do not print. */
  quiet?: boolean;
}

/** What {@link runPlugins} did. */
export interface PluginsResult {
  /** Plugins that were read. */
  plugins: PluginBundle[];
  /** What was brought into `.agents/`, as `kind:name` (for example `skill:db-tools`). */
  imported: string[];
  /** What was left because `.agents/` already had it. */
  kept: string[];
  /** Plugins or pieces that could not be imported, and why. */
  warnings: string[];
  /** Planned or applied changes, one line each. */
  changes: string[];
  /** `0` on success. */
  exitCode: number;
}

/** True when both folders hold the same files with the same bytes. Links count as different. */
function sameFolder(a: string, b: string): boolean {
  const list = (dir: string): string[] | null => {
    try {
      return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((e) => path.join(e.parentPath, e.name));
    } catch {
      return null;
    }
  };
  const left = list(a);
  const right = list(b);
  if (!left || !right || left.length !== right.length) return false;
  const rel = (root: string, files: string[]): string[] => files.map((f) => path.relative(root, f)).sort();
  const names = rel(a, left);
  if (names.join('\n') !== rel(b, right).join('\n')) return false;
  return names.every((name) => {
    const x = fs.lstatSync(path.join(a, name));
    const y = fs.lstatSync(path.join(b, name));
    if (x.isSymbolicLink() || y.isSymbolicLink() || x.isDirectory() !== y.isDirectory()) return false;
    return x.isDirectory() || fs.readFileSync(path.join(a, name)).equals(fs.readFileSync(path.join(b, name)));
  });
}

/** Picks the plugins named on the command line, or all of them. */
function selectPlugins(all: PluginBundle[], names: string[]): PluginBundle[] {
  if (names.length === 0) return all;
  const missing = names.filter((n) => !all.some((p) => p.id === n || p.name === n));
  if (missing.length > 0) {
    throw new Error(`No installed plugin called ${missing.map((n) => `"${n}"`).join(', ')}. "onesetup plugins list" shows what Claude Code has installed.`);
  }
  return all.filter((p) => names.some((n) => p.id === n || p.name === n));
}

/**
 * Lists or imports the plugins Claude Code has installed.
 *
 * @param options - Subcommand, plugin names, scope, and flags.
 * @returns What was found, imported, kept, and warned about.
 * @throws {Error} For an unknown subcommand, an unknown plugin name, or when the target scope has not been set up with `onesetup init`.
 */
export function runPlugins({
  subcommand = 'list',
  names = [],
  scope = 'global',
  force = false,
  dryRun = false,
  diff = false,
  quiet = false,
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
}: PluginsOptions = {}): PluginsResult {
  if (subcommand !== 'list' && subcommand !== 'import') throw new Error(`Unknown plugins command "${subcommand}". Use "onesetup plugins list" or "onesetup plugins import".`);
  const paths = getClientPaths({ home, platform, env, workspace });
  const { plugins: installed, skipped } = listInstalledPlugins(path.dirname(paths['claude-code'].global.settings));
  const result: PluginsResult = { plugins: installed, imported: [], kept: [], warnings: skipped.map((s) => `Skipped ${s}.`), changes: [], exitCode: 0 };
  const say = (line: string): void => {
    if (!quiet) console.log(line);
  };

  if (subcommand === 'list') {
    if (installed.length === 0) say('Claude Code has no plugins installed.');
    for (const p of installed) {
      const parts = [
        p.skills.length && `${p.skills.length} skill(s)`,
        p.commands.length && `${p.commands.length} command(s)`,
        p.agents.length && `${p.agents.length} subagent(s)`,
        Object.keys(p.mcpServers).length && `${Object.keys(p.mcpServers).length} MCP server(s)`,
        p.hasHooks && 'hooks (not imported)',
      ].filter(Boolean);
      say(`${p.id}${p.version ? ` ${p.version}` : ''}: ${parts.length > 0 ? parts.join(', ') : 'nothing Onesetup can sync'}`);
    }
    if (!quiet) for (const w of result.warnings) console.warn(`WARN: ${w}`);
    return result;
  }

  const target: ActiveScope = scope === 'workspace' ? 'workspace' : 'global';
  const root = target === 'global' ? paths.canonical.globalRoot : paths.canonical.workspaceRoot;
  if (!isInitialized(root)) {
    throw new Error(`${root} is not set up yet. Run "onesetup init${target === 'workspace' ? ' --scope workspace' : ''}" first.`);
  }
  const chosen = selectPlugins(installed, names);
  const plan = createScopePlan({ scope: target, command: 'plugins', canonicalRoot: root, workspace, platform });
  const servers: Array<{ client: 'claude-code'; id: string; def: PluginBundle['mcpServers'][string] }> = [];

  for (const p of chosen) {
    for (const w of p.warnings) result.warnings.push(`${p.id}: ${w}.`);
    for (const skill of p.skills) {
      const dest = path.join(skillsFolder(root), skill.name);
      const exists = plan.read(path.join(dest, 'SKILL.md')) !== null;
      if (exists && sameFolder(dest, skill.sourceDir)) continue;
      if (exists && !force) result.kept.push(`skill:${skill.name}`);
      else {
        plan.replace(dest, { kind: 'dir', from: skill.sourceDir }, `IMPORT skill ${skill.name} from ${p.name}`);
        result.imported.push(`skill:${skill.name}`);
      }
    }
    for (const [kind, folder, items] of [['command', 'commands', p.commands], ['subagent', 'subagents', p.agents]] as const) {
      for (const item of items) {
        const dest = path.join(root, folder, `${item.name}.md`);
        const current = plan.read(dest);
        if (current === item.text) continue;
        if (current !== null && !force) result.kept.push(`${kind}:${item.name}`);
        else if (plan.writeText(dest, item.text, `IMPORT ${kind} ${item.name} from ${p.name}`)) result.imported.push(`${kind}:${item.name}`);
      }
    }
    for (const [id, def] of Object.entries(p.mcpServers)) servers.push({ client: 'claude-code', id, def });
  }
  const mcpWarnings: string[] = [];
  for (const added of importServers({ plan, mcpPath: path.join(root, 'mcp.json'), found: servers, force, warnings: mcpWarnings })) {
    result.imported.push(`mcp:${added.split(':')[1]}`);
  }
  result.warnings.push(...mcpWarnings);
  result.changes = plan.messages;

  const preview = dryRun || diff;
  const backups = preview ? [] : applyPlans([plan]);
  if (diff && plan.diff()) say(plan.diff());
  say(
    result.changes.length === 0
      ? 'Nothing to import: .agents/ already has everything these plugins offer.'
      : [`${preview ? 'DRY RUN' : 'IMPORTED'} (${result.changes.length} changes):`, ...result.changes.map((c) => `  - ${c}`)].join('\n')
  );
  if (result.kept.length > 0) say(`Kept what .agents/ already had (use --force to replace): ${result.kept.join(', ')}`);
  if (!quiet) for (const w of result.warnings) console.warn(`WARN: ${w}`);
  if (backups.length > 0) say(`Previous state saved to ${backups.join(', ')}`);
  if (!preview && result.changes.length > 0) say(`Next: preview with "onesetup sync --scope ${target} --diff", then run sync.`);
  return result;
}
