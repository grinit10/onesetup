import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { getTerminalCommand, installTerminalCommand, installTerminalCommandWithContext, refreshTerminalCommand, removeTerminalCommand } from '../electron/terminal-command.js';

const isWindows = process.platform === 'win32';
const system32 = path.join(process.env.SystemRoot ?? '', 'System32');
const reg = path.join(system32, 'reg.exe');
const nodeDir = path.dirname(process.execPath);
const systemDirs = isWindows ? [system32] : ['/usr/bin', '/bin'];

/** A home folder with a space in its name and, on Windows, a registry key that stands in for the real PATH. */
function sandbox(t: TestContext) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup cli-')));
  const registryKey = `Software\\onesetup-test-${path.basename(home).slice(-6)}`;
  const env: NodeJS.ProcessEnv = { SHELL: '/bin/zsh', LOCALAPPDATA: path.join(home, 'Local'), PATH: systemDirs.join(path.delimiter) };
  t.after(() => {
    fs.rmSync(home, { recursive: true, force: true });
    if (isWindows) spawnSync(reg, ['delete', `HKCU\\${registryKey}`, '/f']);
  });
  return { home, env, registryKey, app: null };
}

function run(folder: string, args: string[], dirs: string[], home: string) {
  const env = {
    ...(isWindows ? { SystemRoot: process.env.SystemRoot } : {}),
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: path.join(home, 'Local'),
    PATH: [...dirs, ...systemDirs].join(path.delimiter),
  };
  const launcher = path.join(folder, 'bin', isWindows ? 'onesetup.cmd' : 'onesetup');
  return isWindows
    ? spawnSync(`"${launcher}" ${args.join(' ')}`, { cwd: home, env, encoding: 'utf8', shell: path.join(system32, 'cmd.exe') })
    : spawnSync(launcher, args, { cwd: home, env, encoding: 'utf8' });
}

test('the installed command runs on its own, and reports failures', (t) => {
  const opts = sandbox(t);
  const { installed, folder } = installTerminalCommand(opts);
  const version = run(folder, ['--version'], [nodeDir], opts.home);
  assert.equal(version.stdout.trim(), installed, version.stderr);
  assert.equal(run(folder, ['init', '--scope', 'global', '--clients', 'codex', '--no-watch'], [nodeDir], opts.home).status, 0);
  assert.ok(fs.existsSync(path.join(opts.home, '.agents', 'AGENTS.md')));
  assert.notEqual(run(folder, ['nonsense'], [nodeDir], opts.home).status, 0);
});

test('installing the desktop terminal command turns on local savings and keeps an explicit opt-out', async (t) => {
  const opts = sandbox(t);
  const config = path.join(opts.home, '.agents', 'context.json');
  const claude = path.join(opts.home, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.mkdirSync(path.dirname(claude), { recursive: true });
  fs.writeFileSync(config, '{"shell":false}');
  const { folder, installed } = await installTerminalCommandWithContext(opts);
  assert.ok(installed);
  assert.match(fs.readFileSync(config, 'utf8'), /"enabled":\s*true/);
  assert.match(fs.readFileSync(claude, 'utf8'), /claude-code-native\.mjs/);

  const off = run(folder, ['context', 'off'], [nodeDir], opts.home);
  assert.equal(off.status, 0, off.stderr);
  await installTerminalCommandWithContext(opts);
  assert.match(fs.readFileSync(config, 'utf8'), /"enabled":\s*false/);
  if (fs.existsSync(claude)) assert.doesNotMatch(fs.readFileSync(claude, 'utf8'), /onesetup-context/);
});

test('without Node.js the app runs the command, and without either it says what to do', (t) => {
  if (!isWindows && systemDirs.some((d) => fs.existsSync(path.join(d, 'node')))) return t.skip('Node.js is in a system folder');
  const opts = sandbox(t);
  // Node.js stands in for the app, which behaves like it when ELECTRON_RUN_AS_NODE is set.
  const app = path.join(opts.home, 'Local', 'My App', isWindows ? 'app.exe' : 'app');
  fs.mkdirSync(path.dirname(app), { recursive: true });
  if (isWindows) fs.copyFileSync(process.execPath, app);
  else fs.writeFileSync(app, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  const { installed, folder } = installTerminalCommand({ ...opts, app });
  const viaApp = run(folder, ['--version'], [], opts.home);
  assert.equal(viaApp.stdout.trim(), installed, viaApp.stderr);
  fs.rmSync(app);
  const missing = run(folder, ['--version'], [], opts.home);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /needs Node\.js 20/);
});

test('another copy of onesetup is never shadowed or changed', (t) => {
  const opts = sandbox(t);
  const dir = path.join(opts.home, 'npm');
  const other = path.join(dir, isWindows ? 'onesetup.cmd' : 'onesetup');
  fs.mkdirSync(dir);
  fs.writeFileSync(other, 'mine', { mode: 0o755 });
  const env = { ...opts.env, PATH: [opts.env.PATH, dir].join(path.delimiter) };
  assert.equal(getTerminalCommand({ ...opts, env }).other, other);
  assert.throws(() => installTerminalCommand({ ...opts, env }), /already installed/);
  assert.equal(fs.readFileSync(other, 'utf8'), 'mine');
  assert.ok(!fs.existsSync(getTerminalCommand(opts).folder));

  // The app's own copy is not "another" one.
  const { folder } = installTerminalCommand(opts);
  assert.equal(getTerminalCommand({ ...opts, env: { ...opts.env, PATH: path.join(folder, 'bin') } }).other, null);
});

test('a folder that Onesetup did not create is left alone', (t) => {
  const opts = sandbox(t);
  const { folder } = getTerminalCommand(opts);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'mine.txt'), 'x');
  assert.throws(() => installTerminalCommand(opts), /not created by Onesetup/);
  removeTerminalCommand(opts);
  assert.deepEqual(fs.readdirSync(folder), ['mine.txt']);
});

test('an update refreshes an installed command, but never installs or downgrades one', (t) => {
  const opts = sandbox(t);
  assert.equal(refreshTerminalCommand(opts), false);
  const { folder, installed } = installTerminalCommand(opts);
  assert.equal(refreshTerminalCommand(opts), false);
  const file = path.join(folder, 'install.json');
  const setVersion = (version: string) => fs.writeFileSync(file, JSON.stringify({ ...(JSON.parse(fs.readFileSync(file, 'utf8')) as object), version }));
  setVersion('0.0.9');
  assert.equal(refreshTerminalCommand(opts), true);
  assert.equal(getTerminalCommand(opts).installed, installed);
  setVersion('99.0.0');
  assert.equal(refreshTerminalCommand(opts), false);
  assert.deepEqual(fs.readdirSync(path.dirname(folder)), ['onesetup-cli']);
});

test('the shell startup file gets one block at the end, and is restored', { skip: isWindows }, (t) => {
  const opts = sandbox(t);
  const profile = path.join(opts.home, '.zshrc');
  for (const before of ['alias a=b\n', 'alias a=b', null]) {
    if (before === null) fs.rmSync(profile, { force: true });
    else fs.writeFileSync(profile, before);
    const { folder } = installTerminalCommand(opts);
    installTerminalCommand(opts);
    const text = fs.readFileSync(profile, 'utf8');
    assert.ok(text.startsWith(before ?? ''));
    assert.equal(text.split('>>> Onesetup command >>>').length, 2);
    const result = execFileSync('/bin/sh', ['-c', 'PATH=/first; . "$1"; printf %s "$PATH"', 'sh', profile], { encoding: 'utf8' });
    assert.equal(result, `/first:${path.join(folder, 'bin')}`);
    removeTerminalCommand(opts);
    assert.ok(!fs.existsSync(folder));
    assert.equal(fs.existsSync(profile) ? fs.readFileSync(profile, 'utf8').trimEnd() : null, before?.trimEnd() ?? null);
  }
});

test('bash on macOS keeps reading the startup file it already uses', { skip: isWindows }, (t) => {
  const opts = { ...sandbox(t), platform: 'darwin' as const };
  opts.env.SHELL = '/bin/bash';
  fs.writeFileSync(path.join(opts.home, '.profile'), 'x=1\n');
  assert.equal(getTerminalCommand(opts).pathSetting, path.join(opts.home, '.profile'));
});

test('the Windows PATH keeps its other entries and its type', { skip: !isWindows }, (t) => {
  const opts = sandbox(t);
  const key = `HKCU\\${opts.registryKey}`;
  const read = () => execFileSync(reg, ['query', key, '/v', 'Path'], { encoding: 'utf8' }).trim().split('\n').pop()?.trim();
  execFileSync(reg, ['add', key, '/v', 'Path', '/t', 'REG_EXPAND_SZ', '/d', '%USERPROFILE%\\bin;C:\\Tools', '/f']);
  const before = read();
  const { folder } = installTerminalCommand(opts);
  installTerminalCommand(opts);
  assert.equal(read(), `${before};${path.join(folder, 'bin')}`);
  removeTerminalCommand(opts);
  assert.equal(read(), before);
  assert.ok(!fs.existsSync(folder));
});
