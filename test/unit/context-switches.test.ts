import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { parseCliArgs } from '../../src/cli.js';
import { changeContext, readContextSettings } from '../../src/commands/context.js';
import { CONTEXT_COMMAND_CATEGORIES, contextSwitchNames, isCategoryAvailable } from '../../src/core/context-commands.js';
import { parseContextSettings } from '../../src/core/context.js';
import { readTemplate } from '../../src/templates/index.js';
import { createSandbox } from '../helpers.js';

const base = { clientsArg: '', dryRun: false, diff: false, scope: 'global' } as const;

type Plan = { args: string[]; original: string[]; category: string; allow: boolean } | null;
interface Optimizer {
  parseSimpleCommand: (raw: string) => string[] | null;
  planShell: (input: {
    client: string; command: string; config: object; platform: string; executable: () => string | null;
    ask?: () => { status: number; text: string } | null;
  }) => Plan;
  commandCategories: string[];
}

async function loadOptimizer(t: test.TestContext): Promise<{ optimizer: Optimizer; root: string }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup optimizer '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'hooks', 'onesetup-context');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'optimizer.mjs'), readTemplate('context-optimizer.mjs'));
  return { optimizer: await import(pathToFileURL(path.join(dir, 'optimizer.mjs')).href) as Optimizer, root };
}

test('context settings accept command groups and reject unknown or non-boolean ones', () => {
  const read = (value: unknown) => parseContextSettings(JSON.stringify(value), 'context.json');
  assert.deepEqual(read({ commands: { tests: false, git: true } }).commands, { tests: false, git: true });
  assert.throws(() => read({ commands: { testing: false } }), /"commands.testing" is not a command group/);
  assert.throws(() => read({ commands: { tests: 'no' } }), /"commands.tests" must be true or false/);
  assert.throws(() => read({ commands: ['tests'] }), /"commands" must be an object/);
});

test('every command group has a name the CLI accepts, and only the files group is unavailable on Windows', () => {
  for (const category of CONTEXT_COMMAND_CATEGORIES) assert.ok(contextSwitchNames().includes(category.id));
  assert.deepEqual(CONTEXT_COMMAND_CATEGORIES.filter(({ id }) => !isCategoryAvailable(id, 'win32')).map(({ id }) => id), ['files']);
  assert.ok(CONTEXT_COMMAND_CATEGORIES.every(({ id }) => isCategoryAvailable(id, 'linux') && isCategoryAvailable(id, 'darwin')));
});

test('the runtime hook knows exactly the command groups that the settings accept', async (t) => {
  const { optimizer } = await loadOptimizer(t);
  assert.deepEqual([...optimizer.commandCategories].sort(), CONTEXT_COMMAND_CATEGORIES.map(({ id }) => id).sort());
});

test('context enable and disable take any number of names from the command line', () => {
  const parsed = parseCliArgs(['context', 'disable', 'tests', 'build', '--dry-run']);
  assert.deepEqual([parsed.subcommand, parsed.value, parsed.dryRun], ['disable', 'tests,build', true]);
  assert.equal(parseCliArgs(['context', 'disable', '--diff', 'tests', 'lint']).value, 'tests,lint');
  assert.equal(parseCliArgs(['context', 'enable']).value, '');
  assert.equal(parseCliArgs(['context', 'status']).value, '');
});

test('context disable and enable save settings, keep other settings, and refresh hooks only when needed', async (t) => {
  const s = createSandbox(t);
  s.write('.agents/context.json', { shell: false, minBytes: 9000 });
  await changeContext({ ...base, subcommand: 'on', clientsArg: 'claude-code,codex' }, s.opts);
  assert.match(s.read('.claude/settings.json'), /claude-code-native\.mjs/);

  // Command groups are read when the command runs, so the hooks are left exactly as they were.
  const hooksBefore = s.read('.claude/settings.json');
  const result = await changeContext({ ...base, subcommand: 'disable', value: 'tests,lint' }, s.opts);
  assert.match(result.lines.join('\n'), /Turned off: tests, lint/);
  assert.deepEqual(s.readJson('.agents/context.json'), { enabled: true, shell: false, minBytes: 9000, commands: { tests: false, lint: false } });
  assert.equal(s.read('.claude/settings.json'), hooksBefore);

  await changeContext({ ...base, subcommand: 'enable', value: 'lint' }, s.opts);
  assert.deepEqual(s.readJson('.agents/context.json').commands, { tests: false, lint: true });
  await changeContext({ ...base, subcommand: 'disable', value: 'commands' }, s.opts);
  assert.deepEqual(Object.values(s.readJson('.agents/context.json').commands as Record<string, boolean>), Array(CONTEXT_COMMAND_CATEGORIES.length).fill(false));

  // Turning off a part changes which hooks the agents have.
  await changeContext({ ...base, subcommand: 'disable', value: 'native' }, s.opts);
  assert.equal(s.readJson('.agents/context.json').native, false);
  assert.doesNotMatch(s.read('.claude/settings.json'), /claude-code-native\.mjs/);
  assert.match(s.read('.codex/hooks.json'), /codex-usage\.mjs/);
  await changeContext({ ...base, subcommand: 'enable', value: 'native' }, s.opts);
  assert.match(s.read('.claude/settings.json'), /claude-code-native\.mjs/);
  await changeContext({ ...base, subcommand: 'disable', value: 'metrics' }, s.opts);
  assert.doesNotMatch(s.read('.codex/hooks.json'), /codex-usage\.mjs/);
});

test('context disable validates names and previews without writing', async (t) => {
  const s = createSandbox(t);
  s.write('.agents/context.json', { enabled: true, shell: false });
  const before = s.read('.agents/context.json');
  await assert.rejects(changeContext({ ...base, subcommand: 'disable', value: 'tests,nonsense' }, s.opts), /Unknown context setting: nonsense. Choose from: shell, native, metrics, git/);
  await assert.rejects(changeContext({ ...base, subcommand: 'enable', value: '' }, s.opts), /Usage: onesetup context enable <name>/);
  await assert.rejects(changeContext({ ...base, subcommand: 'enable', value: 'tests', clientsArg: 'codex' }, s.opts), /--clients applies to "onesetup context on"/);

  const preview = await changeContext({ ...base, subcommand: 'disable', value: 'tests', dryRun: true }, s.opts);
  assert.match(preview.lines[0]!, /Previewing off: tests/);
  const diff = await changeContext({ ...base, subcommand: 'disable', value: 'tests', diff: true }, s.opts);
  assert.match(diff.lines.join('\n'), /"tests": false/);
  assert.equal(s.read('.agents/context.json'), before);
});

test('settings saved while context optimization is off wait for "context on"', async (t) => {
  const s = createSandbox(t);
  const result = await changeContext({ ...base, subcommand: 'disable', value: 'build' }, s.opts);
  assert.match(result.lines.join('\n'), /Context optimization itself is off/);
  assert.deepEqual(s.readJson('.agents/context.json'), { commands: { build: false } });
  assert.equal(readContextSettings(s.opts).enabled, false);
  assert.equal(readContextSettings(s.opts).commands.find(({ id }) => id === 'build')?.enabled, false);
  assert.equal(s.exists('.claude/settings.json'), false);
});

test('status lists each part and command group, and the settings view matches', async (t) => {
  const s = createSandbox(t);
  s.write('.agents/context.json', { enabled: true, shell: false, metrics: false, commands: { infra: false } });
  const view = readContextSettings(s.opts);
  assert.deepEqual([view.enabled, view.shell, view.native, view.metrics], [true, false, true, false]);
  assert.deepEqual(view.commands.map(({ id, enabled }) => [id, enabled]).filter(([, on]) => !on), [['infra', false]]);
  const { lines } = await changeContext({ ...base, subcommand: 'status' }, s.opts);
  const text = lines.join('\n');
  assert.match(text, /Shell filtering: disabled/);
  assert.match(text, /Native result trimming: on/);
  assert.match(text, /Savings tracking: off/);
  assert.match(text, /infra\s+off/);
  assert.match(text, /tests\s+on/);
});

test('command parsing accepts only plain single commands and quotes words for the target shell', async (t) => {
  const { optimizer } = await loadOptimizer(t);
  const parse = optimizer.parseSimpleCommand;
  assert.deepEqual(parse('git diff HEAD~1'), ['git', 'diff', 'HEAD~1']);
  assert.deepEqual(parse("grep -rn 'two words' src"), ['grep', '-rn', 'two words', 'src']);
  assert.deepEqual(parse('git commit -m "fix: it"'), ['git', 'commit', '-m', 'fix: it']);
  assert.deepEqual(parse('pytest -x tests/a.py::case'), ['pytest', '-x', 'tests/a.py::case']);
  for (const hostile of [
    'ls | head', 'cargo test && echo hi', 'echo $HOME', 'cat `id`', 'ls > out.txt', 'FOO=1 npm test', 'ls ~/x', 'cat "$HOME"',
    'cat "a\\b"', 'git log\nrm -rf x', 'cat "it\'s"', 'ls src/*.ts', '', 'ls (x)', 'cat "wow!"', 'ls "snow\u2019man"', `ls ${'a'.repeat(500)}`,
  ]) assert.equal(parse(hostile), null, hostile);
});

test('shell planning follows the client, the command groups, the platform and RTK\'s own answer', async (t) => {
  const { optimizer } = await loadOptimizer(t);
  const exe = () => '/rtk';
  const answer = (text: string, status = 3) => () => ({ status, text });
  const plan = (client: string, command: string, config: object = {}, platform = 'linux', ask?: () => { status: number; text: string } | null) =>
    optimizer.planShell({ client, command, config, platform, executable: exe, ...(ask ? { ask } : {}) });

  // The read-only git display commands keep their earlier behavior on every client.
  assert.deepEqual(plan('claude-code', 'git status'), { args: ['git', 'status'], original: ['git', 'status'], category: 'git', allow: false });
  assert.equal(plan('codex', 'git status')?.allow, true);
  assert.equal(plan('cursor', 'git diff --stat')?.allow, true);
  assert.equal(plan('codex', 'git status', { commands: { git: false } }), null);

  // Codex and Cursor never go beyond them.
  assert.equal(plan('codex', 'npm run build', {}, 'linux', answer('rtk npm run build')), null);
  assert.equal(plan('cursor', 'git diff HEAD~1', {}, 'linux', answer('rtk git diff HEAD~1')), null);

  // Claude Code follows RTK: exit 0 means the user's allow rules cover it, 3 means the client decides.
  const build = plan('claude-code', 'npm run build', {}, 'linux', answer('rtk npm run build'));
  assert.deepEqual(build, { args: ['npm', 'run', 'build'], original: ['npm', 'run', 'build'], category: 'build', allow: false });
  assert.equal(plan('claude-code', 'npm run build', {}, 'linux', answer('rtk npm run build', 0))?.allow, true);
  assert.deepEqual(plan('claude-code', 'cat a.txt', {}, 'linux', answer('rtk read a.txt'))?.args, ['read', 'a.txt']);
  assert.deepEqual(plan('claude-code', 'cat a.txt', {}, 'linux', answer('rtk read a.txt'))?.original, ['cat', 'a.txt']);
  assert.equal(plan('claude-code', 'npm run build', {}, 'linux', () => null), null, 'no rewrite, or a deny rule matched');

  // Each group can be switched off, and the files group cannot work on Windows.
  assert.equal(plan('claude-code', 'npm run build', { commands: { build: false } }, 'linux', answer('rtk npm run build')), null);
  assert.ok(plan('claude-code', 'npm run build', { commands: { tests: false } }, 'linux', answer('rtk npm run build')));
  assert.ok(plan('claude-code', 'ls -la src', {}, 'darwin', answer('rtk ls -la src')));
  assert.equal(plan('claude-code', 'ls -la src', {}, 'win32', answer('rtk ls -la src')), null);
  assert.ok(plan('claude-code', 'docker ps', {}, 'win32', answer('rtk docker ps')));

  // Output meant for programs, and commands that run or delete things, stay untouched.
  for (const command of ['git status --porcelain', 'git log --format=%H', 'kubectl get pods -o json', 'gh pr list --json title', 'find . -delete', 'find . -exec rm {} +', 'rg --pre cat x']) {
    assert.equal(plan('claude-code', command, {}, 'linux', answer(`rtk ${command}`)), null, command);
  }
  // Only known RTK subcommands count, and the answer must itself be one plain command.
  assert.equal(plan('claude-code', 'cat a.txt', {}, 'linux', answer('rtk bypass cat a.txt')), null);
  assert.equal(plan('claude-code', 'cat a.txt', {}, 'linux', answer('rtk read a.txt && rm -rf /')), null);
  assert.equal(plan('claude-code', 'cat a.txt', {}, 'linux', answer('other read a.txt')), null);
  assert.equal(plan('claude-code', 'rm -rf x', {}, 'linux', answer('rtk rm -rf x')), null);
  assert.equal(optimizer.planShell({ client: 'claude-code', command: 'npm run build', config: {}, platform: 'linux', executable: () => null, ask: answer('rtk npm run build') }), null);
});

test('the shell runner refuses unknown programs, other clients\' extra commands, and falls back to the original command', async (t) => {
  const { root } = await loadOptimizer(t);
  fs.writeFileSync(path.join(root, 'context.json'), '{"enabled":true}');
  const runner = path.join(root, 'hooks', 'onesetup-context', 'shell-runner.mjs');
  fs.writeFileSync(runner, "import { runShell } from './optimizer.mjs';\nrunShell('0.0.0', process.argv[2], process.argv.slice(3));\n");
  const run = (...args: string[]) => spawnSync(process.execPath, [runner, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ONESETUP_CONTEXT_DISABLE: '0' } });
  assert.equal(run('claude-code', 'rm', '-rf', 'x').status, 2);
  assert.equal(run('claude-code', 'git', 'status', '--', 'rm', 'x').status, 2);
  assert.equal(run('codex', 'npm', 'run', 'build').status, 2);
  assert.equal(run('codex', 'git', 'push').status, 2);
  assert.equal(run('other', 'git', 'status').status, 2);
  assert.equal(run('claude-code', 'git', 'status', '--', 'git', "it's").status, 2);
  // No RTK is installed here, so the original command runs and its output is untouched.
  const version = run('claude-code', 'git', '--version');
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout, /^git version /);
  assert.equal(run('claude-code', 'read', 'a.txt', '--', 'git', '--version').stdout, version.stdout);
});

test('auto-mode and per-agent switches persist, update only affected hooks, and report Codex approval state', async (t) => {
  const s = createSandbox(t);
  s.write('.agents/context.json', { enabled: true, shell: false });
  s.write('.claude/settings.json', {});
  s.write('.codex/hooks.json', {});
  await changeContext({ ...base, subcommand: 'on', clientsArg: 'claude-code,codex' }, s.opts);

  const initial = readContextSettings(s.opts);
  assert.equal(initial.autoMode, false);
  const codexInitial = initial.clients.find((entry) => entry.client === 'codex')!;
  assert.equal(codexInitial.detected, true);
  assert.equal(codexInitial.enabled, true);
  assert.equal(codexInitial.approval, 'needs-approval');
  assert.match((await changeContext({ ...base, subcommand: 'status' }, s.opts)).lines.join('\n'), /run \/hooks in Codex to approve/);

  s.write('.codex/config.toml', '[features]\nhooks = false\n');
  assert.equal(readContextSettings(s.opts).clients.find((entry) => entry.client === 'codex')?.approval, 'feature-disabled');
  assert.match((await changeContext({ ...base, subcommand: 'status' }, s.opts)).lines.join('\n'), /enable \[features\] hooks/);

  s.write('.codex/config.toml', '[hooks.state."codex:PreToolUse:0"]\n');
  assert.equal(readContextSettings(s.opts).clients.find((entry) => entry.client === 'codex')?.approval, 'needs-approval');

  s.write('.codex/config.toml', '[hooks.state."codex:PreToolUse:0"]\ntrusted_hash = "sha256:abc"\n');
  assert.equal(readContextSettings(s.opts).clients.find((entry) => entry.client === 'codex')?.approval, 'approved');

  // auto-mode updates context.json and refreshes optimizer.mjs without disturbing other agents.
  const autoOn = await changeContext({ ...base, subcommand: 'enable', value: 'auto-mode' }, s.opts);
  assert.match(autoOn.lines.join('\n'), /Turned on: auto-mode/);
  assert.equal(s.readJson('.agents/context.json').autoMode, true);
  assert.equal(readContextSettings(s.opts).autoMode, true);
  assert.match(s.read('.agents/hooks/onesetup-context/optimizer.mjs'), /config\.autoMode !== true/);

  // Turning off one agent removes only that agent's hooks.
  const codexOff = await changeContext({ ...base, subcommand: 'disable', value: 'codex' }, s.opts);
  assert.match(codexOff.lines.join('\n'), /Turned off: codex/);
  assert.equal((s.readJson('.agents/context.json').clients as Record<string, boolean>).codex, false);
  assert.doesNotMatch(s.read('.codex/hooks.json'), /onesetup-context/);
  assert.match(s.read('.claude/settings.json'), /claude-code-native\.mjs/);
  assert.equal(readContextSettings(s.opts).clients.find((entry) => entry.client === 'codex')?.approval, null);

  // Turning Codex back on re-registers its hooks, sets clients.codex back to true, and flips [features] hooks = false to true.
  s.write('.codex/config.toml', '# keep me\nmodel = "gpt-5"\n\n[features]\nhooks = false # disabled earlier\n');
  await changeContext({ ...base, subcommand: 'enable', value: 'codex' }, s.opts);
  assert.equal((s.readJson('.agents/context.json').clients as Record<string, boolean>).codex, true);
  assert.match(s.read('.codex/hooks.json'), /codex-usage\.mjs/);
  assert.equal(s.read('.codex/config.toml'), '# keep me\nmodel = "gpt-5"\n\n[features]\nhooks = true # disabled earlier\n');

  // Explicit `context on --clients codex` also re-enables a previously disabled agent.
  await changeContext({ ...base, subcommand: 'disable', value: 'codex' }, s.opts);
  assert.equal((s.readJson('.agents/context.json').clients as Record<string, boolean>).codex, false);
  await changeContext({ ...base, subcommand: 'on', clientsArg: 'codex' }, s.opts);
  assert.equal((s.readJson('.agents/context.json').clients as Record<string, boolean>).codex, true);
  assert.match(s.read('.codex/hooks.json'), /codex-usage\.mjs/);
});

test('disabling a feature and an agent together keeps the agent disabled', async (t) => {
  const s = createSandbox(t);
  s.write('.agents/context.json', { enabled: true, shell: false });
  s.write('.claude/settings.json', {});
  s.write('.codex/hooks.json', {});
  await changeContext({ ...base, subcommand: 'on', clientsArg: 'claude-code,codex' }, s.opts);

  await changeContext({ ...base, subcommand: 'disable', value: 'native,codex' }, s.opts);
  const saved = s.readJson('.agents/context.json');
  assert.equal(saved.native, false);
  assert.equal((saved.clients as Record<string, boolean>).codex, false);
  assert.doesNotMatch(s.read('.claude/settings.json'), /claude-code-native\.mjs/);
  assert.doesNotMatch(s.read('.codex/hooks.json'), /onesetup-context/);
});

test('context on auto-select includes manually enabled agents even when undetected', async (t) => {
  const s = createSandbox(t);
  const env = Object.fromEntries(Object.entries(s.opts.env).filter(([name]) => !/^path$/iu.test(name)));
  const isolatedOpts = { ...s.opts, env: { ...env, PATH: '' } };
  s.write('.agents/context.json', { enabled: true, clients: { cursor: true } });
  let installCalls = 0;
  const result = await changeContext(
    { ...base, subcommand: 'on' },
    isolatedOpts,
    { installRtk: () => { installCalls += 1; return Promise.resolve(false); } },
  );
  assert.equal(installCalls, 1);
  assert.doesNotMatch(result.lines.join('\n'), /No selected agents support context optimization/);
});
