/**
 * Tests the real runtime hook (`templates/context-optimizer.mjs`) inside this process, so its coverage is counted.
 * The hook is pointed at a throwaway folder and given a fake `spawn`, so no program is ever started.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { getTemplatePath } from '../../src/templates/index.js';

type Spawned = { status?: number | null; error?: Error; stdout?: string };
type SpawnFn = (file: string, args: string[], options: Record<string, unknown>) => Spawned;
interface Hook {
  commandCategories: string[];
  parseSimpleCommand: (raw: unknown) => string[] | null;
  planShell: (input: {
    client: string; command: unknown; config: object; platform: string; executable: () => string | null;
    ask?: (exe: string, command: string) => { status: number; text: string } | null;
  }) => { args: string[]; original: string[]; category: string; allow: boolean } | null;
  runShell: (version: string, client: string, args: string[]) => void;
  runOptimizer: (client: string, event: string, version: string) => void;
  useRuntime: (overrides: Record<string, unknown>) => void;
}

const templateFile = getTemplatePath('context-optimizer.mjs');
const hook = await import(pathToFileURL(templateFile).href) as Hook;
const VERSION = '1.0.0';
const MAX = 4 * 1024 * 1024;

interface Harness {
  root: string;
  output: string[];
  spawned: Array<{ file: string; args: string[]; options: Record<string, unknown> }>;
  /** Replaces how the fake `spawn` answers. The default answers every `rtk rewrite` with "no rewrite" and every run with success. */
  answer: SpawnFn;
  /** Sets the bytes the hook reads from "stdin". A chunk size smaller than the input makes the hook read in several parts. */
  feed(payload: unknown, chunk?: number): void;
  config(value: unknown): void;
  fakeRtk(platform?: string, arch?: string, mutate?: (dir: string, executable: string) => void): string;
  exitCode(): number | string | null | undefined;
}

function harness(t: test.TestContext, platform = 'linux', config: unknown = { enabled: true }): Harness {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-hook-')));
  const state: Harness = {
    root,
    output: [],
    spawned: [],
    answer: (_file, args) => (args[0] === 'rewrite' ? { status: 1, stdout: '' } : { status: 0 }),
    feed(payload, chunk = MAX + 2) {
      const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
      let position = 0;
      hook.useRuntime({
        read: (buffer: Buffer, offset: number, length: number) => {
          const size = Math.min(chunk, length, bytes.length - position);
          bytes.copy(buffer, offset, position, position + size);
          position += size;
          return size;
        },
      });
    },
    config: (value) => fs.writeFileSync(path.join(root, 'context.json'), typeof value === 'string' ? value : JSON.stringify(value)),
    fakeRtk(rtkPlatform = platform, arch = 'x64', mutate) {
      const dir = path.join(root, '.state', 'context', `rtk-oss-${VERSION}-${rtkPlatform}-${arch}`);
      const executable = path.join(dir, rtkPlatform === 'win32' ? 'rtk.exe' : 'rtk');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(executable, 'fake rtk program', { mode: 0o755 });
      fs.writeFileSync(path.join(dir, 'sha256'), `Onesetup verified RTK OSS SHA-256\n${createHash('sha256').update('fake rtk program').digest('hex')}\n`);
      mutate?.(dir, executable);
      return executable;
    },
    exitCode: () => process.exitCode,
  };
  if (config !== null) state.config(config);
  hook.useRuntime({
    root,
    platform,
    arch: 'x64',
    execPath: '/usr/bin/node',
    spawn: (file: string, args: string[], options: Record<string, unknown>) => {
      state.spawned.push({ file, args, options });
      return state.answer(file, args, options);
    },
    write: (text: string) => { state.output.push(text); },
  });
  state.feed('');
  process.exitCode = undefined;
  const savedEnv = Object.fromEntries(WATCHED_ENV.map((name) => [name, process.env[name]]));
  setEnv({ ONESETUP_CONTEXT_DISABLE: undefined });
  t.after(() => {
    setEnv(savedEnv);
    process.exitCode = undefined;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  return state;
}

const WATCHED_ENV = ['ONESETUP_CONTEXT_DISABLE', 'SHELL'] as const;

/** Sets or removes environment variables. The harness puts them back when the test ends. */
function setEnv(values: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

const rewriting = (table: Record<string, { status: number; stdout: string }>): SpawnFn => (_file, args) =>
  args[0] === 'rewrite' ? table[args[2]!] ?? { status: 1, stdout: '' } : { status: 0 };

type Out = { hookSpecificOutput?: Record<string, unknown>; permission?: string; updated_input?: Record<string, unknown> };
const lastOutput = (h: Harness): Out | null => (h.output.length === 0 ? null : JSON.parse(h.output.at(-1)!) as Out);

// ---------------------------------------------------------------------------------------------------------------
// Parsing and planning
// ---------------------------------------------------------------------------------------------------------------

test('parseSimpleCommand accepts plain commands, quoted words and a few safe punctuation marks', () => {
  const parse = hook.parseSimpleCommand;
  assert.deepEqual(parse('git  diff\tHEAD~1'), ['git', 'diff', 'HEAD~1']);
  assert.deepEqual(parse("grep -rn 'two words' src"), ['grep', '-rn', 'two words', 'src']);
  assert.deepEqual(parse('git commit -m "fix: it"'), ['git', 'commit', '-m', 'fix: it']);
  assert.deepEqual(parse('pytest a.py::case'), ['pytest', 'a.py::case']);
  assert.deepEqual(parse('git log HEAD^'), ['git', 'log', 'HEAD^']);
  assert.deepEqual(parse('git show @{u}'), null, 'braces are not plain text');
  assert.deepEqual(parse('git log a@b,c+d=e'), ['git', 'log', 'a@b,c+d=e']);
  assert.deepEqual(parse('echo ""'), null, 'an empty word is refused');
});

test('parseSimpleCommand refuses everything a shell could interpret', () => {
  const tooLong = `ls ${'a'.repeat(500)}`;
  const hostile = [
    undefined, 42, '', tooLong, 'ls | head', 'a && b', 'echo $HOME', 'cat `id`', 'ls > out', 'FOO=1 npm test', 'ls ~/x', 'cat "$HOME"',
    'cat "a\\b"', 'ls\nrm x', 'ls\rrm x', 'cat "it\'s"', 'ls src/*.ts', 'ls (x)', 'cat "wow!"', 'ls "snow\u2019man"', 'cat "unterminated',
    'ls \u0007bell', 'ls \u007fdel', '1ls', '-x', 'cat \'a"b\'', '~ls', '^ls', 'ls "tab\u0000"',
  ];
  for (const value of hostile) assert.equal(hook.parseSimpleCommand(value), null, String(value));
});

test('every command group in the hook is one the settings accept, and each one is reachable', () => {
  assert.deepEqual([...hook.commandCategories].sort(), ['build', 'files', 'git', 'github', 'infra', 'lint', 'tests']);
});

test('planShell keeps git display commands on every client and follows RTK for Claude Code only', () => {
  const exe = () => '/rtk';
  const ask3 = (text: string, status = 3): (() => { status: number; text: string } | null) => () => ({ status, text });
  const plan = (client: string, command: unknown, config: object = {}, platform = 'linux', ask?: ReturnType<typeof ask3>) =>
    hook.planShell({ client, command, config, platform, executable: exe, ...(ask ? { ask } : {}) });

  assert.deepEqual(plan('claude-code', 'git status'), { args: ['git', 'status'], original: ['git', 'status'], category: 'git', allow: false });
  assert.equal(plan('codex', 'git log --oneline -5')?.allow, true);
  assert.equal(plan('cursor', 'git diff --stat')?.allow, true);
  assert.equal(plan('codex', 'git status', { commands: { git: false } }), null);
  assert.equal(plan('codex', `git ${'status '.repeat(30)}`), null, 'a long git command is not on the approved list');
  assert.equal(plan('codex', 'git push'), null);

  assert.equal(plan('codex', 'npm run build', {}, 'linux', ask3('rtk npm run build')), null);
  assert.equal(plan('cursor', 'git diff HEAD~1', {}, 'linux', ask3('rtk git diff HEAD~1')), null);
  assert.equal(plan('claude-code', 'unknown-tool run', {}, 'linux', ask3('rtk unknown-tool run')), null);
  assert.equal(plan('claude-code', 'ls | wc', {}, 'linux', ask3('rtk ls')), null);

  assert.deepEqual(plan('claude-code', 'npm run build', {}, 'linux', ask3('rtk npm run build')),
    { args: ['npm', 'run', 'build'], original: ['npm', 'run', 'build'], category: 'build', allow: false });
  assert.equal(plan('claude-code', 'npm run build', {}, 'linux', ask3('rtk npm run build', 0))?.allow, true);
  assert.deepEqual(plan('claude-code', 'cat a.txt', {}, 'linux', ask3('rtk read a.txt'))?.args, ['read', 'a.txt']);
  assert.equal(plan('claude-code', 'npm run build', {}, 'linux', () => null), null);
  assert.equal(plan('claude-code', 'npm run build', {}, 'linux', ask3('')), null, 'an empty answer is not a rewrite');
  assert.equal(plan('claude-code', 'cat a.txt', {}, 'linux', ask3('rtk')), null, 'a bare rtk is not a rewrite');
  assert.equal(plan('claude-code', 'cat a.txt', {}, 'linux', ask3('rtk bypass cat a.txt')), null);
  assert.equal(plan('claude-code', 'cat a.txt', {}, 'linux', ask3('rtk read a.txt && rm -rf /')), null);
  assert.equal(plan('claude-code', 'cat a.txt', {}, 'linux', ask3('other read a.txt')), null);
  assert.equal(hook.planShell({ client: 'claude-code', command: 'npm run build', config: {}, platform: 'linux', executable: () => null, ask: ask3('rtk npm run build') }), null);
});

test('planShell honours group switches, Windows limits and machine-readable flags', () => {
  const rewrite = (command: string) => () => ({ status: 3, text: `rtk ${command}` });
  const plan = (command: string, config: object = {}, platform = 'linux') =>
    hook.planShell({ client: 'claude-code', command, config, platform, executable: () => '/rtk', ask: rewrite(command) });
  assert.equal(plan('npm run build', { commands: { build: false } }), null);
  assert.ok(plan('npm run build', { commands: { tests: false } }));
  assert.ok(plan('npm run build', null as unknown as object), 'a missing config means every group is on');
  assert.ok(plan('ls -la src', {}, 'darwin'));
  assert.equal(plan('ls -la src', {}, 'win32'), null);
  assert.ok(plan('docker ps', {}, 'win32'));
  for (const command of [
    'git status --porcelain', 'git log --format=%H', 'git diff --name-only', 'kubectl get pods -o json', 'kubectl get pods -o yaml',
    'kubectl get pods --output wide', 'gh pr list --json title', 'git diff -z', 'cargo build --message-format=json', 'pytest --junitxml=a.xml',
    'find . -delete', 'find . -exec ls x', 'find . -fprint out', 'rg --pre cat x', 'rg --pre-glob=x y',
  ]) assert.equal(plan(command), null, command);
  assert.ok(plan('kubectl get pods -o foo'), '-o followed by a value that is not an output format is fine');
  assert.ok(plan('grep -o x file'), '-o without a format value is fine');
  assert.ok(plan('grep -o'), '-o at the very end is fine');
  assert.ok(plan('git log --graph'));
});

// ---------------------------------------------------------------------------------------------------------------
// Running commands through RTK
// ---------------------------------------------------------------------------------------------------------------

test('runShell refuses anything a hook of this client could not have produced', (t) => {
  const h = harness(t);
  h.fakeRtk();
  const refuses = (client: string, ...args: string[]) => {
    process.exitCode = undefined;
    hook.runShell(VERSION, client, args);
    const code = process.exitCode;
    process.exitCode = undefined;
    return code === 2;
  };
  assert.ok(refuses('claude-code', 'rm', '-rf', 'x'), 'not an RTK subcommand');
  assert.ok(refuses('claude-code', 'git', 'status', '--', 'rm', 'x'), 'original is not an approved program');
  assert.ok(refuses('codex', 'npm', 'run', 'build'));
  assert.ok(refuses('codex', 'git', 'status', '--', 'git', 'diff'), 'the original must equal the RTK arguments for Codex');
  assert.ok(refuses('codex', 'git', 'push'));
  assert.ok(refuses('other', 'git', 'status'));
  assert.ok(refuses('claude-code', 'git', 'status', '--', 'git', "it's"), 'quotes are never accepted');
  assert.ok(refuses('claude-code', 'git', 'status', '--', 'git', 'a'.repeat(400)));
  assert.ok(refuses('claude-code', 'git', 'log', '--', 'git', 'caf\u00e9'));
  assert.ok(refuses('claude-code'), 'no arguments');
  assert.equal(h.spawned.length, 0, 'nothing was started');
});

test('runShell runs RTK, keeps its exit code and records savings in a private database', (t) => {
  const h = harness(t);
  const rtk = h.fakeRtk();
  h.answer = () => ({ status: 7 });
  hook.runShell(VERSION, 'claude-code', ['npm', 'run', 'build']);
  assert.equal(process.exitCode, 7);
  const call = h.spawned[0]!;
  assert.equal(call.file, rtk);
  assert.deepEqual(call.args, ['npm', 'run', 'build']);
  const env = call.options.env as Record<string, string>;
  assert.equal(env.RTK_TELEMETRY_DISABLED, '1');
  assert.equal(env.RTK_DB_PATH, path.join(h.root, '.state', 'context', 'savings', 'claude-code.db'));

  process.exitCode = undefined;
  h.answer = () => ({ status: null });
  hook.runShell(VERSION, 'claude-code', ['read', 'a.txt', '--', 'cat', 'a.txt']);
  assert.equal(process.exitCode, 1, 'a program that was stopped counts as a failure');
});

test('runShell does not record savings when tracking is off or the database files cannot be used', (t) => {
  const h = harness(t, 'linux', { enabled: true, metrics: false });
  h.fakeRtk();
  hook.runShell(VERSION, 'claude-code', ['git', 'status']);
  assert.equal((h.spawned[0]!.options.env as Record<string, string>).RTK_DB_PATH, undefined);

  h.config({ enabled: true });
  fs.mkdirSync(path.join(h.root, '.state', 'context', 'savings', 'claude-code.db-wal'), { recursive: true });
  hook.runShell(VERSION, 'claude-code', ['git', 'status']);
  assert.equal((h.spawned[1]!.options.env as Record<string, string>).RTK_DB_PATH, undefined, 'a folder where a database file belongs is left alone');

  fs.rmSync(path.join(h.root, '.state', 'context', 'savings'), { recursive: true });
  fs.writeFileSync(path.join(h.root, '.state', 'context', 'savings'), 'a file where the folder belongs');
  hook.runShell(VERSION, 'claude-code', ['git', 'status']);
  assert.equal((h.spawned[2]!.options.env as Record<string, string>).RTK_DB_PATH, undefined);
});

test('runShell runs the original command when RTK is missing, switched off, fails to start or the settings are unreadable', (t) => {
  const run = (h: Harness, ...args: string[]) => {
    h.spawned.length = 0;
    process.exitCode = undefined;
    hook.runShell(VERSION, 'claude-code', args);
  };
  const h = harness(t);
  // No RTK program at all.
  run(h, 'git', 'status');
  assert.deepEqual(h.spawned.map((call) => call.file), ['git']);
  assert.deepEqual(h.spawned[0]!.options.shell, false);

  h.fakeRtk();
  for (const config of [{ enabled: false }, { enabled: true, shell: false }, { enabled: true, commands: { git: false } }]) {
    h.config(config);
    run(h, 'git', 'status');
    assert.deepEqual(h.spawned.map((call) => call.file), ['git'], JSON.stringify(config));
  }
  h.config({ enabled: true });
  setEnv({ ONESETUP_CONTEXT_DISABLE: '1' });
  run(h, 'git', 'status');
  assert.deepEqual(h.spawned.map((call) => call.file), ['git']);
  setEnv({ ONESETUP_CONTEXT_DISABLE: undefined });

  h.config('{ not json');
  run(h, 'git', 'status');
  assert.deepEqual(h.spawned.map((call) => call.file), ['git'], 'unreadable settings');
  h.config({ enabled: true });

  // RTK cannot be started: the original command runs, and its exit code is kept.
  h.answer = (file) => (file === 'git' ? { status: 3 } : { error: new Error('spawn failed') });
  run(h, 'git', 'status');
  assert.deepEqual(h.spawned.map((call) => call.file).length, 2);
  assert.equal(process.exitCode, 3);

  const errors: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { errors.push(args); });
  h.answer = (file) => (file === 'git' ? { error: new Error('no git') } : { error: new Error('spawn failed') });
  run(h, 'git', 'status');
  assert.equal(process.exitCode, 1);
  assert.match(String(errors[0]![0]), /could not run git: no git/);
  h.answer = () => ({ error: new Error('x'), status: null });
  run(h, 'npm', 'run', 'build', '--', 'npm', 'run', 'build');
  assert.equal(process.exitCode, 1);
});

test('on Windows the original command runs through a shell only when every word is plain', (t) => {
  const h = harness(t, 'win32');
  const errors: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { errors.push(args); });
  const exe = h.fakeRtk('win32');
  assert.ok(exe.endsWith('rtk.exe'));
  h.answer = (file) => (file === exe ? { error: new Error('cannot start') } : { status: 0 });
  hook.runShell(VERSION, 'claude-code', ['npm', 'run', 'build', '--', 'npm', 'run', 'build']);
  const fallback = h.spawned.at(-1)!;
  assert.equal(fallback.file, 'npm');
  assert.equal(fallback.options.shell, true);

  hook.runShell(VERSION, 'claude-code', ['git', 'status']);
  assert.equal(h.spawned.at(-1)!.options.shell, false, 'git is a real program on Windows');

  const before = h.spawned.length;
  hook.runShell(VERSION, 'claude-code', ['npm', 'run', 'build', '--', 'npm', 'run', 'say hello']);
  assert.equal(h.spawned.length, before + 1, 'RTK was tried, then nothing else was started');
  assert.equal(process.exitCode, 1);
  assert.match(String(errors.at(-1)![0]), /could not run this command through its optimizer/);
});

test('on Windows the files group never runs even when a hook asks for it', (t) => {
  const h = harness(t, 'win32');
  h.fakeRtk('win32');
  hook.runShell(VERSION, 'claude-code', ['ls', '--', 'ls']);
  assert.equal(h.spawned.length, 1);
  assert.equal(h.spawned[0]!.file, 'ls', 'the original ran, not RTK');
});

test('rtkExecutable accepts only a verified file of a sane size', (t) => {
  const h = harness(t);
  const run = () => {
    h.spawned.length = 0;
    hook.runShell(VERSION, 'claude-code', ['git', 'status']);
    return h.spawned[0]!.file;
  };
  const dirName = `rtk-oss-${VERSION}-linux-x64`;
  const dir = path.join(h.root, '.state', 'context', dirName);

  h.fakeRtk('linux', 'x64', (_d, exe) => fs.writeFileSync(exe, 'tampered'));
  assert.equal(run(), 'git', 'the file no longer matches its digest');
  h.fakeRtk();
  assert.notEqual(run(), 'git');

  fs.writeFileSync(path.join(dir, 'sha256'), 'Some other header\nabc\n');
  assert.equal(run(), 'git', 'wrong header');
  fs.writeFileSync(path.join(dir, 'sha256'), 'Onesetup verified RTK OSS SHA-256\nnot-hex\n');
  assert.equal(run(), 'git', 'wrong digest format');
  fs.writeFileSync(path.join(dir, 'sha256'), 'Onesetup verified RTK OSS SHA-256\n');
  assert.equal(run(), 'git', 'missing digest');

  h.fakeRtk();
  fs.rmSync(path.join(dir, 'rtk'));
  fs.mkdirSync(path.join(dir, 'rtk'));
  assert.equal(run(), 'git', 'a folder is not a program');
  fs.rmSync(path.join(dir, 'rtk'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'rtk'), '', { mode: 0o755 });
  assert.equal(run(), 'git', 'an empty file');
  fs.truncateSync(path.join(dir, 'rtk'), 31_000_000);
  assert.equal(run(), 'git', 'a file that is too big');
  fs.rmSync(path.join(dir, 'rtk'));
  assert.equal(run(), 'git', 'a missing file');
});

// ---------------------------------------------------------------------------------------------------------------
// The shell hook
// ---------------------------------------------------------------------------------------------------------------

const bash = (command: string, extra: Record<string, unknown> = {}) =>
  ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', permission_mode: 'default', tool_input: { command, description: 'd' }, ...extra });
const cursorShell = (command: string) => ({ hook_event_name: 'preToolUse', tool_name: 'Shell', tool_input: { command } });

function fire(h: Harness, client: string, event: string, payload: unknown): Out | null {
  h.output.length = 0;
  h.feed(payload);
  hook.runOptimizer(client, event, VERSION);
  return lastOutput(h);
}

test('the shell hook rewrites a plain git command for Claude Code and asks before running it', (t) => {
  const h = harness(t);
  h.fakeRtk();
  const out = fire(h, 'claude-code', 'shell', bash('git status'))!.hookSpecificOutput!;
  assert.equal(out.hookEventName, 'PreToolUse');
  assert.equal(out.permissionDecision, undefined);
  const updated = out.updatedInput as { command: string; description: string };
  assert.equal(updated.description, 'd');
  assert.match(updated.command, /^\/usr\/bin\/node .*shell-runner\.mjs claude-code git status$/);
});

test('the shell hook approves git display commands for Codex and Cursor, and nothing else', (t) => {
  const h = harness(t);
  h.fakeRtk();
  const codex = fire(h, 'codex', 'shell', bash('git diff --stat'))!.hookSpecificOutput!;
  assert.equal(codex.permissionDecision, 'allow');
  const cursor = fire(h, 'cursor', 'shell', cursorShell('git status'))!;
  assert.equal(cursor.permission, 'allow');
  assert.match((cursor.updated_input as { command: string }).command, /cursor git status$/);
  assert.deepEqual(fire(h, 'cursor', 'shell', cursorShell('git status --porcelain')), {}, 'Cursor always gets an answer');
  assert.equal(fire(h, 'codex', 'shell', bash('npm run build')), null);
  assert.equal(h.output.length, 0, 'Codex gets no answer when nothing changes');
});

test('the shell hook follows RTK for Claude Code and approves only what the user already allows', (t) => {
  const h = harness(t);
  h.fakeRtk();
  h.answer = rewriting({
    'npm run build': { status: 3, stdout: 'rtk npm run build\n' },
    'cat "a b.txt"': { status: 0, stdout: "rtk read 'a b.txt'\n" },
    'kubectl get pods': { status: 2, stdout: '' },
  });
  const ask = fire(h, 'claude-code', 'shell', bash('npm run build'))!.hookSpecificOutput!;
  assert.equal(ask.permissionDecision, undefined);
  assert.match((ask.updatedInput as { command: string }).command, /claude-code npm run build$/);

  const allow = fire(h, 'claude-code', 'shell', bash('cat "a b.txt"'))!.hookSpecificOutput!;
  assert.equal(allow.permissionDecision, 'allow');
  assert.match((allow.updatedInput as { command: string }).command, /claude-code read 'a b\.txt' -- cat 'a b\.txt'$/);

  assert.equal(fire(h, 'claude-code', 'shell', bash('kubectl get pods')), null, 'a deny rule matched');
});

test('the shell hook ignores events it should not touch', (t) => {
  const h = harness(t);
  h.fakeRtk();
  assert.equal(fire(h, 'claude-code', 'shell', { ...bash('git status'), hook_event_name: 'PostToolUse' }), null);
  assert.equal(fire(h, 'claude-code', 'shell', { ...bash('git status'), tool_name: 'Edit' }), null);
  assert.equal(fire(h, 'claude-code', 'shell', { ...bash('git status'), permission_mode: 'auto' }), null);
  h.config({ enabled: true, autoMode: true });
  h.answer = rewriting({ 'npm run build': { status: 0, stdout: 'rtk npm run build\n' } });
  const autoGit = fire(h, 'claude-code', 'shell', { ...bash('git status'), permission_mode: 'auto' })!.hookSpecificOutput!;
  assert.match((autoGit.updatedInput as { command: string }).command, /claude-code git status$/);
  assert.equal(autoGit.permissionDecision, undefined, 'auto mode never receives an allow override');
  const autoBuild = fire(h, 'claude-code', 'shell', { ...bash('npm run build'), permission_mode: 'auto' })!.hookSpecificOutput!;
  assert.match((autoBuild.updatedInput as { command: string }).command, /claude-code npm run build$/);
  assert.equal(autoBuild.permissionDecision, undefined, 'auto mode never bypasses Claude Code classifier');
  h.config({ enabled: true });
  assert.equal(fire(h, 'claude-code', 'shell', null), null);
  assert.equal(fire(h, 'claude-code', 'shell', { ...bash('git status'), tool_input: undefined }), null);
  assert.equal(fire(h, 'codex', 'shell', { ...bash('git status'), permission_mode: 'something-new' }), null);
  assert.ok(fire(h, 'codex', 'shell', { ...bash('git status'), permission_mode: 'plan' }));
  assert.deepEqual(fire(h, 'cursor', 'shell', { ...cursorShell('git status'), tool_name: 'Bash' }), {});
  assert.deepEqual(fire(h, 'cursor', 'shell', bash('git status')), {}, 'Cursor uses its own event name');
  assert.equal(fire(h, 'codex', 'shell', { ...bash('git status'), tool_name: 'PowerShell' }), null, 'only Claude Code has a PowerShell tool');
  assert.ok(fire(h, 'claude-code', 'shell', { ...bash('git status'), tool_name: 'PowerShell' }));
});

test('the shell hook does nothing without a verified RTK program', (t) => {
  const h = harness(t);
  assert.equal(fire(h, 'claude-code', 'shell', bash('git status')), null);
  assert.equal(fire(h, 'claude-code', 'shell', bash('echo hi')), null);
  h.fakeRtk('linux', 'x64', (_dir, executable) => fs.writeFileSync(executable, 'tampered'));
  assert.equal(fire(h, 'claude-code', 'shell', bash('git status')), null, 'a program that does not match its digest is never used');
});

test('the shell hook builds a command that the target shell reads back as the same words', (t) => {
  const h = harness(t);
  h.fakeRtk('linux');
  h.fakeRtk('win32');
  const shellOf = (platform: string, execPath: string, tool: string, client = 'claude-code', env: string | undefined = undefined) => {
    hook.useRuntime({ platform, execPath });
    setEnv({ SHELL: env });
    const payload = client === 'cursor' ? cursorShell('git status') : { ...bash('git status'), tool_name: tool };
    const out = fire(h, client, 'shell', payload)!;
    return ((out.hookSpecificOutput?.updatedInput ?? out.updated_input) as { command: string }).command;
  };
  assert.match(shellOf('linux', '/opt/my node/node', 'Bash'), /^'\/opt\/my node\/node' \S.* claude-code git status$/);
  assert.match(shellOf('linux', "/opt/it's/node", 'Bash'), /^'\/opt\/it'\\''s\/node' /);
  assert.match(shellOf('win32', 'C:\\Program Files\\node.exe', 'PowerShell'), /^& 'C:\/Program Files\/node\.exe' \S.* claude-code git status$/);
  assert.match(shellOf('win32', "C:\\it's\\node.exe", 'PowerShell'), /^& 'C:\/it''s\/node\.exe' /);
  assert.match(shellOf('win32', 'C:\\node\\node.exe', 'PowerShell'), /^C:\/node\/node\.exe /, 'no call operator is needed for a plain path');
  assert.match(shellOf('win32', 'C:\\Program Files\\node.exe', 'Bash', 'cursor'), /^& 'C:\/Program Files\/node\.exe' /, 'Cursor on Windows without bash uses PowerShell');
  assert.match(shellOf('win32', 'C:\\Program Files\\node.exe', 'Bash', 'cursor', '/usr/bin/bash'), /^'C:\/Program Files\/node\.exe' /, 'Cursor on Windows with bash uses bash');
  assert.match(shellOf('win32', 'C:\\Program Files\\node.exe', 'Bash', 'claude-code'), /^'C:\/Program Files\/node\.exe' /, 'Claude Code Bash stays Bash');
  assert.equal(h.output.length > 0, true);
  hook.useRuntime({ execPath: '/usr/bin/node\u0001x' });
  assert.equal(fire(h, 'claude-code', 'shell', bash('git status')), null, 'a path with control characters is refused');
});

test('words that a shell could read as numbers or paths are quoted again', (t) => {
  const h = harness(t);
  h.fakeRtk();
  h.answer = (_file, args) => ({ status: 3, stdout: `rtk ${args[2]}` });
  const command = (text: string) => ((fire(h, 'claude-code', 'shell', bash(text))!.hookSpecificOutput!.updatedInput) as { command: string }).command;
  assert.match(command('git commit -m "a b"'), /git commit -m 'a b'$/);
  assert.match(command('npm test 5'), /npm test '5'$/);
  assert.match(command('npm test 0x1f'), /npm test '0x1f'$/);
  assert.match(command('npm test 1e5'), /npm test '1e5'$/);
  assert.match(command('npm test .5'), /npm test '\.5'$/);
  assert.match(command('npm test a@b'), /npm test 'a@b'$/);
  assert.match(command('npm test a,b'), /npm test 'a,b'$/);
  assert.match(command('npm test ver1.2'), /npm test ver1\.2$/);
  const powershell = (text: string) => ((fire(h, 'claude-code', 'shell', { ...bash(text), tool_name: 'PowerShell' })!.hookSpecificOutput!.updatedInput) as { command: string }).command;
  assert.match(powershell('git commit -m "a b"'), /git commit -m 'a b'$/);
});

// ---------------------------------------------------------------------------------------------------------------
// Shortening long results
// ---------------------------------------------------------------------------------------------------------------

const logOf = (lines: number, width = 60) => Array.from({ length: lines }, (_, i) => `line ${i} ${'x'.repeat(width)}`).join('\n');
function readLog(content: string, numLines: number, extra: Record<string, unknown> = {}, file: Record<string, unknown> = {}, input: Record<string, unknown> = {}) {
  return {
    hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'build.LOG', ...input },
    tool_response: { type: 'text', file: { content, numLines, startLine: 1, totalLines: numLines, ...file }, ...extra },
  };
}
const nativeOut = (out: Out | null) => out?.hookSpecificOutput as { updatedToolOutput: { file: { content: string; numLines: number } }; additionalContext: string };

test('long clean log files are shortened to a preview and everything else is left alone', (t) => {
  const h = harness(t);
  const content = logOf(400);
  const out = nativeOut(fire(h, 'claude-code', 'native', readLog(content, 400)));
  assert.equal(out.updatedToolOutput.file.numLines, 80);
  assert.equal(out.updatedToolOutput.file.content.split('\n').length, 80);
  assert.match(out.additionalContext, /lines 1–80 of 400/);

  const crlf = nativeOut(fire(h, 'claude-code', 'native', readLog(content.replaceAll('\n', '\r\n'), 400)));
  assert.equal(crlf.updatedToolOutput.file.content.split('\r\n').length, 80);
  const trailing = nativeOut(fire(h, 'claude-code', 'native', readLog(`${content}\n`, 400)));
  assert.equal(trailing.updatedToolOutput.file.numLines, 80);

  const skipped = (payload: unknown) => fire(h, 'claude-code', 'native', payload) === null;
  assert.ok(skipped(readLog(content, 400, { type: 'image' })));
  assert.ok(skipped({ ...readLog(content, 400), tool_response: undefined }));
  assert.ok(skipped(readLog(content, 400, {}, { content: 5 })));
  assert.ok(skipped({ ...readLog(content, 400), tool_input: { file_path: 'a.txt' } }));
  assert.ok(skipped({ ...readLog(content, 400), tool_input: undefined }));
  assert.ok(skipped(readLog(content, 400, {}, {}, { offset: 3 })));
  assert.ok(skipped(readLog(content, 400, {}, {}, { limit: 3 })));
  assert.ok(skipped(readLog(content, 400, {}, { startLine: 5 })));
  assert.ok(skipped(readLog(content, 400, {}, { truncatedByTokenCap: true })));
  assert.ok(skipped(readLog(content, 400, {}, { notText: true })));
  assert.ok(skipped(readLog(logOf(20), 20)), 'too small');
  assert.ok(skipped(readLog(content, 399)), 'line count does not match');
  assert.ok(skipped(readLog(logOf(60, 200), 60)), 'no longer than the preview');
  assert.ok(skipped(readLog(content, 400, {}, { totalLines: 900 })), 'the file has more lines than were read');
  assert.ok(skipped(readLog(`${logOf(80, 200)}\n${logOf(10, 3)}`, 90)), 'the saving is too small');
  assert.ok(skipped(readLog(`${content}\nERROR: boom`, 401)), 'diagnostic text after the preview must stay visible');
  assert.ok(skipped({ ...readLog(content, 400), hook_event_name: 'PreToolUse' }));
  assert.ok(skipped({ ...readLog(content, 400), tool_name: 5 }));
  assert.ok(skipped({ ...readLog(content, 400), tool_name: 'Write' }));
});

test('settings can tune the preview size and the smallest result that is touched', (t) => {
  const h = harness(t, 'linux', { enabled: true, minBytes: 5000, logPreviewLines: 30 });
  assert.equal(nativeOut(fire(h, 'claude-code', 'native', readLog(logOf(200), 200))).updatedToolOutput.file.numLines, 30);
  h.config({ enabled: true, minBytes: 10, logPreviewLines: 5 });
  assert.equal(nativeOut(fire(h, 'claude-code', 'native', readLog(logOf(200), 200))).updatedToolOutput.file.numLines, 80, 'too-small settings fall back to the defaults');
  h.config({ enabled: true, native: false });
  assert.equal(fire(h, 'claude-code', 'native', readLog(logOf(200), 200)), null);
});

const mcp = (response: unknown, name = 'mcp__server__tool') => ({ hook_event_name: 'PostToolUse', tool_name: name, tool_input: {}, tool_response: response });

test('repeated lines in plain-text tool results are folded, and structured results are kept exact', (t) => {
  const h = harness(t);
  const repeated = `start\n${'same line\n'.repeat(900)}end`;
  const folded = fire(h, 'claude-code', 'native', mcp(repeated))!.hookSpecificOutput!.updatedToolOutput as string;
  assert.match(folded, /same line\n\[Onesetup: preceding line repeated 899 more times\]\nend$/);
  const crlf = fire(h, 'claude-code', 'native', mcp(repeated.replaceAll('\n', '\r\n')))!.hookSpecificOutput!.updatedToolOutput as string;
  assert.match(crlf, /\r\n\[Onesetup: preceding line repeated 899 more times\]\r\n/);

  const blocks = [{ type: 'text', text: repeated }, { type: 'text', text: 'short' }];
  const updated = fire(h, 'claude-code', 'native', mcp(blocks))!.hookSpecificOutput!.updatedToolOutput as Array<{ text: string }>;
  assert.match(updated[0]!.text, /repeated 899 more times/);
  assert.equal(updated[1]!.text, 'short');

  const unique = Array.from({ length: 900 }, (_, i) => `unique line ${i}`).join('\n');
  const skipped = (response: unknown, name?: string) => fire(h, 'claude-code', 'native', mcp(response, name)) === null;
  assert.ok(skipped(unique), 'nothing repeats');
  assert.ok(skipped('tiny'));
  assert.ok(skipped([{ type: 'text', text: unique }]), 'nothing repeats in a block');
  assert.ok(skipped([{ type: 'text', text: repeated, annotations: {} }]), 'annotated blocks are kept');
  assert.ok(skipped([{ type: 'image', text: 'x' }]));
  assert.ok(skipped([{ type: 'text', text: 5 }]));
  assert.ok(skipped({ content: repeated }));
  assert.ok(skipped(repeated, 'Bash'));
  const body = 'same line\n'.repeat(900);
  for (const document of [`{"a":1}\n${body}`, `[1]\n${body}`, `<a>\n${body}`, `\`\`\`\n${body}`, `---\n${body}`]) {
    assert.ok(skipped(document), document.slice(0, 5));
  }
  // Short or blank repeats and runs that would not get shorter stay as they are.
  const mixed = `${'a\n'.repeat(5)}${'\n'.repeat(3000)}${'b'.repeat(2)}\n${'ab\n'.repeat(4)}${'padding line\n'.repeat(1)}${'z'.repeat(9000)}`;
  assert.ok(skipped(mixed));
});

test('tracked savings are written for each shortened result and bad counts are ignored', (t) => {
  const h = harness(t);
  const savings = () => fs.readdirSync(path.join(h.root, '.state', 'context', 'savings'));
  const repeated = `start\n${'same line\n'.repeat(900)}end`;
  assert.ok(fire(h, 'claude-code', 'native', mcp(repeated)));
  assert.ok(fire(h, 'claude-code', 'native', mcp([{ type: 'text', text: repeated }])));
  assert.ok(fire(h, 'claude-code', 'native', readLog(logOf(400), 400)));
  const file = path.join(h.root, '.state', 'context', 'savings', savings().find((name) => name.endsWith('-claude-code.jsonl'))!);
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as unknown[]);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => row[0] === 'native' && typeof row[1] === 'number' && row[1] > 0));

  h.config({ enabled: true, metrics: false });
  assert.ok(fire(h, 'claude-code', 'native', mcp(repeated)));
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 3, 'tracking is off');

  h.config({ enabled: true });
  // A client that is not one of the known three never gets a file.
  assert.ok(fire(h, 'unknown-client', 'native', mcp(repeated)));
  assert.equal(savings().some((name) => name.includes('unknown-client')), false);
});

test('a savings folder that cannot be created never changes what the agent sees', (t) => {
  const h = harness(t);
  const repeated = `start\n${'same line\n'.repeat(900)}end`;
  fs.mkdirSync(path.join(h.root, '.state'));
  fs.writeFileSync(path.join(h.root, '.state', 'context'), 'a file where a folder belongs');
  assert.ok(fire(h, 'claude-code', 'native', mcp(repeated)), 'the result is still shortened');

  fs.rmSync(path.join(h.root, '.state'), { recursive: true });
  const real = fs.mkdirSync;
  let failure: NodeJS.ErrnoException = Object.assign(new Error('exists'), { code: 'EEXIST' });
  t.mock.method(fs, 'mkdirSync', ((dir: string, options?: fs.MakeDirectoryOptions) => {
    if (dir.endsWith('savings')) throw failure;
    return real(dir, options);
  }) as never);
  assert.ok(fire(h, 'claude-code', 'native', mcp(repeated)), 'a folder created by another process at the same time is fine');
  failure = Object.assign(new Error('denied'), { code: 'EACCES' });
  assert.ok(fire(h, 'claude-code', 'native', mcp(repeated)));
  t.mock.restoreAll();
  t.mock.method(fs, 'appendFileSync', () => { throw new Error('disk full'); });
  assert.ok(fire(h, 'claude-code', 'native', mcp(repeated)), 'a failed write is ignored');
});

// ---------------------------------------------------------------------------------------------------------------
// Codex usage, and the entry point
// ---------------------------------------------------------------------------------------------------------------

const usage = (extra: Record<string, unknown> = {}, tokens: Record<string, unknown> = { input_tokens: 100, output_tokens: 20, cached_input_tokens: 30 }) =>
  ({ hook_event_name: 'PostModelRequest', status: 'completed', token_usage: tokens, ...extra });

test('Codex token counts are recorded only when they make sense', (t) => {
  const h = harness(t);
  const file = () => path.join(h.root, '.state', 'context', 'savings', `${new Date().toISOString().slice(0, 10)}-codex.jsonl`);
  const rows = () => (fs.existsSync(file()) ? fs.readFileSync(file(), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as unknown[]) : []);

  fire(h, 'codex', 'usage', usage());
  assert.deepEqual(rows(), [['usage', 100, 20, 30]]);
  fire(h, 'codex', 'usage', usage({}, { input_tokens: 10, output_tokens: 2 }));
  assert.deepEqual(rows().at(-1), ['usage', 10, 2, 0], 'missing cached tokens count as zero');
  const count = rows().length;
  fire(h, 'codex', 'usage', usage({ status: 'failed' }));
  fire(h, 'codex', 'usage', usage({ hook_event_name: 'PreToolUse' }));
  fire(h, 'codex', 'usage', usage({}, { input_tokens: 10, output_tokens: -1 }));
  fire(h, 'codex', 'usage', usage({}, { input_tokens: 10, output_tokens: 1.5 }));
  fire(h, 'codex', 'usage', usage({}, { input_tokens: 10, output_tokens: 1, cached_input_tokens: 11 }));
  fire(h, 'codex', 'usage', usage({ token_usage: undefined }));
  fire(h, 'codex', 'usage', null);
  fire(h, 'claude-code', 'usage', usage());
  assert.equal(rows().length, count);
  h.config({ enabled: true, metrics: false });
  fire(h, 'codex', 'usage', usage());
  assert.equal(rows().length, count);
});

test('the hook entry point stays silent unless it is switched on and given a valid payload', (t) => {
  const h = harness(t);
  h.fakeRtk();
  const quiet = (client: string, event: string, payload: unknown) => {
    h.output.length = 0;
    h.feed(payload);
    hook.runOptimizer(client, event, VERSION);
    return h.output.join('');
  };
  h.config({ enabled: false });
  assert.equal(quiet('claude-code', 'shell', bash('git status')), '');
  assert.equal(quiet('cursor', 'shell', cursorShell('git status')), '{}');
  h.config({ enabled: true });
  setEnv({ ONESETUP_CONTEXT_DISABLE: '1' });
  assert.equal(quiet('claude-code', 'shell', bash('git status')), '');
  setEnv({ ONESETUP_CONTEXT_DISABLE: undefined });
  h.config({ enabled: true, shell: false });
  assert.equal(quiet('claude-code', 'shell', bash('git status')), '');
  h.config({ enabled: true });
  assert.equal(quiet('claude-code', 'unknown', bash('git status')), '');
  assert.equal(quiet('claude-code', 'shell', '{ not json'), '');
  assert.equal(quiet('claude-code', 'shell', Buffer.alloc(MAX + 1, 32)), '', 'a payload over the limit is refused');
  assert.notEqual(quiet('claude-code', 'shell', bash('git status')), '');
  h.feed(JSON.stringify(bash('git status')), 7);
  hook.runOptimizer('claude-code', 'shell', VERSION);
  assert.ok(lastOutput(h), 'input that arrives in several parts is joined');
  fs.rmSync(path.join(h.root, 'context.json'));
  assert.equal(quiet('claude-code', 'shell', bash('git status')), '', 'missing settings');
});

test('run as a real hook, the entry point reads standard input and writes standard output', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-hook-real-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'context.json'), '{"enabled":true}');
  const script = `import(${JSON.stringify(pathToFileURL(templateFile).href)}).then((hook) => { hook.useRuntime({ root: ${JSON.stringify(root)} }); hook.runOptimizer('cursor', 'shell', '1.0.0'); });`;
  const run = spawnSync(process.execPath, ['-e', script], { input: JSON.stringify(cursorShell('git status')), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, '{}', 'no RTK is installed, so Cursor gets an empty answer');
});

test('leading cd <dir> && <cmd> is safely rewritten on POSIX shells, never auto-allowed for Claude Code, and skipped on PowerShell', (t) => {
  const h = harness(t);
  h.fakeRtk();
  h.answer = rewriting({ 'npm run build': { status: 0, stdout: 'rtk npm run build\n' } });

  const claude = fire(h, 'claude-code', 'shell', bash('cd /c/Projects/app && npm run build'))!.hookSpecificOutput!;
  assert.equal(claude.permissionDecision, undefined, 'leading cd prevents auto-allow even if RTK returned exit 0');
  assert.match((claude.updatedInput as { command: string }).command, /^cd \/c\/Projects\/app && \/usr\/bin\/node .* claude-code npm run build$/);

  const codex = fire(h, 'codex', 'shell', bash("cd '/c/My App' && git status"))!.hookSpecificOutput!;
  assert.equal(codex.permissionDecision, 'allow');
  assert.match((codex.updatedInput as { command: string }).command, /^cd '\/c\/My App' && \/usr\/bin\/node .* codex git status$/);

  // PowerShell 5.1 does not support `&&`.
  assert.equal(fire(h, 'claude-code', 'shell', { ...bash('cd /c/Projects/app && npm run build'), tool_name: 'PowerShell' }), null);

  // Hostile or unsupported `cd` prefixes are ignored.
  for (const hostile of [
    'cd - && git status',
    'cd C:\\Projects\\app && git status',
    'cd $HOME && git status',
    'cd /tmp && git status && rm -rf /',
    'cd /tmp && ls | head',
    'cd /tmp; git status',
  ]) {
    assert.equal(fire(h, 'claude-code', 'shell', bash(hostile)), null, hostile);
  }
});

test('Antigravity, Copilot, and Codex Windows shell tools emit each client\'s native hook schema', (t) => {
  const h = harness(t);
  h.fakeRtk();

  const agyPayload = { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } };
  const agyOut = fire(h, 'antigravity', 'shell', agyPayload) as { decision: string; overwrite: { CommandLine: string } };
  assert.deepEqual(Object.keys(agyOut).sort(), ['decision', 'overwrite']);
  assert.equal(agyOut.decision, 'allow');
  assert.match(agyOut.overwrite.CommandLine, /^\/usr\/bin\/node .*shell-runner\.mjs antigravity git status$/);
  // Antigravity gets `{}` for no-op so protojson never complains.
  assert.deepEqual(fire(h, 'antigravity', 'shell', { ...agyPayload, toolCall: { name: 'view_file', args: {} } }), {});
  assert.deepEqual(fire(h, 'antigravity', 'shell', { ...agyPayload, toolCall: { name: 'run_command', args: { CommandLine: 'npm run build' } } }), {});

  const copilotStr = fire(h, 'copilot', 'shell', { toolName: 'bash', toolArgs: JSON.stringify({ command: 'git diff --stat', extra: 1 }) }) as {
    permissionDecision: string; modifiedArgs: { command: string; extra: number };
  };
  assert.equal(copilotStr.permissionDecision, 'allow');
  assert.equal(copilotStr.modifiedArgs.extra, 1);
  assert.match(copilotStr.modifiedArgs.command, /^\/usr\/bin\/node .*shell-runner\.mjs copilot git diff --stat$/);

  const copilotObj = fire(h, 'copilot', 'shell', { toolName: 'run_in_terminal', toolArgs: { command: 'git status' } }) as {
    permissionDecision: string; modifiedArgs: { command: string };
  };
  assert.equal(copilotObj.permissionDecision, 'allow');
  assert.match(copilotObj.modifiedArgs.command, /copilot git status$/);

  // Copilot no-ops return silent empty output.
  assert.equal(fire(h, 'copilot', 'shell', { toolName: 'bash', toolArgs: '{broken' }), null);
  assert.equal(fire(h, 'copilot', 'shell', { toolName: 'edit', toolArgs: '{}' }), null);
  assert.equal(fire(h, 'copilot', 'shell', { toolName: 'bash', toolArgs: JSON.stringify({ command: 'npm run build' }) }), null);

  // Codex exec_command/shell with `cmd` and `command`.
  const codexExec = fire(h, 'codex', 'shell', {
    hook_event_name: 'PreToolUse', tool_name: 'exec_command', permission_mode: 'default', tool_input: { cmd: 'git status', workdir: '.' },
  })!.hookSpecificOutput!;
  assert.equal(codexExec.permissionDecision, 'allow');
  assert.match((codexExec.updatedInput as { cmd: string }).cmd, /codex git status$/);
  assert.equal((codexExec.updatedInput as { workdir: string }).workdir, '.');

  const codexShell = fire(h, 'codex', 'shell', {
    hook_event_name: 'PreToolUse', tool_name: 'shell', permission_mode: 'default', tool_input: { command: 'git log --oneline -5' },
  })!.hookSpecificOutput!;
  assert.equal(codexShell.permissionDecision, 'allow');
  assert.match((codexShell.updatedInput as { command: string }).command, /codex git log --oneline -5$/);
});
