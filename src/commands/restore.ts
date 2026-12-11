import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256 } from '../core/fs-utils.js';
import { isObject, readJsonFile, type JsonObject } from '../core/jsonc.js';
import { isSafeFileName } from '../core/names.js';
import { getClientPaths } from '../core/paths.js';
import { applyPlans, directoryFingerprint, MANIFEST_NAME, nodeKind, type BackupManifest, type BackupManifestEntry } from '../core/plan.js';
import type { ActiveScope, BackupSummary, PathResolveOptions, RestoreOptions, RestoreResult } from '../types.js';
import { createScopePlan } from './sync.js';

function canonicalRootFor(scope: ActiveScope, options: PathResolveOptions): string {
  const { canonical } = getClientPaths(options);
  return scope === 'global' ? canonical.globalRoot : canonical.workspaceRoot;
}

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

function isSafeBackupName(name: unknown): name is string {
  return typeof name === 'string' && path.basename(name) === name && name !== '..';
}

/** Backups that can be restored, newest first. */
export function listBackupSummaries(scope: ActiveScope, options: PathResolveOptions = {}): BackupSummary[] {
  const dir = path.join(canonicalRootFor(scope, options), '.backups');
  if (!fs.existsSync(dir)) return [];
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
  if (kind === 'file') return sha256(fs.readFileSync(entry.path, 'utf8')) === entry.sha256After;
  if (kind === 'dir') return typeof entry.sha256After === 'string' && directoryFingerprint(entry.path) === entry.sha256After;
  if (kind === 'link') return fs.readlinkSync(entry.path) === entry.linkTargetAfter;
  return kind === 'none';
}

/** Undo one Onesetup run by putting every path it changed back to its previous state. */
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
  for (const entry of [...manifest.entries].reverse()) {
    if (!force && !isUntouched(entry)) {
      conflicts.push(`${entry.path} was changed after this backup was made`);
      continue;
    }
    const saved = entry.backup === undefined ? null : path.join(backupDir, entry.backup);
    if (entry.before === 'file' && saved) {
      if (nodeKind(entry.path) === 'file' || nodeKind(entry.path) === 'none') {
        // Restore the exact bytes, including line endings that a normal sync would keep as they are now.
        plan.replace(entry.path, { kind: 'file', text: fs.readFileSync(saved, 'utf8') }, `RESTORE ${entry.path}`);
      } else {
        conflicts.push(`${entry.path} is no longer a file`);
      }
    } else if (entry.before === 'dir' && saved) {
      plan.replace(entry.path, { kind: 'dir', from: saved, preserveLinks: true }, `RESTORE ${entry.path}`);
    } else if (entry.before === 'link' && typeof entry.linkTarget === 'string') {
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
