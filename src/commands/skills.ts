/**
 * @module commands/skills
 *
 * `onesetup skills add | list | update`: take skills from another git repository into `.agents/skills/`, so a
 * team shares one set without copying folders by hand. The next `onesetup sync` carries them to every client.
 *
 * Where each skill came from is written to `.agents/skills-lock.json` (address, ref, commit, and a hash of the
 * files as they were copied). `update` fetches again and replaces a skill only if its files still match that hash,
 * so a skill you edited is never overwritten without `--force`. Every write goes through a {@link Plan}.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInitialized, skillsFolder } from '../core/canonical.js';
import { isObject, parseJsonObject } from '../core/jsonc.js';
import { getClientPaths } from '../core/paths.js';
import { applyPlans, type Plan } from '../core/plan.js';
import { discoverSkills, fetchWithGit, parseSkillSource, repoName, type FetchRepo, type FoundSkill, type SkillSource } from '../core/skill-source.js';
import type { ActiveScope, PathResolveOptions } from '../types.js';
import { createScopePlan } from './sync.js';

/** Options for {@link runSkills}. */
export interface SkillsOptions extends PathResolveOptions {
  /** `'add'`, `'list'`, or `'update'`. */
  subcommand?: string;
  /** For `add`: the source followed by the skills to take (all of them when none are named). For `update`: skills to update (all when none). */
  args?: string[];
  /** Where to put the skills. Defaults to `'global'` (`~/.agents/`). */
  scope?: ActiveScope | 'all';
  /** Replace skills that already exist or that were edited after they were added. */
  force?: boolean;
  /** Show what would change without writing. */
  dryRun?: boolean;
  /** Also print a diff. Implies `dryRun`. */
  diff?: boolean;
  /** Do not print. */
  quiet?: boolean;
  /** Replaces the git download, so tests never touch the network. */
  fetch?: FetchRepo;
}

/** What {@link runSkills} did. */
export interface SkillsResult {
  /** Skills added or updated. */
  changed: string[];
  /** Skills left alone, with the reason. */
  kept: string[];
  /** Everything else worth telling the user. */
  warnings: string[];
  /** Planned or applied changes, one line each. */
  changes: string[];
  /** `0` on success. */
  exitCode: number;
}

/** One entry in `skills-lock.json`. */
interface LockEntry {
  source: string;
  ref: string;
  commit: string;
  path: string;
  hash: string;
}

const LOCK_FILE = 'skills-lock.json';

/** Hashes every file in a folder by relative path and bytes, so edits and new files change the hash. */
export function hashFolder(dir: string): string {
  const hash = createHash('sha256');
  const visit = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, entry.name);
      hash.update(path.relative(dir, full).split(path.sep).join('/') + '\0');
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) hash.update(fs.readFileSync(full));
    }
  };
  visit(dir);
  return hash.digest('hex');
}

/** Reads `skills-lock.json` through the plan, so a lock written earlier in the same run is seen. */
function readLock(plan: Plan, file: string): Record<string, LockEntry> {
  const raw = parseJsonObject(plan.read(file), file);
  const skills = isObject(raw.skills) ? raw.skills : {};
  const out: Record<string, LockEntry> = {};
  for (const [name, value] of Object.entries(skills)) {
    if (!isObject(value) || typeof value.source !== 'string' || typeof value.hash !== 'string') continue;
    out[name] = {
      source: value.source,
      ref: typeof value.ref === 'string' ? value.ref : '',
      commit: typeof value.commit === 'string' ? value.commit : '',
      path: typeof value.path === 'string' ? value.path : '',
      hash: value.hash,
    };
  }
  return out;
}

/** Copies the chosen skills into `.agents/skills/` and records where they came from. */
function install(args: {
  plan: Plan;
  root: string;
  source: SkillSource;
  commit: string;
  skills: FoundSkill[];
  lock: Record<string, LockEntry>;
  /** `update` replaces a skill only if it still matches the lock; `add` never replaces without `--force`. */
  mode: 'add' | 'update';
  force: boolean;
  result: SkillsResult;
}): void {
  const { plan, root, source, commit, skills, lock, mode, force, result } = args;
  for (const skill of skills) {
    const dest = path.join(skillsFolder(root), skill.name);
    const exists = plan.read(path.join(dest, 'SKILL.md')) !== null;
    const fresh = hashFolder(skill.sourceDir);
    const known = lock[skill.name];
    if (exists && known) {
      const unchangedHere = hashFolder(dest) === known.hash;
      if (fresh === known.hash && unchangedHere) continue;
      if (!force && (mode === 'add' || !unchangedHere)) {
        result.kept.push(`${skill.name} (${unchangedHere ? 'run "onesetup skills update" to get the newer version' : 'you edited it; use --force to replace it'})`);
        continue;
      }
    } else if (exists && !force) {
      result.kept.push(`${skill.name} (a skill with this name is already in .agents/skills; use --force to replace it)`);
      continue;
    }
    plan.replace(dest, { kind: 'dir', from: skill.sourceDir }, `${mode === 'add' ? 'ADD' : 'UPDATE'} skill ${skill.name} from ${source.url}`);
    lock[skill.name] = { source: source.url, ref: source.ref, commit, path: skill.repoPath, hash: fresh };
    result.changed.push(skill.name);
  }
}

/**
 * Adds, lists, or updates skills taken from another git repository.
 *
 * @param options - Subcommand, arguments, scope, and flags.
 * @returns What changed, what was kept, and warnings.
 * @throws {Error} For an unknown subcommand, a source that cannot be fetched or has no skills, a skill name the repository does not have, or a scope that has not been set up with `onesetup init`.
 */
export function runSkills({
  subcommand = 'list',
  args = [],
  scope = 'global',
  force = false,
  dryRun = false,
  diff = false,
  quiet = false,
  fetch = fetchWithGit,
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
}: SkillsOptions = {}): SkillsResult {
  if (!['add', 'list', 'update'].includes(subcommand)) throw new Error(`Unknown skills command "${subcommand}". Use "onesetup skills add <owner/repo>", "list", or "update".`);
  const target: ActiveScope = scope === 'workspace' ? 'workspace' : 'global';
  const paths = getClientPaths({ home, platform, env, workspace });
  const root = target === 'global' ? paths.canonical.globalRoot : paths.canonical.workspaceRoot;
  const result: SkillsResult = { changed: [], kept: [], warnings: [], changes: [], exitCode: 0 };
  const say = (line: string): void => {
    if (!quiet) console.log(line);
  };
  if (subcommand !== 'list' && !isInitialized(root)) {
    throw new Error(`${root} is not set up yet. Run "onesetup init${target === 'workspace' ? ' --scope workspace' : ''}" first.`);
  }
  const plan = createScopePlan({ scope: target, command: 'skills', canonicalRoot: root, workspace, platform });
  const lockFile = path.join(root, LOCK_FILE);
  const lock = readLock(plan, lockFile);

  if (subcommand === 'list') {
    const names = Object.keys(lock).sort();
    if (names.length === 0) say('No skills were added from other repositories.');
    for (const name of names) {
      const e = lock[name]!;
      say(`${name}: ${e.source}${e.ref ? ` @ ${e.ref}` : ''}${e.commit ? ` (${e.commit.slice(0, 7)})` : ''}`);
    }
    return result;
  }

  const fetched: Array<{ source: SkillSource; skills: FoundSkill[]; commit: string; cleanup: () => void }> = [];
  try {
    if (subcommand === 'add') {
      const [raw, ...wanted] = args;
      if (!raw) throw new Error('Say where the skills are, for example "onesetup skills add owner/repo".');
      const source = parseSkillSource(raw);
      const repo = fetch(source);
      const skills = discoverSkills(repo.dir, repoName(source));
      fetched.push({ source, skills, commit: repo.commit, cleanup: repo.cleanup });
      if (skills.length === 0) throw new Error(`${source.url} has no skills: no folder with a SKILL.md in skills/, .agents/skills/, or .claude/skills/.`);
      const missing = wanted.filter((n) => !skills.some((s) => s.name === n));
      if (missing.length > 0) throw new Error(`${source.url} has no skill called ${missing.map((n) => `"${n}"`).join(', ')}. It has: ${skills.map((s) => s.name).join(', ')}.`);
      install({
        plan, root, source, commit: repo.commit, lock, mode: 'add', force, result,
        skills: wanted.length > 0 ? skills.filter((s) => wanted.includes(s.name)) : skills,
      });
    } else {
      const chosen = args.length > 0 ? args : Object.keys(lock);
      const unknown = chosen.filter((n) => !lock[n]);
      if (unknown.length > 0) throw new Error(`${unknown.map((n) => `"${n}"`).join(', ')} ${unknown.length > 1 ? 'were' : 'was'} not added with "onesetup skills add". "onesetup skills list" shows what was.`);
      // One download per repository, however many of its skills are updated.
      const groups = new Map<string, string[]>();
      for (const name of chosen) groups.set(`${lock[name]!.source}\n${lock[name]!.ref}`, [...(groups.get(`${lock[name]!.source}\n${lock[name]!.ref}`) ?? []), name]);
      for (const [key, names] of groups) {
        const [url = '', ref = ''] = key.split('\n');
        const source: SkillSource = { url, ref };
        const repo = fetch(source);
        const skills = discoverSkills(repo.dir, repoName(source));
        fetched.push({ source, skills, commit: repo.commit, cleanup: repo.cleanup });
        for (const name of names) {
          if (!skills.some((s) => s.name === name)) result.warnings.push(`${name} is no longer in ${url}, so it was left as it is.`);
        }
        install({ plan, root, source, commit: repo.commit, lock, mode: 'update', force, result, skills: skills.filter((s) => names.includes(s.name)) });
      }
    }

    if (result.changed.length > 0) {
      plan.writeText(lockFile, JSON.stringify({ version: 1, skills: Object.fromEntries(Object.entries(lock).sort(([a], [b]) => a.localeCompare(b))) }, null, 2) + '\n', LOCK_FILE);
    }
    result.changes = plan.messages;
    const preview = dryRun || diff;
    // The copies must happen before the downloaded files are deleted.
    const backups = preview ? [] : applyPlans([plan]);
    if (diff && plan.diff()) say(plan.diff());
    say(
      result.changes.length === 0
        ? 'Nothing to change: .agents/skills already has these skills.'
        : [`${preview ? 'DRY RUN' : 'APPLIED'} (${result.changes.length} changes):`, ...result.changes.map((c) => `  - ${c}`)].join('\n')
    );
    for (const k of result.kept) say(`Kept ${k}`);
    if (!quiet) for (const w of result.warnings) console.warn(`WARN: ${w}`);
    if (backups.length > 0) say(`Previous state saved to ${backups.join(', ')}`);
    if (!preview && result.changed.length > 0) say(`Next: preview with "onesetup sync --scope ${target} --diff", then run sync. Review these skills first: they tell your agents what to do.`);
    return result;
  } finally {
    for (const f of fetched) f.cleanup();
  }
}
