#!/usr/bin/env node
/**
 * Keeps the handoff note up to date by running `onesetup handoff capture --auto`. Runs after every answer
 * in Claude Code and Codex, and before session-memory-inject.mjs hands the note to a new session, which
 * covers a session that was cut off halfway. It does nothing unless `onesetup handoff auto on` was used.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const isWindows = process.platform === 'win32';

function isEnabled() {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.agents', 'hooks.manifest.json'), 'utf8'));
    return manifest.hooks.some((h) => h.script === 'hooks/auto-capture.mjs' && h.enabled !== false);
  } catch {
    return false;
  }
}

/** Full path of the command: Windows would otherwise prefer a file with this name in the repository. */
function findOnesetup() {
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === 'path');
  const dirs = (key ? process.env[key] : '').split(path.delimiter);
  if (!isWindows) dirs.push(path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin');
  for (const dir of dirs) {
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, isWindows ? 'onesetup.cmd' : 'onesetup');
    if (fs.existsSync(file)) return file;
  }
  return null;
}

function readPayload() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    return {};
  }
}

function main() {
  const beforeSession = process.argv[2] === '--before-session';
  const payload = readPayload();
  const command = isEnabled() ? findOnesetup() : null;
  // Codex names its session files rollout-*; Claude Code names them after the session.
  const transcript = typeof payload.transcript_path === 'string' ? path.basename(payload.transcript_path) : '';
  const client = transcript.startsWith('rollout-') ? 'codex' : transcript.endsWith('.jsonl') ? 'claude-code' : '';
  const other = { codex: 'claude-code', 'claude-code': 'codex' }[client] ?? 'auto';
  const from = beforeSession ? other : client;

  // eslint-disable-next-line no-control-regex
  if (command && from && !(isWindows && /["%!&|<>^\r\n\u0000]/.test(command))) {
    const args = ['handoff', 'capture', '--auto', '--from', from];
    const options = {
      cwd: typeof payload.cwd === 'string' && fs.existsSync(payload.cwd) ? payload.cwd : process.cwd(),
      stdio: 'ignore',
      windowsHide: true,
      shell: isWindows,
      // Keeps cmd.exe from running a node.exe that a repository put in its own folder.
      env: { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' },
    };
    const start = beforeSession ? spawnSync : spawn;
    const extra = beforeSession ? { timeout: 6000 } : { detached: true };
    const child = isWindows
      ? start(`"${command}" ${args.join(' ')}`, { ...options, ...extra })
      : start(command, args, { ...options, ...extra });
    if (!beforeSession) {
      child.on('error', () => {});
      child.unref();
    }
  }
  // Codex only accepts JSON from a hook that runs after an answer.
  if (!beforeSession) process.stdout.write('{}');
}

main();
