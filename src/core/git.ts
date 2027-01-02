/**
 * @module core/git
 *
 * Small, safe wrappers around `git` commands plus a pre-sync check for broken symlinks.
 *
 * Safety & OS details:
 * - Looks up the full path to `git` once via {@link findExecutable} and runs it directly with
 *   `execFileSync` (no shell, `windowsHide: true`), so a cloned repo cannot trick Windows into
 *   running a planted `git.exe` in the repo folder.
 * - {@link assertLinksAreLinks} catches repositories where Git checked out symlinks as tiny
 *   plain-text pointer files (common on Windows when `core.symlinks` was disabled), stopping
 *   before Onesetup accidentally overwrites them.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { followFolderPointer, lstatOrNull } from './fs-utils.js';
import { findExecutable } from './exec.js';

/** Cached full path to `git` (`undefined` = not checked yet, `null` = not installed). */
let gitPath: string | null | undefined;

/**
 * Runs a `git` command in `cwd` and returns its trimmed stdout, or `''` if `git` is missing
 * or the command fails (for example, when `cwd` is not a git repo).
 *
 * @example
 * git('/projects/my-app', 'rev-parse', '--show-toplevel'); // => '/projects/my-app'
 * git('/tmp/not-a-repo', 'status');                        // => ''
 *
 * @param cwd - Folder to run `git` inside.
 * @param args - Git subcommand and flags (passed directly, not through a shell).
 * @returns Trimmed stdout text, or `''` on failure.
 */
export function git(cwd: string, ...args: string[]): string {
  gitPath ??= findExecutable('git');
  if (!gitPath) return '';
  try {
    return execFileSync(gitPath, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trimEnd();
  } catch {
    return '';
  }
}

/**
 * Checks whether `filePath` is ignored by `.gitignore` inside `cwd`, distinguishing
 * `'ignored'` (exit 0), `'not-ignored'` (exit 1), and `'unknown'` (git missing or errored).
 *
 * Callers handling potential credentials can fail closed when `'unknown'` is returned.
 *
 * @param cwd - Directory to run `git check-ignore` in.
 * @param filePath - Relative or absolute path to check.
 * @returns `'ignored'`, `'not-ignored'`, or `'unknown'`.
 */
export function checkGitIgnore(cwd: string, filePath: string): 'ignored' | 'not-ignored' | 'unknown' {
  gitPath ??= findExecutable('git');
  if (!gitPath) return 'unknown';
  const res = spawnSync(gitPath, ['check-ignore', '--', filePath], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  });
  if (res.status === 0) return 'ignored';
  if (res.status === 1) return 'not-ignored';
  return 'unknown';
}

/**
 * Checks whether `filePath` is ignored by `.gitignore` (or other git ignore rules) inside `cwd`.
 *
 * @example
 * isGitIgnored('/projects/my-app', 'CLAUDE.md'); // => true (if listed in .gitignore)
 *
 * @param cwd - Git repository folder.
 * @param filePath - Relative or absolute path to check via `git check-ignore`.
 * @returns `true` if git ignores the file; `false` if tracked/unignored or outside a git repo.
 */
export function isGitIgnored(cwd: string, filePath: string): boolean {
  return checkGitIgnore(cwd, filePath) === 'ignored';
}

/**
 * Common agent instruction/config paths in a repository that teams often link to one another
 * (for example, `CLAUDE.md` symlinked to `AGENTS.md`).
 */
const OFTEN_LINKED = [
  ...['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.mcp.json', '.windsurfrules', 'opencode.json'],
  ...['.agents', '.agents/skills', '.agents/subagents', '.claude', '.claude/CLAUDE.md', '.claude/settings.json', '.claude/skills', '.codex', '.codex/config.toml'],
  ...['.cursor', '.cursor/mcp.json', '.gemini', '.gemini/settings.json', '.github/copilot-instructions.md', '.github/hooks', '.github/agents', '.vscode/mcp.json'],
];

/**
 * Stops before syncing if any common agent file in `workspace` is supposed to be a symlink
 * in Git, but was checked out as a plain text file on disk.
 *
 * On Windows computers where symlinks were disabled (`core.symlinks = false`), Git writes a
 * tiny one-line text file containing the link target path (such as `AGENTS.md`) instead of a
 * real symlink. AI tools cannot follow those text files, and syncing over them would make Git
 * commit the full generated text in place of the symlink.
 *
 * @example
 * // If CLAUDE.md is stored in git as mode 120000 (symlink) but on disk is a 9-byte file "AGENTS.md":
 * assertLinksAreLinks('/projects/my-app'); // throws with step-by-step fix commands
 *
 * @param workspace - Repository root folder to inspect.
 * @throws {Error} If any path in {@link OFTEN_LINKED} is a broken symlink text file, with OS-specific fix steps.
 */
export function assertLinksAreLinks(workspace: string): void {
  const broken = OFTEN_LINKED.filter((rel) => {
    const file = path.join(workspace, rel);
    // A skills file that leads to a folder is read as that folder, so it needs no fixing.
    if (rel === '.agents/skills' && followFolderPointer(file) !== file) return false;
    const st = lstatOrNull(file);
    // Emulated git symlinks are regular files (<300 bytes, single line) whose git index entry has mode `120000`.
    return st?.isFile() && st.size > 0 && st.size < 300 && !fs.readFileSync(file, 'utf8').includes('\n') && git(workspace, 'ls-files', '-s', '--', rel).startsWith('120000 ');
  });
  if (broken.length === 0) return;
  throw new Error(
    `${broken.join(', ')}: a symbolic link in git, but a text file on this computer, so agents cannot read it. Nothing was changed. ` +
      (process.platform === 'win32' ? 'Turn on Developer Mode in Windows, run ' : 'Run ') +
      `"git config core.symlinks true", delete the file, and restore it with "git checkout -- ${broken[0]}".`
  );
}
