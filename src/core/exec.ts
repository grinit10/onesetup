/**
 * @module core/exec
 *
 * Finds AI agent command-line programs safely and runs them either in the current terminal
 * ({@link runHere}) or in a newly opened OS terminal window ({@link openTerminal}).
 *
 * Important safety & OS rules:
 * - Always looks up the full path to an executable via {@link findExecutable} instead of
 *   passing a bare name like `"git"` or `"codex"`, because Windows searches the current folder
 *   before `PATH` and could run a malicious `git.exe` planted inside a cloned repo.
 * - Rejects arguments with shell special characters via {@link assertPlain}, and refuses to
 *   launch in a folder on Windows that contains a `node.exe` / `node.cmd` / `node.bat` / `node.com`
 *   (because npm `.cmd` wrappers call `node` by bare name, so Windows would run the repo's file).
 */

import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Extra binary folders to search on macOS and Linux.
 * GUI desktop apps often launch with a shorter `PATH` than an interactive terminal,
 * so tools installed via Homebrew or `~/.local/bin` might otherwise be missed.
 *
 * @param home - User's home folder path.
 * @returns Fallback directories checked after `PATH` (empty on Windows).
 */
function extraDirs(home: string): string[] {
  return process.platform === 'win32' ? [] : [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
}

/**
 * Finds the full path to an executable on `PATH`, or returns `null` if not found.
 *
 * Always resolving to a full path matters especially on Windows: starting a bare name like
 * `"git"` makes Windows check the current folder first, which would let an untrusted repo
 * supply its own `git.exe` or `codex.cmd`.
 *
 * @example
 * findExecutable('git'); // => 'C:\\Program Files\\Git\\cmd\\git.exe' (Windows) or '/usr/bin/git' (macOS/Linux)
 *
 * @param name - Program name without a Windows extension (for example, `'git'` or `'codex'`).
 * @param env - Environment variables to read `PATH` from (case-insensitive key lookup for Windows).
 * @param home - Home directory used for {@link extraDirs}.
 * @returns Full path to the first executable file found, or `null` if missing.
 */
export function findExecutable(name: string, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string | null {
  // Windows can store the PATH variable as `Path` instead of `PATH`, so search keys case-insensitively.
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path');
  const dirs = [...(pathKey ? (env[pathKey] ?? '').split(path.delimiter) : []), ...extraDirs(home)];
  const extensions = process.platform === 'win32' ? ['.com', '.exe', '.bat', '.cmd'] : [''];
  for (const dir of dirs) {
    const clean = dir.replace(/^"|"$/g, '');
    // Skip relative PATH entries like `.` so the current folder can never override installed programs.
    if (!path.isAbsolute(clean)) continue;
    for (const ext of extensions) {
      const candidate = path.join(clean, name + ext);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // Not here, or not executable; keep checking.
      }
    }
  }
  return null;
}

/**
 * Everything needed to launch an external agent CLI process.
 */
export interface AgentCommand {
  /** Full path to the executable (returned by {@link findExecutable}). */
  file: string;
  /** Plain-text command-line arguments (checked by {@link assertPlain} before running). */
  args: string[];
  /** Folder in which the agent process should start. */
  cwd: string;
}

/**
 * Verifies that command arguments are plain text and that `cwd` on Windows does not contain
 * a planted `node` binary.
 *
 * Because arguments may pass through `cmd.exe` or `sh`, only simple characters (`[\w .,/-]`)
 * are allowed. On Windows, npm installs `.cmd`/`.bat` shims that run `node` without a full path,
 * so a `node.exe` or `node.cmd` sitting in `cwd` would be executed instead of real Node.js.
 *
 * @param command - Command and working directory to validate.
 * @throws {Error} If any argument has unsafe characters or `cwd` contains a `node.*` executable on Windows.
 */
function assertPlain({ args, cwd }: AgentCommand): void {
  for (const arg of args) {
    if (!/^[\w .,/-]+$/.test(arg)) throw new Error(`Cannot pass ${JSON.stringify(arg)} on a command line.`);
  }
  // npm `.cmd` wrappers invoke bare `node`, which cmd.exe resolves from cwd before PATH.
  const planted = process.platform === 'win32' ? fs.readdirSync(cwd).find((f) => /^node\.(?:com|exe|bat|cmd)$/i.test(f)) : undefined;
  if (planted) throw new Error(`Refusing to start an agent in ${cwd}: Windows would run the ${planted} in that folder instead of Node.js.`);
}

/** Characters that `cmd.exe` interprets as shell syntax or variable expansion even inside double quotes. */
// eslint-disable-next-line no-control-regex
const UNSAFE_CMD_PATH = /["%!&|<>^\r\n\u0000]/;

/** Rejects paths containing Windows `cmd.exe` metacharacters or control characters before passing them to `cmd.exe`. */
function assertSafeCmdPath(value: string, label: string): void {
  if (UNSAFE_CMD_PATH.test(value)) {
    throw new Error(`Refusing to pass ${label} ${JSON.stringify(value)} through cmd.exe: it contains shell metacharacters.`);
  }
}

/** Wraps an already-validated plain string in double quotes for Windows `cmd.exe`. */
const quoteWindows = (s: string): string => `"${s}"`;
/** Wraps a string in single quotes for macOS/Linux shells, escaping any embedded `'` safely. */
const quotePosix = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Formats an {@link AgentCommand} as a short, readable command string for logs or UI display.
 * Drops Windows suffixes (`.exe`, `.cmd`, etc.) from the program name and quotes args with spaces.
 *
 * @example
 * displayCommand({ file: 'C:\\tools\\codex.cmd', args: ['--model', 'o3', 'fix bug'], cwd: '.' });
 * // => 'codex --model o3 "fix bug"'
 *
 * @param command - Command descriptor to format.
 * @returns Human-friendly command string.
 */
export function displayCommand({ file, args }: AgentCommand): string {
  // Split on both separators so a Windows path such as `C:\tools\codex.cmd` shortens the same way on macOS and Linux.
  const name = (file.split(/[\\/]/).pop() ?? file).replace(/\.(?:com|exe|bat|cmd)$/i, '');
  return [name, ...args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(' ');
}

/**
 * Runs an agent CLI right inside the current terminal and waits for it to finish.
 *
 * Temporarily ignores `Ctrl+C` (`SIGINT`) in Onesetup while the child runs so pressing `Ctrl+C`
 * goes to the agent instead of killing Onesetup mid-session. On Windows, `.bat`/`.cmd` files
 * cannot be launched directly without `cmd.exe`, so those use `shell: true`.
 *
 * @param command - Validated agent command to run.
 * @param env - Environment variables passed to the child process.
 * @returns The child process exit code (defaults to `1` if `status` is `null`).
 * @throws {Error} If validation fails or Node fails to spawn the executable.
 */
export function runHere(command: AgentCommand, env: NodeJS.ProcessEnv): number {
  assertPlain(command);
  const { file, args, cwd } = command;
  const batch = /\.(?:bat|cmd)$/i.test(file);
  if (batch) assertSafeCmdPath(file, 'executable path');
  // Let the child agent handle Ctrl+C while it owns the terminal.
  const ignore = (): void => undefined;
  process.on('SIGINT', ignore);
  try {
    const result = batch
      ? childProcess.spawnSync([file, ...args].map(quoteWindows).join(' '), { cwd, env, stdio: 'inherit', shell: true })
      : childProcess.spawnSync(file, args, { cwd, env, stdio: 'inherit' });
    if (result.error) throw result.error;
    return result.status ?? 1;
  } finally {
    process.off('SIGINT', ignore);
  }
}

/**
 * Builds the OS-specific program and arguments needed to open a brand-new terminal window
 * and run an agent inside it.
 *
 * - **Windows (`win32`)**: Calls `cmd.exe /d /s /c "start ..."` with `verbatim: true` so Node
 *   does not alter our `cmd.exe` quoting (`windowsVerbatimArguments`).
 * - **macOS (`darwin`)**: Uses `/usr/bin/osascript` to tell `Terminal.app` to run the command.
 * - **Linux / other POSIX**: Picks the first installed terminal emulator (`x-terminal-emulator`,
 *   `gnome-terminal`, `konsole`, or `xterm`) and keeps the shell open after the agent exits.
 *
 * @example
 * terminalCommand({ file: '/usr/local/bin/codex', args: [], cwd: '/repo' }, process.env, 'darwin');
 * // => { file: '/usr/bin/osascript', args: ['-e', 'on run argv', ...], verbatim: false }
 *
 * @param command - Agent command to run in the new terminal window.
 * @param env - Environment variables used to find `SystemRoot` (Windows) or Linux terminals.
 * @param platform - Target OS (defaults to `process.platform`; overrideable for tests).
 * @returns Object `{ file, args, verbatim }` ready to pass to `childProcess.spawn`.
 * @throws {Error} On Linux/POSIX if none of the supported terminal emulators are installed.
 */
export function terminalCommand(
  command: AgentCommand,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): { file: string; args: string[]; verbatim: boolean } {
  const { file, args, cwd } = command;
  if (platform === 'win32') {
    assertSafeCmdPath(file, 'executable path');
    assertSafeCmdPath(cwd, 'working directory');
    const cmd = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
    const line = [file, ...args].map(quoteWindows).join(' ');
    // `call` keeps a quote from being the very first character after `/k`, which otherwise tricks cmd.exe into stripping outer quotes.
    return { file: cmd, args: [`/d /s /c "start "" /D ${quoteWindows(cwd)} ${quoteWindows(cmd)} /d /k call ${line}"`], verbatim: true };
  }
  const line = `cd ${quotePosix(cwd)} && ${[file, ...args].map(quotePosix).join(' ')}`;
  if (platform === 'darwin') {
    const script = ['on run argv', 'tell application "Terminal"', 'activate', 'do script (item 1 of argv)', 'end tell', 'end run'];
    return { file: '/usr/bin/osascript', args: [...script.flatMap((l) => ['-e', l]), line], verbatim: false };
  }
  const shell = ['sh', '-c', `${line}; exec "\${SHELL:-sh}"`];
  const emulators: Array<[string, string[]]> = [
    ['x-terminal-emulator', ['-e']],
    ['gnome-terminal', ['--']],
    ['konsole', ['-e']],
    ['xterm', ['-e']],
  ];
  for (const [name, flags] of emulators) {
    const found = findExecutable(name, env);
    if (found) return { file: found, args: [...flags, ...shell], verbatim: false };
  }
  throw new Error('No terminal program was found to open the agent in.');
}

/**
 * Opens a new detached OS terminal window running the given agent command so Onesetup
 * (or the desktop app) can keep running or exit immediately.
 *
 * @param command - Validated agent command to start in the new window.
 * @param env - Environment variables forwarded to terminal lookup and the spawned window.
 * @throws {Error} If validation fails or no terminal emulator can be found on Linux.
 */
export function openTerminal(command: AgentCommand, env: NodeJS.ProcessEnv): void {
  assertPlain(command);
  const { file, args, verbatim } = terminalCommand(command, env);
  const child = childProcess.spawn(file, args, { cwd: command.cwd, env, detached: true, stdio: 'ignore', windowsVerbatimArguments: verbatim });
  // Ignore async spawn errors on the detached terminal so they do not crash the caller.
  child.on('error', () => undefined);
  child.unref();
}
