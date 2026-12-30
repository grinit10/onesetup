import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getVersion, KEEP_RUNNING, runCli } from '../../src/cli.js';
import {
  autostartEntry,
  autostartPath,
  cliCommand,
  getWatchStatus,
  listWatchedWorkspaces,
  recordGlobalVersion,
  refreshAutostart,
  runWatchLoop,
  setWatchedWorkspace,
  setWatchEnabled,
  startBackgroundWatcher,
  startWatcher,
  stopBackgroundWatcher,
  syncEverything,
  upgradeWatcher,
  watchedPaths,
  watchSignature,
} from '../../src/commands/watch.js';
import { addCommandStub, createSandbox, HERMES_DIR as HERMES_ROOT } from '../helpers.js';

function captureLogs(t: test.TestContext) {
  const out: string[] = [];
  const warn: string[] = [];
  const err: string[] = [];
  t.mock.method(console, 'log', (...args: unknown[]) => out.push(args.map(String).join(' ')));
  t.mock.method(console, 'warn', (...args: unknown[]) => warn.push(args.map(String).join(' ')));
  t.mock.method(console, 'error', (...args: unknown[]) => err.push(args.map(String).join(' ')));
  return { out, warn, err };
}

test('watch helpers cover workspaces, signatures, syncEverything, autostart, cliCommand, and background control', (t) => {
  const s = createSandbox(t);
  captureLogs(t);

  // Workspaces list & mutation
  assert.deepEqual(listWatchedWorkspaces(s.opts), []);
  s.write('.agents/.state/workspaces.json', { workspaces: 'invalid' });
  assert.deepEqual(listWatchedWorkspaces(s.opts), []);
  assert.deepEqual(setWatchedWorkspace(s.home, true, s.opts), []);
  assert.deepEqual(setWatchedWorkspace(s.repo, true, s.opts), []);

  s.write('code/repo/.agents/onesetup.config.json', { clients: ['claude-code'] });
  assert.deepEqual(setWatchedWorkspace(s.repo, true, s.opts), [path.resolve(s.repo)]);
  assert.deepEqual(listWatchedWorkspaces(s.opts), [path.resolve(s.repo)]);

  // watchedPaths includes Hermes profiles and Claude project dirs
  s.write(`${HERMES_ROOT}/profiles/work/memories/MEMORY.md`, 'm');
  const slug = path.resolve(s.repo).replace(/[^a-zA-Z0-9]/g, '-');
  fs.mkdirSync(path.join(s.home, '.claude', 'projects', slug, 'memory'), { recursive: true });
  const wp = watchedPaths(s.opts);
  assert.ok(wp.some((p) => p.includes('profiles')));
  assert.ok(wp.some((p) => p.includes(slug)));

  // watchSignature: missing, file, dir with ignored entries, unreadable dir, vanished child
  const sigDir = path.join(s.home, 'sig');
  s.write('sig/keep.txt', 'a');
  s.write('sig/temp.tmp', 'ignore');
  s.write('sig/a.lock', 'ignore');
  s.write('sig/.state/x', 'ignore');
  s.write('sig/.backups/x', 'ignore');
  const origReaddir = fs.readdirSync;
  const origStat = fs.statSync;
  const badDir = path.join(s.home, 'unreadable-dir');
  fs.mkdirSync(badDir, { recursive: true });
  const rdMock = t.mock.method(fs, 'readdirSync', (p: fs.PathLike, opts?: unknown) => {
    if (String(p) === badDir) throw new Error('EACCES');
    return (origReaddir as (...a: unknown[]) => unknown)(p, opts);
  });
  const stMock = t.mock.method(fs, 'statSync', (p: fs.PathLike, opts?: unknown) => {
    if (String(p).endsWith('keep.txt')) return undefined;
    return (origStat as (...a: unknown[]) => unknown)(p, opts);
  });
  try {
    const sig = watchSignature([path.join(s.home, 'missing'), path.join(s.home, '.agents/.state/workspaces.json'), sigDir, badDir]);
    assert.equal(sig.length, 64);
  } finally {
    rdMock.mock.restore();
    stMock.mock.restore();
  }

  // syncEverything: initialized global + repo + error cases
  assert.equal(syncEverything(s.opts).error, null);
  s.write('.agents/onesetup.config.json', { clients: ['claude-code'] });
  s.write('.agents/AGENTS.md', '# Global\n');
  s.write('.claude/settings.json', '{broken');
  s.write('code/repo/.claude/settings.json', '{broken');
  const errReport = syncEverything(s.opts);
  assert.ok(errReport.error && errReport.error.includes('global:') && errReport.error.includes(s.repo));
  s.write('.claude/settings.json', '{}');
  s.write('code/repo/.claude/settings.json', '{}');
  assert.equal(syncEverything(s.opts).error, null);

  s.write('.claude/CLAUDE.md', 'A local global instruction.');
  s.write('code/repo/AGENTS.md', '# Project rules\n');
  s.write('code/repo/CLAUDE.md', 'A local project instruction.');
  const grouped = syncEverything(s.opts).conflictGroups;
  assert.deepEqual(grouped.map(({ workspace, messages }) => [workspace, messages.length]), [[null, 1], [path.resolve(s.repo), 1]]);
  assert.match(grouped[1]?.messages[0] ?? '', /\[workspace\].*CLAUDE\.md/);

  // Remove workspace
  assert.deepEqual(setWatchedWorkspace(s.repo, false, s.opts), []);

  // autostartPath & autostartEntry across win32, darwin, linux
  assert.match(autostartPath({ home: s.home, platform: 'win32', env: {} }), /Onesetup watch\.vbs$/);
  assert.match(autostartPath({ home: s.home, platform: 'win32', env: { APPDATA: path.join(s.home, 'Roam') } }), /Roam/);
  assert.match(autostartPath({ home: s.home, platform: 'darwin', env: {} }), /dev\.onesetup\.watch\.plist$/);
  assert.match(autostartPath({ home: s.home, platform: 'linux', env: {} }), /onesetup-watch\.desktop$/);
  assert.match(autostartPath({ home: s.home, platform: 'linux', env: { XDG_CONFIG_HOME: '/cfg' } }), /cfg/);
  assert.ok(autostartPath());

  assert.match(autostartEntry({ file: 'node', args: ['a.js'] }, 'win32'), /WScript\.Shell/);
  assert.match(autostartEntry({ file: 'node', args: ['a&b<c>'] }, 'darwin'), /a&amp;b&lt;c&gt;/);
  assert.match(autostartEntry({ file: '/usr/bin/node', args: ['my "arg"'] }, 'linux'), /Exec=\/usr\/bin\/node "my \\"arg\\""/);

  // cliCommand: normal, electron fallback found, electron fallback missing
  const defaultCmd = cliCommand();
  assert.equal(defaultCmd.file, process.execPath);
  const origElectron = process.versions.electron;
  Object.defineProperty(process.versions, 'electron', { value: '30.0.0', configurable: true });
  const binDir = addCommandStub(s, 'onesetup');
  try {
    assert.equal(cliCommand({ PATH: binDir }, s.home).file, path.join(binDir, process.platform === 'win32' ? 'onesetup.cmd' : 'onesetup'));
    assert.throws(() => cliCommand({ PATH: '' }, s.home), /not installed/);
  } finally {
    if (origElectron === undefined) delete (process.versions as Record<string, unknown>).electron;
    else Object.defineProperty(process.versions, 'electron', { value: origElectron, configurable: true });
  }

  // setWatchEnabled, startBackgroundWatcher, stopBackgroundWatcher, getWatchStatus, refreshAutostart
  const sUninit = createSandbox(t);
  assert.throws(() => setWatchEnabled(true, sUninit.opts), /does not exist yet/);
  assert.equal(stopBackgroundWatcher(sUninit.opts), false);

  let spawnPid: number | undefined = 4242;
  const spawnMock = t.mock.method(childProcess, 'spawn', () => ({
    pid: spawnPid,
    on: (_ev: string, cb: () => void) => cb(),
    unref: () => undefined,
  }) as unknown as ReturnType<typeof childProcess.spawn>);

  // Non-batch & batch startBackgroundWatcher + pid undefined fallback
  assert.equal(startBackgroundWatcher({ ...s.opts, command: { file: path.join(binDir, 'onesetup.cmd'), args: [] } }), 4242);
  spawnPid = undefined;
  assert.equal(startBackgroundWatcher({ ...s.opts, command: { file: process.execPath, args: ['x.js'] } }), 0);

  // Active lease causes startBackgroundWatcher to return existing pid and stopBackgroundWatcher to write stop file
  s.write('.agents/.state/watch.lock', { pid: process.pid, token: 'tok-1' });
  assert.equal(startBackgroundWatcher(s.opts), process.pid);
  assert.equal(stopBackgroundWatcher(s.opts), true);

  // EPERM on process.kill counts as alive; invalid shape, invalid pid (0), and ESRCH count as dead
  const killMock = t.mock.method(process, 'kill', () => {
    throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
  });
  assert.equal(getWatchStatus({ home: s.home }).running, true);
  killMock.mock.restore();
  s.write('.agents/.state/watch.lock', { pid: 1.5, token: '' });
  assert.equal(getWatchStatus(s.opts).running, false);
  s.write('.agents/.state/watch.lock', { pid: 0, token: 'tok-0' });
  assert.equal(getWatchStatus(s.opts).running, false);
  s.write('.agents/.state/watch.lock', { pid: 99999999, token: 'tok-dead' });
  assert.equal(getWatchStatus(s.opts).running, false);
  fs.unlinkSync(path.join(s.home, '.agents', '.state', 'watch.lock'));

  // saveWatchSetting when ~/.agents/ is initialized (AGENTS.md) but onesetup.config.json does not exist yet
  const sNoCfg = createSandbox(t);
  sNoCfg.write('.agents/AGENTS.md', '# Only rules\n');
  setWatchEnabled(true, { ...sNoCfg.opts, startNow: false });
  assert.ok(fs.existsSync(path.join(sNoCfg.home, '.agents', 'onesetup.config.json')));

  // setWatchEnabled on (startNow false & true), idempotent saveWatchSetting, refreshAutostart, off
  const enabled = setWatchEnabled(true, { ...s.opts, startNow: false });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.atLogin, true);
  // Second enable hits saveWatchSetting early return (current.watch === enabled)
  setWatchEnabled(true, { ...s.opts, startNow: true });
  // refreshAutostart: unchanged -> no rewrite; changed -> rewrite; error -> caught
  refreshAutostart(s.opts);
  refreshAutostart({ ...s.opts, command: { file: 'other-node', args: [] } });
  Object.defineProperty(process.versions, 'electron', { value: '30.0.0', configurable: true });
  try {
    refreshAutostart({ ...s.opts, env: { PATH: '' } });
  } finally {
    delete (process.versions as Record<string, unknown>).electron;
  }

  // getWatchStatus with logTail and lastSync
  s.write('.agents/.state/watch.log', 'line1\nline2\n');
  s.write('.agents/.state/watch.json', { lastSync: { at: '2026-12-12T00:00:00Z', changes: [], conflicts: [], error: null } });
  const st = getWatchStatus(s.opts);
  assert.equal(st.logTail.length, 2);
  assert.ok(st.lastSync);

  // Disable removes login entry
  const disabled = setWatchEnabled(false, s.opts);
  assert.equal(disabled.atLogin, false);
  refreshAutostart(s.opts); // absent login entry early return
  // saveWatchSetting early return when uninitialized
  setWatchEnabled(false, sUninit.opts);

  spawnMock.mock.restore();
});

test('startWatcher and runWatchLoop cover timers, fs.watch callbacks, log rotation, retries, lease takeover, and exit', (t) => {
  const s = createSandbox(t);
  captureLogs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

  s.write('.agents/onesetup.config.json', { clients: ['claude-code'] });
  s.write('.agents/AGENTS.md', '# Global\n');
  s.write('.claude/CLAUDE.md', 'Hand-written conflict\n');
  // Oversized log to hit appendLog rotation branch
  s.write('.agents/.state/watch.log', 'x'.repeat(520 * 1024) + '\nlast\n');

  let watchCallback: (() => void) | null = null;
  let watchCount = 0;
  const watchMock = t.mock.method(fs, 'watch', (_dir: fs.PathLike, _opts: unknown, cb: () => void) => {
    watchCount += 1;
    if (watchCount === 2) throw new Error('ENOSPC');
    watchCallback = cb;
    return {
      on: (_ev: string, errCb: () => void) => errCb(),
      close: () => undefined,
    } as unknown as fs.FSWatcher;
  });

  // Trigger error + changes + conflicts + retry + poll + fs.watch + watchedPaths change
  s.write('.claude/settings.json', '{broken');
  let syncCalls = 0;
  let lastSeenError: string | null = null;
  const watcher = startWatcher({ ...s.opts, quiet: false, pollMs: 5000 }, (rep) => {
    syncCalls += 1;
    lastSeenError = rep.error;
    // Create a Hermes profile on first sync so watchedPaths changes and re-calls listen()
    if (syncCalls === 1) {
      s.write(`${HERMES_ROOT}/profiles/p1/memories/MEMORY.md`, 'hi');
    }
  });
  assert.equal(syncCalls, 1);
  assert.ok(lastSeenError);

  // Stop a fresh erroring watcher immediately while its retry timer is active (hits clearTimeout(retry))
  const wRetryStop = startWatcher({ ...s.opts, quiet: true, pollMs: 5000 });
  wRetryStop.stop();

  // Fix broken settings and add an MCP server so retry sync has real changes + conflicts
  s.write('.claude/settings.json', '{}');
  s.write('.agents/mcp.json', { version: 1, servers: { demo: { command: 'node' } } });
  t.mock.timers.tick(6000);
  assert.ok(syncCalls >= 2);

  // Invoke fs.watch callback twice to exercise timer clearTimeout + settle callback
  assert.ok(watchCallback);
  (watchCallback as () => void)();
  s.write('.agents/AGENTS.md', '# Global updated\n');
  (watchCallback as () => void)();
  t.mock.timers.tick(1500);

  // Poll interval sees change and schedules
  s.write('.agents/AGENTS.md', '# Global poll\n');
  t.mock.timers.tick(5000);
  t.mock.timers.tick(1500);

  // Stop while timer is pending
  watcher.trigger();
  watcher.stop();

  // Hit writeStatus catch and appendLog catch by replacing status/log paths with directories
  const sErr = createSandbox(t);
  sErr.write('.agents/onesetup.config.json', { clients: ['claude-code'] });
  fs.mkdirSync(path.join(sErr.home, '.agents', '.state', 'watch.log'), { recursive: true });
  fs.mkdirSync(path.join(sErr.home, '.agents', '.state', 'watch.json'), { recursive: true });
  const wErr = startWatcher({ ...sErr.opts, quiet: true });
  wErr.stop();

  // Hit `if (running) return;` inside sync() by calling trigger() + tick(1500) directly inside onSync
  let reentered = false;
  const wReenter: ReturnType<typeof startWatcher> = startWatcher({ ...sErr.opts, quiet: true, pollMs: 60_000 }, () => {
    if (!reentered && syncCalls >= 100) {
      reentered = true;
      wReenter.trigger();
      t.mock.timers.tick(1500);
    }
  });
  syncCalls = 100;
  wReenter.trigger();
  t.mock.timers.tick(1500);
  wReenter.stop();

  // runWatchLoop: unreadable old lease removed, heartbeat runs, duplicate loop throws, stop file triggers exit, lease takeover triggers exit, startWatcher failure cleans lease
  const sLoop = createSandbox(t);
  sLoop.write('.agents/onesetup.config.json', { clients: ['claude-code'] });
  const oldLock = path.join(sLoop.home, '.agents', '.state', 'watch.lock');
  sLoop.write('.agents/.state/watch.lock', '{corrupt');
  fs.utimesSync(oldLock, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
  const exitCodes: number[] = [];
  const exitMock = t.mock.method(process, 'exit', (code?: number) => {
    exitCodes.push(code ?? 0);
    return undefined as never;
  });

  runWatchLoop({ ...sLoop.opts, quiet: true });
  assert.throws(() => runWatchLoop({ ...sLoop.opts, quiet: true }), /already running/);
  // Advance past HEARTBEAT_MS (2000ms) so control interval updates lease mtime and also hits now - heartbeat < HEARTBEAT_MS
  t.mock.timers.tick(250);
  t.mock.timers.tick(250);
  t.mock.timers.tick(2000);
  // Request stop -> control interval calls exit()
  assert.equal(stopBackgroundWatcher(sLoop.opts), true);
  t.mock.timers.tick(250);
  assert.equal(exitCodes.length, 1);

  // Lease takeover triggers exit()
  const loop2 = runWatchLoop({ ...sLoop.opts, quiet: true });
  const exitsBeforeTakeover = exitCodes.length;
  sLoop.write('.agents/.state/watch.lock', { pid: process.pid, token: 'other-owner' });
  t.mock.timers.tick(250);
  // The takeover must make this watcher exit. Count from the value before the takeover: the total has come out
  // one higher on macOS and Linux than on Windows, so the absolute count is not a reliable check.
  assert.ok(exitCodes.length > exitsBeforeTakeover, 'a lease takeover should make the watcher exit');
  loop2.stop();

  // Clean manual stop removes lease
  fs.rmSync(oldLock, { force: true });
  const loop3 = runWatchLoop({ ...sLoop.opts, quiet: true });
  loop3.stop();
  assert.equal(fs.existsSync(oldLock), false);

  // startWatcher throwing inside runWatchLoop cleans up lease (throw from readdirSync inside watchedPaths)
  const profDir = path.join(sLoop.home, HERMES_ROOT, 'profiles');
  fs.mkdirSync(profDir, { recursive: true });
  const loopRdOrig = fs.readdirSync;
  const loopRdMock = t.mock.method(fs, 'readdirSync', (p: fs.PathLike, opts?: unknown) => {
    if (String(p) === profDir) throw new Error('boom during startWatcher');
    return (loopRdOrig as (...a: unknown[]) => unknown)(p, opts);
  });
  try {
    assert.throws(() => runWatchLoop({ ...sLoop.opts, quiet: true }), /boom during startWatcher/);
    assert.equal(fs.existsSync(oldLock), false);
  } finally {
    loopRdMock.mock.restore();
  }

  exitMock.mock.restore();
  watchMock.mock.restore();
  t.mock.timers.reset();
});

test('runCli and bin/onesetup.ts dispatch every command, option, error, and KEEP_RUNNING behavior', (t) => {
  const s = createSandbox(t);
  const logs = captureLogs(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

  const spawnMock = t.mock.method(childProcess, 'spawn', () => ({
    pid: 5555,
    on: () => undefined,
    unref: () => undefined,
  }) as unknown as ReturnType<typeof childProcess.spawn>);
  const watchMock = t.mock.method(fs, 'watch', () => ({
    on: () => undefined,
    close: () => undefined,
  }) as unknown as fs.FSWatcher);

  // getVersion: normal, missing version field, missing package.json at root
  assert.match(getVersion(), /^\d+\.\d+\.\d+/);
  const noVerDir = path.join(s.home, 'no-ver');
  s.write('no-ver/package.json', {});
  assert.equal(getVersion(noVerDir), 'unknown');
  assert.equal(getVersion(path.parse(os.tmpdir()).root), 'unknown');

  // Use s.home as HOME/USERPROFILE for runCli calls (since runCli uses os.homedir())
  const origHome = process.env.HOME;
  const origProfile = process.env.USERPROFILE;
  process.env.HOME = s.home;
  process.env.USERPROFILE = s.home;

  try {
    assert.equal(runCli(['--help']), 0);
    assert.equal(runCli(['--version']), 0);
    assert.equal(runCli(['detect', '--workspace', s.repo]), 0);
    assert.equal(runCli(['init', '--scope', 'global', '--no-watch', '--workspace', s.repo]), 0);
    assert.equal(runCli(['init', '--scope', 'workspace', '--import', '--no-watch', '--workspace', s.repo]), 0);
    assert.equal(runCli(['sync', '--workspace', s.repo]), 0);
    assert.equal(runCli(['check', '--workspace', s.repo]), 0);
    assert.equal(runCli(['sync', '--diff', '--workspace', s.repo]), 0);
    assert.equal(runCli(['memory', '--workspace', s.repo]), 0);
    assert.equal(runCli(['doctor', '--workspace', s.repo]), 0);
    assert.equal(runCli(['audit', '--workspace', s.repo]), 0);

    // restore --list (all & global), restore without explicit scope throws, restore with --scope & --id
    assert.equal(runCli(['restore', '--list', '--workspace', s.repo]), 0);
    assert.equal(runCli(['restore', '--list', '--scope', 'global', '--workspace', s.repo]), 0);
    assert.throws(() => runCli(['restore', '--workspace', s.repo]), /Choose what to restore/);
    assert.equal(runCli(['restore', '--scope', 'global', '--diff', '--workspace', s.repo]), 0);
    const backupId = fs.readdirSync(path.join(s.home, '.agents', '.backups')).find((n) => n !== '.gitignore')!;
    assert.equal(runCli(['restore', '--scope', 'global', '--id', backupId, '--diff', '--workspace', s.repo]), 0);

    // handoff subcommands: status, sessions, init, auto status/on/off/invalid
    assert.equal(runCli(['handoff', 'status', '--workspace', s.repo]), 0);
    assert.equal(runCli(['handoff', 'sessions', '--workspace', s.repo]), 0);
    assert.equal(runCli(['handoff', 'init', '--workspace', s.repo]), 0);
    assert.equal(runCli(['handoff', 'auto', '--workspace', s.repo]), 0);
    const binDir = addCommandStub(s, 'onesetup');
    const origPath = process.env.PATH;
    process.env.PATH = binDir;
    try {
      assert.equal(runCli(['handoff', 'auto', 'on', '--workspace', s.repo]), 0);
      assert.equal(runCli(['handoff', 'auto', 'off', '--workspace', s.repo]), 0);
    } finally {
      if (origPath !== undefined) process.env.PATH = origPath;
    }
    assert.throws(() => runCli(['handoff', 'auto', 'bogus', '--workspace', s.repo]), /Unknown option "bogus"/);

    // switch: non-interactive and interactive (mocked isTTY)
    assert.equal(runCli(['switch', 'codex', '--no-sync', '--no-open', '--workspace', s.repo]), 0);
    const origInTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    const origOutTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    try {
      assert.equal(runCli(['switch', 'codex', '--no-sync', '--diff', '--workspace', s.repo]), 0);
    } finally {
      if (origInTty) Object.defineProperty(process.stdin, 'isTTY', origInTty);
      if (origOutTty) Object.defineProperty(process.stdout, 'isTTY', origOutTty);
    }

    // watch subcommands: status, enable, disable, start, stop, add (uninit throws + init ok), remove, run (foreground & background), unknown throws
    assert.equal(runCli(['watch', 'status', '--workspace', s.repo]), 0);
    assert.equal(runCli(['watch', 'enable', '--workspace', s.repo]), 0);
    assert.equal(runCli(['watch', 'start', '--workspace', s.repo]), 0);
    assert.equal(runCli(['watch', 'stop', '--workspace', s.repo]), 0);
    assert.equal(runCli(['watch', 'disable', '--workspace', s.repo]), 0);
    const uninitDir = path.join(s.home, 'no-setup-repo');
    fs.mkdirSync(uninitDir, { recursive: true });
    assert.throws(() => runCli(['watch', 'add', '--workspace', uninitDir]), /does not use Onesetup yet/);
    assert.equal(runCli(['watch', 'add', '--workspace', s.repo]), 0);
    assert.equal(runCli(['watch', 'remove', '--workspace', s.repo]), 0);
    assert.throws(() => runCli(['watch', 'bogus', '--workspace', s.repo]), /Unknown option "bogus"/);

    // Watch status with running lease, clean lastSync, and error lastSync, plus stop when running
    s.write('.agents/.state/watch.lock', { pid: process.pid, token: 'cli-tok', version: '9.8.7' });
    s.write('.agents/.state/watch.json', { lastSync: { at: '2026-12-12T00:00:00Z', changes: [], conflicts: [], error: null } });
    assert.equal(runCli(['watch', 'status', '--workspace', s.repo]), 0);
    assert.match(logs.out.join('\n'), new RegExp(`running \\(process ${process.pid}, v9\\.8\\.7\\)`));
    assert.equal(runCli(['watch', 'stop', '--workspace', s.repo]), 0);
    fs.rmSync(path.join(s.home, '.agents', '.state', 'watch.lock'), { force: true });
    s.write('.agents/.state/watch.json', { lastSync: { at: '2026-12-12T00:00:00Z', changes: [], conflicts: [], error: 'disk full' } });
    assert.equal(runCli(['watch', 'status', '--workspace', s.repo]), 0);
    assert.match(logs.out.join('\n'), /with an error: disk full/);

    // Watch run returns KEEP_RUNNING (-1) in both foreground and background modes (mock process.exit so control timer won't exit worker)
    const cliExitMock = t.mock.method(process, 'exit', () => undefined as never);
    try {
      assert.equal(runCli(['watch', 'run', '--workspace', s.repo]), KEEP_RUNNING);
      stopBackgroundWatcher({ home: s.home, workspace: s.repo });
      t.mock.timers.tick(250);
      fs.rmSync(path.join(s.home, '.agents', '.state', 'watch.lock'), { force: true });
      assert.equal(runCli(['watch', 'run', '--background', '--workspace', s.repo]), KEEP_RUNNING);
      stopBackgroundWatcher({ home: s.home, workspace: s.repo });
      t.mock.timers.tick(250);
      fs.rmSync(path.join(s.home, '.agents', '.state', 'watch.lock'), { force: true });
    } finally {
      cliExitMock.mock.restore();
    }

    // Unknown command throws
    assert.throws(() => runCli(['does-not-exist']), /Unknown command/);

    // Default argv call
    const origArgv = process.argv;
    process.argv = [process.execPath, 'onesetup', '--version'];
    try {
      assert.equal(runCli(), 0);
    } finally {
      process.argv = origArgv;
    }
  } finally {
    if (origHome !== undefined) process.env.HOME = origHome;
    if (origProfile !== undefined) process.env.USERPROFILE = origProfile;
    t.mock.timers.reset();
    watchMock.mock.restore();
    spawnMock.mock.restore();
  }

  // Test src/bin/onesetup.ts entry point (exit 0, exit 1 on command failure, catch error, and KEEP_RUNNING branch)
  const binScript = path.resolve('.test-build/src/bin/onesetup.js');
  const childEnv: NodeJS.ProcessEnv = { ...process.env, HOME: s.home, USERPROFILE: s.home };
  assert.equal(spawnSync(process.execPath, [binScript, '--version'], { env: childEnv, encoding: 'utf8' }).status, 0);
  const badRes = spawnSync(process.execPath, [binScript, 'not-a-command'], { env: childEnv, encoding: 'utf8' });
  assert.equal(badRes.status, 1);
  assert.match(badRes.stderr, /onesetup error:/);

  // Non-zero finite exit code (doctor with broken config returns 1)
  s.write('.agents/mcp.json', '{broken');
  assert.equal(spawnSync(process.execPath, [binScript, 'doctor', '--workspace', s.repo], { env: childEnv, encoding: 'utf8' }).status, 1);

  // KEEP_RUNNING branch in bin/onesetup.ts: start `watch --background` in a subprocess and stop it cleanly via watch.stop
  s.write('.agents/mcp.json', { version: 1, servers: {} });
  fs.rmSync(path.join(s.home, '.agents', '.state', 'watch.lock'), { force: true });
  fs.rmSync(path.join(s.home, '.agents', '.state', 'watch.stop'), { force: true });
  const keepChild = childProcess.spawn(process.execPath, [binScript, 'watch', '--background', '--workspace', s.repo], {
    env: childEnv,
    stdio: 'ignore',
  });
  return new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + 8000;
    const poll = setInterval(() => {
      if (stopBackgroundWatcher({ home: s.home, workspace: s.repo })) {
        clearInterval(poll);
      } else if (Date.now() > deadline) {
        clearInterval(poll);
        keepChild.kill();
        reject(new Error('Timed out waiting for background watch lease'));
      }
    }, 50);
    keepChild.once('exit', (code) => {
      clearInterval(poll);
      try {
        assert.equal(code, 0);
        resolve();
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });
});

test('watcher tracks version in watch.lock, blocks downgrades, and upgrades stale autostart and leases', async (t) => {
  const s = createSandbox(t);
  captureLogs(t);
  s.write('.agents/onesetup.config.json', { clients: ['codex'] });
  s.write('.agents/AGENTS.md', '# Global\n');

  const root = path.join(s.home, '.agents');
  assert.equal(recordGlobalVersion(root, '0.3.0'), '0.3.0');
  assert.equal(recordGlobalVersion(root, '0.3.3'), '0.3.3');
  assert.equal(recordGlobalVersion(root, '0.3.1'), '0.3.3');

  // Downgrade guard: runWatchLoop and startWatcher refuse to overwrite ~/.agents/ when a newer version owns it.
  assert.throws(() => runWatchLoop({ ...s.opts, version: '0.3.0', quiet: true }), /newer Onesetup v0\.3\.3/);
  const downgraded = startWatcher({ ...s.opts, version: '0.3.0', quiet: true });
  downgraded.stop();
  assert.match(s.read('.agents/.state/watch.log'), /Stopping watcher v0\.3\.0/);

  // getWatchStatus reports versioned and legacy unversioned leases.
  s.write('.agents/.state/watch.lock', { pid: process.pid, token: 'legacy-tok' });
  assert.equal(getWatchStatus(s.opts).version, null);
  s.write('.agents/.state/watch.lock', { pid: process.pid, token: 'old-tok', version: '0.3.0' });
  assert.equal(getWatchStatus(s.opts).version, '0.3.0');

  let spawned = 0;
  const spawnMock = t.mock.method(childProcess, 'spawn', () => {
    spawned += 1;
    return { pid: 5000 + spawned, on: () => undefined, unref: () => undefined } as unknown as ReturnType<typeof childProcess.spawn>;
  });
  try {
    // Same or newer version keeps the running PID even with replaceOlder.
    assert.equal(startBackgroundWatcher({ ...s.opts, version: '0.3.0', replaceOlder: true }), process.pid);
    assert.equal(spawned, 0);

    // Older lease is stopped and replaced when replaceOlder is set.
    assert.equal(startBackgroundWatcher({ ...s.opts, version: '0.3.3', replaceOlder: true }), 5001);
    assert.equal(spawned, 1);
    assert.equal(s.readJson('.agents/.state/watch.stop').token, 'old-tok');

    // upgradeWatcher skips when a newer version owns ~/.agents/.
    recordGlobalVersion(root, '9.9.9');
    const skipped = await upgradeWatcher({ ...s.opts, version: '0.3.3', waitMs: 50 });
    assert.deepEqual(skipped, { upgradedAutostart: false, restartedWatcher: false });

    // upgradeWatcher rewrites stale autostart and restarts an older watcher when current version is >= recorded.
    s.write('.agents/.state/version.json', { version: '0.3.0' });
    const login = autostartPath(s.opts);
    s.write(path.relative(s.home, login), 'old-portable-entry');
    const upgraded = await upgradeWatcher({ ...s.opts, version: '0.3.3', command: { file: process.execPath, args: ['new.js'] }, waitMs: 60 });
    assert.deepEqual(upgraded, { upgradedAutostart: true, restartedWatcher: true });
    assert.match(s.read(path.relative(s.home, login)), /new\.js/);
    assert.equal(spawned, 2);
  } finally {
    spawnMock.mock.restore();
  }
});
