/** Tests the `onesetup context` command and the first-use setup, with the RTK download replaced by a fake. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { changeContext, enableDefaultContext, readContextSettings, runContext, type ContextDeps } from '../../src/commands/context.js';
import { getClientPaths } from '../../src/core/paths.js';
import { rtkPaths, RTK_DIGEST_HEADER } from '../../src/core/context-rtk.js';
import { sha256 } from '../../src/core/fs-utils.js';
import { createSandbox, type Sandbox } from '../helpers.js';

const base = { clientsArg: '', dryRun: false, diff: false, scope: 'global' } as const;

/** Sandbox options where no agent program can be found on PATH, so only the folders in the sandbox decide what is installed. */
function isolated(s: Sandbox) {
  const env = Object.fromEntries(Object.entries(s.opts.env).filter(([name]) => !/^path$/iu.test(name)));
  return { ...s.opts, env: { ...env, PATH: '' } };
}

/** Puts a verified fake RTK program in place, so enabling shell filtering needs no download. */
function installFakeRtk(s: Sandbox, platform = process.platform): void {
  const root = getClientPaths({ home: s.home, platform, env: s.opts.env, workspace: s.repo }).canonical.globalRoot;
  const files = rtkPaths(root, platform, process.arch);
  fs.mkdirSync(files.dir, { recursive: true });
  fs.writeFileSync(files.executable, 'test-only binary bytes', { mode: 0o700 });
  fs.writeFileSync(files.digest, `${RTK_DIGEST_HEADER}\n${sha256('test-only binary bytes')}\n`);
  fs.writeFileSync(files.license, 'test fixture');
}

/** Where settings live as seen by a pretend platform. The folder differs per platform, so tests must not assume the host's. */
function settingsFileFor(s: Sandbox, platform: NodeJS.Platform): string {
  return path.join(getClientPaths({ home: s.home, platform, env: s.opts.env, workspace: s.repo }).canonical.globalRoot, 'context.json');
}

const download = (outcome: boolean | Error): { deps: ContextDeps; calls: unknown[][] } => {
  const calls: unknown[][] = [];
  return {
    calls,
    deps: { installRtk: (...args: unknown[]) => { calls.push(args); return outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome); } },
  };
};

test('the context command rejects actions, scopes and options that do not apply', async (t) => {
  const s = createSandbox(t);
  await assert.rejects(changeContext({ ...base, subcommand: 'bogus' }, s.opts), /Usage: onesetup context on \| off \| status \| enable <name>\.\.\. \| disable <name>\.\.\./);
  await assert.rejects(changeContext({ ...base, subcommand: 'status', scope: 'workspace' }, s.opts), /configured at user level/);
  await assert.rejects(changeContext({ ...base, subcommand: 'off', clientsArg: 'codex' }, s.opts), /--clients applies to "onesetup context on"/);
  await assert.rejects(changeContext({ ...base, subcommand: 'disable' }, s.opts), /Usage: onesetup context disable <name>/);
  await assert.rejects(changeContext({ ...base, subcommand: 'enable', value: ' , ' }, s.opts), /Usage: onesetup context enable <name>/);
});

test('with no subcommand the context command shows its status, and the CLI wrapper prints every line', async (t) => {
  const s = createSandbox(t);
  const printed: string[] = [];
  t.mock.method(console, 'log', (line: string) => { printed.push(line); });
  assert.equal(await runContext({ ...base, subcommand: '' }, s.opts), 0);
  assert.deepEqual(printed, ['Context optimization is off.']);
});

test('status explains each part, the backend, bypassing and the hooks each agent has', async (t) => {
  const s = createSandbox(t);
  const status = async (opts = s.opts, platform?: NodeJS.Platform) =>
    (await changeContext({ ...base, subcommand: 'status' }, platform ? { ...opts, platform } : opts)).lines.join('\n');

  s.write('.agents/context.json', { enabled: true });
  assert.match(await status(), /Shell filtering: unavailable \(run onesetup context on to repair\)/);
  installFakeRtk(s);
  assert.match(await status(), /Shell filtering: available/);
  assert.match(await status(), /claude-code: no Onesetup context hooks registered/);
  assert.match(await status(), /git\s+on\s+git status/);

  s.write('.agents/context.json', { enabled: true, shell: false, native: false, metrics: false, commands: { git: false } });
  const off = await status({ ...s.opts, env: { ...s.opts.env, ONESETUP_CONTEXT_DISABLE: '1' } });
  assert.match(off, /Shell filtering: disabled/);
  assert.match(off, /Native result trimming: off/);
  assert.match(off, /Savings tracking: off/);
  assert.match(off, /bypassed in this environment/);
  assert.match(off, /git\s+off/);

  const winFile = settingsFileFor(s, 'win32');
  fs.mkdirSync(path.dirname(winFile), { recursive: true });
  fs.writeFileSync(winFile, JSON.stringify({ enabled: true }));
  assert.match(await status(s.opts, 'win32'), /files\s+unavailable on Windows/);
  assert.equal(readContextSettings({ ...s.opts, platform: 'win32' }).commands.find((group) => group.id === 'files')?.unavailableOn, 'Windows');
  assert.equal(readContextSettings({ ...s.opts, platform: 'linux' }).commands.find((group) => group.id === 'files')?.unavailableOn, null);
});

test('changing a part with no agent set up says so, and a preview explains what would follow', async (t) => {
  const s = createSandbox(t);
  const opts = isolated(s);
  s.write('.agents/context.json', { enabled: true });
  const none = await changeContext({ ...base, subcommand: 'disable', value: 'native' }, opts);
  assert.match(none.lines.join('\n'), /No agent has Onesetup context hooks yet/);
  const noneOn = await changeContext({ ...base, subcommand: 'enable', value: 'native' }, opts);
  assert.match(noneOn.lines.join('\n'), /No agent has Onesetup context hooks yet/);

  const preview = await changeContext({ ...base, subcommand: 'disable', value: 'native,tests', dryRun: true }, opts);
  assert.match(preview.lines.join('\n'), /Previewing off: native, tests\.[\s\S]*hooks would also be refreshed/);
  assert.equal(s.readJson('.agents/context.json').native, true, 'a preview changes nothing');
  const groups = await changeContext({ ...base, subcommand: 'disable', value: 'tests', dryRun: true }, opts);
  assert.doesNotMatch(groups.lines.join('\n'), /refreshed|No restart/);
  const applied = await changeContext({ ...base, subcommand: 'disable', value: 'tests' }, opts);
  assert.match(applied.lines.join('\n'), /Takes effect on the next command an agent runs/);
});

test('a group that cannot run on this platform is saved with a plain explanation', async (t) => {
  const s = createSandbox(t);
  const file = settingsFileFor(s, 'win32');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ enabled: true }));
  const result = await changeContext({ ...base, subcommand: 'enable', value: 'files,tests' }, { ...s.opts, platform: 'win32' });
  assert.match(result.lines.join('\n'), /files is saved but cannot run on Windows: RTK needs the real Unix tools\./);
  assert.doesNotMatch(result.lines.join('\n'), /tests is saved but cannot run/);
  assert.deepEqual((JSON.parse(fs.readFileSync(file, 'utf8')) as { commands: unknown }).commands, { files: true, tests: true });
});

test('turning shell filtering on installs the backend once and registers hooks for detected agents', async (t) => {
  const s = createSandbox(t);
  const opts = isolated(s);
  s.write('.claude/settings.json', {});

  const missing = download(false);
  const none = await changeContext({ ...base, subcommand: 'on' }, opts, missing.deps);
  assert.equal(missing.calls.length, 1);
  assert.match(none.lines.join('\n'), /RTK OSS has no pinned build for/);
  assert.match(none.lines.join('\n'), /Restart your agents/);

  s.write('.agents/context.json', {});
  fs.rmSync(path.join(s.home, '.agents'), { recursive: true, force: true });
  const installed = download(true);
  const result = await changeContext({ ...base, subcommand: 'on' }, opts, installed.deps);
  assert.equal(installed.calls.length, 1);
  assert.match(result.lines.join('\n'), /Context optimization is on\./);

  // Previews never download anything.
  const preview = download(true);
  const previewed = await changeContext({ ...base, subcommand: 'off', dryRun: true }, opts, preview.deps);
  assert.equal(preview.calls.length, 0);
  assert.match(previewed.lines.join('\n'), /Previewing context off\./);
  const previewOn = await changeContext({ ...base, subcommand: 'on', dryRun: true }, opts, preview.deps);
  assert.equal(preview.calls.length, 0);
  assert.match(previewOn.lines.join('\n'), /Enabling would install the pinned RTK OSS/);

  const diff = await changeContext({ ...base, subcommand: 'off', diff: true }, opts, preview.deps);
  assert.match(diff.lines.join('\n'), /Previewing context off\.[\s\S]*enabled/);
  assert.equal(s.readJson('.agents/context.json').enabled, true, 'nothing was written');
});

test('with the backend already in place turning context on needs no download, and an empty selection says so', async (t) => {
  const s = createSandbox(t);
  const opts = isolated(s);
  installFakeRtk(s);
  const never = download(new Error('must not be called'));
  const none = await changeContext({ ...base, subcommand: 'on' }, opts, never.deps);
  assert.equal(never.calls.length, 0);
  assert.match(none.lines.join('\n'), /No selected agents support context optimization/);

  s.write('.claude/settings.json', {});
  const some = await changeContext({ ...base, subcommand: 'on', clientsArg: 'auto' }, opts, never.deps);
  assert.doesNotMatch(some.lines.join('\n'), /No selected agents/);
  assert.match(s.read('.claude/settings.json'), /claude-code-shell\.mjs/);
  assert.match((await changeContext({ ...base, subcommand: 'status' }, opts, never.deps)).lines.join('\n'), /claude-code: shell, native hooks registered/);
  const refreshed = await changeContext({ ...base, subcommand: 'disable', value: 'native' }, opts, never.deps);
  assert.match(refreshed.lines.join('\n'), /Turned off: native\.[\s\S]*Restart your agents/);
  assert.doesNotMatch(s.read('.claude/settings.json'), /claude-code-native\.mjs/);
  const again = await changeContext({ ...base, subcommand: 'enable', value: 'native' }, opts, never.deps);
  assert.match(again.lines.join('\n'), /Restart your agents/);
  assert.match(s.read('.claude/settings.json'), /claude-code-native\.mjs/);
  assert.deepEqual((await changeContext({ ...base, subcommand: 'off' }, opts, never.deps)).exitCode, 0);
  assert.doesNotMatch(s.read('.claude/settings.json'), /onesetup-context/);
});

test('when refreshing the hooks fails after a switch was saved, the error says it was saved and how to retry', async (t) => {
  const s = createSandbox(t);
  const opts = isolated(s);
  installFakeRtk(s);
  s.write('.claude/settings.json', {});
  const ok = download(true);
  await changeContext({ ...base, subcommand: 'on', clientsArg: 'auto' }, opts, ok.deps);
  const root = getClientPaths({ home: s.home, platform: process.platform, env: opts.env, workspace: s.repo }).canonical.globalRoot;
  fs.rmSync(rtkPaths(root, process.platform, process.arch).dir, { recursive: true, force: true });

  const failing = download(new Error('network is down'));
  await assert.rejects(
    changeContext({ ...base, subcommand: 'disable', value: 'native' }, opts, failing.deps),
    (error: Error) => /Turned off: native \(saved\).*network is down\nRun "onesetup context on" to retry\./su.test(error.message),
  );
  assert.equal(s.readJson('.agents/context.json').native, false, 'the switch itself was saved');

  const odd = { installRtk: () => Promise.reject('plain text failure') } as unknown as ContextDeps; // eslint-disable-line @typescript-eslint/prefer-promise-reject-errors
  await assert.rejects(changeContext({ ...base, subcommand: 'enable', value: 'native' }, opts, odd), /\(saved\).*plain text failure/su);
});

test('first-use setup honours opt-outs and the bypass switch, then sets up each detected agent', async (t) => {
  const s = createSandbox(t);
  const opts = isolated(s);
  const setup = (extra: object = {}, deps?: ContextDeps) => enableDefaultContext({ home: opts.home, platform: process.platform, env: opts.env, ...extra }, deps);

  assert.deepEqual(await setup({ env: { ...opts.env, ONESETUP_CONTEXT_DISABLE: '1' } }), []);
  s.write('.agents/context.json', { enabled: false });
  assert.deepEqual(await setup(), []);
  assert.equal(s.readJson('.agents/context.json').enabled, false);

  fs.rmSync(path.join(s.home, '.agents'), { recursive: true });
  const none = download(true);
  assert.deepEqual(await setup({}, none.deps), []);
  assert.equal(none.calls.length, 0, 'no agent is installed, so nothing is downloaded');
  assert.equal(s.readJson('.agents/context.json').enabled, true);
  assert.deepEqual(await setup({ firstRunOnly: true }, none.deps), [], 'nothing is pending');

  s.write('.claude/settings.json', {});
  fs.rmSync(path.join(s.home, '.agents'), { recursive: true });
  const unsupported = download(false);
  assert.deepEqual(await setup({}, unsupported.deps), ['RTK OSS has no pinned build for this platform.']);
  assert.match(s.read('.claude/settings.json'), /claude-code-native\.mjs/);

  fs.rmSync(path.join(s.home, '.agents'), { recursive: true });
  const failing = download(new Error('network down'));
  const [warning] = await setup({}, failing.deps);
  assert.match(warning!, /Shell filtering could not be installed\. network down Run "onesetup context on" to retry\./);
});

test('first-use setup finishes agents that were left pending and reports one that cannot be set up', async (t) => {
  const s = createSandbox(t);
  const opts = isolated(s);
  const setup = (extra: object = {}, deps?: ContextDeps) => enableDefaultContext({ home: opts.home, platform: process.platform, env: opts.env, ...extra }, deps);
  installFakeRtk(s);
  s.write('.claude/settings.json', '{ this is not json');
  const [warning] = await setup();
  assert.match(warning!, /Could not set up context optimization for claude-code\./);
  const pending = path.join(s.home, '.agents', '.state', 'context', 'pending-setup.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(pending, 'utf8')), { pending: ['claude-code'] });

  s.write('.claude/settings.json', {});
  assert.deepEqual(await setup({ firstRunOnly: true }), []);
  assert.match(s.read('.claude/settings.json'), /claude-code-shell\.mjs/);
  assert.equal(fs.existsSync(pending), false, 'finished work is no longer pending');

  // An agent that was removed from the pending list by another run is skipped, and an opt-out that arrives mid-setup stops the run.
  fs.writeFileSync(pending, JSON.stringify({ pending: ['claude-code'] }));
  s.write('.agents/context.json', { enabled: true, shell: false });
  const skipped = download(true);
  const racing = { installRtk: () => { s.write('.agents/context.json', { enabled: false }); return Promise.resolve(true); } } as unknown as ContextDeps;
  s.write('.agents/context.json', { enabled: true });
  fs.rmSync(path.join(s.home, '.agents', '.state', 'context', `rtk-oss-1.3.0-${process.platform}-${process.arch}`), { recursive: true, force: true });
  fs.writeFileSync(pending, JSON.stringify({ pending: ['claude-code'] }));
  assert.deepEqual(await setup({ firstRunOnly: true }, racing), []);
  assert.equal(skipped.calls.length, 0);
  assert.equal(s.readJson('.agents/context.json').enabled, false);
});

test('first-use setup skips an agent that another run finished while the backend was downloading', async (t) => {
  const s = createSandbox(t);
  const opts = isolated(s);
  s.write('.claude/settings.json', {});
  const pending = path.join(s.home, '.agents', '.state', 'context', 'pending-setup.json');
  const other = { installRtk: () => { fs.rmSync(pending); return Promise.resolve(true); } } as unknown as ContextDeps;
  assert.deepEqual(await enableDefaultContext({ home: opts.home, platform: process.platform, env: opts.env }, other), []);
  assert.doesNotMatch(s.read('.claude/settings.json'), /onesetup-context/, 'the other run owns the setup');
});
