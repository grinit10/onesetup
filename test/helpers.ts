import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';

export interface Sandbox {
  home: string;
  repo: string;
  /** Options that point every Onesetup command at the sandbox instead of the real machine. */
  opts: { home: string; env: NodeJS.ProcessEnv; workspace: string; quiet: true };
  write(file: string, content: unknown): void;
  read(file: string): string;
  readJson(file: string): Record<string, unknown>;
  exists(file: string): boolean;
}

/** This user's environment without the variables that point an agent at its real folders, such as HERMES_HOME. */
export function withoutAgentHomes(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !/^(?:HERMES_HOME|OPENCLAW_\w+|CLAUDE_CONFIG_DIR|CODEX_HOME|COPILOT_HOME|GEMINI_CLI_HOME)$/i.test(name))
  );
}

/** A throwaway home directory with a repository inside it. Paths are relative to the home directory. */
export function createSandbox(t: TestContext): Sandbox {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-test-')));
  // A capture running in the background may still be using the folder for a moment.
  t.after(() => fs.promises.rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const repo = path.join(home, 'code', 'repo');
  fs.mkdirSync(repo, { recursive: true });
  // Every path a test touches stays in the sandbox: a path that resolves anywhere else fails the test instead.
  const at = (file: string): string => {
    const full = path.resolve(home, file);
    const rel = path.relative(home, full);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`Refused: ${file} is outside the test sandbox ${home}.`);
    return full;
  };
  return {
    home,
    repo,
    opts: {
      home,
      workspace: repo,
      quiet: true,
      env: {
        ...withoutAgentHomes(process.env),
        HOME: home,
        USERPROFILE: home,
        APPDATA: at('AppData/Roaming'),
        LOCALAPPDATA: at('AppData/Local'),
        XDG_CONFIG_HOME: at('.config'),
      },
    },
    write(file, content) {
      fs.mkdirSync(path.dirname(at(file)), { recursive: true });
      fs.writeFileSync(at(file), typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n');
    },
    read: (file) => fs.readFileSync(at(file), 'utf8'),
    readJson: (file) => JSON.parse(fs.readFileSync(at(file), 'utf8')) as Record<string, unknown>,
    exists: (file) => fs.existsSync(at(file)),
  };
}

/** Snapshot every file and link below a directory, for proving that a run changed nothing. */
export function snapshot(dir: string, ignore: RegExp = /(?!)/): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full).split(path.sep).join('/');
      if (ignore.test(rel)) continue;
      if (entry.isSymbolicLink()) out[rel] = `link:${fs.readlinkSync(full)}`;
      else if (entry.isDirectory()) walk(full);
      else out[rel] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(dir);
  return out;
}

type Json = Record<string, unknown>;

/** Write a Claude Code session for the sandbox repository. Each row is one second after the previous one. */
export function writeClaudeSession(s: Sandbox, rows: Array<[role: 'user' | 'assistant', text: string]>, start = new Date(Date.now() - 60_000), id = 'session', cwd = s.repo): void {
  const dir = path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-');
  const lines = rows.map(([type, text], i): Json => ({
    type,
    cwd,
    timestamp: new Date(start.getTime() + i * 1000).toISOString(),
    message: { role: type, model: 'm', content: [{ type: 'text', text }] },
  }));
  s.write(`.claude/projects/${dir}/${id}.jsonl`, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

export function writeCodexSession(s: Sandbox, request: string, reply: string, at = new Date()): void {
  const message = (role: string, text: string): Json => ({
    timestamp: at.toISOString(),
    type: 'response_item',
    payload: { type: 'message', role, content: [{ type: 'text', text }] },
  });
  const rows = [{ type: 'session_meta', payload: { id: 'cx', cwd: s.repo, source: 'cli' } }, message('user', request), message('assistant', reply)];
  s.write('.codex/sessions/2026/02/01/rollout-x.jsonl', rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

/** Put a command on the sandbox's PATH that runs a Node.js script, the way npm installs one. Returns the environment. */
export function installCommand(s: Sandbox, name: string, script: string): NodeJS.ProcessEnv {
  const bin = path.join(s.home, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(bin, `${name}.cmd`), `@"${process.execPath}" "${script}" %*\r\n`);
  } else {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  }
  const env = { ...s.opts.env };
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key];
  // Only system folders besides it, so a real agent on this machine can never be started by a test.
  env.PATH = [bin, ...(process.platform === 'win32' ? ['C:\\Windows\\System32'] : ['/usr/bin', '/bin'])].join(path.delimiter);
  return env;
}
