/**
 * `onesetup watch`: keep every agent in step while you work. It notices when an agent writes to its memory, or when
 * you change a file in `~/.agents/`, and runs a sync. In the background it starts when you log in.
 */
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfigPath, isInitialized } from '../core/canonical.js';
import { findExecutable } from '../core/exec.js';
import { atomicWriteFile, ensureDir, isSameLocation } from '../core/fs-utils.js';
import { editJsonSection, isObject, readJsonFile } from '../core/jsonc.js';
import { claudeProjectDirs } from '../core/memory.js';
import { projectMemoryPaths } from '../core/memory-sync.js';
import { envDir, getClientPaths } from '../core/paths.js';
import type { PathResolveOptions, WatchOptions, WatchStatus } from '../types.js';
import { runSync } from './sync.js';

/** How long to wait after the last change before syncing, so a burst of writes is one sync. */
const SETTLE_MS = 1500;
/** Changes that the file system does not report, such as on network drives, are still found this often. */
const POLL_MS = 15_000;
const CONTROL_MS = 250;
const HEARTBEAT_MS = 2_000;
const LEASE_MS = 60_000;
const MAX_LOG_BYTES = 512 * 1024;
const AUTOSTART_NAME = 'Onesetup watch';

interface WatchFiles {
  dir: string;
  lease: string;
  stop: string;
  status: string;
  log: string;
  workspaces: string;
}

function watchFiles(globalRoot: string): WatchFiles {
  const dir = path.join(globalRoot, '.state');
  return {
    dir,
    lease: path.join(dir, 'watch.lock'),
    stop: path.join(dir, 'watch.stop'),
    status: path.join(dir, 'watch.json'),
    log: path.join(dir, 'watch.log'),
    workspaces: path.join(dir, 'workspaces.json'),
  };
}

function resolve(opts: PathResolveOptions): Required<PathResolveOptions> & { globalRoot: string; files: WatchFiles } {
  const home = opts.home ?? os.homedir();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const workspace = opts.workspace ?? process.cwd();
  const globalRoot = getClientPaths({ home, platform, env, workspace }).canonical.globalRoot;
  return { home, platform, env, workspace, globalRoot, files: watchFiles(globalRoot) };
}

/** Whether a process is still running. Signal 0 only checks. */
function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

interface WatchLease {
  pid: number;
  token: string;
}

function readLease(file: string): WatchLease | null {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isObject(value) && typeof value.pid === 'number' && Number.isInteger(value.pid) &&
      typeof value.token === 'string' && value.token.length > 0 ? { pid: value.pid, token: value.token } : null;
  } catch {
    return null;
  }
}

function activeLease(file: string): WatchLease | null {
  const lease = readLease(file);
  const modified = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  return lease && modified !== undefined && Date.now() - modified < LEASE_MS && isAlive(lease.pid) ? lease : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Repositories to watch

/** Repositories whose memory and setup the watcher keeps in step, besides the global setup. */
export function listWatchedWorkspaces(opts: PathResolveOptions = {}): string[] {
  const { files } = resolve(opts);
  const raw = readJsonFile<{ workspaces?: unknown }>(files.workspaces, {}).workspaces;
  return Array.isArray(raw) ? raw.filter((w): w is string => typeof w === 'string' && isInitialized(path.join(w, '.agents'))) : [];
}

/** Add a repository to the watcher, or take it off. Only repositories that use Onesetup are added. */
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

/** Folders and files whose change means a sync is due: the canonical setup, and every store of memory. */
export function watchedPaths(opts: PathResolveOptions = {}): string[] {
  const { home, platform, env, globalRoot } = resolve(opts);
  const paths = getClientPaths({ home, platform, env, workspace: home });
  const hermes = paths.hermes.global;
  const oc = paths.openclaw.global;
  const out = [
    globalRoot,
    path.join(globalRoot, 'memory'),
    path.join(globalRoot, 'memory', 'daily'),
    path.join(globalRoot, 'skills'),
    path.join(globalRoot, 'subagents'),
    path.join(hermes.home, 'memories'),
    hermes.soul,
    oc.workspace,
    oc.daily,
    paths.antigravity.global.rules,
    paths['gemini-cli'].global.rules,
  ];
  if (fs.existsSync(hermes.profiles)) {
    for (const name of fs.readdirSync(hermes.profiles)) out.push(path.join(hermes.profiles, name, 'memories'));
  }
  const claudeHome = path.dirname(paths['claude-code'].global.settings);
  for (const repo of listWatchedWorkspaces(opts)) {
    out.push(repo, path.join(repo, '.agents'), path.dirname(projectMemoryPaths(path.join(repo, '.agents')).memory), ...claudeProjectDirs(claudeHome, repo));
  }
  return [...new Set(out)];
}

/** A fingerprint of everything watched: names, sizes, and times, but not contents. */
export function watchSignature(paths: readonly string[]): string {
  const hash = createHash('sha256');
  for (const p of paths) {
    const st = fs.statSync(p, { throwIfNoEntry: false });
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
      const child = fs.statSync(path.join(p, name), { throwIfNoEntry: false });
      hash.update(`${p}\0${name}\0${child?.size ?? -1}\0${child?.mtimeMs ?? -1}\n`);
    }
  }
  return hash.digest('hex');
}

// ---------------------------------------------------------------------------------------------------------------
// Syncing

export interface WatchSyncReport {
  at: string;
  changes: string[];
  conflicts: string[];
  error: string | null;
}

/** One round: the global setup, and each watched repository with its own setup and memory. */
export function syncEverything(opts: PathResolveOptions = {}): WatchSyncReport {
  const { home, platform, env, globalRoot } = resolve(opts);
  const report: WatchSyncReport = { at: new Date().toISOString(), changes: [], conflicts: [], error: null };
  const errors: string[] = [];
  const run = (workspace: string, scope: 'global' | 'all'): void => {
    try {
      const result = runSync({ scope, home, platform, env, workspace, quiet: true });
      report.changes.push(...result.changes);
      report.conflicts.push(...result.conflicts);
    } catch (err) {
      errors.push(`${workspace === home ? 'global' : workspace}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  if (isInitialized(globalRoot)) run(home, 'global');
  for (const repo of listWatchedWorkspaces(opts)) run(repo, 'all');
  report.error = errors.length > 0 ? errors.join('\n') : null;
  return report;
}

function appendLog(files: WatchFiles, line: string): void {
  try {
    ensureDir(files.dir);
    const size = fs.statSync(files.log, { throwIfNoEntry: false })?.size ?? 0;
    if (size > MAX_LOG_BYTES) {
      const kept = fs.readFileSync(files.log, 'utf8').slice(-MAX_LOG_BYTES / 2);
      fs.writeFileSync(files.log, kept.slice(kept.indexOf('\n') + 1), { mode: 0o600 });
    }
    fs.appendFileSync(files.log, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  } catch {
    // Logging must never stop the watcher.
  }
}

export interface Watcher {
  /** Sync now, as if something had changed. */
  trigger(): void;
  stop(): void;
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
      const dir = fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ? p : path.dirname(p);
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

  const sync = (): void => {
    if (running) return;
    if (retry) clearTimeout(retry);
    retry = null;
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
  listen();
  const poll = setInterval(() => {
    paths = watchedPaths(resolved);
    if (watchSignature(paths) !== signature) schedule();
  }, opts.pollMs ?? POLL_MS);

  return {
    trigger: () => {
      signature = '';
      schedule();
    },
    stop: () => {
      clearInterval(poll);
      if (timer) clearTimeout(timer);
      if (retry) clearTimeout(retry);
      for (const w of watchers.splice(0)) w.close();
    },
  };
}

/** Run in the foreground, or as the background process, holding the lock so only one watcher runs. */
export function runWatchLoop(opts: WatchOptions = {}): Watcher {
  const { files } = resolve(opts);
  ensureDir(files.dir);
  const other = activeLease(files.lease);
  if (other) throw new Error(`The watcher is already running (process ${other.pid}). Stop it with "onesetup watch stop".`);
  const existing = fs.statSync(files.lease, { throwIfNoEntry: false });
  if (existing && (readLease(files.lease) || Date.now() - existing.mtimeMs >= LEASE_MS)) fs.rmSync(files.lease, { force: true });
  const token = randomUUID();
  fs.writeFileSync(files.lease, JSON.stringify({ pid: process.pid, token }), { mode: 0o600, flag: 'wx' });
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

/** How to run `onesetup`: this Node.js with this script, or the installed command when this is not Node.js. */
export function cliCommand(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): { file: string; args: string[] } {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'onesetup.js');
  if (!process.versions.electron && fs.existsSync(script)) return { file: process.execPath, args: [script] };
  const installed = findExecutable('onesetup', env, home);
  if (!installed) throw new Error('The "onesetup" command is not installed. Install the command-line tool first.');
  return { file: installed, args: [] };
}

/** Start the watcher as a background process. Does nothing when one is already running. */
export function startBackgroundWatcher(opts: WatchOptions = {}): number {
  const { files, env, home } = resolve(opts);
  const running = activeLease(files.lease);
  if (running) return running.pid;
  const { file, args } = opts.command ?? cliCommand(env, home);
  const batch = /\.(?:bat|cmd)$/i.test(file);
  const child = spawn(batch ? `"${file}" watch --background` : file, batch ? [] : [...args, 'watch', '--background'], {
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

const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The login entry for a command. Each system has its own way of starting a program without a window. */
export function autostartEntry(command: { file: string; args: string[] }, platform: NodeJS.Platform): string {
  const argv = [command.file, ...command.args, 'watch', '--background'];
  if (platform === 'win32') {
    // VBScript runs the command with a hidden window. Quotes are doubled inside a VBScript string.
    const line = argv.map((a) => `""${a}""`).join(' ');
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
  const exec = argv.map((a) => (/[\s"'\\$`]/.test(a) ? `"${a.replace(/(["\\$`])/g, '\\$1')}"` : a)).join(' ');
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

export function getWatchStatus(opts: PathResolveOptions = {}): WatchStatus {
  const resolved = resolve(opts);
  const { files } = resolved;
  const pid = activeLease(files.lease)?.pid ?? null;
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
    const command = opts.command ?? cliCommand(resolved.env, resolved.home);
    ensureDir(path.dirname(login));
    atomicWriteFile(login, autostartEntry(command, resolved.platform));
    saveWatchSetting(resolved.globalRoot, true);
    if (opts.startNow !== false) startBackgroundWatcher({ ...opts, command });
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
