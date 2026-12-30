/**
 * @module core/skills
 *
 * Keeps each client's `skills` folder linked to Onesetup's shared `.agents/skills` folder and finds
 * existing skills inside client folders during `init --import`.
 *
 * How it fits into Onesetup:
 * - {@link syncSkillsDirectory} links every shared skill folder (`~/.agents/skills/<name>` or
 *   `<repo>/.agents/skills/<name>`) into a client's `skills/` directory via {@link Plan} and removes
 *   broken or leftover symlinks that still point into `ctx.canonical.skillsDir`.
 * - {@link findImportableSkills} scans a client's `skills/` folder for standalone skill folders
 *   (directories containing `SKILL.md` that are not already symlinks into `.agents/skills`) so `init --import`
 *   can copy them into the shared registry.
 *
 * Safety rules & edge cases:
 * - If `targetDir` and `ctx.canonical.skillsDir` are already the same folder on disk (for example, workspace
 *   Antigravity uses `.agents/skills` directly), linking is skipped so a skill never tries to link to itself.
 * - During workspace `--check`, missing skill symlinks are noted in `ctx.notes` instead of failing drift
 *   checks because skill symlinks are machine-local and gitignored.
 * - If a regular folder with the same name already exists in `targetDir`, Onesetup only replaces it with
 *   a symlink when `ctx.adopt` is true or its files are already identical ({@link dirsEqual}); otherwise it
 *   reports a conflict.
 * - If `targetDir` itself is a file, it is reported as a conflict and never replaced, even with `ctx.adopt`.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ClientId, SyncContext } from '../types.js';
import { matchesClientTarget } from './best-practices.js';
import { dirsEqual, isDirectory, isSameLocation, lstatOrNull } from './fs-utils.js';
import { isInside } from './names.js';

/**
 * Resolves the absolute target path of an existing symlink or Windows junction (handles both relative and
 * absolute link targets).
 *
 * @param linkPath - Path to the symlink or junction.
 * @returns Absolute path that `linkPath` points to.
 */
function linkDestination(linkPath: string): string {
  return path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath));
}

/**
 * Links every shared skill into a client's `skills` folder and removes old symlinks pointing into
 * `ctx.canonical.skillsDir` for skills that were deleted.
 *
 * @example
 * // Links ~/.agents/skills/my-skill -> ~/.claude/skills/my-skill
 * syncSkillsDirectory(ctx, 'claude-code', '/home/alice/.claude/skills');
 *
 * @param ctx - Active {@link SyncContext} with canonical skills, `Plan` IO, `check`/`adopt` flags, and diagnostics.
 * @param clientName - Client label used in plan logs and notes (such as `'claude-code'`).
 * @param targetDir - Client `skills` folder to update.
 */
export function syncSkillsDirectory(ctx: SyncContext, clientName: string, targetDir: string): void {
  const { skills, skillTargets, skillsDir, ignoredDirs } = ctx.canonical;
  const clientId = clientName.replace(/-ws$/, '') as ClientId;
  const allowsSkill = (name: string): boolean => matchesClientTarget(skillTargets?.get(name), clientId);
  // Some setups link the whole folder to .agents/skills. The skills are already shared, and linking
  // inside it would replace each canonical skill with a link to itself.
  if (isSameLocation(targetDir, skillsDir)) return;
  if (fs.existsSync(targetDir) && !isDirectory(targetDir)) {
    if (skills.size > 0) ctx.conflicts.push(`${targetDir} is a file, not a folder, so skills cannot be linked there. If it should be a link, restore it as one; otherwise move or delete it`);
    return;
  }

  for (const [skillName, srcDir] of skills) {
    if (!allowsSkill(skillName)) continue;
    const linkPath = path.join(targetDir, skillName);
    const message = `LINK_SKILL ${clientName}/${skillName} -> ${srcDir}`;
    const current = lstatOrNull(linkPath);

    if (!current) {
      // Links are machine-specific and gitignored, so a fresh clone (or CI) is expected not to have them.
      if (ctx.check && ctx.scope === 'workspace') ctx.notes.push(`${clientName}/${skillName} is not linked on this machine yet`);
      else ctx.io.replace(linkPath, { kind: 'link', target: srcDir }, message);
      continue;
    }
    if (isSameLocation(linkPath, srcDir)) continue;

    // Broken links, links already pointing into canonical `skillsDir`, or identical directories can be safely relinked.
    let replaceable = ctx.adopt;
    if (current.isSymbolicLink()) replaceable ||= !fs.existsSync(linkPath) || isInside(linkDestination(linkPath), skillsDir);
    else if (current.isDirectory()) replaceable ||= dirsEqual(linkPath, srcDir);
    if (replaceable) ctx.io.replace(linkPath, { kind: 'link', target: srcDir }, message);
    else {
      const conflict = `skill "${skillName}" at ${linkPath} differs from .agents/skills/${skillName}`;
      ctx.conflicts.push(conflict);
      ctx.conflictDetails?.push({ message: conflict, kind: 'skill', clientPath: linkPath, sourcePath: srcDir });
    }
  }

  // Prune orphaned symlinks in `targetDir` that still point inside canonical `skillsDir` after a skill was removed or excluded.
  if (!fs.existsSync(targetDir)) return;
  for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
    if (ignoredDirs.has(entry.name) || (skills.has(entry.name) && allowsSkill(entry.name)) || !entry.isSymbolicLink()) continue;
    const entryPath = path.join(targetDir, entry.name);
    if (isInside(linkDestination(entryPath), skillsDir)) {
      ctx.io.replace(entryPath, { kind: 'none' }, `PRUNE_SKILL_LINK ${clientName}/${entry.name}`);
    }
  }
}

/**
 * Finds standalone skill folders inside a client's skills directory that can be imported into `.agents/skills`.
 * Folders containing `SKILL.md` that are already symlinks pointing inside `canonicalSkillsDir` are skipped.
 *
 * @example
 * findImportableSkills('/home/alice/.claude/skills', '/home/alice/.agents/skills', new Set(['.system']));
 * // Returns: [{ name: 'deploy-check', sourceDir: '/home/alice/.claude/skills/deploy-check' }]
 *
 * @param clientSkillsDir - Client skills folder to inspect (for example, `~/.claude/skills`).
 * @param canonicalSkillsDir - Shared `.agents/skills` folder used to filter out already-linked skills.
 * @param ignoredDirs - Folder names (such as `.system` or `.git`) to skip.
 * @returns Array of `{ name, sourceDir }` entries ready to import.
 */
export function findImportableSkills(
  clientSkillsDir: string,
  canonicalSkillsDir: string,
  ignoredDirs: ReadonlySet<string>
): Array<{ name: string; sourceDir: string }> {
  if (!isDirectory(clientSkillsDir) || isSameLocation(clientSkillsDir, canonicalSkillsDir)) return [];
  const canonicalReal = fs.existsSync(canonicalSkillsDir) ? fs.realpathSync(canonicalSkillsDir) : path.resolve(canonicalSkillsDir);
  return fs
    .readdirSync(clientSkillsDir)
    .filter((name) => !ignoredDirs.has(name))
    .map((name) => ({ name, sourceDir: path.join(clientSkillsDir, name) }))
    .filter(({ sourceDir }) => fs.existsSync(path.join(sourceDir, 'SKILL.md')))
    .filter(({ sourceDir }) => !isInside(fs.realpathSync(sourceDir), canonicalReal));
}
