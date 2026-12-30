/**
 * Tells the desktop window when the files it shows change on disk, so the UI can update by itself.
 *
 * In plain terms: the background watcher, the `onesetup` CLI, an agent, or the user's own editor can
 * change `~/.agents/` or a project's `AGENTS.md` and `.agents/` while the app is open. This module
 * watches those folders and calls `onChange` once things settle, so the window can reload quietly
 * instead of waiting for the user to click Refresh.
 *
 * Files that change all the time without changing what the app shows are ignored: backups, the
 * background watcher's heartbeat lock, context savings counters, logs, and temporary files.
 */
import fs from 'node:fs';
import path from 'node:path';

/** One folder to watch. */
export interface WatchRoot {
  /** Folder to watch. A folder that does not exist yet is skipped. */
  dir: string;
  /** Watch subfolders too. */
  recursive: boolean;
  /** Only report these file names (relative to `dir`). Omit to report every relevant file. */
  only?: readonly string[];
}

/** Options for {@link createChangeWatcher}. */
export interface ChangeWatcherOptions {
  /** Called once per burst of changes, after `debounceMs` of quiet. */
  onChange: () => void;
  /** Quiet time before `onChange` is called. Defaults to 400 ms. */
  debounceMs?: number;
  /** Replaceable for tests. Defaults to `fs.watch`. */
  watch?: (dir: string, opts: { recursive: boolean }, listener: (event: string, file: string | Buffer | null) => void) => fs.FSWatcher;
}

/** A running watcher whose folders can be swapped, for example when the user picks another project. */
export interface ChangeWatcher {
  /** Stop watching the old folders and start watching these. */
  setRoots(roots: readonly WatchRoot[]): void;
  /** Stop watching everything. */
  close(): void;
}

/** Folders whose changes never affect what the window shows. */
const IGNORED_DIRS = new Set(['.backups', 'node_modules', '.git']);
/** Context savings counters, updated on almost every agent command. */
const SAVINGS_DIR = ['.state', 'context'];
/** State files that change constantly (the watcher's heartbeat) or only hold logs. */
const IGNORED_FILES = new Set(['watch.lock', 'watch.stop']);
const IGNORED_SUFFIXES = ['.log', '.tmp', '.swp', '~', '.lock'];

/**
 * Whether a change to `file` (relative to a watched folder) can change what the window shows.
 *
 * @example
 * isRelevantChange('skills/review/SKILL.md');   // true
 * isRelevantChange('.state/watch.json');        // true: the watcher finished a sync
 * isRelevantChange('.state/watch.lock');        // false: heartbeat every few seconds
 * isRelevantChange('.backups/2026-12-30/a.md'); // false
 */
export function isRelevantChange(file: string | null): boolean {
  // Some platforms do not report a name; reload to be safe.
  if (!file) return true;
  const parts = file.split(/[\\/]+/).filter(Boolean);
  const name = parts.at(-1) ?? '';
  if (parts.some((p) => IGNORED_DIRS.has(p))) return false;
  if (parts.some((p, i) => p === SAVINGS_DIR[0] && parts[i + 1] === SAVINGS_DIR[1])) return false;
  if (IGNORED_FILES.has(name)) return false;
  // `.tmp` also covers the temporary file that every atomic write creates next to its target.
  if (IGNORED_SUFFIXES.some((s) => name.endsWith(s))) return false;
  return true;
}

/**
 * Starts watching nothing; call {@link ChangeWatcher.setRoots} to choose folders.
 *
 * @example
 * const watcher = createChangeWatcher({ onChange: () => win.webContents.send('onesetup:changed') });
 * watcher.setRoots([{ dir: '/home/ada/.agents', recursive: true }]);
 */
export function createChangeWatcher(opts: ChangeWatcherOptions): ChangeWatcher {
  const watch = opts.watch ?? ((dir, o, listener) => fs.watch(dir, o, listener));
  const debounceMs = opts.debounceMs ?? 400;
  let watchers: fs.FSWatcher[] = [];
  let timer: NodeJS.Timeout | null = null;

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      opts.onChange();
    }, debounceMs);
  };

  const closeAll = () => {
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // Already closed.
      }
    }
    watchers = [];
  };

  return {
    setRoots(roots) {
      closeAll();
      const seen = new Set<string>();
      for (const root of roots) {
        const dir = path.resolve(root.dir);
        const key = `${dir}|${root.recursive}|${root.only?.join(',') ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        try {
          if (!fs.statSync(dir).isDirectory()) continue;
          const w = watch(dir, { recursive: root.recursive }, (_event, file) => {
            const name = file === null ? null : String(file);
            if (root.only && (name === null || !root.only.includes(name))) return;
            if (isRelevantChange(name)) schedule();
          });
          // A folder that is deleted or becomes unreadable stops being watched instead of crashing the app.
          w.on('error', () => {
            try {
              w.close();
            } catch {
              // Already closed.
            }
          });
          watchers.push(w);
        } catch {
          // Missing or unreadable folder: nothing to watch yet.
        }
      }
    },
    close() {
      if (timer) clearTimeout(timer);
      timer = null;
      closeAll();
    },
  };
}
