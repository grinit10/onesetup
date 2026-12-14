import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { getTemplatePath } from '../../src/templates/index.js';
import { createSandbox, writeExecutable } from '../helpers.js';

const AUTO_CAPTURE = getTemplatePath('auto-capture.mjs');
const GUARDRAIL = getTemplatePath('guard-dangerous-git.mjs');
const SESSION_INJECT = getTemplatePath('session-memory-inject.mjs');

function runScript(
  scriptPath: string,
  {
    args = [],
    input = '',
    cwd = process.cwd(),
    env = process.env,
  }: { args?: string[]; input?: string; cwd?: string; env?: NodeJS.ProcessEnv } = {}
) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    input,
    cwd,
    env,
    encoding: 'utf8',
  });
}

function runWithWrapper(
  code: string,
  {
    args = [],
    input = '',
    cwd = process.cwd(),
    env = process.env,
  }: { args?: string[]; input?: string; cwd?: string; env?: NodeJS.ProcessEnv } = {}
) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', code, '--', ...args], {
    input,
    cwd,
    env,
    encoding: 'utf8',
  });
}

function envForHome(home: string, extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
  for (const [k, v] of Object.entries(extra)) {
    if (k.toLowerCase() === 'path') {
      for (const existing of Object.keys(out)) {
        if (existing.toLowerCase() === 'path') delete out[existing];
      }
      if (v !== undefined) out.PATH = v;
    } else if (v === undefined) {
      delete out[k];
    } else {
      out[k] = v;
    }
  }
  return out;
}

test('auto-capture.mjs handles enabled/disabled manifests, Windows and POSIX paths, before-session and detached runs', (t) => {
  const s = createSandbox(t);
  const env = envForHome(s.home, { PATH: '', Path: '' });

  // Disabled / missing manifest + invalid stdin JSON
  const disabled = runScript(AUTO_CAPTURE, { input: '{bad', cwd: s.repo, env });
  assert.equal(disabled.status, 0);
  assert.equal(disabled.stdout, '{}');

  // Manifest with hook disabled
  s.write('.agents/hooks.manifest.json', { version: 1, hooks: [{ id: 'ac', script: 'hooks/auto-capture.mjs', enabled: false }] });
  assert.equal(runScript(AUTO_CAPTURE, { input: '{}', cwd: s.repo, env }).stdout, '{}');

  // Enable hook and provide fake onesetup.cmd logging its args
  s.write('.agents/hooks.manifest.json', { version: 1, hooks: [{ id: 'ac', script: 'hooks/auto-capture.mjs', enabled: true }] });
  const binDir = path.join(s.home, 'fake-bin');
  const logFile = path.join(s.home, 'invoked.log');
  if (process.platform === 'win32') {
    s.write('fake-bin/onesetup.cmd', `@echo off\r\necho %*>>"${logFile}"\r\n`);
  } else {
    writeExecutable(s, 'fake-bin/onesetup', `#!/bin/sh\necho "$@" >> "${logFile}"\n`);
  }

  // No PATH key at all -> findOnesetup returns null (delete PATH inside child so Windows cannot re-inject it)
  const scriptUrlInit = pathToFileURL(AUTO_CAPTURE).href;
  const winNoPath = runWithWrapper(
    `for (const k of Object.keys(process.env)) if (k.toLowerCase() === 'path') delete process.env[k]; await import(${JSON.stringify(scriptUrlInit)});`,
    { input: JSON.stringify({ transcript_path: 'rollout-1.jsonl' }), cwd: s.repo, env: envForHome(s.home) }
  );
  assert.equal(winNoPath.stdout, '{}');
  // POSIX with no PATH and no onesetup -> findOnesetup returns null on POSIX too
  const posixNoBin = runWithWrapper(
    `Object.defineProperty(process, 'platform', { value: 'linux', configurable: true }); for (const k of Object.keys(process.env)) if (k.toLowerCase() === 'path') delete process.env[k]; await import(${JSON.stringify(scriptUrlInit)});`,
    { input: JSON.stringify({ transcript_path: 'rollout-1.jsonl' }), cwd: s.repo, env: envForHome(s.home) }
  );
  assert.equal(posixNoBin.stdout, '{}');

  // Relative dir + real binDir on PATH: before-session with codex transcript, claude transcript, and unknown transcript
  const winEnv = envForHome(s.home, { PATH: `relative-dir${path.delimiter}${binDir}` });
  const r1 = runScript(AUTO_CAPTURE, {
    args: ['--before-session'],
    input: JSON.stringify({ transcript_path: 'rollout-123.jsonl', cwd: s.repo }),
    cwd: s.repo,
    env: winEnv,
  });
  assert.equal(r1.status, 0);
  assert.equal(r1.stdout, '');

  const r2 = runScript(AUTO_CAPTURE, {
    args: ['--before-session'],
    input: JSON.stringify({ transcript_path: 'session.jsonl', cwd: path.join(s.repo, 'nonexistent') }),
    cwd: s.repo,
    env: winEnv,
  });
  assert.equal(r2.status, 0);

  const r3 = runScript(AUTO_CAPTURE, {
    args: ['--before-session'],
    input: JSON.stringify({}),
    cwd: s.repo,
    env: winEnv,
  });
  assert.equal(r3.status, 0);

  const logged = fs.readFileSync(logFile, 'utf8');
  assert.match(logged, /--from claude-code/);
  assert.match(logged, /--from codex/);
  assert.match(logged, /--from auto/);

  // Detached (non-before-session) run on Windows with codex transcript
  const rDetached = runScript(AUTO_CAPTURE, {
    input: JSON.stringify({ transcript_path: 'rollout-9.jsonl', cwd: s.repo }),
    cwd: s.repo,
    env: winEnv,
  });
  assert.equal(rDetached.status, 0);
  assert.equal(rDetached.stdout, '{}');

  // POSIX branch via lightweight platform wrapper (spawning non-executable dummy triggers child error handler cleanly)
  writeExecutable(s, '.local/bin/onesetup');
  const scriptUrl = pathToFileURL(AUTO_CAPTURE).href;
  const posixOut = runWithWrapper(
    `Object.defineProperty(process, 'platform', { value: 'linux', configurable: true }); await import(${JSON.stringify(scriptUrl)});`,
    {
      input: JSON.stringify({ transcript_path: 'abc.jsonl', cwd: s.repo }),
      cwd: s.repo,
      env: envForHome(s.home, { PATH: '' }),
    }
  );
  assert.equal(posixOut.status, 0);
  assert.equal(posixOut.stdout, '{}');
});

test('guard-dangerous-git.mjs covers remaining heredoc, quoting, wrapper, shell, and payload branches', () => {
  const run = (payload: unknown) =>
    runScript(GUARDRAIL, { input: typeof payload === 'string' ? payload : JSON.stringify(payload) });

  // Invalid JSON stdin returns 0
  assert.equal(run('{not-json').status, 0);
  // Null payload and empty command allow
  assert.equal(run('null').status, 0);
  assert.equal(run({ tool_input: {} }).status, 0);
  // Payload without tool_input using cmd / CommandLine
  assert.equal(run({ cmd: 'git reset --hard' }).status, 2);
  assert.equal(run({ CommandLine: 'git reset --hard' }).status, 2);

  // Cursor missing command -> allows
  assert.equal(run({ hook_event_name: 'beforeShellExecution' }).stdout, '{}');

  // Antigravity variants: non-shell tool, missing toolCall, commandLine/command/cmd
  const decisionOf = (payload: unknown) => (JSON.parse(run(payload).stdout) as { decision: string }).decision;
  assert.equal(decisionOf({ hookEventName: 'PreToolUse', toolCall: { name: 'view_file', args: { command: 'git reset --hard' } } }), 'allow');
  assert.equal(decisionOf({ conversationId: 'c1' }), 'allow');
  assert.equal(decisionOf({ toolCall: { args: { commandLine: 'git reset --hard' } } }), 'deny');
  assert.equal(decisionOf({ toolCall: { args: { command: 'git reset --hard' } } }), 'deny');
  assert.equal(decisionOf({ toolCall: { args: { cmd: 'git reset --hard' } } }), 'deny');
  assert.equal(decisionOf({ toolCall: { name: 'run_command', args: {} } }), 'allow');

  // Heredoc with tab stripping (<<-EOF) and unclosed heredoc
  assert.equal(run({ command: 'sh <<-EOF\n\tgit reset --hard\n\tEOF' }).status, 2);
  assert.equal(run({ command: 'cat <<EOF\nnever closed' }).status, 0);

  // $(...) with escaped quotes, single quotes, backslash, nested parens, and unclosed $(
  assert.equal(run({ command: 'echo "$(echo "a\\"b" \'c\' \\) (nested))"' }).status, 0);
  assert.equal(run({ command: 'echo "$(git reset --hard' }).status, 2);

  // Backticks: closed and unclosed
  assert.equal(run({ command: 'echo `git reset --hard`' }).status, 2);
  assert.equal(run({ command: 'echo `unclosed' }).status, 0);

  // Backslash-newline continuation and escaped shell character
  assert.equal(run({ command: 'git \\\nreset --hard' }).status, 2);
  assert.equal(run({ command: 'echo hello\\ world' }).status, 0);

  // Git global flag without value, non-recursive rm /, cmd rmdir /s
  assert.equal(run({ command: 'git --no-pager reset --hard' }).status, 2);
  assert.equal(run({ command: 'rm /' }).status, 0);
  assert.equal(run({ command: 'rmdir /s C:\\' }).status, 2);

  // Prefix with -u/-n value, prefix-only command, xargs with and without command
  assert.equal(run({ command: 'sudo -u root -E git reset --hard' }).status, 2);
  assert.equal(run({ command: 'FOO=1 sudo' }).status, 0);
  assert.equal(run({ command: 'xargs -n 1 git reset --hard' }).status, 2);
  assert.equal(run({ command: 'xargs -n 1' }).status, 0);

  // Shells: eval, bash without -c, bash -c missing script, powershell -Command, MAX_DEPTH recursion
  assert.equal(run({ command: 'eval git reset --hard' }).status, 2);
  assert.equal(run({ command: 'bash script.sh' }).status, 0);
  assert.equal(run({ command: 'bash -c' }).status, 0);
  assert.equal(run({ command: 'powershell -Command git reset --hard' }).status, 2);
  assert.equal(run({ command: 'eval eval eval eval eval eval eval git reset --hard' }).status, 0);
});

test('session-memory-inject.mjs covers repo root lookup, auto-capture refresh, mark checks, truncation, configs, and output formats', (t) => {
  const s = createSandbox(t);
  const env = envForHome(s.home);

  // Empty/invalid stdin, no sections -> Claude outputs nothing, Antigravity & Cursor output {}
  assert.equal(runScript(SESSION_INJECT, { input: '{bad', cwd: s.repo, env }).stdout, '');
  assert.equal(runScript(SESSION_INJECT, { input: JSON.stringify({ hook_event_name: 'sessionStart', workspace_roots: [s.repo] }), cwd: s.repo, env }).stdout, '{}');
  assert.equal(runScript(SESSION_INJECT, { input: JSON.stringify({ workspacePaths: [s.repo] }), cwd: s.repo, env }).stdout, '{}');

  // findRepoRoot: .git-only repo, deep nesting > 12 levels, and filesystem root walk
  const gitOnly = path.join(s.home, 'git-only');
  fs.mkdirSync(path.join(gitOnly, '.git'), { recursive: true });
  const nested = path.join(gitOnly, 'a', 'b');
  fs.mkdirSync(nested, { recursive: true });
  assert.equal(runScript(SESSION_INJECT, { input: JSON.stringify({ cwd: nested }), cwd: nested, env }).status, 0);

  const deepDir = path.join(s.home, 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8', 'd9', 'd10', 'd11', 'd12', 'd13');
  fs.mkdirSync(deepDir, { recursive: true });
  assert.equal(runScript(SESSION_INJECT, { input: JSON.stringify({ cwd: deepDir }), cwd: deepDir, env }).status, 0);

  const fsRoot = path.parse(s.home).root;
  assert.equal(runScript(SESSION_INJECT, { input: JSON.stringify({ cwd: fsRoot }), cwd: s.home, env }).status, 0);

  // refreshHandoff when auto-capture.mjs exists
  s.write('.agents/hooks/auto-capture.mjs', 'process.exit(0);\n');

  // Handoff mark variants: auto-same-client (ignored), expired auto (ignored), fresh other-client (included), bad JSON mark (included), empty after mark (ignored), too short (ignored), truncated (>5000 chars), EISDIR (caught)
  const makeAutoNote = (body: string, meta: Record<string, unknown>) => {
    const sha = crypto.createHash('sha256').update(body.trimEnd()).digest('hex');
    return `${body}\n<!-- onesetup:capture ${JSON.stringify({ sha, ...meta })} -->\n`;
  };
  const freshAt = new Date().toISOString();
  const staleAt = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  const handoffBody = '# Active Handoff\n\nInvestigating the remaining parser edge cases in detail.';

  // Same client auto note -> ignored
  s.write('code/repo/.agents/memory/local/HANDOFF.md', makeAutoNote(handoffBody, { auto: true, client: 'codex', at: freshAt }));
  assert.equal(runScript(SESSION_INJECT, { input: JSON.stringify({ cwd: s.repo, transcript_path: 'rollout-1.jsonl' }), cwd: s.repo, env }).stdout, '');

  // Expired auto note -> ignored
  s.write('code/repo/.agents/memory/local/HANDOFF.md', makeAutoNote(handoffBody, { auto: true, client: 'codex', at: staleAt }));
  assert.equal(runScript(SESSION_INJECT, { input: JSON.stringify({ cwd: s.repo, transcript_path: 'abc.jsonl' }), cwd: s.repo, env }).stdout, '');

  // Fresh auto note for different client -> included; also claude-code skips project memory
  s.write('code/repo/.agents/memory/local/HANDOFF.md', makeAutoNote(handoffBody, { auto: true, client: 'codex', at: freshAt }));
  s.write('code/repo/.agents/memory/local/MEMORY.md', '# Project Memory\n\n- Keep builds fast\n');
  const forClaude = runScript(SESSION_INJECT, { input: JSON.stringify({ cwd: s.repo, transcript_path: 'abc.jsonl' }), cwd: s.repo, env });
  assert.match(forClaude.stdout, /Workspace Handoff/);
  assert.doesNotMatch(forClaude.stdout, /Project Memory/);

  // Bad JSON mark + truncation + all 4 sections + Cursor output + long memory truncation
  s.write('code/repo/.agents/memory/local/HANDOFF.md', `${'X'.repeat(5100)}\n<!-- onesetup:capture {broken} -->\n`);
  s.write('.agents/memory/active-context.md', '# Global Active\n\nWorking across multiple repositories carefully.\n');
  s.write('.agents/memory/MEMORY.md', `# Shared\n\n- ${'M'.repeat(2600)}\n`);
  s.write('.agents/braid.config.json', 'null');
  const forCursor = runScript(SESSION_INJECT, {
    input: JSON.stringify({ hook_event_name: 'sessionStart', cwd: s.repo }),
    cwd: s.repo,
    env,
  });
  const cursorJson = JSON.parse(forCursor.stdout) as { additional_context: string };
  assert.match(cursorJson.additional_context, /\[Workspace Handoff:/);
  assert.match(cursorJson.additional_context, /\[Global Active Context:/);
  assert.match(cursorJson.additional_context, /\[Project Memory:/);
  assert.match(cursorJson.additional_context, /\[Shared Memory:/);
  assert.match(cursorJson.additional_context, /\.\.\. \[truncated\]/);

  // Antigravity with memory.targets.gemini === false still gets Shared Memory; with profile.instructions: ['memory'] skips Shared Memory
  s.write('.agents/onesetup.config.json', { memory: { sync: true, targets: { gemini: false } } });
  const agNoGemini = runScript(SESSION_INJECT, { input: JSON.stringify({ hookEventName: 'SessionStart', cwd: s.repo }), cwd: s.repo, env });
  assert.match(agNoGemini.stdout, /Shared Memory/);

  s.write('.agents/onesetup.config.json', { profile: { instructions: ['memory'] } });
  const agProfileMem = runScript(SESSION_INJECT, { input: JSON.stringify({ hookEventName: 'SessionStart', cwd: s.repo }), cwd: s.repo, env });
  assert.doesNotMatch(agProfileMem.stdout, /Shared Memory/);

  // Empty after capture mark, too short, heading-only memory, and EISDIR catch on readMeaningful
  s.write('code/repo/.agents/memory/local/HANDOFF.md', '\n<!-- onesetup:capture {"auto":false,"sha":"x"} -->\n');
  s.write('.agents/memory/active-context.md', '# Title\n- **Note:** none\n');
  s.write('code/repo/.agents/memory/local/MEMORY.md', '# Only heading\n');
  assert.equal(runScript(SESSION_INJECT, { input: JSON.stringify({ cwd: s.repo }), cwd: s.repo, env }).stdout, '');

  fs.unlinkSync(path.join(s.repo, '.agents', 'memory', 'local', 'HANDOFF.md'));
  fs.mkdirSync(path.join(s.repo, '.agents', 'memory', 'local', 'HANDOFF.md'));
  assert.equal(runScript(SESSION_INJECT, { input: JSON.stringify({ cwd: s.repo }), cwd: s.repo, env }).stdout, '');

  // Exercise readStdinSync catch branch via wrapper where fs.readFileSync(0) throws
  const injectUrl = pathToFileURL(SESSION_INJECT).href;
  const stdinErr = runWithWrapper(
    `import fs from 'node:fs'; const orig = fs.readFileSync; fs.readFileSync = (p, ...rest) => { if (p === 0) throw new Error('EAGAIN'); return orig(p, ...rest); }; await import(${JSON.stringify(injectUrl)});`,
    { cwd: s.repo, env }
  );
  assert.equal(stdinErr.status, 0);
});
