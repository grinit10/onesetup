/**
 * @module core/skill-source
 *
 * Fetches skills from another git repository, so a team can share them without copying folders around.
 *
 * A downloaded repository is untrusted input:
 * - Only `owner/repo` (GitHub) and `https://` addresses are accepted. `git@`, `ssh://`, `file://`, and `ext::`
 *   addresses are refused, and git itself is told to speak only https, so a source cannot run a helper program.
 * - The clone lands in a new, empty folder, with links turned into plain files and submodules left out.
 * - `.git` is deleted straight after the clone, so it can never be copied into `.agents/`.
 * - Skill names must pass {@link isSafeFileName}, and links inside the clone are never followed.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDirectory } from './fs-utils.js';
import { isInside, isSafeFileName } from './names.js';

/** A repository to fetch skills from. */
export interface SkillSource {
  /** Address passed to `git clone`. */
  url: string;
  /** Branch, tag, or commit to use. Empty for the repository's default branch. */
  ref: string;
}

/** A skill found inside a fetched repository. */
export interface FoundSkill {
  /** Skill name, which is its folder name (or the repository name for a repository that is one skill). */
  name: string;
  /** Folder to copy from. */
  sourceDir: string;
  /** Where the skill sits inside the repository, with forward slashes (`.` for the repository root). */
  repoPath: string;
}

/** A fetched repository, ready to read and then {@link FetchedRepo.cleanup | clean up}. */
export interface FetchedRepo {
  /** Folder holding the files (without `.git`). */
  dir: string;
  /** Full commit the files came from, or `''` if unknown. */
  commit: string;
  /** Deletes the downloaded files. */
  cleanup: () => void;
}

/** Function that downloads a repository. Replaceable so tests never touch the network. */
export type FetchRepo = (source: SkillSource) => FetchedRepo;

/**
 * Turns what the user typed into a {@link SkillSource}.
 *
 * Accepts `owner/repo`, `https://host/path`, either followed by `@ref` or `#ref` (`owner/repo@v1`).
 *
 * @example
 * parseSkillSource('acme/skills@v2'); // { url: 'https://github.com/acme/skills.git', ref: 'v2' }
 *
 * @param raw - Text typed after `onesetup skills add`.
 * @returns The address and optional ref.
 * @throws {Error} For an address that is not `owner/repo` or `https://`, or a ref that could be read as a git option.
 */
export function parseSkillSource(raw: string): SkillSource {
  const text = raw.trim();
  const hash = text.lastIndexOf('#');
  const at = text.startsWith('https://') ? -1 : text.lastIndexOf('@');
  const split = Math.max(hash, at);
  const address = split > 0 ? text.slice(0, split) : text;
  const ref = split > 0 ? text.slice(split + 1) : '';
  if (ref && (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref) || ref.includes('..'))) throw new Error(`"${ref}" is not a usable branch, tag, or commit.`);
  if (/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(address)) {
    return { url: `https://github.com/${address.replace(/\.git$/, '')}.git`, ref };
  }
  if (/^https:\/\/[^\s/@]+\/\S+$/.test(address) && !/[\s"'`$;&|<>\\]/.test(address)) return { url: address, ref };
  throw new Error(`"${raw}" is not a source Onesetup can fetch from. Use owner/repo or an https:// address.`);
}

/** Runs git with a fixed set of safe settings and no prompts. */
function git(args: string[], cwd: string): string {
  return execFileSync('git', ['-c', 'core.symlinks=false', '-c', 'protocol.version=2', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
}

/**
 * Downloads a repository with `git clone --depth 1` into a new temporary folder and removes `.git`.
 *
 * @param source - Address and ref to fetch.
 * @returns The files, the commit they came from, and a function that deletes them.
 * @throws {Error} With git's own message when the clone fails (a wrong address, a private repository, no network).
 */
export const fetchWithGit: FetchRepo = (source) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-skills-'));
  const dir = path.join(parent, 'repo');
  const cleanup = (): void => fs.rmSync(parent, { recursive: true, force: true });
  try {
    // A commit cannot be passed to --branch, so a ref is fetched after an empty init instead.
    if (source.ref) {
      fs.mkdirSync(dir);
      git(['init', '-q'], dir);
      git(['fetch', '-q', '--depth', '1', '--no-recurse-submodules', '--', source.url, source.ref], dir);
      git(['checkout', '-q', '--detach', 'FETCH_HEAD'], dir);
    } else {
      git(['clone', '-q', '--depth', '1', '--no-recurse-submodules', '--', source.url, dir], parent);
    }
    const commit = git(['rev-parse', 'HEAD'], dir);
    fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true });
    return { dir, commit, cleanup };
  } catch (error) {
    cleanup();
    const detail = error instanceof Error && 'stderr' in error ? String((error as { stderr: unknown }).stderr).trim() : '';
    throw new Error(`Could not fetch ${source.url}${source.ref ? ` (${source.ref})` : ''}: ${detail.split('\n').pop() || (error instanceof Error ? error.message : String(error))}`, { cause: error });
  }
};

/** Places inside a repository where skills are looked for, in order. */
const SKILL_FOLDERS = ['skills', '.agents/skills', '.claude/skills'];

/**
 * Finds the skills in a fetched repository.
 *
 * A skill is a real folder (not a link) with a `SKILL.md`. These places are searched: each folder inside
 * `skills/`, `.agents/skills/`, and `.claude/skills/`; and the repository root, for a repository that is one skill.
 *
 * @param repoDir - Folder holding the fetched files.
 * @param fallbackName - Name for a repository that is one skill (taken from the address).
 * @returns Skills sorted by name. A name found in two places is listed once, from the first place.
 */
export function discoverSkills(repoDir: string, fallbackName: string): FoundSkill[] {
  const found = new Map<string, FoundSkill>();
  for (const folder of SKILL_FOLDERS) {
    const base = path.join(repoDir, ...folder.split('/'));
    // Anything that resolves outside the download (through a link anywhere on the way) is ignored.
    if (!isDirectory(base) || !isInside(fs.realpathSync(base), fs.realpathSync(repoDir))) continue;
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || !isSafeFileName(entry.name) || found.has(entry.name)) continue;
      if (fs.existsSync(path.join(base, entry.name, 'SKILL.md'))) {
        found.set(entry.name, { name: entry.name, sourceDir: path.join(base, entry.name), repoPath: `${folder}/${entry.name}` });
      }
    }
  }
  if (found.size === 0 && fs.existsSync(path.join(repoDir, 'SKILL.md')) && isSafeFileName(fallbackName)) {
    found.set(fallbackName, { name: fallbackName, sourceDir: repoDir, repoPath: '.' });
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The name to use for a repository that is one skill: the last part of its address, without `.git`.
 *
 * @param source - Parsed source.
 * @returns Repository name, such as `my-skill` for `https://github.com/acme/my-skill.git`.
 */
export function repoName(source: SkillSource): string {
  return path.posix.basename(source.url).replace(/\.git$/, '');
}
