import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Programs started from a desktop get a shorter PATH than a terminal, so look in the usual places as well. */
function extraDirs(home: string): string[] {
  return process.platform === 'win32' ? [] : [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
}

/**
 * Absolute path of a command on PATH, or null. Windows also looks in the current directory when it is given a bare
 * name, which would let a repository supply its own `git.exe` or `codex.cmd`, so commands are always started by full path.
 */
export function findExecutable(name: string, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string | null {
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path');
  const dirs = [...(pathKey ? (env[pathKey] ?? '').split(path.delimiter) : []), ...extraDirs(home)];
  const extensions = process.platform === 'win32' ? ['.com', '.exe', '.bat', '.cmd'] : [''];
  for (const dir of dirs) {
    const clean = dir.replace(/^"|"$/g, '');
    if (!path.isAbsolute(clean)) continue;
    for (const ext of extensions) {
      const candidate = path.join(clean, name + ext);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // Not here, or not executable.
      }
    }
  }
  return null;
}

export interface AgentCommand {
  /** Absolute path from `findExecutable`. */
  file: string;
  args: string[];
  cwd: string;
}

/** Arguments go through cmd.exe and other shells, so only fixed, plain text is accepted. */
function assertPlain({ args, cwd }: AgentCommand): void {
  for (const arg of args) {
    if (!/^[\w .,/-]+$/.test(arg)) throw new Error(`Cannot pass ${JSON.stringify(arg)} on a command line.`);
  }
  // Command files installed by npm run `node`, which cmd.exe would take from the repository first.
  const planted = process.platform === 'win32' ? fs.readdirSync(cwd).find((f) => /^node\.(?:com|exe|bat|cmd)$/i.test(f)) : undefined;
  if (planted) throw new Error(`Refusing to start an agent in ${cwd}: Windows would run the ${planted} in that folder instead of Node.js.`);
}

const quoteWindows = (s: string): string => `"${s}"`;
const quotePosix = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** The command as a person would type it. */
export function displayCommand({ file, args }: AgentCommand): string {
  const name = path.basename(file).replace(/\.(?:com|exe|bat|cmd)$/i, '');
  return [name, ...args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(' ');
}

/** Run an agent in this terminal and wait for it to exit. */
export function runHere(command: AgentCommand, env: NodeJS.ProcessEnv): number {
  assertPlain(command);
  const { file, args, cwd } = command;
  const batch = /\.(?:bat|cmd)$/i.test(file);
  // Ctrl+C belongs to the agent while it is running.
  const ignore = (): void => undefined;
  process.on('SIGINT', ignore);
  try {
    const result = batch
      ? spawnSync([file, ...args].map(quoteWindows).join(' '), { cwd, env, stdio: 'inherit', shell: true })
      : spawnSync(file, args, { cwd, env, stdio: 'inherit' });
    if (result.error) throw result.error;
    return result.status ?? 1;
  } finally {
    process.off('SIGINT', ignore);
  }
}

/** The program and arguments that open a new terminal window running an agent. */
export function terminalCommand(
  command: AgentCommand,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): { file: string; args: string[]; verbatim: boolean } {
  const { file, args, cwd } = command;
  if (platform === 'win32') {
    const cmd = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
    const line = [file, ...args].map(quoteWindows).join(' ');
    // `call` keeps a quote from being the first character, where cmd.exe would need a second, nested pair.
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

export function openTerminal(command: AgentCommand, env: NodeJS.ProcessEnv): void {
  assertPlain(command);
  const { file, args, verbatim } = terminalCommand(command, env);
  const child = spawn(file, args, { cwd: command.cwd, env, detached: true, stdio: 'ignore', windowsVerbatimArguments: verbatim });
  child.on('error', () => undefined);
  child.unref();
}
