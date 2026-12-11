import fs from 'node:fs';
import path from 'node:path';
import type { ClientAdapter, ClientId, ClientPathsMap, McpServerDef } from '../types.js';
import { parseFrontmatter } from './frontmatter.js';
import { lstatOrNull } from './fs-utils.js';
import { isGitIgnored } from './git.js';
import { isInside } from './names.js';

export interface WorkspaceFindings {
  /** Instruction files outside the ones Onesetup generates, which stay in place after being imported. */
  extraRules: string[];
  mcpServers: Array<{ client: ClientId; id: string; def: McpServerDef }>;
  notes: string[];
}

/** Variables are written differently in each client: `${X}`, `${env:X}`, `${input:X}`, or `{env:X}`. */
const VARIABLE = /\$\{|\{env:|\{file:/;

function listFiles(dir: string, pattern: RegExp): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return listFiles(full, pattern);
      return e.isFile() && pattern.test(e.name) ? [full] : [];
    });
}

/** True for a regular file that really is in the repository, so a planted link cannot pull in a private file. */
export function isOwnFile(workspace: string, filePath: string): boolean {
  if (!lstatOrNull(filePath)) return false;
  if (!fs.existsSync(filePath)) return false;
  const real = fs.realpathSync(filePath);
  return fs.statSync(real).isFile() && isInside(real, fs.realpathSync(workspace));
}

/** Look for configuration a repository already has, without changing anything. */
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
    if (isGitIgnored(workspace, filePath)) {
      found.notes.push(`${rel(filePath)} is ignored by git and may hold credentials, so it was not copied into .agents/mcp.json, which is committed.`);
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
    if (!fs.existsSync(full)) continue;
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
