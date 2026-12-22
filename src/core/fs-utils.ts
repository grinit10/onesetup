/**
 * @module core/fs-utils
 *
 * Shared filesystem, comparison, hashing, and safe file-writing helpers used throughout Onesetup.
 *
 * Important safety & OS details:
 * - {@link atomicWriteFile} never writes directly over a live config file: it writes to a new
 *   temporary file beside the target, flushes it to disk (`fsyncSync`), and renames it into
 *   place (retrying briefly if Windows antivirus or an editor locks the file). If the target
 *   is a symlink, it updates the real file the link points to instead of replacing the link.
 * - {@link realLocation} and {@link isSameLocation} follow symlinks and expand Windows 8.3
 *   short folder names (like `RUNNER~1` -> `runneradmin`) so paths compare reliably.
 * - {@link dirsEqual} checks whether two folders have the exact same files and bytes.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { foldPath } from './names.js';

/**
 * Turns any caught `unknown` error value into a plain readable message string.
 *
 * @param err - Caught `Error` object or other thrown value.
 * @returns `err.message` when `err` is an `Error`, otherwise `String(err)`.
 */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Replaces Windows backslashes (`\`) with forward slashes (`/`) for consistent display or config paths.
 *
 * @example
 * toPosix('C:\\Users\\Alice\\.agents\\mcp.json'); // => 'C:/Users/Alice/.agents/mcp.json'
 *
 * @param p - Path string to convert.
 * @returns Path with all `\` replaced by `/`.
 */
export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

/**
 * Builds a compact local date-time stamp (`YYYYMMDD-HHMMSS`) suitable for backup folder names.
 *
 * @example
 * nowStamp(); // => '20261212-143005'
 *
 * @returns Local timestamp string with no characters forbidden in filenames.
 */
export function nowStamp(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/**
 * Checks whether two values have the same structure and contents (works on primitives,
 * `Date` objects, arrays, and plain objects).
 *
 * Uses `Object.is` for primitives (so `NaN` equals `NaN`, while `-0` does not equal `0`)
 * and `Object.hasOwn` so inherited properties on object prototypes are ignored.
 *
 * @example
 * deepEqual({ a: [1, 2], b: true }, { a: [1, 2], b: true }); // => true
 * deepEqual({ a: 1 }, { a: 1, b: undefined });               // => false
 *
 * @param a - First value.
 * @param b - Second value.
 * @returns `true` if `a` and `b` match deeply.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.toISOString() === b.toISOString();
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const ka = Object.keys(recA);
  if (ka.length !== Object.keys(recB).length) return false;
  return ka.every((k) => Object.hasOwn(recB, k) && deepEqual(recA[k], recB[k]));
}

/**
 * Converts Windows line endings (`\r\n`) to Unix line endings (`\n`).
 *
 * @param text - Text to normalize.
 * @returns Text with every `\r\n` turned into `\n`.
 */
export function normalizeEol(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/**
 * Computes a lowercase hex SHA-256 fingerprint of a string or byte buffer.
 *
 * @param content - UTF-8 text or raw bytes to hash.
 * @returns 64-character lowercase hex digest.
 */
export function sha256(content: string | Uint8Array): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

/**
 * Creates `dirPath` and any missing parent folders (like `mkdir -p`).
 *
 * @param dirPath - Folder path to create if it does not exist yet.
 */
export function ensureDir(dirPath: string): void {
  assertFolderPath(dirPath);
  fs.mkdirSync(dirPath, { recursive: true });
}

/**
 * Checks that `dirPath` is a folder or can be created as one, so a file in the way is reported by name
 * instead of as a bare `ENOTDIR` or `EEXIST`.
 *
 * @param dirPath - Folder that is about to be read or created.
 * @throws {Error} If `dirPath` or the nearest existing folder above it is a file.
 */
export function assertFolderPath(dirPath: string): void {
  let probe = path.resolve(dirPath);
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) return;
    probe = parent;
  }
  if (!isDirectory(probe)) {
    throw new Error(`${probe} is a file, but Onesetup needs a folder there. If it should be a link, restore it as one; otherwise move or delete it.`);
  }
}

/**
 * Checks that `filePath` is not a folder, because writing a file there would mean deleting the folder.
 *
 * @param filePath - File that is about to be read or written.
 * @throws {Error} If `filePath` is a folder or a link to one.
 */
export function assertFilePath(filePath: string): void {
  if (isDirectory(filePath)) throw new Error(`${filePath} is a folder, but Onesetup needs a file there. Move or delete it.`);
}

/**
 * Reads filesystem entry info (`lstatSync`) without following symlinks, returning `null`
 * instead of throwing if the path does not exist.
 *
 * @param p - Path to inspect.
 * @returns `fs.Stats` for the entry itself (including broken symlinks), or `null` if missing.
 */
export function lstatOrNull(p: string): fs.Stats | null {
  return missingAsNull(() => fs.lstatSync(p, { throwIfNoEntry: false }));
}

/**
 * Like {@link lstatOrNull}, but follows symlinks (`statSync`).
 *
 * @param p - Path to inspect.
 * @returns `fs.Stats` for the file or folder `p` leads to, or `null` if missing or a broken link.
 */
export function statOrNull(p: string): fs.Stats | null {
  return missingAsNull(() => fs.statSync(p, { throwIfNoEntry: false }));
}

/** `throwIfNoEntry` covers `ENOENT` only. On macOS and Linux a path below a file fails with `ENOTDIR` instead. */
function missingAsNull(read: () => fs.Stats | undefined): fs.Stats | null {
  try {
    return read() ?? null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOTDIR') return null;
    throw err;
  }
}

/**
 * Checks whether `p` is a folder, or a link to one.
 *
 * Use this instead of `fs.existsSync` before listing a folder from a repository: where symlinks are turned
 * off (common on Windows), Git checks out a linked folder as a text file holding the link's target.
 *
 * @param p - Path to check.
 * @returns `true` for a folder or a link to a folder; `false` for a file, a broken link, or a missing path.
 */
export function isDirectory(p: string): boolean {
  return statOrNull(p)?.isDirectory() ?? false;
}

/**
 * Reads a text file for display, treating a missing file or a folder in its place as no text.
 *
 * @param filePath - File to read.
 * @returns UTF-8 text, or `null` when there is no regular file at `filePath`.
 */
export function readTextIfFile(filePath: string): string | null {
  return statOrNull(filePath)?.isFile() ? fs.readFileSync(filePath, 'utf8') : null;
}

/**
 * Reads a text file that sync depends on. A folder in its place is an error: treating it as empty could
 * remove what was already shared from that file.
 *
 * @param filePath - File to read.
 * @returns UTF-8 text, or `null` when nothing is there.
 * @throws {Error} If `filePath` is a folder.
 */
export function readTextFile(filePath: string): string | null {
  assertFilePath(filePath);
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
}

/**
 * Returns `true` if `p` exists and is a symbolic link (or a Windows directory junction).
 *
 * @param p - Path to check.
 * @returns `true` if the entry is a symlink/junction; `false` if missing or a regular file/folder.
 */
export function isSymlinkEntry(p: string): boolean {
  return lstatOrNull(p)?.isSymbolicLink() ?? false;
}

/**
 * Resolves the true path on disk, following symlinks and expanding Windows 8.3 short
 * folder names (such as `RUNNER~1`) so the result matches what `git` and the OS report.
 *
 * Falls back to `fs.realpathSync` when `fs.realpathSync.native` is not supported on a drive.
 *
 * @param p - Existing path to resolve.
 * @returns Real canonical path on disk.
 * @throws {Error} If `p` does not exist or cannot be resolved.
 */
export function realLocation(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    // Some Windows virtual/network drives do not support the native realpath call.
    return fs.realpathSync(p);
  }
}

/**
 * Checks whether two paths exist and point to the exact same file or folder on disk.
 *
 * Resolves symlinks and Windows short names first, then compares with OS-appropriate
 * upper/lowercase rules via {@link foldPath}.
 *
 * @example
 * // If ~/.claude/skills is a symlink to ~/.agents/skills:
 * isSameLocation('/home/alice/.claude/skills', '/home/alice/.agents/skills'); // => true
 *
 * @param a - First path.
 * @param b - Second path.
 * @returns `true` if both exist and point to the same target; `false` if either is missing or different.
 */
export function isSameLocation(a: string, b: string): boolean {
  try {
    return foldPath(realLocation(a)) === foldPath(realLocation(b));
  } catch {
    return false;
  }
}

/**
 * Checks whether two folders contain the exact same tree of files and subfolders, byte for byte.
 *
 * Follows symlinks via `statSync` and compares sorted entry names, directory vs. file types,
 * byte sizes, and full file contents.
 *
 * @param a - First folder path.
 * @param b - Second folder path.
 * @returns `true` if both directory trees have identical structure and file bytes.
 */
export function dirsEqual(a: string, b: string): boolean {
  const ea = fs.readdirSync(a).sort();
  const eb = fs.readdirSync(b).sort();
  if (!deepEqual(ea, eb)) return false;
  return ea.every((name) => {
    const pa = path.join(a, name);
    const pb = path.join(b, name);
    const sa = statOrNull(pa);
    const sb = statOrNull(pb);
    if (!sa || !sb || sa.isDirectory() !== sb.isDirectory()) return false;
    if (sa.isDirectory()) return dirsEqual(pa, pb);
    return sa.size === sb.size && fs.readFileSync(pa).equals(fs.readFileSync(pb));
  });
}

/**
 * Pauses the current thread synchronously for `ms` milliseconds using `Atomics.wait`.
 * Used for short retry delays on Windows without spawning an extra sleep process.
 */
function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Safely writes or replaces a file by writing to a temporary file next to it and renaming
 * it into place, so other programs never read a half-written file.
 *
 * Preserves existing file permissions, and if `filePath` is a symlink, writes to the real
 * target file rather than deleting the symlink. On Windows, antivirus tools or editors often
 * lock files briefly, so transient `EPERM`, `EACCES`, and `EBUSY` rename errors are retried
 * up to 10 times (50 ms apart). Temporary files are always deleted in `finally`.
 *
 * @example
 * atomicWriteFile('/home/alice/.claude/settings.json', '{\n  "hooks": {}\n}\n');
 *
 * @param filePath - Target file path (may be an existing file, new file, or symlink).
 * @param content - UTF-8 text or raw bytes to write.
 * @param newFileMode - POSIX permission bits used when creating a brand-new file (default `0o644`).
 * @throws {Error} If creating folders, writing/flushing, or renaming fails permanently.
 */
export function atomicWriteFile(filePath: string, content: string | Uint8Array, newFileMode = 0o644): void {
  ensureDir(path.dirname(filePath));
  assertFilePath(filePath);
  // Follow symlinks first so renaming updates the target file instead of destroying the symlink.
  const real = fs.existsSync(filePath) ? fs.realpathSync(filePath) : filePath;
  const mode = statOrNull(real)?.mode ?? newFileMode;
  const tmp = `${real}.onesetup-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    // Open with `wx` (fail if exists) so two processes or a pre-planted symlink cannot collide on `tmp`.
    const fd = fs.openSync(tmp, 'wx', mode & 0o777);
    try {
      fs.writeFileSync(fd, content, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        fs.renameSync(tmp, real);
        return;
      } catch (err) {
        // Windows denies rename while another program (such as Defender or an IDE) briefly holds the file.
        const code = (err as NodeJS.ErrnoException).code ?? '';
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw err;
        sleep(50);
      }
    }
    // One last try after the 10 waits; if it still fails, let the error bubble up.
    fs.renameSync(tmp, real);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Picks an unused path inside `dir`, starting with `<base><ext>` and then trying
 * `<base>-2<ext>`, `<base>-3<ext>`, and so on until nothing exists at that path.
 *
 * Uses {@link lstatOrNull} so even broken symlinks count as already taken.
 *
 * @example
 * // If 'notes.md' and 'notes-2.md' already exist in /dir:
 * uniquePath('/dir', 'notes', '.md'); // => '/dir/notes-3.md'
 *
 * @param dir - Folder where the file or subfolder will live.
 * @param base - Base filename without extension.
 * @param ext - Optional extension (including the dot, e.g. `'.md'`).
 * @returns First free path in `dir`.
 */
export function uniquePath(dir: string, base: string, ext = ''): string {
  let i = 1;
  let candidate = path.join(dir, `${base}${ext}`);
  while (lstatOrNull(candidate)) {
    i += 1;
    candidate = path.join(dir, `${base}-${i}${ext}`);
  }
  return candidate;
}

/**
 * Follows a folder that Git checked out as a text file. Where symlinks are turned off
 * (`core.symlinks = false`), Git writes a linked folder as a one-line file holding the link's target.
 *
 * @param p - Path that should be a folder, such as `.agents/skills`.
 * @returns The folder the file points to (relative targets resolve from the file's own folder),
 *   or `p` unchanged when it is not such a file or the target is not a folder.
 */
export function followFolderPointer(p: string): string {
  const st = lstatOrNull(p);
  if (!st?.isFile() || st.size === 0 || st.size > 300) return p;
  const text = fs.readFileSync(p, 'utf8').trim();
  if (!text || /[\n\0]/.test(text)) return p;
  const target = path.resolve(path.dirname(p), text);
  return isDirectory(target) ? target : p;
}
