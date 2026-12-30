/**
 * `onesetup watch` — keeps every AI client in step automatically while you work.
 *
 * How it works:
 * - Watches `~/.agents/`, registered workspace `.agents/` folders, and client memory stores
 *   (Hermes, OpenClaw, Gemini/Antigravity, Claude Code) using both OS filesystem events (`fs.watch`)
 *   and a fallback polling interval (`POLL_MS`, 15 s) for network drives or missed events.
 * - Debounces rapid bursts of edits (`SETTLE_MS`, 1.5 s) and compares a metadata fingerprint
 *   (`watchSignature`) before running `syncEverything`.
 * - Coordinates a single background daemon per `~/.agents/.state/watch.lock` lease file using a
 *   process ID + UUID token + heartbeat timestamp, and installs OS login entries (VBScript on
 *   Windows, LaunchAgent `.plist` on macOS, `.desktop` autostart on Linux) when enabled.
 *
 * Safety rules:
 * - Never sends OS signals to arbitrary PIDs when stopping (`stopBackgroundWatcher` writes a
 *   `.stop` file containing the active lease token so only the matching watcher exits cleanly).
 * - Truncates its own log file at `MAX_LOG_BYTES` (512 KiB) and ignores `.state`, `.backups`,
 *   `.lock`, and `.tmp` files when computing change signatures so syncing does not trigger itself.
 *
 * @example
 * ```ts
 * // Turn on background watching and login autostart
 * const status = setWatchEnabled(true);
 * console.log(status.running, status.workspaces);
 * ```
 */
import childProcess from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { getConfigPath, isInitialized } from '../core/canonical.js';
import { findExecutable } from '../core/exec.js';
import { atomicWriteFile, ensureDir, errorMessage, isDirectory, isSameLocation, statOrNull } from '../core/fs-utils.js';
import { editJsonSection, isObject, readJsonFile } from '../core/jsonc.js';
import { claudeProjectDirs } from '../core/memory.js';
import { projectMemoryPaths } from '../core/memory-sync.js';
import { envDir, getClientPaths } from '../core/paths.js';
import { redactSecrets } from '../core/redact.js';
import { compareSemver, getVersion, isOlderVersion, parseSemver } from '../core/version.js';
import type { PathResolveOptions, WatchOptions, WatchStatus } from '../types.js';
import { runSync } from './sync.js';

/** How long to wait after the last change before syncing, so a burst of writes is one sync. */
const SETTLE_MS = 1500;
/** Changes that the file system does not report, such as on network drives, are still found this often. */
const POLL_MS = 15_000;
/** How often the watcher checks its lock lease and stop-request file. */
const CONTROL_MS = 250;
/** How often the running watcher refreshes the mtime of `watch.lock` to prove it is still alive. */
const HEARTBEAT_MS = 2_000;
/** Age after which an unrefreshed `watch.lock` is considered stale (60 seconds). */
const LEASE_MS = 60_000;
/** Maximum size of `watch.log` (512 KiB) before the oldest half is trimmed. */
const MAX_LOG_BYTES = 512 * 1024;
/** Display name used in Windows Startup `.vbs` and Linux `.desktop` autostart entries. */
const AUTOSTART_NAME = 'Onesetup watch';

/** Paths under `~/.agents/.state/` used for locking, status reporting, logging, and workspace tracking. */
interface WatchFiles {
  dir: string;
  lease: string;
  stop: string;
  status: string;
  log: string;
  workspaces: string;
  version: string;
}

/** Build the `.state/` file paths inside the global canonical root. */
function watchFiles(globalRoot: string): WatchFiles {
  const dir = path.join(globalRoot, '.state');
  return {
    dir,
    lease: path.join(dir, 'watch.lock'),
    stop: path.join(dir, 'watch.stop'),
    status: path.join(dir, 'watch.json'),
    log: path.join(dir, 'watch.log'),
    workspaces: path.join(dir, 'workspaces.json'),
    version: path.join(dir, 'version.json'),
  };
}

/** Normalize optional path inputs (`home`, `platform`, `env`, `workspace`) and locate `.state/` files. */
function resolve(opts: PathResolveOptions): Required<PathResolveOptions> & { globalRoot: string; files: WatchFiles } {
  const home = opts.home ?? os.homedir();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const workspace = opts.workspace ?? process.cwd();
  const globalRoot = getClientPaths({ home, platform, env, workspace }).canonical.globalRoot;
  return { home, platform, env, workspace, globalRoot, files: watchFiles(globalRoot) };
}

/** Whether a process is still running. Signal 0 only checks without terminating anything. */
function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Ownership record stored inside `watch.lock` and `watch.stop`. */
interface WatchLease {
  pid: number;
  token: string;
  version?: string;
}

/** Parse a lease JSON file, returning `null` if missing, malformed, or missing a valid `pid`/`token`. */
function readLease(file: string): WatchLease | null {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isObject(value) || typeof value.pid !== 'number' || !Number.isInteger(value.pid) ||
      typeof value.token !== 'string' || value.token.length === 0) return null;
    const version = typeof value.version === 'string' && value.version ? value.version : undefined;
    return version ? { pid: value.pid, token: value.token, version } : { pid: value.pid, token: value.token };
  } catch {
    return null;
  }
}

/** Reads the highest Onesetup semver recorded in `.state/version.json`, or `null`. */
function readRecordedVersion(versionFile: string): string | null {
  const raw = readJsonFile<{ version?: unknown }>(versionFile, {}).version;
  return typeof raw === 'string' && parseSemver(raw) ? raw : null;
}

/**
 * Computes the next `.state/version.json` contents if `currentVersion` is newer than what is
 * recorded, or returns `null` when no update is needed.
 */
export function nextGlobalVersionText(globalRoot: string, currentVersion = getVersion()): { filePath: string; content: string } | null {
  if (!parseSemver(currentVersion) || !isDirectory(globalRoot)) return null;
  const filePath = watchFiles(globalRoot).version;
  const recorded = readRecordedVersion(filePath);
  if (!recorded || compareSemver(recorded, currentVersion) < 0) {
    return { filePath, content: `${JSON.stringify({ version: currentVersion })}\n` };
  }
  return null;
}

/**
 * Records `currentVersion` in `<globalRoot>/.state/version.json` when it is newer than the
 * previously recorded version, allowing older watcher binaries to refuse downgrading `~/.agents/`.
 */
export function recordGlobalVersion(globalRoot: string, currentVersion = getVersion()): string {
  const next = nextGlobalVersionText(globalRoot, currentVersion);
  if (next) {
    ensureDir(path.dirname(next.filePath));
    atomicWriteFile(next.filePath, next.content, 0o600);
    return currentVersion;
  }
  return readRecordedVersion(watchFiles(globalRoot).version) ?? currentVersion;
}

/** Returns the recorded version when it is strictly newer than `ownVersion`, else `null`. */
function newerVersionInstalled(files: WatchFiles, ownVersion: string): string | null {
  const recorded = readRecordedVersion(files.version);
  return recorded && parseSemver(ownVersion) && compareSemver(ownVersion, recorded) < 0 ? recorded : null;
}

/** Return the active lease only if `watch.lock` is fresh (within `LEASE_MS`) and its PID is still alive. */
function activeLease(file: string): WatchLease | null {
  const lease = readLease(file);
  const modified = statOrNull(file)?.mtimeMs;
  return lease && modified !== undefined && Date.now() - modified < LEASE_MS && isAlive(lease.pid) ? lease : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Repositories to watch

/**
 * Return the list of initialized workspace repositories whose memory and setup the watcher keeps in
 * step alongside the global setup.
 *
 * @param opts - Optional path overrides.
 * @returns Absolute repository paths still containing an initialized `.agents/` folder.
 */
export function listWatchedWorkspaces(opts: PathResolveOptions = {}): string[] {
  const { files } = resolve(opts);
  const raw = readJsonFile<{ workspaces?: unknown }>(files.workspaces, {}).workspaces;
  return Array.isArray(raw) ? raw.filter((w): w is string => typeof w === 'string' && isInitialized(path.join(w, '.agents'))) : [];
}

/**
 * Add a repository to the watcher's list, or remove it.
 * Only initialized repositories (never the home folder itself) are added.
 *
 * @param repo - Repository root path.
 * @param watched - `true` to watch, `false` to stop watching.
 * @param opts - Optional path overrides.
 * @returns Updated list of watched repository paths.
 */
export function setWatchedWorkspace(repo: string, watched: boolean, opts: PathResolveOptions = {}): string[] {
  const { files, home } = resolve(opts);
  const root = path.resolve(repo);
  if (watched && (isSameLocation(root, home) || !isInitialized(path.join(root, '.agents')))) return listWatchedWorkspaces(opts);
  const current = listWatchedWorkspaces(opts).filter((w) => !isSameLocation(w, root));
  const next = watched ? [...current, root] : current;
  ensureDir(files.dir);
  atomicWriteFile(files.workspaces, `${JSON.stringify({ workspaces: next }, null, 2)}\n`, 0o600);
  return next;
}

// ---------------------------------------------------------------------------------------------------------------
// What to watch

/**
 * List every directory and file whose modification means a sync should run: the global canonical
 * setup, every client memory store, and every watched repository's `.agents/` and project memory.
 *
 * @param opts - Optional path overrides.
 * @returns Deduplicated array of paths to watch and fingerprint.
 */
export function watchedPaths(opts: PathResolveOptions = {}): string[] {
  const { home, platform, env, globalRoot } = resolve(opts);
  const paths = getClientPaths({ home, platform, env, workspace: home });
  const hermes = paths.hermes.global;
  const oc = paths.openclaw.global;
  const out = [
    globalRoot,
    path.join(globalRoot, 'memory'),
    path.join(globalRoot, 'memory', 'daily'),
    path.join(globalRoot, 'rules'),
    path.join(globalRoot, 'skills'),
    path.join(globalRoot, 'subagents'),
    path.join(hermes.home, 'memories'),
    hermes.soul,
    oc.workspace,
    oc.daily,
    paths.antigravity.global.rules,
    paths['gemini-cli'].global.rules,
  ];
  if (isDirectory(hermes.profiles)) {
    for (const name of fs.readdirSync(hermes.profiles)) out.push(path.join(hermes.profiles, name, 'memories'));
  }
  const claudeHome = path.dirname(paths['claude-code'].global.settings);
  for (const repo of listWatchedWorkspaces(opts)) {
    out.push(
      repo,
      path.join(repo, '.agents'),
      path.join(repo, '.agents', 'rules'),
      path.dirname(projectMemoryPaths(path.join(repo, '.agents')).memory),
      ...claudeProjectDirs(claudeHome, repo)
    );
  }
  return [...new Set(out)];
}

/** A fingerprint of everything watched: names, sizes, and times, but not contents. */
export function watchSignature(paths: readonly string[]): string {
  const hash = createHash('sha256');
  for (const p of paths) {
    const st = statOrNull(p);
    if (!st) {
      hash.update(`${p}\0-\n`);
      continue;
    }
    if (!st.isDirectory()) {
      hash.update(`${p}\0${st.size}\0${st.mtimeMs}\n`);
      continue;
    }
    let names: string[] = [];
    try {
      names = fs.readdirSync(p).sort();
    } catch {
      // Unreadable for now; the next look may do better.
    }
    for (const name of names) {
      // Onesetup's own bookkeeping changes with every sync.
      if (name === '.state' || name === '.backups' || name.endsWith('.lock') || name.endsWith('.tmp')) continue;
      const child = statOrNull(path.join(p, name));
      hash.update(`${p}\0${name}\0${child?.size ?? -1}\0${child?.mtimeMs ?? -1}\n`);
    }
  }
  return hash.digest('hex');
}

// ---------------------------------------------------------------------------------------------------------------
// Syncing

/** Summary of one watcher sync pass across global and watched repository scopes. */
export interface WatchSyncReport {
  /** ISO-8601 timestamp when the sync pass started. */
  at: string;
  /** Change messages produced across all synced scopes. */
  changes: string[];
  /** Conflict messages for human-managed files left untouched. */
  conflicts: string[];
  /** Conflicts grouped by project, with null representing the global setup. */
  conflictGroups: Array<{ workspace: string | null; messages: string[] }>;
  /** Combined error text if any scope threw during sync, or `null` when all succeeded. */
  error: string | null;
}

/**
 * Run one sync round covering the global setup and every watched repository.
 * Errors in one repository are recorded in `report.error` so other repositories still sync.
 *
 * @param opts - Optional path overrides.
 * @returns Sync report with timestamp, changes, conflicts, and any error string.
 */
export function syncEverything(opts: PathResolveOptions = {}): WatchSyncReport {
  const { home, platform, env, globalRoot } = resolve(opts);
  const report: WatchSyncReport = { at: new Date().toISOString(), changes: [], conflicts: [], conflictGroups: [], error: null };
  const globalConflicts = new Set<string>();
  const errors: string[] = [];
  const run = (workspace: string, scope: 'global' | 'all'): void => {
    try {
      const result = runSync({ scope, home, platform, env, workspace, quiet: true });
      report.changes.push(...result.changes);
      report.conflicts.push(...result.conflicts);
      const projectConflicts = result.conflicts.filter((message) => message.startsWith('[workspace] '));
      if (projectConflicts.length > 0) report.conflictGroups.push({ workspace, messages: projectConflicts });
      for (const message of result.conflicts) {
        if (message.startsWith('[global] ')) globalConflicts.add(message);
      }
    } catch (err) {
      errors.push(`${workspace === home ? 'global' : workspace}: ${errorMessage(err)}`);
    }
  };
  if (isInitialized(globalRoot)) run(home, 'global');
  for (const repo of listWatchedWorkspaces(opts)) run(repo, 'all');
  if (globalConflicts.size > 0) report.conflictGroups.unshift({ workspace: null, messages: [...globalConflicts] });
  report.error = errors.length > 0 ? redactSecrets(errors.join('\n')) : null;
  return report;
}

/** Append a timestamped line to `watch.log`, keeping the file bounded to `MAX_LOG_BYTES`. */
function appendLog(files: WatchFiles, line: string): void {
  try {
    ensureDir(files.dir);
    const size = statOrNull(files.log)?.size ?? 0;
    if (size > MAX_LOG_BYTES) {
      const kept = fs.readFileSync(files.log, 'utf8').slice(-MAX_LOG_BYTES / 2);
      // Start at the next newline so the truncated log does not begin with a partial line.
      fs.writeFileSync(files.log, kept.slice(kept.indexOf('\n') + 1), { mode: 0o600 });
    }
    fs.appendFileSync(files.log, `${new Date().toISOString()} ${redactSecrets(line)}\n`, { mode: 0o600 });
  } catch {
    // Logging must never stop the watcher.
  }
}

/** Handle returned by `startWatcher` and `runWatchLoop` to force a sync or shut down cleanly. */
export interface Watcher {
  /** Sync now, as if something had changed. */
  trigger(this: void): void;
  /** Stop watching and clear timers/file watchers. */
  stop(this: void): void;
}

/**
 * Run the watcher in this process until `stop` is called. It syncs once at the start, then whenever something it
 * watches changes. Its own writes change the files too; the sync after those finds nothing to do and settles.
 */
export function startWatcher(opts: WatchOptions = {}, onSync: (report: WatchSyncReport) => void = () => undefined): Watcher {
  const resolved = resolve(opts);
  const { files } = resolved;
  const log = (line: string): void => {
    appendLog(files, line);
    if (!opts.quiet) console.log(line);
  };
  let paths = watchedPaths(resolved);
  let signature = '';
  let timer: NodeJS.Timeout | null = null;
  let retry: NodeJS.Timeout | null = null;
  let running = false;
  let lastReport: WatchSyncReport | null = null;
  const watchers: fs.FSWatcher[] = [];

  const writeStatus = (): void => {
    try {
      ensureDir(files.dir);
      const status = { pid: process.pid, startedAt, lastSync: lastReport, watched: paths };
      atomicWriteFile(files.status, `${JSON.stringify(status, null, 2)}\n`, 0o600);
    } catch {
      // The status file is a courtesy for `watch status` and the desktop app.
    }
  };

  const listen = (): void => {
    for (const w of watchers.splice(0)) w.close();
    for (const p of paths) {
      const dir = statOrNull(p)?.isDirectory() ? p : path.dirname(p);
      if (!fs.existsSync(dir)) continue;
      try {
        const w = fs.watch(dir, { persistent: true }, () => schedule());
        w.on('error', () => undefined);
        watchers.push(w);
      } catch {
        // Polling still finds the change.
      }
    }
  };

  const ownVersion = opts.version ?? getVersion();
  let poll: NodeJS.Timeout | null = null;
  let stopped = false;
  const stop = (): void => {
    stopped = true;
    if (poll) clearInterval(poll);
    poll = null;
    if (timer) clearTimeout(timer);
    timer = null;
    if (retry) clearTimeout(retry);
    retry = null;
    for (const w of watchers.splice(0)) w.close();
  };

  const sync = (): void => {
    if (running || stopped) return;
    if (retry) clearTimeout(retry);
    retry = null;
    const newer = newerVersionInstalled(files, ownVersion);
    if (newer) {
      log(`Stopping watcher v${ownVersion} because ~/.agents/ is managed by newer Onesetup v${newer}.`);
      stop();
      return;
    }
    if (isInitialized(resolved.globalRoot)) recordGlobalVersion(resolved.globalRoot, ownVersion);
    running = true;
    try {
      lastReport = syncEverything(resolved);
      const { changes, conflicts, error } = lastReport;
      if (changes.length > 0) log(`Synced ${changes.length} change(s):\n${changes.map((c) => `  - ${c}`).join('\n')}`);
      if (conflicts.length > 0) log(`Left alone (${conflicts.length}):\n${conflicts.map((c) => `  - ${c}`).join('\n')}`);
      if (error) {
        log(`Could not sync, trying again soon:\n  ${error.replace(/\n/g, '\n  ')}`);
        // A program that was writing at the same moment is the usual reason, so try again once things settle.
        retry = setTimeout(sync, SETTLE_MS * 4);
      }
      onSync(lastReport);
    } finally {
      running = false;
      // New folders may have appeared, such as a first daily note, and the sync's own writes are not news.
      const next = watchedPaths(resolved);
      if (next.join('\n') !== paths.join('\n')) {
        paths = next;
        listen();
      }
      signature = watchSignature(paths);
      writeStatus();
    }
  };

  function schedule(): void {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (watchSignature(paths) !== signature) sync();
    }, SETTLE_MS);
  }

  const startedAt = new Date().toISOString();
  log(`Watching ${paths.length} locations for changes to your setup and memory.`);
  sync();
  if (!stopped) {
    listen();
    poll = setInterval(() => {
      paths = watchedPaths(resolved);
      if (watchSignature(paths) !== signature) schedule();
    }, opts.pollMs ?? POLL_MS);
  }

  return {
    trigger: () => {
      signature = '';
      schedule();
    },
    stop,
  };
}

/** Run in the foreground, or as the background process, holding the lock so only one watcher runs. */
export function runWatchLoop(opts: WatchOptions = {}): Watcher {
  const { files } = resolve(opts);
  const ownVersion = opts.version ?? getVersion();
  const newer = newerVersionInstalled(files, ownVersion);
  if (newer) {
    appendLog(files, `Refusing to start watcher v${ownVersion} because ~/.agents/ is managed by newer Onesetup v${newer}.`);
    throw new Error(`Cannot run watcher v${ownVersion}: ~/.agents/ is managed by newer Onesetup v${newer}.`);
  }
  ensureDir(files.dir);
  const other = activeLease(files.lease);
  const stoppingOther = other !== null && readLease(files.stop)?.token === other.token;
  if (other && !stoppingOther) throw new Error(`The watcher is already running (process ${other.pid}). Stop it with "onesetup watch stop".`);
  const existing = statOrNull(files.lease);
  if (existing && (stoppingOther || readLease(files.lease) || Date.now() - existing.mtimeMs >= LEASE_MS)) fs.rmSync(files.lease, { force: true });
  if (stoppingOther) fs.rmSync(files.stop, { force: true });
  const token = randomUUID();
  fs.writeFileSync(files.lease, JSON.stringify({ pid: process.pid, token, version: ownVersion }), { mode: 0o600, flag: 'wx' });
  let watcher: Watcher;
  try {
    watcher = startWatcher(opts);
  } catch (err) {
    if (readLease(files.lease)?.token === token) fs.rmSync(files.lease, { force: true });
    throw err;
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  const release = (): void => {
    clearInterval(control);
    watcher.stop();
    process.off('exit', release);
    for (const signal of signals) process.off(signal, exit);
    if (readLease(files.lease)?.token === token) fs.rmSync(files.lease, { force: true });
  };
  const exit = (): void => {
    release();
    process.exit(0);
  };
  let heartbeat = 0;
  const control = setInterval(() => {
    if (readLease(files.lease)?.token !== token) return exit();
    if (readLease(files.stop)?.token === token) return exit();
    const now = Date.now();
    if (now - heartbeat < HEARTBEAT_MS) return;
    if (newerVersionInstalled(files, ownVersion)) return exit();
    const time = new Date(now);
    fs.utimesSync(files.lease, time, time);
    heartbeat = now;
  }, CONTROL_MS);
  process.once('exit', release);
  for (const signal of signals) process.once(signal, exit);
  return { trigger: watcher.trigger, stop: release };
}

// ---------------------------------------------------------------------------------------------------------------
// The background process and starting it at login

/**
 * Resolve the executable and arguments used to spawn `onesetup` in the background: prefers the
 * current Node.js + `onesetup.js` script when not running inside Electron, falling back to
 * `onesetup` on `PATH`.
 *
 * @throws When running outside the CLI script (e.g. Electron) and `onesetup` is not found on `PATH`.
 */
export function cliCommand(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): { file: string; args: string[] } {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'onesetup.js');
  if (!process.versions.electron && fs.existsSync(script)) return { file: process.execPath, args: [script] };
  const installed = findExecutable('onesetup', env, home);
  if (!installed) throw new Error('The "onesetup" command is not installed. Install the command-line tool first.');
  return { file: installed, args: [] };
}

/**
 * Start the watcher as a detached background process. Does nothing and returns the existing PID if
 * a watcher is already running.
 *
 * @param opts - Optional path overrides or custom CLI command.
 * @returns PID of the running or newly spawned watcher process.
 */
export function startBackgroundWatcher(opts: WatchOptions = {}): number {
  const { files, env, home } = resolve(opts);
  const ownVersion = opts.version ?? getVersion();
  const running = activeLease(files.lease);
  if (running) {
    if (!opts.replaceOlder || !isOlderVersion(running.version, ownVersion)) return running.pid;
    stopBackgroundWatcher(opts);
  }
  const { file, args } = opts.command ?? cliCommand(env, home);
  const batch = /\.(?:bat|cmd)$/i.test(file);
  // eslint-disable-next-line no-control-regex
  if (batch && /["%!&|<>^\r\n\u0000]/.test(file)) {
    throw new Error(`Refusing to pass ${JSON.stringify(file)} through cmd.exe: it contains shell metacharacters.`);
  }
  // Windows `.cmd`/`.bat` shims cannot be spawned directly without a shell; wrap the quoted path in `shell: true`.
  const child = childProcess.spawn(batch ? `"${file}" watch --background` : file, batch ? [] : [...args, 'watch', '--background'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    shell: batch,
    env: { ...env, ONESETUP_WATCH_BACKGROUND: '1' },
  });
  child.on('error', () => undefined);
  child.unref();
  return child.pid ?? 0;
}

/** Request a stop from the watcher that owns the current lease. No process is signaled by PID. */
export function stopBackgroundWatcher(opts: WatchOptions = {}): boolean {
  const { files } = resolve(opts);
  const running = activeLease(files.lease);
  if (!running) return false;
  atomicWriteFile(files.stop, JSON.stringify(running), 0o600);
  return true;
}

/** Where the entry that starts the watcher at login lives on this system. */
export function autostartPath({ home = os.homedir(), platform = process.platform, env = process.env }: PathResolveOptions = {}): string {
  if (platform === 'win32') {
    const appData = envDir(env.APPDATA, home) ?? path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', `${AUTOSTART_NAME}.vbs`);
  }
  if (platform === 'darwin') return path.join(home, 'Library', 'LaunchAgents', 'dev.onesetup.watch.plist');
  return path.join(envDir(env.XDG_CONFIG_HOME, home) ?? path.join(home, '.config'), 'autostart', 'onesetup-watch.desktop');
}

/** Escape XML special characters before embedding paths inside a macOS LaunchAgent `.plist`. */
const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The login entry for a command. Each system has its own way of starting a program without a window. */
export function autostartEntry(command: { file: string; args: string[] }, platform: NodeJS.Platform): string {
  const argv = [command.file, ...command.args, 'watch', '--background'];
  // eslint-disable-next-line no-control-regex
  if (argv.some((a) => /[\r\n\u0000]/.test(a))) {
    throw new Error('Cannot create a login entry for a command containing newlines or control characters.');
  }
  if (platform === 'win32') {
    // VBScript runs the command with a hidden window. Quotes are doubled inside a VBScript string.
    const line = argv.map((a) => `""${a.replace(/"/g, '""')}""`).join(' ');
    return `' Starts "onesetup watch" when you log in. Remove with "onesetup watch disable".\r\nCreateObject("WScript.Shell").Run "${line}", 0, False\r\n`;
  }
  if (platform === 'darwin') {
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      '<key>Label</key><string>dev.onesetup.watch</string>',
      `<key>ProgramArguments</key><array>${argv.map((a) => `<string>${xml(a)}</string>`).join('')}</array>`,
      '<key>RunAtLoad</key><true/>',
      '<key>ProcessType</key><string>Background</string>',
      '</dict></plist>',
      '',
    ].join('\n');
  }
  const exec = argv
    .map((a) => {
      const safe = a.replace(/%/g, '%%');
      return /[\s"'\\$`]/.test(safe) ? `"${safe.replace(/(["\\$`])/g, '\\$1')}"` : safe;
    })
    .join(' ');
  return ['[Desktop Entry]', 'Type=Application', `Name=${AUTOSTART_NAME}`, 'Comment=Keeps your AI agents in step', `Exec=${exec}`, 'NoDisplay=true', 'X-GNOME-Autostart-enabled=true', ''].join('\n');
}

/** Record the choice in `~/.agents/` so `init`, `sync`, and the desktop app know about it. */
function saveWatchSetting(globalRoot: string, enabled: boolean): void {
  if (!isInitialized(globalRoot)) return;
  const configPath = getConfigPath(globalRoot);
  const text = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null;
  const current = readJsonFile<{ memory?: unknown }>(configPath, {}).memory;
  if (isObject(current) && current.watch === enabled) return;
  atomicWriteFile(configPath, editJsonSection(text, configPath, { section: ['memory'], set: { watch: enabled }, remove: [] }));
}

/**
 * Read the current state of the background watcher, login autostart entry, config setting,
 * watched repositories, last sync report, and tail of `watch.log`.
 *
 * @param opts - Optional path overrides.
 * @returns Full `WatchStatus` snapshot.
 */
export function getWatchStatus(opts: PathResolveOptions = {}): WatchStatus {
  const resolved = resolve(opts);
  const { files } = resolved;
  const lease = activeLease(files.lease);
  const pid = lease?.pid ?? null;
  const status = readJsonFile<{ lastSync?: WatchSyncReport | null }>(files.status, {});
  const login = autostartPath(resolved);
  let logTail: string[] = [];
  try {
    logTail = fs.readFileSync(files.log, 'utf8').trimEnd().split('\n').slice(-40);
  } catch {
    // No log yet.
  }
  const config = readJsonFile<{ memory?: { watch?: unknown } }>(getConfigPath(resolved.globalRoot), {});
  return {
    running: pid !== null,
    pid,
    version: lease ? (lease.version ?? null) : null,
    atLogin: fs.existsSync(login),
    enabled: config.memory?.watch === true,
    loginEntry: login,
    lastSync: pid !== null || status.lastSync ? (status.lastSync ?? null) : null,
    workspaces: listWatchedWorkspaces(resolved),
    log: files.log,
    logTail,
  };
}

/**
 * Turn the background watcher on or off: on starts it now and at every login, off stops it and removes the login
 * entry. The choice is kept in `~/.agents/onesetup.config.json`.
 */
export function setWatchEnabled(enable: boolean, opts: WatchOptions = {}): WatchStatus {
  const resolved = resolve(opts);
  const login = autostartPath(resolved);
  if (enable) {
    if (!isInitialized(resolved.globalRoot)) throw new Error('The watcher syncs ~/.agents/, which does not exist yet. Run "onesetup init --scope global" first.');
    recordGlobalVersion(resolved.globalRoot, opts.version ?? getVersion());
    const command = opts.command ?? cliCommand(resolved.env, resolved.home);
    ensureDir(path.dirname(login));
    atomicWriteFile(login, autostartEntry(command, resolved.platform));
    saveWatchSetting(resolved.globalRoot, true);
    if (opts.startNow !== false) startBackgroundWatcher({ ...opts, command, replaceOlder: true });
  } else {
    fs.rmSync(login, { force: true });
    saveWatchSetting(resolved.globalRoot, false);
    stopBackgroundWatcher(opts);
  }
  return getWatchStatus(opts);
}

/** Keep the login entry pointing at the current command, for example after Node.js was updated. */
export function refreshAutostart(opts: WatchOptions = {}): void {
  const resolved = resolve(opts);
  const login = autostartPath(resolved);
  if (!fs.existsSync(login)) return;
  try {
    const wanted = autostartEntry(opts.command ?? cliCommand(resolved.env, resolved.home), resolved.platform);
    if (fs.readFileSync(login, 'utf8') !== wanted) atomicWriteFile(login, wanted);
  } catch {
    // A command that cannot be found now keeps the entry it had.
  }
}

/**
 * Refreshes any existing login autostart entry to point at the current Onesetup command and
 * restarts a running background watcher when its recorded version is older (or unversioned).
 *
 * Refuses to downgrade when `~/.agents/.state/version.json` already records a newer version, and
 * stays a no-op in uninitialized home directories with no login entry or active watcher.
 */
export async function upgradeWatcher(
  opts: WatchOptions & { waitMs?: number } = {}
): Promise<{ upgradedAutostart: boolean; restartedWatcher: boolean }> {
  const resolved = resolve(opts);
  const { files } = resolved;
  const ownVersion = opts.version ?? getVersion();
  if (newerVersionInstalled(files, ownVersion)) return { upgradedAutostart: false, restartedWatcher: false };

  let upgradedAutostart = false;
  const login = autostartPath(resolved);
  if (fs.existsSync(login)) {
    try {
      const wanted = autostartEntry(opts.command ?? cliCommand(resolved.env, resolved.home), resolved.platform);
      if (fs.readFileSync(login, 'utf8') !== wanted) {
        atomicWriteFile(login, wanted);
        upgradedAutostart = true;
      }
    } catch {
      // A command that cannot be resolved keeps the existing login entry.
    }
  }

  let restartedWatcher = false;
  const running = activeLease(files.lease);
  if (running && isOlderVersion(running.version, ownVersion)) {
    stopBackgroundWatcher(opts);
    const deadline = Date.now() + (opts.waitMs ?? 2500);
    while (activeLease(files.lease)?.token === running.token && Date.now() < deadline) {
      await delay(50);
    }
    startBackgroundWatcher({ ...opts, replaceOlder: true });
    restartedWatcher = true;
  }

  if ((upgradedAutostart || restartedWatcher || isInitialized(resolved.globalRoot)) && fs.existsSync(resolved.globalRoot) && isInitialized(resolved.globalRoot)) {
    recordGlobalVersion(resolved.globalRoot, ownVersion);
  }
  return { upgradedAutostart, restartedWatcher };
}
