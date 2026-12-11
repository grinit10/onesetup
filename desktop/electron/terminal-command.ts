/**
 * Makes the `onesetup` command available in terminals, without npm and without administrator rights.
 *
 * The CLI is copied into a folder of its own, so it keeps working when the app is moved, and that folder goes last on
 * PATH, so a copy installed with npm is always the one that runs.
 */
import { findExecutable } from 'onesetup';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface TerminalCommandOpts {
  home?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** The app's program, which runs the CLI on computers without Node.js. Null when its location does not last. */
  app?: string | null;
  /** Windows registry key below HKEY_CURRENT_USER that holds PATH. Only tests use another one. */
  registryKey?: string;
}

export interface TerminalCommandStatus {
  /** Version of the copy this app installed, or null. */
  installed: string | null;
  /** Another copy, such as one from npm. It is never changed, and it is the one that runs. */
  other: string | null;
  /** What installing changes besides adding the folder itself. */
  pathSetting: string;
  folder: string;
}

interface InstallRecord {
  version: string;
  app: string | null;
  /** The shell startup file that was changed. Null on Windows, where PATH is in the registry. */
  profile: string | null;
}

const RECORD = 'install.json';
const BLOCK_START = '# >>> Onesetup command >>>';
const BLOCK_END = '# <<< Onesetup command <<<';

const onesetupDir = (): string => path.dirname(path.dirname(fs.realpathSync(fileURLToPath(import.meta.resolve('onesetup')))));
const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8'));
const bundledVersion = (): string => (readJson(path.join(onesetupDir(), 'package.json')) as { version: string }).version;

function settings(opts: TerminalCommandOpts) {
  const { home = os.homedir(), platform = process.platform, env = process.env, app = null, registryKey = 'Environment' } = opts;
  const data = platform === 'win32' ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local') : env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  const folder = path.join(data, 'onesetup-cli');
  return { home, platform, env, app, registryKey, folder, bin: path.join(folder, 'bin') };
}
type Settings = ReturnType<typeof settings>;

function readRecord(folder: string): InstallRecord | null {
  try {
    const record = readJson(path.join(folder, RECORD)) as Partial<InstallRecord>;
    return typeof record.version === 'string' ? { version: record.version, app: record.app ?? null, profile: record.profile ?? null } : null;
  } catch {
    return null;
  }
}

/** Copies through plain reads and writes, because the packaged app keeps its files inside an archive. */
function copyDir(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    if (entry.isDirectory()) copyDir(source, path.join(to, entry.name));
    else if (!/\.(?:map|d\.ts)$/.test(entry.name)) fs.writeFileSync(path.join(to, entry.name), fs.readFileSync(source));
  }
}

function findDependency(name: string): string {
  for (let dir = onesetupDir(); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    if (dir === path.dirname(dir)) throw new Error(`The app is incomplete: ${name} is missing.`);
  }
}

const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
const NEEDS_NODE = 'onesetup needs Node.js 20 or later: https://nodejs.org';

/** For macOS, Linux, and Git Bash. */
function shellLauncher(app: string | null): string {
  const useApp = `app=${shellQuote(app ?? '')}
if [ -x "$app" ]; then
  export ELECTRON_RUN_AS_NODE=1
  exec "$app" "$dir/run.mjs" "$@"
fi
`;
  return `#!/bin/sh
dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
if node -e 'process.exit(parseInt(process.versions.node, 10) < 20 ? 1 : 0)' >/dev/null 2>&1; then
  exec node "$dir/dist/bin/onesetup.js" "$@"
fi
${app ? useApp : ''}echo "${NEEDS_NODE}" >&2
exit 1
`;
}

/** Node.js comes first: the app is not a console program, so agents it starts could not read the keyboard. */
function windowsLauncher(app: string | null, env: NodeJS.ProcessEnv): string {
  const local = env.LOCALAPPDATA;
  const rest = app && local && app.toLowerCase().startsWith(`${local.toLowerCase()}\\`) ? app.slice(local.length) : null;
  // cmd.exe reads this file in the computer's own code page, and expands percent signs.
  const usable = /^[\x20-\x7e]+$/.test(rest ?? app ?? '') && !(rest ?? app ?? '').includes('%');
  const file = rest === null ? app : `%LOCALAPPDATA%${rest}`;
  const useApp = `if not exist "${file}" goto missing
set ELECTRON_RUN_AS_NODE=1
"${file}" "%~dp0..\\run.mjs" %*
exit /b %errorlevel%
:missing
`;
  return `@echo off
setlocal
set "ONESETUP_NODE="
rem Searching PATH by name keeps a node.exe in the current folder from being used.
for /f "delims=" %%N in ('%SystemRoot%\\System32\\where.exe $PATH:node.exe 2^>nul') do if not defined ONESETUP_NODE set "ONESETUP_NODE=%%N"
if not defined ONESETUP_NODE goto app
"%ONESETUP_NODE%" -e "process.exit(parseInt(process.versions.node, 10) < 20 ? 1 : 0)" >nul 2>nul
if errorlevel 1 goto app
"%ONESETUP_NODE%" "%~dp0..\\dist\\bin\\onesetup.js" %*
exit /b %errorlevel%
:app
${usable ? useApp : ''}echo ${NEEDS_NODE} 1>&2
exit /b 1
`.replace(/\n/g, '\r\n');
}

/** Builds the new folder next to the old one and swaps them, so a failure leaves the old one in place. */
function writeFiles(s: Settings, record: InstallRecord): void {
  if (fs.existsSync(s.folder) && !readRecord(s.folder)) throw new Error(`${s.folder} was not created by Onesetup, so nothing was changed.`);
  const source = onesetupDir();
  const next = `${s.folder}.new-${process.pid}`;
  const previous = `${s.folder}.old-${process.pid}`;
  try {
    copyDir(path.join(source, 'dist'), path.join(next, 'dist'));
    copyDir(path.join(source, 'templates'), path.join(next, 'templates'));
    const manifest = readJson(path.join(source, 'package.json')) as { dependencies?: Record<string, string> };
    fs.writeFileSync(path.join(next, 'package.json'), JSON.stringify(manifest, null, 2));
    for (const name of Object.keys(manifest.dependencies ?? {})) copyDir(findDependency(name), path.join(next, 'node_modules', name));
    // Agents opened by the CLI can be Electron apps too, and must not inherit this setting.
    fs.writeFileSync(path.join(next, 'run.mjs'), "delete process.env.ELECTRON_RUN_AS_NODE;\nawait import('./dist/bin/onesetup.js');\n");
    fs.mkdirSync(path.join(next, 'bin'));
    fs.writeFileSync(path.join(next, 'bin', 'onesetup'), shellLauncher(record.app), { mode: 0o755 });
    if (s.platform === 'win32') fs.writeFileSync(path.join(next, 'bin', 'onesetup.cmd'), windowsLauncher(record.app, s.env));
    fs.writeFileSync(path.join(next, RECORD), JSON.stringify(record, null, 2));

    const replacing = fs.existsSync(s.folder);
    if (replacing) fs.renameSync(s.folder, previous);
    try {
      fs.renameSync(next, s.folder);
    } catch (err) {
      if (replacing) fs.renameSync(previous, s.folder);
      throw err;
    }
  } finally {
    for (const dir of [next, previous]) fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The startup file of the person's own shell. */
function profileFile({ home, platform, env }: Settings): string {
  const shell = path.basename(env.SHELL || os.userInfo().shell || '');
  if (shell === 'zsh') return path.join(env.ZDOTDIR || home, '.zshrc');
  if (shell === 'fish') return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'fish', 'conf.d', 'onesetup.fish');
  if (shell === 'bash' && platform !== 'darwin') return path.join(home, '.bashrc');
  if (shell === 'bash') {
    // bash reads only the first of these, so creating one could switch off another.
    const existing = ['.bash_profile', '.bash_login', '.profile'].map((f) => path.join(home, f)).find((f) => fs.existsSync(f));
    return existing ?? path.join(home, '.bash_profile');
  }
  return path.join(home, '.profile');
}

function addToProfile(file: string, bin: string): void {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (text.includes(BLOCK_START)) return;
  const line = file.endsWith('.fish') ? `set -gx PATH $PATH ${shellQuote(bin)}` : `export PATH="$PATH":${shellQuote(bin)}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Only ever append, so nothing that is already in the file can get lost.
  fs.appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}\n${BLOCK_START}\n${line}\n${BLOCK_END}\n`);
}

function removeFromProfile(file: string): void {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  const rest = text.replace(new RegExp(`\\n?${BLOCK_START}\\n[\\s\\S]*?${BLOCK_END}\\n?`, 'g'), '');
  if (rest === text) return;
  if (rest.trim() === '') fs.rmSync(file);
  else fs.writeFileSync(file, rest);
}

/** Keeps entries such as %USERPROFILE%\bin as they are, which setx and .NET's own method would not. */
const REGISTRY_SCRIPT = `
$ErrorActionPreference = 'Stop'
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($env:ONESETUP_KEY)
$old = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
$kind = 'ExpandString'
if ($key.GetValueNames() -contains 'Path') { $kind = $key.GetValueKind('Path') }
$others = @($old.Split(';') | Where-Object { $_.TrimEnd('\\') -ne $env:ONESETUP_BIN })
if ($env:ONESETUP_ADD -eq '1') { $new = (($others -join ';').TrimEnd(';') + ';' + $env:ONESETUP_BIN).TrimStart(';') } else { $new = $others -join ';' }
if ($new -cne $old) {
  $key.SetValue('Path', $new, $kind)
  # Deleting a variable that does not exist changes nothing, but tells Windows to read the variables again.
  [Environment]::SetEnvironmentVariable('ONESETUP_REFRESH', $null, 'User')
}
`;

function updateWindowsPath(s: Settings, add: boolean): void {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(REGISTRY_SCRIPT, 'utf16le').toString('base64')], {
    env: { ...process.env, ONESETUP_KEY: s.registryKey, ONESETUP_BIN: s.bin, ONESETUP_ADD: add ? '1' : '0' },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
}

/** Looks for a copy on PATH, leaving out the folder this app adds itself. */
function findOther(s: Settings): string | null {
  const key = Object.keys(s.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const dirs = (s.env[key] ?? '').split(path.delimiter).filter((d) => d && path.relative(s.bin, d) !== '');
  return findExecutable('onesetup', { ...s.env, [key]: dirs.join(path.delimiter) }, s.home);
}

export function getTerminalCommand(opts: TerminalCommandOpts = {}): TerminalCommandStatus {
  const s = settings(opts);
  return {
    installed: readRecord(s.folder)?.version ?? null,
    other: findOther(s),
    pathSetting: s.platform === 'win32' ? 'the PATH of your Windows account' : profileFile(s),
    folder: s.folder,
  };
}

export function installTerminalCommand(opts: TerminalCommandOpts = {}): TerminalCommandStatus {
  const s = settings(opts);
  const before = readRecord(s.folder);
  const other = before ? null : findOther(s);
  if (other) throw new Error(`onesetup is already installed at ${other}, so nothing was changed.`);
  const profile = s.platform === 'win32' ? null : (before?.profile ?? profileFile(s));
  writeFiles(s, { version: bundledVersion(), app: s.app, profile });
  try {
    if (profile) addToProfile(profile, s.bin);
    else updateWindowsPath(s, true);
  } catch (err) {
    if (!before) fs.rmSync(s.folder, { recursive: true, force: true });
    throw err;
  }
  return getTerminalCommand(opts);
}

export function removeTerminalCommand(opts: TerminalCommandOpts = {}): TerminalCommandStatus {
  const s = settings(opts);
  const record = readRecord(s.folder);
  if (record) {
    if (record.profile) removeFromProfile(record.profile);
    else updateWindowsPath(s, false);
    fs.rmSync(s.folder, { recursive: true, force: true, maxRetries: 3 });
  }
  return getTerminalCommand(opts);
}

function isOlder(a: string, b: string): boolean {
  const parse = (v: string): number[] => v.split(/[.+-]/).slice(0, 3).map(Number);
  const [x, y] = [parse(a), parse(b)];
  const i = x.findIndex((n, index) => n !== y[index]);
  return i !== -1 && (x[i] ?? 0) < (y[i] ?? 0);
}

/** After an update or a move of the app, bring an installed command up to date. Never installs or downgrades one. */
export function refreshTerminalCommand(opts: TerminalCommandOpts = {}): boolean {
  const s = settings(opts);
  const record = readRecord(s.folder);
  const version = bundledVersion();
  if (!record || isOlder(version, record.version)) return false;
  if (record.version === version && record.app === s.app) return false;
  writeFiles(s, { ...record, version, app: s.app });
  return true;
}
