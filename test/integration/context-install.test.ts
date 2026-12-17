import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { getContextSavings } from '../../src/core/context-savings.js';
import { rtkPaths, RTK_DIGEST_HEADER } from '../../src/core/context-rtk.js';
import { findExecutable } from '../../src/core/exec.js';
import { sha256 } from '../../src/core/fs-utils.js';
import { createSandbox } from '../helpers.js';

const windows = process.platform === 'win32';
const npmConfig = /^(?:npm_config_.*|npm_lifecycle_.*|ONESETUP_CONTEXT_DISABLE)$/i;

function installSandbox(t: TestContext) {
  const sandbox = createSandbox(t);
  const { home, repo } = sandbox;
  for (const dir of ['.claude', '.codex', '.cursor', 'tmp']) fs.mkdirSync(path.join(home, dir));
  for (const file of ['user.npmrc', 'global.npmrc']) sandbox.write(file, '');
  const env = Object.fromEntries(Object.entries(sandbox.opts.env).filter(([key]) => !npmConfig.test(key)));
  Object.assign(env, {
    TMP: path.join(home, 'tmp'), TEMP: path.join(home, 'tmp'), TMPDIR: path.join(home, 'tmp'),
    XDG_DATA_HOME: path.join(home, '.data'), XDG_STATE_HOME: path.join(home, '.state'),
    NPM_CONFIG_USERCONFIG: path.join(home, 'user.npmrc'), NPM_CONFIG_GLOBALCONFIG: path.join(home, 'global.npmrc'),
    NPM_CONFIG_CACHE: path.join(home, 'npm-cache'), NPM_CONFIG_UPDATE_NOTIFIER: 'false', ONESETUP_ADOPTION_DISABLED: '1',
  });
  // Simulate an already verified backend. This fixture only exercises native results and never runs RTK.
  const root = path.join(home, '.agents');
  const backend = rtkPaths(root, process.platform, process.arch);
  const fixture = 'test-only binary bytes';
  fs.mkdirSync(backend.dir, { recursive: true });
  fs.writeFileSync(backend.executable, fixture, { mode: 0o700 });
  fs.writeFileSync(backend.digest, `${RTK_DIGEST_HEADER}\n${sha256(fixture)}\n`);
  fs.writeFileSync(backend.license, 'test fixture');

  const npm = findExecutable('npm');
  const npmExecPath = process.env.npm_execpath;
  const cli = npmExecPath && path.basename(npmExecPath) === 'npm-cli.js'
    ? npmExecPath : npm && windows ? path.join(path.dirname(npm), 'node_modules/npm/bin/npm-cli.js') : npm;
  assert.ok(cli, 'npm is required for the package lifecycle regression test');
  const node = (args: string[], stdin: number | 'ignore' = 'ignore') =>
    execFileSync(process.execPath, args, { cwd: repo, env, encoding: 'utf8', stdio: [stdin, 'pipe', 'pipe'], timeout: 30_000 });
  // Unpacking bundled dependencies into a fresh cache can take over 30 seconds on Windows CI.
  const runNpm = (args: string[], cwd = repo) =>
    execFileSync(process.execPath, [cli, '--offline', '--no-audit', '--no-fund', ...args], {
      cwd, env, encoding: 'utf8', stdio: 'pipe', timeout: 120_000,
    });
  const prefix = path.join(home, 'prefix');
  const globalArgs = ['--global', '--prefix', prefix];
  const globalEntry = path.join(prefix, windows ? 'node_modules/onesetup/dist/bin/onesetup.js' : 'bin/onesetup');
  return {
    ...sandbox, env, node, root, npm: runNpm,
    install: (archive: string, ...args: string[]) => runNpm(['install', ...globalArgs, '--foreground-scripts', ...args, archive]),
    global: (...args: string[]) => node([globalEntry, ...args]),
    uninstall: () => runNpm(['uninstall', ...globalArgs, 'onesetup']),
  };
}

test('the npm package turns context savings on by default only for global installs', async (t) => {
  const packaging = installSandbox(t);
  const project = process.cwd();
  type Pack = { filename: string; files: { path: string }[] };
  const [published] = JSON.parse(packaging.npm(['pack', '--dry-run', '--ignore-scripts', '--json'], project)) as Pack[];
  assert.ok(published);

  // Repack the exact publish file list with the installed runtime dependencies bundled for offline tests.
  const staging = path.join(packaging.home, 'package');
  for (const { path: relative } of published.files) {
    const target = path.join(staging, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(project, relative), target);
  }
  const manifest = packaging.readJson('package/package.json') as { dependencies: Record<string, string> };
  const bundleDependencies = Object.keys(manifest.dependencies);
  packaging.write('package/package.json', { ...manifest, bundleDependencies });
  for (const name of bundleDependencies) {
    const dependency = fs.realpathSync(path.join(project, 'node_modules', name));
    fs.cpSync(dependency, path.join(staging, 'node_modules', name), { recursive: true });
  }
  const [packed] = JSON.parse(packaging.npm(['pack', '--ignore-scripts', '--json', '--pack-destination', packaging.home], staging)) as Pack[];
  assert.ok(packed);
  const archive = path.join(packaging.home, packed.filename);
  const settings = '.agents/context.json';
  const claude = '.claude/settings.json';

  await t.test('the postinstall registers hooks and a native result records savings before first CLI use', async (subtest) => {
    const s = installSandbox(subtest);
    s.install(archive);
    assert.equal(s.readJson(settings).enabled, true);
    assert.match(s.read(claude), /claude-code-native\.mjs/);
    assert.match(s.read('.codex/hooks.json'), /codex-usage\.mjs/);
    assert.match(s.read('.cursor/hooks.json'), /cursor-shell\.mjs/);
    const native = path.join(s.root, 'hooks/onesetup-context/claude-code-native.mjs');
    const lines = Array.from({ length: 10_000 }, (_, i) => `Simulation event ${i} completed after the expected wait interval`);
    const payload = 'read-hook-input.json';
    s.write(payload, {
      hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'service.log' },
      tool_response: { type: 'text', file: { content: lines.join('\n'), numLines: lines.length, totalLines: lines.length, startLine: 1 } },
    });
    const runNativeHook = () => {
      // A disabled hook exits without reading stdin, so supply the payload without a pipe writer.
      const stdin = fs.openSync(path.join(s.home, payload), 'r');
      try {
        return s.node([native], stdin);
      } finally {
        fs.closeSync(stdin);
      }
    };
    assert.match(runNativeHook(), /updatedToolOutput/);
    const savings = await getContextSavings({ home: s.home, env: s.env });
    assert.equal(savings.collecting, true);
    assert.ok((savings.agents.find(({ client }) => client === 'claude-code')?.nativeBytesRemoved ?? 0) > 0);

    s.global('context', 'off');
    s.uninstall();
    s.install(archive);
    assert.equal(s.readJson(settings).enabled, false);
    assert.match(s.global('context', 'status'), /Context optimization is off/);
    for (const file of [claude, '.codex/hooks.json', '.cursor/hooks.json']) {
      if (s.exists(file)) assert.doesNotMatch(s.read(file), /onesetup-context/);
    }
    assert.equal(runNativeHook(), '');
    assert.equal((await getContextSavings({ home: s.home, env: s.env })).collecting, false);
  });

  await t.test('a global install with scripts skipped enables savings on first regular use', (subtest) => {
    const s = installSandbox(subtest);
    s.install(archive, '--ignore-scripts');
    assert.equal(s.exists(settings), false);
    s.global('--version');
    assert.equal(s.exists(settings), false);
    const status = s.global('context');
    assert.match(status, /Context optimization is on/);
    assert.ok(status.split(/\r?\n/).includes('  Shell filtering: available'));
    assert.doesNotMatch(status, /RTK OSS/);
    assert.equal(s.global('context', 'status'), status);
    assert.match(s.read(claude), /claude-code-native\.mjs/);
  });

  await t.test('a later global CLI invocation retries failed registrations after a client file is repaired', (subtest) => {
    const s = installSandbox(subtest);
    s.write(claude, '{broken');
    s.install(archive, '--ignore-scripts');
    s.global('detect');
    assert.equal(s.readJson(settings).enabled, true);
    assert.match(s.read('.codex/hooks.json'), /codex-usage\.mjs/);
    assert.equal(s.read(claude), '{broken');

    s.write(claude, '{}');
    // A successful registration should already be complete even if the user removes that hook.
    s.write('.codex/hooks.json', '{}');
    s.global('detect');
    assert.match(s.read(claude), /claude-code-native\.mjs/);
    assert.equal(s.read('.codex/hooks.json'), '{}');
  });

  await t.test('a local dependency install and its CLI leave agent settings alone', (subtest) => {
    const s = installSandbox(subtest);
    s.write('code/repo/package.json', { private: true });
    s.npm(['install', '--foreground-scripts', archive]);
    assert.match(s.node([path.join(s.repo, 'node_modules/onesetup/dist/bin/onesetup.js'), 'context', 'status']), /Context optimization is off/);
    assert.equal(s.exists(settings), false);
    assert.equal(s.exists(claude), false);
  });

  await t.test('npm exec from a fresh cache leaves agent settings alone', (subtest) => {
    const s = installSandbox(subtest);
    const status = s.npm(['exec', '--yes', '--package', archive, '--', 'onesetup', 'context', 'status']);
    assert.match(status, /Context optimization is off/);
    assert.equal(s.exists(settings), false);
    assert.equal(s.exists(claude), false);
  });
});
