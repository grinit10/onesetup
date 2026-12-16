/**
 * Makes the `onesetup` terminal command available from the packaged desktop app,
 * without requiring npm or administrator rights.
 *
 * In plain terms, this module lets a user click "Install terminal command" in the Onesetup
 * desktop app (or run the installer with `--install-terminal-command`) and immediately type
 * `onesetup` in PowerShell, cmd.exe, Terminal, zsh, bash, or fish.
 *
 * How it works and fits into Onesetup:
 * - Copies the bundled `onesetup` CLI (`dist/`, `templates/`, `package.json`, and runtime
 *   `node_modules/`) into a permanent per-user folder:
 *   - Windows: `%LOCALAPPDATA%\onesetup-cli`
 *   - macOS/Linux: `~/.local/share/onesetup-cli` (or `$XDG_DATA_HOME/onesetup-cli`)
 * - Creates launcher scripts inside `<folder>/bin/` (`onesetup` shell script everywhere, plus
 *   `onesetup.cmd` on Windows) and appends `<folder>/bin` to the *end* of the user's `PATH`.
 *
 * @example
 * // Installed folder layout on Windows / macOS / Linux:
 * // onesetup-cli/
 * //   install.json
 * //   package.json
 * //   run.mjs
 * //   dist/
 * //   templates/
 * //   node_modules/
 * //   bin/
 * //     onesetup
 * //     onesetup.cmd   (Windows only)
 *
 * Safety rules and OS quirks:
 * - Putting `<folder>/bin` *last* on `PATH` ensures an npm- or Homebrew-installed `onesetup`
 *   always wins; `installTerminalCommand` refuses to run if another `onesetup` is already on `PATH`.
 * - `writeFiles` refuses to overwrite a `onesetup-cli` folder that lacks `install.json`, and stages
 *   into `onesetup-cli.new-<pid>` before swapping atomically with `onesetup-cli.old-<pid>` rollback.
 * - Packaged Electron apps live inside `.asar` archives, so `copyDir` uses plain reads/writes.
 * - Launchers try system Node.js 20+ first and fall back to the Electron executable with
 *   `ELECTRON_RUN_AS_NODE=1` (via `run.mjs`, which deletes that env var so launched agents
 *   do not inherit it). On Windows, Node.js is preferred because GUI Electron binaries cannot
 *   read interactive console keyboard input properly.
 * - On Windows, `REGISTRY_SCRIPT` preserves unexpanded variables like `%USERPROFILE%\bin` in
 *   `HKCU\Environment` instead of flattening them as `setx` would.
 */
import { enableDefaultContext, findExecutable } from 'onesetup';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Options controlling where and how the standalone `onesetup` terminal command is inspected or installed.
 */
export interface TerminalCommandOpts {
  /** Override for the user's home directory (defaults to `os.homedir()`). */
  home?: string;
  /** Override for OS platform (`'win32'`, `'darwin'`, `'linux'`, etc.). */
  platform?: NodeJS.Platform;
  /** Override for environment variables (used to read `PATH`, `LOCALAPPDATA`, `SHELL`, etc.). */
  env?: NodeJS.ProcessEnv;
  /** The app's program, which runs the CLI on computers without Node.js. Null when its location does not last. */
  app?: string | null;
  /** Windows registry key below HKEY_CURRENT_USER that holds PATH. Only tests use another one. */
  registryKey?: string;
}

/**
 * Current installation state of the desktop-managed `onesetup` terminal command.
 */
export interface TerminalCommandStatus {
  /** Version of the copy this app installed, or null. */
  installed: string | null;
  /** Another copy, such as one from npm. It is never changed, and it is the one that runs. */
  other: string | null;
  /** What installing changes besides adding the folder itself. */
  pathSetting: string;
  /** Permanent per-user folder where the standalone CLI copy is stored. */
  folder: string;
}

/** Metadata saved in `onesetup-cli/install.json` so Onesetup knows it owns the folder and how to undo it. */
interface InstallRecord {
  /** Installed `onesetup` package version (for example, `'1.4.0'`). */
  version: string;
  /** Path to the desktop executable fallback, or `null` for portable builds. */
  app: string | null;
  /** The shell startup file that was changed. Null on Windows, where PATH is in the registry. */
  profile: string | null;
}

/** Marker filename confirming `onesetup-cli` was created by Onesetup. */
const RECORD = 'install.json';
/** Opening marker wrapping the PATH line added to Unix shell startup files. */
const BLOCK_START = '# >>> Onesetup command >>>';
/** Closing marker wrapping the PATH line added to Unix shell startup files. */
const BLOCK_END = '# <<< Onesetup command <<<';

/** Resolves the installed `onesetup` package root directory (works inside packaged `.asar` archives too). */
const onesetupDir = (): string => path.dirname(path.dirname(fs.realpathSync(fileURLToPath(import.meta.resolve('onesetup')))));
/** Reads and parses a UTF-8 JSON file. */
const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8'));
/** Reads the version string from the bundled `onesetup` package's `package.json`. */
const bundledVersion = (): string => (readJson(path.join(onesetupDir(), 'package.json')) as { version: string }).version;

/** Resolves default paths and platform settings for terminal-command operations. */
function settings(opts: TerminalCommandOpts) {
  const { home = os.homedir(), platform = process.platform, env = process.env, app = null, registryKey = 'Environment' } = opts;
  const data = platform === 'win32' ? env.LOCALAPPDATA || path.join(home, 'AppData', 'Local') : env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  const folder = path.join(data, 'onesetup-cli');
  return { home, platform, env, app, registryKey, folder, bin: path.join(folder, 'bin') };
}
type Settings = ReturnType<typeof settings>;

/** Reads `install.json` from `folder`, returning `null` if missing, invalid, or lacking a `version` string. */
function readRecord(folder: string): InstallRecord | null {
  try {
    const record = readJson(path.join(folder, RECORD)) as Partial<InstallRecord>;
    return typeof record.version === 'string' ? { version: record.version, app: record.app ?? null, profile: record.profile ?? null } : null;
  } catch {
    return null;
  }
}

/**
 * Recursively copies a directory using plain `readFileSync`/`writeFileSync` calls,
 * skipping `.map` and `.d.ts` files.
 *
 * Plain reads and writes are required because packaged Electron apps store files inside an `.asar` archive,
 * where OS-level directory copy APIs can fail or preserve read-only archive attributes.
 */
function copyDir(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    if (entry.isDirectory()) copyDir(source, path.join(to, entry.name));
    else if (!/\.(?:map|d\.ts)$/.test(entry.name)) fs.writeFileSync(path.join(to, entry.name), fs.readFileSync(source));
  }
}

/** Walks upward from `onesetupDir()` to locate a runtime npm dependency inside `node_modules`. */
function findDependency(name: string): string {
  for (let dir = onesetupDir(); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    if (dir === path.dirname(dir)) throw new Error(`The app is incomplete: ${name} is missing.`);
  }
}

/** Single-quotes a string for POSIX shells (`sh`/`bash`/`zsh`/`fish`), escaping embedded single quotes. */
const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
/** Error message printed by launchers when neither Node.js 20+ nor a usable app binary is available. */
const NEEDS_NODE = 'onesetup needs Node.js 20 or later: https://nodejs.org';

/** Generates the POSIX `bin/onesetup` launcher script for macOS, Linux, and Git Bash. */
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

/**
 * Generates the Windows `bin/onesetup.cmd` batch launcher with CRLF line endings.
 *
 * Node.js comes first: the Electron app is not a console program, so interactive agents it starts
 * could not read the keyboard properly. Also avoids paths containing non-ASCII or `%` characters in the
 * fallback because `cmd.exe` reads `.cmd` files using the legacy code page and expands `%` variables.
 */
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

/**
 * Stages a fresh CLI copy in `<folder>.new-<pid>` and swaps it into `<folder>` atomically.
 *
 * Builds the new folder next to the old one and swaps them, so a failure leaves the old one in place
 * (rolling back `<folder>.old-<pid>` if the final rename fails).
 */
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
    // Agents opened by the CLI can be Electron apps too, and must not inherit ELECTRON_RUN_AS_NODE=1.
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

/** Picks the startup file of the user's current shell (`.zshrc`, `onesetup.fish`, `.bashrc`, `.bash_profile`, or `.profile`). */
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

/** Appends the marked PATH block to the user's shell startup file if it is not already present. */
function addToProfile(file: string, bin: string): void {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (text.includes(BLOCK_START)) return;
  const line = file.endsWith('.fish') ? `set -gx PATH $PATH ${shellQuote(bin)}` : `export PATH="$PATH":${shellQuote(bin)}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Only ever append, so nothing that is already in the file can get lost.
  fs.appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}\n${BLOCK_START}\n${line}\n${BLOCK_END}\n`);
}

/** Removes the marked Onesetup PATH block from `file`, deleting the file if it becomes empty (for example, `onesetup.fish`). */
function removeFromProfile(file: string): void {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  const rest = text.replace(new RegExp(`\\n?${BLOCK_START}\\n[\\s\\S]*?${BLOCK_END}\\n?`, 'g'), '');
  if (rest === text) return;
  if (rest.trim() === '') fs.rmSync(file);
  else fs.writeFileSync(file, rest);
}

/**
 * PowerShell script that adds or removes `ONESETUP_BIN` from the user's Windows `PATH` registry entry.
 *
 * Keeps unexpanded entries such as `%USERPROFILE%\bin` intact using `DoNotExpandEnvironmentNames`,
 * which `setx` and `.NET`'s `Environment.SetEnvironmentVariable` would flatten.
 */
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

/** Runs `REGISTRY_SCRIPT` in hidden Windows PowerShell to add (`add = true`) or remove (`add = false`) `s.bin` on user `PATH`. */
function updateWindowsPath(s: Settings, add: boolean): void {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(REGISTRY_SCRIPT, 'utf16le').toString('base64')], {
    env: { ...process.env, ONESETUP_KEY: s.registryKey, ONESETUP_BIN: s.bin, ONESETUP_ADD: add ? '1' : '0' },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
}

/** Looks for another `onesetup` copy on `PATH` (such as an npm global install), excluding `s.bin`. */
function findOther(s: Settings): string | null {
  const key = Object.keys(s.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const dirs = (s.env[key] ?? '').split(path.delimiter).filter((d) => d && path.relative(s.bin, d) !== '');
  return findExecutable('onesetup', { ...s.env, [key]: dirs.join(path.delimiter) }, s.home);
}

/**
 * Inspects whether the desktop-managed `onesetup` terminal command is installed and whether another copy exists on `PATH`.
 *
 * @example
 * const status = getTerminalCommand();
 * // { installed: '1.4.0', other: null, pathSetting: 'the PATH of your Windows account', folder: '...' }
 */
export function getTerminalCommand(opts: TerminalCommandOpts = {}): TerminalCommandStatus {
  const s = settings(opts);
  return {
    installed: readRecord(s.folder)?.version ?? null,
    other: findOther(s),
    pathSetting: s.platform === 'win32' ? 'the PATH of your Windows account' : profileFile(s),
    folder: s.folder,
  };
}

/**
 * Installs (or updates) the standalone `onesetup` CLI copy and appends its `bin` folder to the user's `PATH`.
 *
 * Refuses to proceed if another `onesetup` executable (for example, from npm) is already on `PATH`.
 * If updating the shell profile or Windows registry fails on a first-time install, removes the new folder cleanly.
 *
 * @example
 * const status = installTerminalCommand({ app: process.execPath });
 *
 * @throws {Error} When another `onesetup` binary already exists on `PATH` or `onesetup-cli` is unmanaged.
 */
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

/** Install the terminal command and enable savings unless the user opted out. */
export async function installTerminalCommandWithContext(opts: TerminalCommandOpts = {}): Promise<TerminalCommandStatus> {
  const status = installTerminalCommand(opts);
  if (status.installed) {
    try {
      for (const warning of await enableDefaultContext(opts)) console.error(`onesetup context: ${warning}`);
    } catch (error) {
      console.error('Onesetup context setup:', error instanceof Error ? error.message : String(error));
    }
  }
  return status;
}

/**
 * Removes the desktop-managed `onesetup` terminal command and cleans up its `PATH` entry.
 *
 * Does nothing if no `install.json` record exists (so unrelated folders or npm installs are never touched).
 */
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

/** Returns `true` when semver-like version `a` is strictly older than `b` (comparing major.minor.patch). */
function isOlder(a: string, b: string): boolean {
  const parse = (v: string): number[] => v.split(/[.+-]/).slice(0, 3).map(Number);
  const [x, y] = [parse(a), parse(b)];
  const i = x.findIndex((n, index) => n !== y[index]);
  return i !== -1 && (x[i] ?? 0) < (y[i] ?? 0);
}

/**
 * Brings an already-installed terminal command up to date after an app update or move.
 *
 * Never installs from scratch and never downgrades a newer installed version.
 *
 * @example
 * const updated = refreshTerminalCommand({ app: process.execPath });
 *
 * @returns `true` if files were updated; `false` if not installed, already up to date, or bundled version is older.
 */
export function refreshTerminalCommand(opts: TerminalCommandOpts = {}): boolean {
  const s = settings(opts);
  const record = readRecord(s.folder);
  const version = bundledVersion();
  if (!record || isOlder(version, record.version)) return false;
  if (record.version === version && record.app === s.app) return false;
  writeFiles(s, { ...record, version, app: s.app });
  return true;
}
