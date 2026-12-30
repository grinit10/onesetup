/**
 * @module core/version
 *
 * Package version lookup and simple semver comparison helpers shared by the CLI,
 * background watcher, and upgrade/downgrade protection.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Walks up at most 6 parent folders from `startDir` to find Onesetup's `package.json`.
 *
 * Works whether Onesetup is running from `src/`, compiled `dist/`, or `.test-build/`.
 *
 * @param startDir - Folder to start searching from. Defaults to this file's directory.
 * @returns Full path to `package.json`, or `''` if none is found within 6 parent folders.
 */
export function findPackageJson(startDir = path.dirname(fileURLToPath(import.meta.url))): string {
  let cur = startDir;
  // Stop after 6 levels so we don't wander into unrelated parent folders outside the package.
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(cur, 'package.json');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return '';
}

/**
 * Reads the package version string from Onesetup's `package.json`.
 *
 * @param startDir - Optional starting folder passed through to {@link findPackageJson} (mostly for tests).
 * @returns Version string such as `'0.3.3'`, or `'unknown'` if `package.json` is missing or unreadable.
 */
export function getVersion(startDir?: string): string {
  try {
    const parsed = JSON.parse(fs.readFileSync(findPackageJson(startDir), 'utf8')) as { version?: string };
    return parsed.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Parses a semver `major.minor.patch` tuple (ignoring an optional leading `v` or prerelease suffix).
 *
 * @param version - Raw version string.
 * @returns `[major, minor, patch]`, or `null` when `version` does not start with three numbers.
 */
export function parseSemver(version: string): [number, number, number] | null {
  const match = /^\s*v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Compares two semver strings, returning `-1` if `a < b`, `1` if `a > b`, or `0` if equal
 * or if either string cannot be parsed as semver.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i]! < pb[i]!) return -1;
    if (pa[i]! > pb[i]!) return 1;
  }
  return 0;
}

/**
 * Returns `true` when `candidate` is strictly older than `reference`.
 *
 * Missing or unparseable `candidate` values (such as a legacy `watch.lock` created before
 * Onesetup recorded watcher versions) count as older than any valid semver `reference`.
 */
export function isOlderVersion(candidate: string | undefined | null, reference: string): boolean {
  if (!parseSemver(reference)) return false;
  if (!candidate || !parseSemver(candidate)) return true;
  return compareSemver(candidate, reference) < 0;
}
