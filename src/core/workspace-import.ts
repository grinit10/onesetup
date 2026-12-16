/**
 * @module core/workspace-import
 *
 * Read-only scanner that discovers existing AI client settings inside a repository during `init --import`
 * without changing any files on disk.
 *
 * How it fits into Onesetup:
 * - Finds extra instruction files (`.claude/CLAUDE.md`, `.cursorrules`, `.windsurfrules`, and always-applied
 *   `.cursor/rules/*.mdc` rules) that Onesetup will not overwrite and offers to fold into `AGENTS.md`.
 * - Collects repo-level MCP server configs from adapters, skips any file ignored by git (because gitignored
 *   configs often contain API keys), and tags servers that use client-specific variable syntax (`${...}`,
 *   `{env:...}`, `{file:...}`) so they only target their original client.
 * - Prints helpful notes for file-scoped `.cursor/rules/*.mdc` rules and non-symlinked client skills or
 *   subagents so the user can decide whether to move them into `.agents/`.
 *
 * Safety rules:
 * - {@link isOwnFile} resolves symlinks and checks {@link isInside} so a planted symlink inside the repo
 *   cannot pull a private file from outside the checkout into committed `.agents/` files.
 * - Gitignored MCP config files are never imported into committed `.agents/mcp.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ClientAdapter, ClientId, ClientPathsMap, McpServerDef } from '../types.js';
import { parseFrontmatter } from './frontmatter.js';
import { isDirectory, lstatOrNull } from './fs-utils.js';
import { checkGitIgnore } from './git.js';
import { isInside } from './names.js';

/** Findings collected by {@link findWorkspaceConfig} without modifying any files on disk. */
export interface WorkspaceFindings {
  /** Extra instruction files found in the repo (such as `.cursorrules`); left untouched after importing. */
  extraRules: string[];
  /** Importable MCP servers found in client workspace configs, tagged with their source client. */
  mcpServers: Array<{ client: ClientId; id: string; def: McpServerDef }>;
  /** Helpful messages explaining skipped gitignored files, client-scoped servers, or manual steps for skills/agents. */
  notes: string[];
}

/** Matches client-specific variable syntax such as `${VAR}`, `${env:VAR}`, `${input:VAR}`, `{env:VAR}`, or `{file:...}`. */
const VARIABLE = /\$\{|\{env:|\{file:/;

/**
 * Recursively finds regular files matching `pattern` under `dir`, sorted by name.
 *
 * @param dir - Starting directory.
 * @param pattern - Filename regex to match.
 * @returns Sorted file paths, or `[]` if `dir` does not exist.
 */
function listFiles(dir: string, pattern: RegExp): string[] {
  if (!isDirectory(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return listFiles(full, pattern);
      return e.isFile() && pattern.test(e.name) ? [full] : [];
    });
}

/**
 * Checks that `filePath` is an existing regular file whose real path (after following symlinks) stays
 * inside `workspace`, so a symlink cannot trick `init --import` into copying a file from outside the repo.
 *
 * @param workspace - Repository root folder.
 * @param filePath - Candidate file inside the repo.
 * @returns `true` if `filePath` is a regular file genuinely inside `workspace`.
 */
export function isOwnFile(workspace: string, filePath: string): boolean {
  if (!lstatOrNull(filePath)) return false;
  if (!fs.existsSync(filePath)) return false;
  const real = fs.realpathSync(filePath);
  return fs.statSync(real).isFile() && isInside(real, fs.realpathSync(workspace));
}

/**
 * Scans a repository for existing AI client instructions, MCP servers, and local skills/subagents
 * without editing anything.
 *
 * @example
 * const found = findWorkspaceConfig({ workspace: '/src/app', paths, adapters });
 * // found.extraRules -> ['/src/app/.cursorrules']
 * // found.mcpServers -> [{ client: 'claude-code', id: 'postgres', def: { ... } }]
 *
 * @param args - Repository root (`workspace`), resolved `paths`, and enabled `adapters`.
 * @returns Discovered rules, importable MCP servers, and user-facing migration notes.
 */
export function findWorkspaceConfig(args: {
  workspace: string;
  paths: ClientPathsMap;
  adapters: readonly ClientAdapter[];
}): WorkspaceFindings {
  const { workspace, paths, adapters } = args;
  const found: WorkspaceFindings = { extraRules: [], mcpServers: [], notes: [] };
  const rel = (p: string): string => path.relative(workspace, p).split(path.sep).join('/');

  for (const file of ['.claude/CLAUDE.md', '.cursorrules', '.windsurfrules']) {
    const filePath = path.join(workspace, file);
    if (isOwnFile(workspace, filePath)) found.extraRules.push(filePath);
  }
  const scoped: string[] = [];
  for (const filePath of listFiles(path.join(workspace, '.cursor', 'rules'), /\.mdc$/)) {
    if (path.resolve(filePath) === path.resolve(paths.cursor.workspace.rules) || !isOwnFile(workspace, filePath)) continue;
    // Only `alwaysApply: true` `.mdc` rules translate cleanly to `AGENTS.md`; glob-scoped rules stay Cursor-only.
    const always = parseFrontmatter(fs.readFileSync(filePath, 'utf8')).meta.alwaysApply === true;
    (always ? found.extraRules : scoped).push(filePath);
  }
  if (scoped.length > 0) {
    found.notes.push(`${scoped.map(rel).join(', ')}: applies only to some files, which AGENTS.md cannot express, so it stays in Cursor only.`);
  }

  for (const adapter of adapters) {
    const source = adapter.importWorkspaceMcp?.(paths);
    if (!source || !lstatOrNull(source.filePath)) continue;
    const { filePath } = source;
    if (!isOwnFile(workspace, filePath)) {
      found.notes.push(`${rel(filePath)} points outside the repository, so it was not imported.`);
      continue;
    }
    const ignored = checkGitIgnore(workspace, filePath);
    if (ignored === 'ignored') {
      found.notes.push(`${rel(filePath)} is ignored by git and may hold credentials, so it was not copied into .agents/mcp.json, which is committed.`);
      continue;
    }
    if (ignored === 'unknown' && fs.existsSync(path.join(workspace, '.gitignore'))) {
      found.notes.push(`Could not check gitignore for ${rel(filePath)}, so it was not copied into .agents/mcp.json in case it holds credentials.`);
      continue;
    }
    for (const [id, def] of Object.entries(source.servers())) {
      const usesVariables = VARIABLE.test(JSON.stringify(def));
      if (usesVariables) {
        found.notes.push(`MCP server "${id}" uses ${adapter.label}'s variable syntax, so it is limited to ${adapter.label}. Edit "targets" in .agents/mcp.json to share it.`);
      }
      found.mcpServers.push({ client: adapter.id, id, def: usesVariables ? { ...def, targets: [adapter.id] } : def });
    }
  }

  for (const dir of ['.claude/skills', '.cursor/skills', '.github/skills', '.claude/agents', '.cursor/agents']) {
    const full = path.join(workspace, dir);
    if (!isDirectory(full)) continue;
    const count = fs.readdirSync(full, { withFileTypes: true }).filter((e) => !e.isSymbolicLink()).length;
    if (count === 0) continue;
    // Syncing replaces a shared skill with a link that only works on this machine, so moving a committed one is the user's choice.
    const advice = dir.endsWith('skills')
      ? `Move what you want to share into .agents/skills, and add the links that sync creates in ${dir} to .gitignore.`
      : 'Move what you want to share into .agents/subagents.';
    found.notes.push(`${dir} was left as it is. ${advice}`);
  }
  return found;
}
