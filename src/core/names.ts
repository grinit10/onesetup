/**
 * @module core/names
 *
 * Filename safety checks and OS-aware path comparison helpers used across Onesetup.
 *
 * Why these guards exist:
 * - {@link isSafeFileName} and {@link assertSafeFileName} make sure names for skills, subagents,
 *   or backups cannot escape a folder (`../`), use Windows-forbidden characters, or end with
 *   dots/spaces that Windows silently strips.
 * - {@link normalizeHookScript} ensures hook script paths stay strictly inside `.agents/`
 *   and contain no shell special characters, since they get pasted into client hook commands.
 * - {@link foldPath} and {@link isInside} handle upper/lowercase differences cleanly between
 *   case-sensitive Linux and case-insensitive Windows/macOS.
 */

import path from 'node:path';

/**
 * Characters not allowed in a portable single filename: `/` and `\`, Windows-reserved
 * characters (`* ? " < > | :`), and invisible ASCII control characters (`0x00`–`0x1F`).
 */
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\\/:*?"<>|\u0000-\u001f]/;

/**
 * Checks whether `name` is safe to use as a single file or folder name on Windows, macOS, and Linux.
 *
 * Requires a non-empty string up to 128 characters long, with no slashes or Windows-forbidden
 * characters ({@link UNSAFE}), no leading `.` (blocks `.`, `..`, and hidden dotfiles), and no
 * trailing `.` or space (which Windows quietly strips and can cause mismatches).
 *
 * @example
 * isSafeFileName('code-reviewer'); // => true
 * isSafeFileName('../evil');       // => false
 * isSafeFileName('notes.');        // => false
 *
 * @param name - Value to check.
 * @returns `true` if `name` is a safe single filename (also narrows the TypeScript type to `string`).
 */
export function isSafeFileName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 128 &&
    !UNSAFE.test(name) &&
    !name.startsWith('.') &&
    !/[. ]$/.test(name)
  );
}

/**
 * Throws a clear error if `name` fails {@link isSafeFileName}.
 *
 * @param name - Name to validate.
 * @param what - Label used in the error message (for example, `'subagent (...)'`).
 * @throws {Error} If `name` is empty, too long, or contains unsafe characters or path separators.
 */
export function assertSafeFileName(name: string, what: string): void {
  if (!isSafeFileName(name)) {
    throw new Error(`Unsafe ${what} name ${JSON.stringify(name)}: it must be a plain file name without path separators.`);
  }
}

/**
 * Validates and cleans a hook script path from `hooks.manifest.json`.
 *
 * Because hook script paths are pasted into shell commands for AI clients, only a plain
 * forward-slash relative path inside `.agents/` is allowed. Strips an optional leading `./`
 * and rejects `..` segments, empty segments (`//`), backslashes, and shell metacharacters.
 *
 * @example
 * normalizeHookScript('./hooks/check.mjs'); // => 'hooks/check.mjs'
 * normalizeHookScript('../outside.sh');     // throws Error
 *
 * @param script - Raw `script` path from `hooks.manifest.json`.
 * @returns Clean relative path without a leading `./`.
 * @throws {Error} If `script` escapes `.agents/` or contains disallowed characters.
 */
export function normalizeHookScript(script: string): string {
  const rel = String(script).replace(/^\.\//, '');
  if (!/^[\w@-][\w@. /-]*$/.test(rel) || rel.split('/').some((part) => part === '..' || part === '')) {
    throw new Error(`Unsafe hook script path ${JSON.stringify(script)}: use a relative path inside .agents/.`);
  }
  return rel;
}

/**
 * Resolves `p` to a full path and lowercases it on Windows and macOS (where filesystems
 * usually ignore letter case), keeping exact case on Linux.
 *
 * @example
 * // On Windows: foldPath('C:\\Users\\Alice') === foldPath('c:\\users\\alice') // => true
 *
 * @param p - Path to normalize for comparison.
 * @returns Full path string, lowercased on non-Linux systems.
 */
export function foldPath(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'linux' ? resolved : resolved.toLowerCase();
}

/**
 * Checks whether `child` is the same folder as `parent` or sits somewhere inside `parent`.
 *
 * Appends a path separator before prefix matching so `/foo/bar-2` does not falsely look like
 * it is inside `/foo/bar`.
 *
 * @example
 * isInside('/repo/.agents/skills/test', '/repo/.agents'); // => true
 * isInside('/repo/.agents-backup/test', '/repo/.agents'); // => false
 *
 * @param child - Path to test.
 * @param parent - Parent folder path.
 * @returns `true` if `child` is `parent` or nested underneath `parent`.
 */
export function isInside(child: string, parent: string): boolean {
  const c = foldPath(child);
  const p = foldPath(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}
