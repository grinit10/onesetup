/**
 * @module core/plugins
 *
 * Reads the plugins Claude Code has installed and takes them apart into the pieces Onesetup can sync:
 * skills, slash commands, subagents, and MCP servers.
 *
 * Why plugins are taken apart instead of copied whole: every client packages plugins differently, but all of
 * them read the same skills, commands, subagents, and MCP servers. Once those pieces are in `.agents/`, the
 * normal sync carries them to every client.
 *
 * Plugin folders are downloaded from marketplaces, so they are untrusted input. Names are checked with
 * {@link isSafeFileName}, links are never followed, and a plugin whose folder lies outside Claude Code's own
 * plugin folder is skipped. Hooks are not imported: they run code that points back into the plugin folder.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { McpServerDef } from '../types.js';
import { parseFrontmatter } from './frontmatter.js';
import { isDirectory, readTextFile } from './fs-utils.js';
import { isObject, readJsonFile, type JsonObject } from './jsonc.js';
import { importMcpEntry } from './mcp.js';
import { isInside, isSafeFileName } from './names.js';

/** One subagent inside a plugin, already in the shared `subagents/*.md` format. */
export interface PluginAgent {
  /** Subagent name (the file name without `.md`). */
  name: string;
  /** Full shared-format file text. */
  text: string;
}

/** One slash command inside a plugin, already in the shared `commands/*.md` format. */
export interface PluginCommand {
  /** Command name (the file name without `.md`). */
  name: string;
  /** Full shared-format file text. */
  text: string;
}

/** Everything Onesetup can take from one installed plugin. */
export interface PluginBundle {
  /** Plugin ID as Claude Code lists it, such as `supabase@claude-plugins-official`. */
  id: string;
  /** Plugin name without the marketplace. */
  name: string;
  /** Installed version, when Claude Code recorded one. */
  version: string;
  /** Folder the plugin is installed in. */
  dir: string;
  /** Skills: a folder holding `SKILL.md`. */
  skills: Array<{ name: string; sourceDir: string }>;
  /** Slash commands. */
  commands: PluginCommand[];
  /** Subagents. */
  agents: PluginAgent[];
  /** MCP servers in the shared format. */
  mcpServers: Record<string, McpServerDef>;
  /** True when the plugin also has hooks, which are not imported. */
  hasHooks: boolean;
  /** Pieces that were left out, and why. */
  warnings: string[];
}

/** Marker for a path inside the plugin folder that only works while the plugin stays where it is installed. */
const PLUGIN_ROOT_VARIABLE = /\$\{?CLAUDE_PLUGIN_ROOT\}?/;

/** Lists real `.md` files in a folder, ignoring links and anything with an unsafe name. */
function markdownFiles(dir: string): string[] {
  if (!isDirectory(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.md') && isSafeFileName(e.name.slice(0, -3)))
    .map((e) => e.name)
    .sort();
}

/** Builds `commands/<name>.md` content, keeping only the fields the shared format uses. */
function toSharedCommand(text: string): string {
  const { meta, body } = parseFrontmatter(text);
  const lines = ['---'];
  if (meta.description) lines.push(`description: ${JSON.stringify(String(meta.description))}`);
  if (meta['argument-hint']) lines.push(`argument-hint: ${JSON.stringify(String(meta['argument-hint']))}`);
  lines.push('---', '', body.trim(), '');
  return lines.join('\n');
}

/** Builds `subagents/<name>.md` content. A subagent that cannot write files is marked read-only. */
function toSharedAgent(name: string, text: string): string {
  const { meta, body } = parseFrontmatter(text);
  const tools = String(meta.tools ?? '');
  // Claude Code gives a subagent every tool when `tools` is left out, so only an explicit list can be read-only.
  const readonly = tools !== '' && !/\b(?:Write|Edit|MultiEdit|NotebookEdit)\b/.test(tools);
  const description = String(meta.description || `${name} subagent`);
  return ['---', `description: ${JSON.stringify(description)}`, `readonly: ${readonly}`, '---', '', body.trim(), ''].join('\n');
}

/** Reads a plugin's MCP servers from `.mcp.json` or from `mcpServers` inside `plugin.json`. */
function readMcpServers(dir: string, manifest: JsonObject, warnings: string[]): Record<string, McpServerDef> {
  const file = readJsonFile<JsonObject>(path.join(dir, '.mcp.json'), {});
  // `.mcp.json` is either `{ "mcpServers": { ... } }` or the server map itself.
  const fromFile = isObject(file.mcpServers) ? file.mcpServers : file;
  const inline = isObject(manifest.mcpServers) ? manifest.mcpServers : {};
  const out: Record<string, McpServerDef> = {};
  for (const [id, raw] of Object.entries({ ...fromFile, ...inline })) {
    if (!isSafeFileName(id)) continue;
    if (PLUGIN_ROOT_VARIABLE.test(JSON.stringify(raw))) {
      warnings.push(`MCP server "${id}" runs a file inside the plugin folder, so it was not imported`);
      continue;
    }
    const def = importMcpEntry('claude-code', raw);
    if (def) out[id] = def;
  }
  return out;
}

/**
 * Takes one installed plugin apart.
 *
 * @param id - Plugin ID, such as `supabase@claude-plugins-official`.
 * @param dir - Folder the plugin is installed in.
 * @param version - Installed version, or `''` if unknown.
 * @returns The pieces Onesetup can sync, and warnings about anything left out.
 */
export function readPlugin(id: string, dir: string, version: string): PluginBundle {
  const warnings: string[] = [];
  const manifest = readJsonFile<JsonObject>(path.join(dir, '.claude-plugin', 'plugin.json'), {});

  const skillsDir = path.join(dir, 'skills');
  const skills = isDirectory(skillsDir)
    ? fs
        .readdirSync(skillsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && isSafeFileName(e.name) && fs.existsSync(path.join(skillsDir, e.name, 'SKILL.md')))
        .map((e) => ({ name: e.name, sourceDir: path.join(skillsDir, e.name) }))
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];

  const commands: PluginCommand[] = [];
  for (const file of markdownFiles(path.join(dir, 'commands'))) {
    const text = readTextFile(path.join(dir, 'commands', file)) ?? '';
    const name = file.slice(0, -3);
    if (PLUGIN_ROOT_VARIABLE.test(text)) warnings.push(`command "${name}" refers to files inside the plugin folder, which will not exist elsewhere`);
    commands.push({ name, text: toSharedCommand(text) });
  }

  const agents: PluginAgent[] = [];
  for (const file of markdownFiles(path.join(dir, 'agents'))) {
    const text = readTextFile(path.join(dir, 'agents', file)) ?? '';
    const name = file.slice(0, -3);
    if (PLUGIN_ROOT_VARIABLE.test(text)) warnings.push(`subagent "${name}" refers to files inside the plugin folder, which will not exist elsewhere`);
    agents.push({ name, text: toSharedAgent(name, text) });
  }

  const hasHooks = fs.existsSync(path.join(dir, 'hooks', 'hooks.json')) || manifest.hooks !== undefined;
  if (hasHooks) warnings.push('hooks were not imported, because they run files inside the plugin folder');

  return {
    id,
    name: id.split('@')[0] ?? id,
    version,
    dir,
    skills,
    commands,
    agents,
    mcpServers: readMcpServers(dir, manifest, warnings),
    hasHooks,
    warnings,
  };
}

/** The result of looking for installed plugins. */
export interface InstalledPlugins {
  /** Plugins that were read. */
  plugins: PluginBundle[];
  /** Plugins that were skipped, with the reason. */
  skipped: string[];
}

/**
 * Lists the plugins Claude Code has installed, by reading `<claudeHome>/plugins/installed_plugins.json`.
 *
 * Only plugins whose folder lies inside `<claudeHome>/plugins/` are read, so the file cannot point Onesetup at
 * some other part of the disk. When a plugin is installed more than once, the most recent install is used.
 *
 * @param claudeHome - Claude Code's folder (`~/.claude`, or `$CLAUDE_CONFIG_DIR`).
 * @returns The plugins found and the ones skipped.
 */
export function listInstalledPlugins(claudeHome: string): InstalledPlugins {
  const pluginsRoot = path.join(claudeHome, 'plugins');
  const registry = readJsonFile<JsonObject>(path.join(pluginsRoot, 'installed_plugins.json'), {});
  const entries = isObject(registry.plugins) ? registry.plugins : {};
  const result: InstalledPlugins = { plugins: [], skipped: [] };
  for (const [id, installs] of Object.entries(entries).sort(([a], [b]) => a.localeCompare(b))) {
    const list = Array.isArray(installs) ? installs.filter(isObject) : [];
    const stamp = (install: JsonObject): string => (typeof install.lastUpdated === 'string' ? install.lastUpdated : '');
    const latest = [...list].sort((a, b) => stamp(b).localeCompare(stamp(a)))[0];
    const dir = typeof latest?.installPath === 'string' ? path.resolve(latest.installPath) : '';
    if (!dir) {
      result.skipped.push(`${id}: it has no install folder`);
    } else if (!isInside(dir, pluginsRoot)) {
      result.skipped.push(`${id}: its folder is outside ${pluginsRoot}`);
    } else if (!isDirectory(dir)) {
      result.skipped.push(`${id}: its folder ${dir} is missing`);
    } else {
      result.plugins.push(readPlugin(id, dir, typeof latest?.version === 'string' ? latest.version : ''));
    }
  }
  return result;
}
