/**
 * @module core/plan
 *
 * Stages filesystem changes in memory first, checks that every target is safe, shows diffs, saves
 * backups, and rolls everything back if anything goes wrong mid-run.
 *
 * How it fits into Onesetup:
 * - Adapters never write straight to disk while planning. Instead, every read (`read`) and planned change
 *   (`writeText`, `deleteFile`, `replace`) goes through {@link Plan}. Reading a path you just planned to
 *   edit returns the new planned text—even through a symlink—so multiple adapters sharing one file see each
 *   other's updates.
 * - During {@link Plan.apply}, Onesetup double-checks that every path stays inside `options.boundary`,
 *   checks that nobody else edited the file while Onesetup was preparing the plan (`op.seen`), saves a
 *   copy of the previous file/folder/link inside a timestamped backup folder (`manifest.json`), and writes
 *   the new content.
 * - If any step fails—or if a later plan fails in {@link applyPlans}—everything already applied is undone
 *   in reverse order.
 *
 * Safety rules:
 * - {@link assertResolvesInside} blocks writes through symlinks (or broken links) that point outside `boundary`.
 * - Backup folders are created with private permissions (`0o700` dirs, `0o600` files) and a `*\n` `.gitignore`
 *   so backed-up secrets cannot be committed to git by mistake.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { unifiedDiff } from './diff.js';
import { assertFilePath, assertFolderPath, atomicWriteFile, ensureDir, errorMessage, lstatOrNull, normalizeEol, nowStamp, sha256, uniquePath } from './fs-utils.js';
import { foldPath, isInside } from './names.js';

/** Contents of a regular file to write: either UTF-8 text or raw bytes. */
type PlannedFile = { kind: 'file'; text: string } | { kind: 'file'; bytes: Buffer };

/** Describes what a path should become after the plan runs: a file, a symlink, a copied folder, or deleted. */
export type PlannedNode =
  | PlannedFile
  | { kind: 'link'; target: string }
  | { kind: 'dir'; from: string; preserveLinks?: boolean }
  | { kind: 'none' };

/** One queued change stored inside {@link Plan}, keyed by normalized path so multiple edits merge cleanly. */
interface PlannedOp {
  /** Target filesystem path as first planned. */
  path: string;
  /** What this path should become when applied. */
  next: PlannedNode;
  /** Original file bytes seen when first queued; if the file changes on disk before `apply()`, Onesetup aborts. */
  seen: Buffer | null;
  /** Summary line for `--check`/CLI output, or `null` for quiet internal files like `.state/*.json`. */
  message: string | null;
}

/** One entry in a backup folder's `manifest.json`, recording what a path was before and after the change. */
export interface BackupManifestEntry {
  /** Path that was created, updated, or deleted. */
  path: string;
  /** What existed at `path` before this change ran. */
  before: 'file' | 'link' | 'dir' | 'none';
  /** What Onesetup replaced it with. */
  after: PlannedNode['kind'];
  /** Filename of the saved snapshot inside the backup folder (when `before` was `'file'` or `'dir'`). */
  backup?: string;
  /** Original symlink destination when `before` was `'link'`. */
  linkTarget?: string;
  /** SHA-256 hash of the written file or directory contents after applying. */
  sha256After?: string;
  /** Destination of the new symlink when `after` is `'link'`. */
  linkTargetAfter?: string;
}

/** Version-1 `manifest.json` saved inside each backup snapshot folder so `restore` can verify and undo changes. */
export interface BackupManifest {
  /** Manifest format version (`1`). */
  version: 1;
  /** ISO timestamp when the backup was created. */
  createdAt: string;
  /** Command that triggered the write (for example, `'sync'`, `'init'`, or `'restore'`). */
  command: string;
  /** List of every path touched in execution order. */
  entries: BackupManifestEntry[];
}

/** Filename of the JSON manifest placed inside every backup snapshot folder. */
export const MANIFEST_NAME = 'manifest.json';

/** Settings that control backups, safety boundaries, file permissions, and symlink style for a {@link Plan}. */
export interface PlanOptions {
  /** Command name saved in the backup manifest. */
  command: string;
  /** Folder where timestamped backup snapshots are saved when changes are applied. */
  backupsDir: string;
  /** Optional safety root: if set, every write must stay inside this folder even after following symlinks. */
  boundary?: string | null;
  /** File permissions for newly written or restored files (defaults to `0o644`). */
  newFileMode?: number;
  /** Symlink type on Windows/Node for folder links (`'dir'` or `'junction'`, defaults to `'dir'`). */
  linkType?: 'junction' | 'dir';
}

/** Returned by {@link Plan.apply} so {@link applyPlans} can undo an earlier plan if a later plan fails. */
export interface AppliedPlan {
  /** Backup folder created for this run, or `null` if the plan had nothing to change. */
  backupDir: string | null;
  /** Undoes every change made by this plan in reverse order. */
  undo(): void;
}

/**
 * Checks what currently exists at `p`: `'file'`, `'dir'`, `'link'`, or `'none'`.
 * A symlink pointing to an existing regular file counts as `'file'` because text writes follow links to update
 * the target file; broken links and directory symlinks are reported as `'link'`.
 *
 * @param p - Filesystem path to check.
 * @returns `'file'`, `'dir'`, `'link'`, or `'none'`.
 */
export function nodeKind(p: string): BackupManifestEntry['before'] {
  const st = lstatOrNull(p);
  if (!st) return 'none';
  if (st.isSymbolicLink()) return fs.statSync(p, { throwIfNoEntry: false })?.isFile() ? 'file' : 'link';
  return st.isDirectory() ? 'dir' : 'file';
}

/**
 * Computes a single SHA-256 hash covering every file, folder, and symlink target inside `root`
 * (without following symlinks). Used to verify copied directories after writing.
 *
 * @param root - Directory tree to hash.
 * @returns Hex SHA-256 fingerprint string.
 * @throws {Error} If the folder contains an unsupported entry such as a FIFO or socket.
 */
export function directoryFingerprint(root: string): string {
  const hash = createHash('sha256');
  const visit = (directory: string): void => {
    for (const name of fs.readdirSync(directory).sort()) {
      const entry = path.join(directory, name);
      const stat = fs.lstatSync(entry);
      const kind = stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'dir' : 'file';
      hash.update(JSON.stringify([path.relative(root, entry), kind, stat.mode]));
      if (kind === 'dir') visit(entry);
      else if (kind === 'link') hash.update(JSON.stringify(fs.readlinkSync(entry)));
      else if (stat.isFile()) hash.update(createHash('sha256').update(fs.readFileSync(entry)).digest());
      else throw new Error(`Cannot fingerprint unsupported filesystem entry ${entry}.`);
    }
  };
  visit(root);
  return hash.digest('hex');
}

/**
 * Runs every undo function on `steps` from newest to oldest, keeping going even if one fails
 * so as much prior state as possible is restored.
 *
 * @param steps - Stack of undo functions added as changes were applied.
 * @returns Any errors thrown while undoing.
 */
function attemptRollback(steps: Array<() => void>): unknown[] {
  const failures: unknown[] = [];
  while (steps.length > 0) {
    try {
      steps.pop()?.();
    } catch (error) {
      failures.push(error);
    }
  }
  return failures;
}

/**
 * Bundles rollback errors (plus the original error, if any) into an {@link AggregateError}
 * that also tells the user where the backup folder is saved.
 *
 * @param errors - Errors collected during failure and rollback.
 * @param backupDir - Backup folder path where original files are still safely stored.
 * @returns Combined `AggregateError` to throw.
 */
function rollbackError(errors: unknown[], backupDir?: string): AggregateError {
  const details = errors.map(errorMessage).join('\n');
  return new AggregateError(errors, `Rollback was incomplete.${backupDir ? ` Backup: ${backupDir}.` : ''}\n${details}`);
}

/**
 * Deletes whatever is at `p` (a symlink itself, a regular file, or a folder tree) without following symlinks.
 *
 * @param p - Path to remove if it exists.
 */
function removeNode(p: string): void {
  const st = lstatOrNull(p);
  if (!st) return;
  if (st.isSymbolicLink()) fs.unlinkSync(p);
  else fs.rmSync(p, { recursive: true, force: true });
}

/** Converts a {@link PlannedFile} payload into a raw `Buffer`. */
function fileBytes(file: PlannedFile): Buffer {
  return 'bytes' in file ? file.bytes : Buffer.from(file.text);
}

/** Reads an existing regular file (following a file symlink) as bytes, or returns `null` if absent or not a file. */
function readFileBytes(file: string): Buffer | null {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(file) : null;
}

/**
 * Decodes `bytes` as UTF-8 text only when it is valid text without NUL bytes,
 * returning `null` for binary files so Onesetup does not print unreadable binary diffs.
 *
 * @param bytes - File bytes to check, or `null`.
 * @returns UTF-8 string, or `null` if `bytes` is `null` or binary.
 */
function diffText(bytes: Buffer | null): string | null {
  if (bytes === null) return null;
  const text = bytes.toString('utf8');
  return !text.includes('\0') && Buffer.from(text).equals(bytes) ? text : null;
}

/**
 * Writes one planned change to disk after its backup entry has been saved.
 * Folder copies stage into a temporary sibling folder first so copying from a source reachable through
 * an existing symlink cannot delete the source before the copy finishes.
 *
 * @param op - Planned change to apply.
 * @param before - Kind of entry that existed before (`nodeKind(op.path)`).
 * @param mode - POSIX file permissions for regular files.
 * @param linkType - Symlink type (`'junction'` or `'dir'`) for link entries.
 */
function installNode(op: PlannedOp, before: BackupManifestEntry['before'], mode: number, linkType: 'junction' | 'dir'): void {
  const { path: target, next } = op;
  switch (next.kind) {
    case 'file':
      if (before !== 'file') removeNode(target);
      atomicWriteFile(target, fileBytes(next), mode);
      break;
    case 'dir': {
      // Stage the copy before removing the target, which may lead back to the source.
      const staged = uniquePath(path.dirname(target), `${path.basename(target)}.onesetup-${process.pid}.tmp`);
      try {
        ensureDir(path.dirname(target));
        fs.cpSync(next.from, staged, { recursive: true, dereference: !next.preserveLinks, verbatimSymlinks: next.preserveLinks ?? false });
        removeNode(target);
        fs.renameSync(staged, target);
      } finally {
        fs.rmSync(staged, { recursive: true, force: true });
      }
      break;
    }
    case 'link':
      removeNode(target);
      ensureDir(path.dirname(target));
      fs.symlinkSync(next.target, target, linkType);
      break;
    case 'none':
      removeNode(target);
      break;
  }
}

/**
 * Makes sure writing to `p` cannot escape `boundary`, even through symlinks or non-existent parent folders.
 * Walks up until it finds an existing ancestor folder, rejects any broken symlinks along the way,
 * resolves symlinks with `realpathSync`, and checks that the final path stays inside `boundary`.
 *
 * @param p - Path about to be created, modified, or deleted.
 * @param boundary - Allowed root directory (such as a workspace root or test home).
 * @throws {Error} If a broken symlink is encountered or the resolved path lies outside `boundary`.
 */
export function assertResolvesInside(p: string, boundary: string): void {
  const root = fs.existsSync(boundary) ? fs.realpathSync(boundary) : path.resolve(boundary);
  // Only a link that resolves to a file is written through; any other link at `p` is itself replaced.
  let probe = nodeKind(p) === 'file' ? path.resolve(p) : path.dirname(path.resolve(p));
  const missing: string[] = [];
  while (!fs.existsSync(probe)) {
    if (lstatOrNull(probe)) throw new Error(`Refusing to write ${p}: ${probe} is a broken link.`);
    const parent = path.dirname(probe);
    if (parent === probe) break;
    missing.unshift(path.basename(probe));
    probe = parent;
  }
  const resolved = path.join(fs.existsSync(probe) ? fs.realpathSync(probe) : probe, ...missing);
  if (!isInside(resolved, root)) {
    throw new Error(`Refusing to write ${p}: it resolves outside ${boundary}.`);
  }
}

/**
 * Finds the true deduplication key for a path so two clients sharing the same file through a symlink
 * share one pending operation in {@link Plan}. Also lowercases paths on case-insensitive OSes.
 *
 * @param p - Path to resolve and normalize.
 * @returns Case-folded real path key.
 */
function realKey(p: string): string {
  try {
    return foldPath(nodeKind(p) === 'file' ? fs.realpathSync(p) : path.join(fs.realpathSync(path.dirname(p)), path.basename(p)));
  } catch {
    return foldPath(p);
  }
}

/**
 * Buffers every filesystem change in memory before touching disk.
 * Because nothing runs until {@link Plan.apply}, bad JSON or unsafe paths fail cleanly with zero disk
 * changes, `--check` can inspect diffs safely, and any error during `apply()` rolls back earlier steps.
 *
 * @example
 * const plan = new Plan({ command: 'sync', backupsDir: '/home/alice/.agents/.backups' });
 * plan.writeText('/home/alice/.claude/CLAUDE.md', '# Rules\n', 'Claude Code rules');
 * console.log(plan.diff()); // Shows unified diff without touching disk
 * plan.apply();             // Backs up old file and writes the new one
 */
export class Plan {
  /** Queued operations keyed by normalized path so later edits update the same entry cleanly. */
  private readonly ops = new Map<string, PlannedOp>();

  /**
   * Creates a new empty {@link Plan}.
   *
   * @param options - Backup folder, command name, optional safety boundary, file mode, and symlink type.
   */
  constructor(private readonly options: PlanOptions) {}

  /**
   * Reads a file's current text, returning the pending planned content if this plan already queued a change
   * for it, or reading from disk otherwise.
   *
   * @param filePath - File path to read.
   * @returns File text (pending or on-disk), or `null` if the file does not exist or is scheduled for deletion.
   */
  read(filePath: string): string | null {
    const pending = this.ops.get(foldPath(filePath)) ?? this.ops.get(realKey(filePath));
    if (pending) return pending.next.kind === 'file' ? fileBytes(pending.next).toString('utf8') : null;
    return readFileBytes(filePath)?.toString('utf8') ?? null;
  }

  /**
   * Queues writing `content` to `filePath` if it actually differs from what is currently there (ignoring
   * CRLF vs. LF line-ending differences and preserving the file's existing line-ending style).
   *
   * @param filePath - Destination file path.
   * @param content - Desired UTF-8 text.
   * @param label - Friendly label shown in `CREATE` / `UPDATE` messages.
   * @param opts - Pass `{ silent: true }` for internal bookkeeping files that should not clutter user diffs.
   * @returns `true` if a write was queued, or `false` if the file already has the same content.
   */
  writeText(filePath: string, content: string, label: string, { silent = false } = {}): boolean {
    const prev = this.read(filePath);
    const normalized = normalizeEol(content);
    if (prev !== null && normalizeEol(prev) === normalized) return false;
    // A folder here reads as null too. Replacing it would delete whatever the user keeps in it.
    if (prev === null && !this.ops.has(foldPath(filePath))) assertFilePath(filePath);
    const text = prev?.includes('\r\n') ? normalized.replace(/\n/g, '\r\n') : normalized;
    const message = silent ? null : `${prev === null ? 'CREATE' : 'UPDATE'} ${label} (${filePath})`;
    this.replace(filePath, { kind: 'file', text }, message);
    return true;
  }

  /**
   * Queues deleting a regular file if it currently exists (or has a pending write in this plan).
   *
   * @param filePath - File to delete.
   * @param label - Friendly label shown in the `DELETE` message.
   * @returns `true` if a deletion was queued, or `false` if the file is already absent.
   */
  deleteFile(filePath: string, label: string): boolean {
    if (this.read(filePath) === null) return false;
    this.replace(filePath, { kind: 'none' }, `DELETE ${label} (${filePath})`);
    return true;
  }

  /**
   * Queues replacing whatever is at `p` with `next` (a file, symlink, copied folder, or `'none'` to delete).
   * Checks `options.boundary` right away so unsafe paths fail during planning before anything is written.
   *
   * @param p - Target path.
   * @param next - Target filesystem state ({@link PlannedNode}).
   * @param message - Summary line for user output, or `null` to keep the change silent.
   * @throws {Error} If `p` resolves outside `options.boundary`.
   */
  replace(p: string, next: PlannedNode, message: string | null): void {
    this.assertInBoundary(p);
    if (next.kind !== 'none') this.assertParentIsFolder(p);
    // Text is written through a link. Anything else replaces the link itself.
    const key = next.kind === 'file' ? realKey(p) : foldPath(p);
    const existing = this.ops.get(key);
    const seen = existing ? existing.seen : readFileBytes(p);
    this.ops.set(key, { path: existing?.path ?? p, next, seen, message: message ?? existing?.message ?? null });
  }

  /**
   * Non-silent summary lines (e.g., `UPDATE ...`, `LINK_SKILL ...`) queued in this plan.
   */
  get messages(): string[] {
    return [...this.ops.values()].flatMap((op) => (op.message ? [op.message] : []));
  }

  /**
   * Builds a readable unified diff for every non-silent text change or deletion in this plan
   * (falling back to the short `op.message` line for binary files, folders, and symlinks).
   *
   * @returns Joined diff text across all visible planned changes.
   */
  diff(): string {
    return [...this.ops.values()]
      .filter((op): op is PlannedOp & { message: string } => op.message !== null)
      .map((op) => {
        const before = diffText(op.seen);
        if (op.seen !== null && before === null) return op.message;
        if (op.next.kind === 'file') {
          const after = diffText(fileBytes(op.next));
          return after === null ? op.message : unifiedDiff(op.path, before, after);
        }
        if (op.next.kind === 'none' && before !== null) return unifiedDiff(op.path, before, null);
        return op.message;
      })
      .join('\n');
  }

  /** Fails during planning if a file sits where a folder above `p` has to be, unless this plan already replaces it. */
  private assertParentIsFolder(p: string): void {
    for (let dir = path.dirname(path.resolve(p)); dir !== path.dirname(dir); dir = path.dirname(dir)) {
      if (this.ops.has(foldPath(dir))) return;
      if (fs.existsSync(dir)) break;
    }
    assertFolderPath(path.dirname(p));
  }

  /** Enforces `options.boundary` on `p` if a boundary was configured. */
  private assertInBoundary(p: string): void {
    if (this.options.boundary) assertResolvesInside(p, this.options.boundary);
  }

  /**
   * Backs up every affected path and applies all queued changes to disk.
   * Before modifying each file, checks that nobody else edited it while Onesetup was preparing the plan.
   * If anything fails mid-way, every completed step is undone in reverse order.
   *
   * @returns {@link AppliedPlan} with the created `backupDir` (or `null` if nothing was queued) and an `undo` function.
   * @throws {Error | AggregateError} If a file changed externally since planning, a write fails, or rollback fails.
   */
  apply(): AppliedPlan {
    const ops = [...this.ops.values()];
    if (ops.length === 0) return { backupDir: null, undo: () => undefined };

    const { backupsDir, command, newFileMode = 0o644, linkType = 'dir' } = this.options;
    this.assertInBoundary(path.join(backupsDir, 'x'));
    assertFolderPath(backupsDir);
    fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
    // Backups can hold tokens, so keep them out of git even if the repo's .gitignore does not.
    const selfIgnore = path.join(backupsDir, '.gitignore');
    if (!fs.existsSync(selfIgnore)) fs.writeFileSync(selfIgnore, '*\n');
    const backupDir = uniquePath(backupsDir, nowStamp());
    fs.mkdirSync(backupDir, { mode: 0o700 });

    const manifest: BackupManifest = { version: 1, createdAt: new Date().toISOString(), command, entries: [] };
    const undoStack: Array<() => void> = [];
    const undo = (): void => {
      const failures = attemptRollback(undoStack);
      if (failures.length > 0) throw rollbackError(failures, backupDir);
    };
    const saveManifest = (): void => {
      atomicWriteFile(path.join(backupDir, MANIFEST_NAME), JSON.stringify(manifest, null, 2) + '\n', 0o600);
    };

    try {
      for (const op of ops) {
        this.assertInBoundary(op.path);
        const before = nodeKind(op.path);
        const currentBytes = before === 'file' ? fs.readFileSync(op.path) : null;
        // Check that nobody else edited the file while Onesetup was preparing the plan.
        if (currentBytes === null ? op.seen !== null : op.seen === null || !currentBytes.equals(op.seen)) {
          throw new Error(
            `${op.path} was changed by another program during this run. Please run the command again.`
          );
        }

        const entry: BackupManifestEntry = { path: op.path, before, after: op.next.kind };
        const saved = path.join(backupDir, `${String(manifest.entries.length + 1).padStart(3, '0')}-${path.basename(op.path)}`);
        if (before === 'file') {
          fs.copyFileSync(op.path, saved);
          fs.chmodSync(saved, 0o600);
          entry.backup = path.basename(saved);
        } else if (before === 'dir') {
          fs.cpSync(op.path, saved, { recursive: true, verbatimSymlinks: true });
          entry.backup = path.basename(saved);
        } else if (before === 'link') {
          entry.linkTarget = fs.readlinkSync(op.path);
        }
        if (op.next.kind === 'file') entry.sha256After = sha256(fileBytes(op.next));
        manifest.entries.push(entry);
        saveManifest();

        // Register the inverse operation immediately before mutating the target so partial failures can undo it.
        undoStack.push(() => {
          try {
            if (before === 'file') {
              // Writing through a new folder link would miss the path being restored.
              if (nodeKind(op.path) !== 'file') removeNode(op.path);
              atomicWriteFile(op.path, currentBytes!, newFileMode);
              return;
            }
            removeNode(op.path);
            if (before === 'dir') fs.cpSync(saved, op.path, { recursive: true, verbatimSymlinks: true });
            if (before === 'link') fs.symlinkSync(entry.linkTarget!, op.path, linkType);
          } catch (error) {
            throw new Error(`Could not roll back ${op.path}: ${errorMessage(error)}`, { cause: error });
          }
        });

        installNode(op, before, newFileMode, linkType);
        if (op.next.kind === 'dir' || op.next.kind === 'link') {
          if (op.next.kind === 'dir') entry.sha256After = directoryFingerprint(op.path);
          else entry.linkTargetAfter = fs.readlinkSync(op.path);
          saveManifest();
        }
      }
    } catch (err) {
      const failures = attemptRollback(undoStack);
      if (failures.length > 0) throw rollbackError([err, ...failures], backupDir);
      throw err;
    }
    return { backupDir, undo };
  }
}

/**
 * Applies multiple plans together (for example, global scope and workspace scope) as one all-or-nothing batch.
 * If a later plan fails, earlier already-applied plans are rolled back too.
 *
 * @param plans - Ordered list of {@link Plan} instances to apply.
 * @returns Backup directory paths created by the plans that had changes.
 * @throws {Error | AggregateError} Rethrows the failing error (or an `AggregateError` if rollback also fails).
 */
export function applyPlans(plans: Plan[]): string[] {
  const applied: AppliedPlan[] = [];
  try {
    for (const plan of plans) applied.push(plan.apply());
  } catch (err) {
    const failures = attemptRollback(applied.map((plan) => () => plan.undo()));
    if (failures.length > 0) throw rollbackError([err, ...failures]);
    throw err;
  }
  return applied.flatMap((a) => (a.backupDir ? [a.backupDir] : []));
}
