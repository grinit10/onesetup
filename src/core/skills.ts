import fs from 'node:fs';
import path from 'node:path';
import type { SyncContext } from '../types.js';
import { dirsEqual, isSameLocation, lstatOrNull } from './fs-utils.js';
import { isInside } from './names.js';

function linkDestination(linkPath: string): string {
  return path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath));
}

/** Link every canonical skill into a client's skills folder, and remove links to skills that are gone. */
export function syncSkillsDirectory(ctx: SyncContext, clientName: string, targetDir: string): void {
  const { skills, skillsDir, ignoredDirs } = ctx.canonical;
  // Some setups link the whole folder to .agents/skills. The skills are already shared, and linking
  // inside it would replace each canonical skill with a link to itself.
  if (isSameLocation(targetDir, skillsDir)) return;

  for (const [skillName, srcDir] of skills) {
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

    let replaceable = ctx.adopt;
    if (current.isSymbolicLink()) replaceable ||= !fs.existsSync(linkPath) || isInside(linkDestination(linkPath), skillsDir);
    else if (current.isDirectory()) replaceable ||= dirsEqual(linkPath, srcDir);
    if (replaceable) ctx.io.replace(linkPath, { kind: 'link', target: srcDir }, message);
    else ctx.conflicts.push(`skill "${skillName}" at ${linkPath} differs from .agents/skills/${skillName}`);
  }

  if (!fs.existsSync(targetDir)) return;
  for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
    if (ignoredDirs.has(entry.name) || skills.has(entry.name) || !entry.isSymbolicLink()) continue;
    const entryPath = path.join(targetDir, entry.name);
    if (isInside(linkDestination(entryPath), skillsDir)) {
      ctx.io.replace(entryPath, { kind: 'none' }, `PRUNE_SKILL_LINK ${clientName}/${entry.name}`);
    }
  }
}

/** Find skills a user keeps directly in a client folder. Links into .agents/skills are not imports. */
export function findImportableSkills(
  clientSkillsDir: string,
  canonicalSkillsDir: string,
  ignoredDirs: ReadonlySet<string>
): Array<{ name: string; sourceDir: string }> {
  if (!fs.existsSync(clientSkillsDir) || isSameLocation(clientSkillsDir, canonicalSkillsDir)) return [];
  const canonicalReal = fs.existsSync(canonicalSkillsDir) ? fs.realpathSync(canonicalSkillsDir) : path.resolve(canonicalSkillsDir);
  return fs
    .readdirSync(clientSkillsDir)
    .filter((name) => !ignoredDirs.has(name))
    .map((name) => ({ name, sourceDir: path.join(clientSkillsDir, name) }))
    .filter(({ sourceDir }) => fs.existsSync(path.join(sourceDir, 'SKILL.md')))
    .filter(({ sourceDir }) => !isInside(fs.realpathSync(sourceDir), canonicalReal));
}
