import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { unifiedDiff } from './diff.js';
import { atomicWriteFile, ensureDir, lstatOrNull, normalizeEol, nowStamp, sha256, uniquePath } from './fs-utils.js';
import { foldPath, isInside } from './names.js';

/** What a path should hold after the plan is applied. */
export type PlannedNode =
  | { kind: 'file'; text: string }
  | { kind: 'link'; target: string }
  | { kind: 'dir'; from: string; preserveLinks?: boolean }
  | { kind: 'none' };

interface PlannedOp {
  path: string;
  next: PlannedNode;
  /** File content seen while planning; a different value when applying means someone else wrote to it. */
  seen: string | null;
  message: string | null;
}

export interface BackupManifestEntry {
  path: string;
  before: 'file' | 'link' | 'dir' | 'none';
  after: PlannedNode['kind'];
  /** Name of the saved copy inside the backup folder. */
  backup?: string;
  linkTarget?: string;
  sha256After?: string;
  linkTargetAfter?: string;
}

export interface BackupManifest {
  version: 1;
  createdAt: string;
  command: string;
  entries: BackupManifestEntry[];
}

export const MANIFEST_NAME = 'manifest.json';

export interface PlanOptions {
  command: string;
  backupsDir: string;
  /** When set, every write must resolve (through symlinks) to somewhere inside this directory. */
  boundary?: string | null;
  newFileMode?: number;
  linkType?: 'junction' | 'dir';
}

export interface AppliedPlan {
  backupDir: string | null;
  undo(): void;
}

export function nodeKind(p: string): BackupManifestEntry['before'] {
  const st = lstatOrNull(p);
  if (!st) return 'none';
  if (st.isSymbolicLink()) return fs.statSync(p, { throwIfNoEntry: false })?.isFile() ? 'file' : 'link';
  return st.isDirectory() ? 'dir' : 'file';
}

/** Hash the installed tree without following links inside it. */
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

function rollbackError(errors: unknown[], backupDir?: string): AggregateError {
  const details = errors.map((error) => error instanceof Error ? error.message : String(error)).join('\n');
  return new AggregateError(errors, `Rollback was incomplete.${backupDir ? ` Backup: ${backupDir}.` : ''}\n${details}`);
}

function removeNode(p: string): void {
  const st = lstatOrNull(p);
  if (!st) return;
  if (st.isSymbolicLink()) fs.unlinkSync(p);
  else fs.rmSync(p, { recursive: true, force: true });
}

function installNode(op: PlannedOp, before: BackupManifestEntry['before'], mode: number, linkType: 'junction' | 'dir'): void {
  const { path: target, next } = op;
  switch (next.kind) {
    case 'file':
      if (before !== 'file') removeNode(target);
      atomicWriteFile(target, next.text, mode);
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

/** Throw unless writing to `p` would, after following links, end up inside `boundary`. */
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

/** Where a file really is. Two clients can share one file through a link, and their changes have to end up together. */
function realKey(p: string): string {
  try {
    return foldPath(nodeKind(p) === 'file' ? fs.realpathSync(p) : path.join(fs.realpathSync(path.dirname(p)), path.basename(p)));
  } catch {
    return foldPath(p);
  }
}

/**
 * Collects every filesystem change before any of them happens. Planning can therefore fail (bad JSON,
 * unsafe path) without touching the disk, and a failure while applying rolls back what was already done.
 */
export class Plan {
  private readonly ops = new Map<string, PlannedOp>();

  constructor(private readonly options: PlanOptions) {}

  /** Current text of a file, including changes already planned. */
  read(filePath: string): string | null {
    const pending = this.ops.get(foldPath(filePath)) ?? this.ops.get(realKey(filePath));
    if (pending) return pending.next.kind === 'file' ? pending.next.text : null;
    return fs.statSync(filePath, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(filePath, 'utf8') : null;
  }

  /** Plan a text write. Line-ending-only differences are ignored, and the file's existing style is kept. */
  writeText(filePath: string, content: string, label: string, { silent = false } = {}): boolean {
    const prev = this.read(filePath);
    const normalized = normalizeEol(content);
    if (prev !== null && normalizeEol(prev) === normalized) return false;
    const text = prev?.includes('\r\n') ? normalized.replace(/\n/g, '\r\n') : normalized;
    const message = silent ? null : `${prev === null ? 'CREATE' : 'UPDATE'} ${label} (${filePath})`;
    this.replace(filePath, { kind: 'file', text }, message);
    return true;
  }

  deleteFile(filePath: string, label: string): boolean {
    if (this.read(filePath) === null) return false;
    this.replace(filePath, { kind: 'none' }, `DELETE ${label} (${filePath})`);
    return true;
  }

  /** Plan replacing whatever is at `p` with the given node. A null message keeps it out of the change list. */
  replace(p: string, next: PlannedNode, message: string | null): void {
    this.assertInBoundary(p);
    // Text is written through a link. Anything else replaces the link itself.
    const key = next.kind === 'file' ? realKey(p) : foldPath(p);
    const existing = this.ops.get(key);
    const seen = existing ? existing.seen : this.read(p);
    this.ops.set(key, { path: existing?.path ?? p, next, seen, message: message ?? existing?.message ?? null });
  }

  get messages(): string[] {
    return [...this.ops.values()].flatMap((op) => (op.message ? [op.message] : []));
  }

  diff(): string {
    return [...this.ops.values()]
      .filter((op) => op.message !== null)
      .map((op) => {
        if (op.next.kind === 'file') return unifiedDiff(op.path, op.seen, op.next.text);
        if (op.next.kind === 'none' && op.seen !== null) return unifiedDiff(op.path, op.seen, null);
        return op.message ?? '';
      })
      .join('\n');
  }

  private assertInBoundary(p: string): void {
    if (this.options.boundary) assertResolvesInside(p, this.options.boundary);
  }

  /** Save previous state before every change. On failure, attempt all pending rollback steps. */
  apply(): AppliedPlan {
    const ops = [...this.ops.values()];
    if (ops.length === 0) return { backupDir: null, undo: () => undefined };

    const { backupsDir, command, newFileMode = 0o644, linkType = 'dir' } = this.options;
    this.assertInBoundary(path.join(backupsDir, 'x'));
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
        const currentText = before === 'file' ? fs.readFileSync(op.path, 'utf8') : null;
        if (currentText !== op.seen) {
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
        if (op.next.kind === 'file') entry.sha256After = sha256(op.next.text);
        manifest.entries.push(entry);
        saveManifest();

        undoStack.push(() => {
          try {
            if (before === 'file') {
              atomicWriteFile(op.path, currentText ?? '', newFileMode);
              return;
            }
            removeNode(op.path);
            if (before === 'dir') fs.cpSync(saved, op.path, { recursive: true, verbatimSymlinks: true });
            if (before === 'link' && entry.linkTarget !== undefined) fs.symlinkSync(entry.linkTarget, op.path, linkType);
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new Error(`Could not roll back ${op.path}: ${detail}`, { cause: error });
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

/** Apply several plans as one unit: if a later plan fails, the earlier ones are undone too. */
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
