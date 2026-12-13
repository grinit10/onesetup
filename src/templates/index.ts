/**
 * @module templates
 *
 * Finds and reads the starter files shipped inside Onesetup's `templates/` folder.
 *
 * What this file does:
 * - Locates the package's `templates/` directory reliably whether Onesetup is running straight
 *   from TypeScript (`src/templates/`), compiled JavaScript (`dist/templates/`), or a temporary
 *   test build folder (`.test-build/...`).
 * - Reads UTF-8 template files and converts Windows `\r\n` line endings to `\n`, so generated
 *   files and sync comparisons behave the same way on Windows, macOS, and Linux.
 * - Keeps {@link SHIPPED_SESSION_SCRIPTS}, a set of SHA-256 hashes for unmodified session hook
 *   scripts shipped in Onesetup releases. If a user's installed script still matches one of
 *   these hashes, Onesetup knows the user didn't edit it and can safely update it later.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Finds the `templates/` directory shipped with the Onesetup package.
 *
 * Walks up at most 6 parent directories from `startDir` and picks the first folder that contains
 * BOTH `templates/` and `package.json`. Checking for `package.json` prevents accidentally picking
 * up a user's own `templates/` folder inside some unrelated project.
 *
 * @param startDir - Folder to start searching upward from. Defaults to this file's directory.
 * @returns Full path to Onesetup's `templates/` folder.
 * @throws {Error} If no folder with both `templates/` and `package.json` is found within 6 levels
 *   or before hitting the root of the drive.
 *
 * @example
 * ```ts
 * const templatesDir = findTemplatesDir();
 * // e.g. "C:\\Projects\\braid\\templates" or "/usr/lib/node_modules/onesetup/templates"
 * ```
 */
export function findTemplatesDir(startDir = path.dirname(fileURLToPath(import.meta.url))): string {
  let cur = startDir;
  // 6 levels covers src/templates, dist/templates, and deeper .test-build folders without scanning the whole disk.
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(cur, 'templates');
    if (fs.existsSync(candidate) && fs.existsSync(path.join(cur, 'package.json'))) {
      return candidate;
    }
    const parent = path.dirname(cur);
    // Stop at the drive/filesystem root (on POSIX `dirname('/') === '/'`; on Windows `dirname('C:\\') === 'C:\\'`).
    if (parent === cur) break;
    cur = parent;
  }
  throw new Error('Could not locate Onesetup templates/ directory.');
}

/** Resolved full path to Onesetup's `templates/` folder, computed once when this file loads. */
const TEMPLATES_DIR = findTemplatesDir();

/**
 * Reads a template file from `templates/` as UTF-8 text with `\n` line endings.
 *
 * Replaces any Windows `\r\n` line endings with `\n` so that comparing files across Windows and
 * macOS/Linux never reports false "out of sync" differences just from line endings.
 *
 * @param filename - File name or relative subpath inside `templates/` (for example `'AGENTS.md'`
 *   or `'hooks/capture-handoff.mjs'`).
 * @returns File contents with `\n` line endings.
 * @throws {Error} If the template file does not exist or cannot be read.
 *
 * @example
 * ```ts
 * const starterRules = readTemplate('AGENTS.md');
 * ```
 */
export function readTemplate(filename: string): string {
  return fs.readFileSync(path.join(TEMPLATES_DIR, filename), 'utf8').replace(/\r\n/g, '\n');
}

/**
 * Returns the full path to a file inside Onesetup's `templates/` folder without reading it.
 *
 * Useful when another helper needs to copy a template file or check its metadata directly.
 *
 * @param filename - File name or relative subpath inside `templates/`.
 * @returns Full filesystem path to that template file.
 *
 * @example
 * ```ts
 * const hookSource = getTemplatePath('hooks/session-handoff.mjs');
 * ```
 */
export function getTemplatePath(filename: string): string {
  return path.join(TEMPLATES_DIR, filename);
}

/**
 * Lowercase SHA-256 hashes of unmodified session hook scripts shipped by Onesetup releases.
 *
 * Before overwriting an existing session hook script during `onesetup handoff auto on` or a
 * sync upgrade, Onesetup hashes the file on disk and checks this set. If the hash is here, the
 * user never modified the script, so Onesetup can replace it safely without losing custom code.
 */
export const SHIPPED_SESSION_SCRIPTS: ReadonlySet<string> = new Set([
  'e1be0d852c62646d4fba8c70637a10fcd31f1261eb0bec18d1cd65b007d7f4ec',
  '5215903214f7a708fadb79a3b6812176a68f86786f1558fbe5ecfe5068311e58',
  '5eb9fe95d6b22678689d31a3486da5e64dd7abc1a50c96671b31403b77ae2825',
  // Released before the process.exit() fix.
  '957df606fa9616b9d9e6b78cfaf47d7ec5874bbd16083eb769796a9e942a8859',
  // Current version.
  'f1d58b3dfed17f173e78f5fede25426879671ad0dce3f104eecc984b952ec4e6',
]);
