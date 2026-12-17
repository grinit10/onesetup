/**
 * `onesetup restore` — lists snapshots stored in `.agents/.backups/` and rolls back a previous
 * Onesetup run (or restores a single backed-up file).
 *
 * Before `init` or `sync` overwrites or deletes a path, `Plan` saves the prior state and records a
 * `manifest.json` describing what each path was before and after (`sha256After` / `linkTargetAfter`).
 * `runRestore` walks those entries in reverse order to put every path back to its previous state.
 *
 * Safety rules:
 * - Checks that nobody else edited a path after the backup was created (`isUntouched`), skipping
 *   modified paths as conflicts unless `--force` (`force: true`) is passed.
 * - Verifies that backup filenames cannot escape `.agents/.backups/` (`isSafeBackupName`,
 *   `assertResolvesInside`).
 * - Even a restore creates a fresh backup snapshot of the current files before overwriting them,
 *   unless `dryRun: true`.
 *
 * @example
 * ```ts
 * // Preview restoring the latest global backup without writing anything
 * const preview = runRestore({ scope: 'global', dryRun: true, diff: true });
 * ```
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDirectory, sha256 } from '../core/fs-utils.js';
import { isObject, readJsonFile, type JsonObject } from '../core/jsonc.js';
import { isInside, isSafeFileName } from '../core/names.js';
import { getClientPaths } from '../core/paths.js';
import { applyPlans, assertResolvesInside, directoryFingerprint, MANIFEST_NAME, nodeKind, type BackupManifest, type BackupManifestEntry, type Plan } from '../core/plan.js';
import type { ActiveScope, BackupSummary, PathResolveOptions, RestoreOptions, RestoreResult } from '../types.js';
import { createScopePlan } from './sync.js';

/** Return the canonical `.agents/` directory for `'global'` or `'workspace'`. */
function canonicalRootFor(scope: ActiveScope, options: PathResolveOptions): string {
  const { canonical } = getClientPaths(options);
  return scope === 'global' ? canonical.globalRoot : canonical.workspaceRoot;
}

/**
 * Read and validate `manifest.json` inside a single backup folder.
 * Filters out any entry with an unsafe backup filename (such as `../...`).
 *
 * @param backupDir - Path to a timestamped folder inside `.agents/.backups/`.
 * @returns Parsed `BackupManifest`, or `null` if missing or invalid.
 */
export function readBackupManifest(backupDir: string): BackupManifest | null {
  const raw = readJsonFile<JsonObject>(path.join(backupDir, MANIFEST_NAME), {});
  if (raw.version !== 1 || !Array.isArray(raw.entries)) return null;
  const entries = raw.entries.filter(
    (e): e is BackupManifestEntry & JsonObject =>
      isObject(e) && typeof e.path === 'string' && (e.backup === undefined || isSafeBackupName(e.backup))
  );
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  return { version: 1, createdAt: text(raw.createdAt), command: text(raw.command), entries };
}

/** Reject path separators, `.` / `..`, or unsafe names so a tampered manifest cannot escape the backup directory. */
function isSafeBackupName(name: unknown): name is string {
  return isSafeFileName(name);
}

/**
 * List backups that can be restored for a scope, sorted newest first.
 *
 * @param scope - `'global'` or `'workspace'`.
 * @param options - Optional path overrides.
 * @returns Array of backup summaries with ID, timestamp, triggering command, and affected paths.
 */
export function listBackupSummaries(scope: ActiveScope, options: PathResolveOptions = {}): BackupSummary[] {
  const dir = path.join(canonicalRootFor(scope, options), '.backups');
  if (!isDirectory(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .flatMap((e) => {
      const manifest = readBackupManifest(path.join(dir, e.name));
      if (!manifest) return [];
      return [{ id: e.name, createdAt: manifest.createdAt, command: manifest.command, paths: manifest.entries.map((x) => x.path) }];
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

/** True when the path still holds what Onesetup put there, so undoing it cannot discard later edits. */
function isUntouched(entry: BackupManifestEntry): boolean {
  const kind = nodeKind(entry.path);
  if (kind !== entry.after) return false;
  if (kind === 'file') return sha256(fs.readFileSync(entry.path)) === entry.sha256After;
  if (kind === 'dir') return typeof entry.sha256After === 'string' && directoryFingerprint(entry.path) === entry.sha256After;
  if (kind === 'link') return fs.readlinkSync(entry.path) === entry.linkTargetAfter;
  return kind === 'none';
}

/** Queue restoring a single backed-up file after confirming the backup path stays inside `.agents/.backups/`. */
function planFileRestore(plan: Plan, backup: string, target: string, backupsDir: string): void {
  if (!isInside(backup, backupsDir)) throw new Error('Access denied: backup file must reside inside .agents/.backups.');
  assertResolvesInside(backup, backupsDir);
  plan.replace(target, { kind: 'file', bytes: fs.readFileSync(backup) }, `RESTORE ${target}`);
}

/**
 * Restore a single file selected from a backup, saving whatever is currently at `targetPath` in a new snapshot.
 *
 * @param args - Scope, path to the file inside `.agents/.backups/`, destination path, and path overrides.
 * @returns Resolved path where the file was restored.
 * @throws When `targetPath` is blank, is now a directory/symlink, or `backupFilePath` escapes `.agents/.backups/`.
 */
export function restoreBackupFile({
  scope, backupFilePath, targetPath, workspace = process.cwd(), platform = process.platform, ...options
}: PathResolveOptions & { scope: ActiveScope; backupFilePath: string; targetPath: string }): { restoredTo: string } {
  if (!targetPath.trim()) throw new Error('Target restore path is required.');
  const root = canonicalRootFor(scope, { ...options, workspace, platform });
  const target = path.resolve(targetPath);
  const kind = nodeKind(target);
  if (kind !== 'file' && kind !== 'none') throw new Error(`${target} is no longer a file`);
  const plan = createScopePlan({ scope, command: 'restore backup file', canonicalRoot: root, workspace, platform });
  planFileRestore(plan, path.resolve(backupFilePath), target, path.join(root, '.backups'));
  applyPlans([plan]);
  return { restoredTo: target };
}

/**
 * Undo one Onesetup run by putting every path it changed back to its previous state.
 *
 * @param options - Scope, optional backup `id` (defaults to the newest backup), `dryRun`, `diff`, `force`, and path overrides.
 * @returns Restored backup ID, planned/applied change messages, skipped conflicts, optional diff, new backup paths, and exit code (`1` if any conflict was skipped).
 * @throws When no backups exist for `scope`, `id` is invalid, or the backup manifest cannot be found.
 *
 * @example
 * ```ts
 * // Undo the most recent workspace sync
 * const res = runRestore({ scope: 'workspace' });
 * ```
 */
export function runRestore({
  scope,
  id,
  dryRun = false,
  diff = false,
  force = false,
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
  quiet = false,
}: RestoreOptions): RestoreResult {
  const options = { home, platform, env, workspace };
  const root = canonicalRootFor(scope, options);
  const backupId = id ?? listBackupSummaries(scope, options)[0]?.id;
  if (!backupId) throw new Error(`No ${scope} backups found in ${path.join(root, '.backups')}.`);
  if (!isSafeFileName(backupId)) throw new Error(`Invalid backup id ${JSON.stringify(backupId)}.`);
  const backupDir = path.join(root, '.backups', backupId);
  const manifest = fs.existsSync(backupDir) ? readBackupManifest(backupDir) : null;
  if (!manifest) throw new Error(`Backup "${backupId}" was not found or has no ${MANIFEST_NAME}. Run "onesetup restore --list".`);

  const plan = createScopePlan({ scope, command: `restore ${backupId}`, canonicalRoot: root, workspace, platform });
  const conflicts: string[] = [];
  // Walk entries in reverse order so newly created parent/child operations unwind cleanly.
  for (const entry of [...manifest.entries].reverse()) {
    if (!force && !isUntouched(entry)) {
      conflicts.push(`${entry.path} was changed after this backup was made`);
      continue;
    }
    const saved = entry.backup === undefined ? null : path.join(backupDir, entry.backup);
    if (entry.before === 'file' && saved) {
      const current = nodeKind(entry.path);
      if (current === 'file' || current === 'none' || (current === 'link' && entry.after === 'link')) {
        planFileRestore(plan, saved, entry.path, path.join(root, '.backups'));
      } else {
        conflicts.push(`${entry.path} is no longer a file`);
      }
    } else if (entry.before === 'dir' && saved) {
      const backupsDir = path.join(root, '.backups');
      assertResolvesInside(saved, backupsDir);
      if (fs.lstatSync(saved).isSymbolicLink()) {
        throw new Error(`Refusing to restore ${saved}: backup directory cannot be a symbolic link.`);
      }
      plan.replace(entry.path, { kind: 'dir', from: saved, preserveLinks: true }, `RESTORE ${entry.path}`);
    } else if (entry.before === 'link' && typeof entry.linkTarget === 'string') {
      if (scope === 'workspace') {
        const linkDest = path.resolve(path.dirname(entry.path), entry.linkTarget);
        assertResolvesInside(linkDest, workspace);
      }
      plan.replace(entry.path, { kind: 'link', target: entry.linkTarget }, `RESTORE ${entry.path}`);
    } else if (entry.before === 'none' && nodeKind(entry.path) !== 'none') {
      plan.replace(entry.path, { kind: 'none' }, `REMOVE ${entry.path}`);
    }
  }

  const changes = plan.messages;
  const diffText = diff ? plan.diff() : undefined;
  const backups = dryRun ? [] : applyPlans([plan]);

  if (!quiet) {
    if (diffText) console.log(diffText);
    console.log(`${dryRun ? 'DRY RUN' : 'RESTORED'} ${backupId} (${changes.length} changes):`);
    for (const c of changes) console.log(`  - ${c}`);
    for (const c of conflicts) console.error(`SKIPPED: ${c}. Use --force to overwrite it.`);
    if (backups.length > 0) console.log(`The state before this restore was saved to ${backups.join(', ')}`);
  }
  return {
    id: backupId,
    changes,
    conflicts,
    ...(diffText === undefined ? {} : { diff: diffText }),
    backups,
    exitCode: conflicts.length > 0 ? 1 : 0,
  };
}
