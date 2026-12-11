import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { findExecutable } from './exec.js';

let gitPath: string | null | undefined;

/** Output of a git command, or an empty string when it fails or git is not installed. */
export function git(cwd: string, ...args: string[]): string {
  gitPath ??= findExecutable('git');
  if (!gitPath) return '';
  try {
    return execFileSync(gitPath, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trimEnd();
  } catch {
    return '';
  }
}

export function isGitIgnored(cwd: string, filePath: string): boolean {
  return git(cwd, 'check-ignore', '--', filePath) !== '';
}

/** Files and folders that agents read, and that repositories often link to one another. */
const OFTEN_LINKED = [
  ...['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.mcp.json', '.windsurfrules', 'opencode.json'],
  ...['.agents', '.agents/skills', '.claude', '.claude/CLAUDE.md', '.claude/settings.json', '.claude/skills', '.codex', '.codex/config.toml'],
  ...['.cursor', '.cursor/mcp.json', '.gemini', '.gemini/settings.json', '.github/copilot-instructions.md', '.vscode/mcp.json'],
];

/**
 * Where links are not allowed, as on many Windows computers, git writes a small text file with the target instead.
 * Agents cannot read through such a file, and git would commit new content in it as the target of the link.
 */
export function assertLinksAreLinks(workspace: string): void {
  const broken = OFTEN_LINKED.filter((rel) => {
    const file = path.join(workspace, rel);
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    return st?.isFile() && st.size > 0 && st.size < 300 && !fs.readFileSync(file, 'utf8').includes('\n') && git(workspace, 'ls-files', '-s', '--', rel).startsWith('120000 ');
  });
  if (broken.length === 0) return;
  throw new Error(
    `${broken.join(', ')}: a symbolic link in git, but a text file on this computer, so agents cannot read it. Nothing was changed. ` +
      (process.platform === 'win32' ? 'Turn on Developer Mode in Windows, run ' : 'Run ') +
      `"git config core.symlinks true", delete the file, and restore it with "git checkout -- ${broken[0]}".`
  );
}
