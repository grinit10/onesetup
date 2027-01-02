import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { enableDefaultContext, runContext } from '../../src/commands/context.js';
import { planScope, runSync } from '../../src/commands/sync.js';
import { isInitialized } from '../../src/core/canonical.js';
import { CONTEXT_CLIENTS, parseContextSettings, registeredContextHooks } from '../../src/core/context.js';
import { getClientPaths } from '../../src/core/paths.js';
import { rtkPaths, RTK_DIGEST_HEADER } from '../../src/core/context-rtk.js';
import { getContextSavings } from '../../src/core/context-savings.js';
import { readTextIfFile, sha256 } from '../../src/core/fs-utils.js';
import { isGlobalNpmCli } from '../../src/core/global-cli.js';
import { createSandbox, snapshot, withoutAgentHomes } from '../helpers.js';

const contextOn = { subcommand: 'on', clientsArg: '', dryRun: false, diff: false, scope: 'global' } as const;
const contextOff = { ...contextOn, subcommand: 'off' } as const;

test('context activation is global, repeatable, and removes only its own hooks', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup context test '));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const workspace = path.join(home, 'workspace');
  fs.mkdirSync(workspace);
  const env = { ...withoutAgentHomes(process.env), HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home };
  const platform = process.platform;
  const paths = getClientPaths({ home, env, platform, workspace });
  const root = paths.canonical.globalRoot;
  const options = { home, env, platform, workspace, clientsArg: 'claude-code,codex,cursor', check: false, adopt: false, command: 'context' };
  const claudeConfig = paths['claude-code'].global.settings;
  const userHook = { matcher: '^Bash$', hooks: [{ type: 'command', command: 'user-hook' }] };
  fs.mkdirSync(path.dirname(claudeConfig), { recursive: true });
  fs.writeFileSync(claudeConfig, JSON.stringify({ hooks: { PreToolUse: [userHook] }, permissions: { deny: ['Bash(git push *)'] } }));

  // The runtime must select the managed path. This fixture is never executed as a binary.
  const backend = rtkPaths(root, platform, process.arch);
  const fixture = 'test-only binary bytes';
  fs.mkdirSync(backend.dir, { recursive: true });
  fs.writeFileSync(backend.executable, fixture, { mode: 0o700 });
  fs.writeFileSync(backend.digest, `${RTK_DIGEST_HEADER}\n${sha256(fixture)}\n`);
  fs.writeFileSync(backend.license, 'test fixture');

  const planned = planScope('global', { ...options, contextEnabled: true });
  assert.ok(planned.plan.messages.some((message) => message.includes('context settings')));
  assert.equal(fs.existsSync(path.join(root, 'context.json')), false);
  planned.plan.apply();
  assert.equal(planScope('global', { ...options, contextEnabled: true }).plan.diff(), '');
  assert.equal(fs.existsSync(paths.codex.global.configToml), false);
  assert.equal(fs.existsSync(paths.canonical.workspaceRoot), false);

  const call = (script: string, payload: unknown, extraEnv: NodeJS.ProcessEnv = {}): string => {
    const result = spawnSync(process.execPath, [path.join(root, 'hooks', 'onesetup-context', script)], {
      cwd: workspace, env: { ...env, ONESETUP_CONTEXT_DISABLE: '0', ...extraEnv }, input: JSON.stringify(payload), encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const bash = { hook_event_name: 'PreToolUse', tool_name: 'Bash', permission_mode: 'default', tool_input: { command: 'git status', description: 'status' } };
  const cursor = { ...bash, hook_event_name: 'preToolUse', tool_name: 'Shell' };
  type ShellHook = { hookSpecificOutput: { updatedInput: { command: string; description: string }; permissionDecision?: string } };
  const shell = (JSON.parse(call('claude-code-shell.mjs', bash)) as ShellHook).hookSpecificOutput;
  assert.equal(shell.updatedInput.description, 'status');
  assert.match(shell.updatedInput.command, /onesetup-context\/shell-runner\.mjs' claude-code git status$/);
  assert.equal(shell.permissionDecision, undefined);
  assert.equal((JSON.parse(call('codex-shell.mjs', bash)) as ShellHook).hookSpecificOutput.permissionDecision, 'allow');
  assert.equal((JSON.parse(call('cursor-shell.mjs', cursor)) as { updated_input: { description: string } }).updated_input.description, 'status');
  assert.equal(call('cursor-shell.mjs', { ...cursor, tool_input: { command: 'git status --porcelain' } }), '{}');
  assert.equal(call('claude-code-shell.mjs', { ...bash, permission_mode: 'auto' }), '');
  assert.equal(call('claude-code-shell.mjs', { ...bash, tool_input: { command: 'git status | wc -l' } }), '');
  assert.equal(call('claude-code-shell.mjs', { ...bash, tool_input: { command: 'git push' } }), '');
  assert.equal(call('claude-code-shell.mjs', bash, { ONESETUP_CONTEXT_DISABLE: '1' }), '');
  // Everything beyond the vetted git commands needs RTK to answer. A backend that cannot run leaves the command alone.
  assert.equal(call('claude-code-shell.mjs', { ...bash, tool_input: { command: 'npm run build' } }), '');
  assert.equal(call('codex-shell.mjs', { ...bash, tool_input: { command: 'npm run build' } }), '');
  const settingsFile = path.join(root, 'context.json');
  const settingsText = fs.readFileSync(settingsFile, 'utf8');
  fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(settingsText), commands: { git: false } }));
  assert.equal(call('claude-code-shell.mjs', bash), '');
  assert.equal(call('codex-shell.mjs', bash), '');
  fs.writeFileSync(settingsFile, settingsText);
  assert.ok(call('claude-code-shell.mjs', bash));
  fs.writeFileSync(backend.executable, 'changed');
  assert.equal(call('claude-code-shell.mjs', bash), '');
  const runner = path.join(root, 'hooks', 'onesetup-context', 'shell-runner.mjs');
  const run = (...args: string[]) => spawnSync(process.execPath, [runner, 'claude-code', ...args], { cwd: workspace, env, encoding: 'utf8' });
  const rawGit = spawnSync('git', ['status'], { cwd: workspace, env, encoding: 'utf8' });
  const fallback = run('git', 'status');
  assert.equal(fallback.status, rawGit.status);
  assert.equal(fallback.stderr, rawGit.stderr);
  // Only Claude Code may run more than the read-only git display commands, and only known programs.
  const otherClient = (client: string, ...args: string[]) => spawnSync(process.execPath, [runner, client, ...args], { cwd: workspace, env, encoding: 'utf8' });
  assert.equal(otherClient('codex', 'git', 'push').status, 2);
  assert.equal(otherClient('cursor', 'npm', 'run', 'build').status, 2);
  assert.equal(run('rm', '-rf', 'x').status, 2);

  const lines = Array.from({ length: 150 }, (_, i) => `Simulation event ${i} completed after the expected wait interval`);
  const log = {
    hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'service.log' },
    tool_response: { type: 'text', file: { content: lines.join('\n'), numLines: lines.length, totalLines: lines.length, startLine: 1 } },
  };
  type NativeHook<Output> = { hookSpecificOutput: { updatedToolOutput: Output; additionalContext: string } };
  const result = (JSON.parse(call('claude-code-native.mjs', log)) as NativeHook<typeof log.tool_response>).hookSpecificOutput;
  assert.equal(result.updatedToolOutput.file.content, lines.slice(0, 80).join('\n'));
  assert.equal(result.updatedToolOutput.file.totalLines, 150);
  assert.match(result.additionalContext, /offset and limit/);
  const crlf = {
    ...log.tool_response.file, content: lines.join('\r\n') + '\r\n', numLines: 151, totalLines: 151,
  };
  const crlfPreview = call('claude-code-native.mjs', { ...log, tool_response: { ...log.tool_response, file: crlf } });
  assert.ok(crlfPreview, 'Claude counts the final empty line in this read');
  const crlfResult = (JSON.parse(crlfPreview) as NativeHook<typeof log.tool_response>).hookSpecificOutput;
  assert.equal(crlfResult.updatedToolOutput.file.content, lines.slice(0, 80).join('\r\n'));
  assert.equal(crlfResult.updatedToolOutput.file.totalLines, 151);
  assert.equal(call('claude-code-native.mjs', { ...log, tool_input: { ...log.tool_input, limit: 150 } }), '');
  assert.equal(call('claude-code-native.mjs', { ...log, tool_input: { file_path: 'test.ts' } }), '');
  const withError = { ...log.tool_response.file, content: lines.join('\n').replace(lines[120]!, 'ERROR: connection lost') };
  assert.equal(call('claude-code-native.mjs', { ...log, tool_response: { ...log.tool_response, file: withError } }), '');
  const repeat = 'simulation completed at the same line of output\n'.repeat(250);
  const mcp = { hook_event_name: 'PostToolUse', tool_name: 'mcp__sample__results', tool_response: [{ type: 'text', text: repeat }] };
  const folded = (JSON.parse(call('claude-code-native.mjs', mcp)) as NativeHook<typeof mcp.tool_response>).hookSpecificOutput.updatedToolOutput;
  assert.match(folded[0]!.text, /repeated 249 more times/);
  assert.equal(call('claude-code-native.mjs', { ...mcp, tool_response: [...mcp.tool_response, { type: 'image', data: 'a' }] }), '');
  const document = '[\n' + '  123,\n'.repeat(2000) + '  42\n]';
  assert.equal(call('claude-code-native.mjs', { ...mcp, tool_response: document }), '');

  const usage = { hook_event_name: 'PostModelRequest', status: 'completed', token_usage: { input_tokens: 1200, cached_input_tokens: 1000, output_tokens: 200 }, prompt: 'private fixture' };
  assert.equal(call('codex-usage.mjs', usage), '');
  assert.equal(call('codex-usage.mjs', { ...usage, status: 'failed' }), '');
  const report = await getContextSavings({ home, env, platform });
  const claudeSavings = report.agents.find(({ client }) => client === 'claude-code');
  assert.equal(claudeSavings?.toolResults, 3);
  assert.ok((claudeSavings?.nativeBytesRemoved ?? 0) > 10_000);
  assert.deepEqual(report.agents.find(({ client }) => client === 'codex')?.provider, {
    inputTokens: 1200, cachedInputTokens: 1000, outputTokens: 200, requests: 1,
  });
  const stats = path.join(root, '.state', 'context', 'savings');
  for (const file of fs.readdirSync(stats)) assert.doesNotMatch(fs.readFileSync(path.join(stats, file), 'utf8'), /Simulation event|private fixture|service\.log/);
  const configFile = path.join(root, 'context.json');
  fs.writeFileSync(configFile, '{"enabled":true,"metrics":false}');
  assert.ok(call('claude-code-native.mjs', log), 'optimization still works with metrics off');
  call('codex-usage.mjs', usage);
  const paused = await getContextSavings({ home, env, platform });
  assert.equal(paused.collecting, false);
  assert.deepEqual(paused.agents, report.agents);

  // A workspace cannot select a global optimizer, even with the same config filename.
  fs.mkdirSync(paths.canonical.workspaceRoot);
  fs.writeFileSync(path.join(paths.canonical.workspaceRoot, 'context.json'), '{"enabled":true}');
  const workspacePlan = planScope('workspace', options);
  assert.doesNotMatch(workspacePlan.plan.diff(), /onesetup-context/);

  planScope('global', { ...options, contextEnabled: false }).plan.apply();
  assert.deepEqual(JSON.parse(fs.readFileSync(claudeConfig, 'utf8')), {
    hooks: { PreToolUse: [userHook] }, permissions: { deny: ['Bash(git push *)'] },
  });
  assert.equal(call('claude-code-native.mjs', log), '');
});

test('context toggles leave unrelated canonical hooks and their client registrations alone', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup context ownership '));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { ...withoutAgentHomes(process.env), HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home };
  const options = { home, env, platform: process.platform, workspace: home, clientsArg: 'claude-code', check: false, adopt: false, command: 'context' };
  const paths = getClientPaths(options);
  const root = paths.canonical.globalRoot;
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'context.json'), '{"shell":false}');
  const manifest = path.join(root, 'hooks.manifest.json');
  const normalEntry = { id: 'user-guard', event: 'PreToolUse', script: 'hooks/user-guard.mjs', timeout: 8 };
  fs.writeFileSync(manifest, JSON.stringify({ version: 1, hooks: [normalEntry] }));
  planScope('global', options).plan.apply();

  const claude = paths['claude-code'].global.settings;
  const original = fs.readFileSync(claude, 'utf8');
  // An unrelated canonical change is waiting for the next ordinary sync.
  fs.writeFileSync(manifest, JSON.stringify({ version: 1, hooks: [{ ...normalEntry, timeout: 12 }] }));
  planScope('global', { ...options, contextEnabled: true }).plan.apply();
  const afterEnable = fs.readFileSync(claude, 'utf8');
  assert.match(afterEnable, /claude-code-native\.mjs/);
  assert.match(afterEnable, /"timeout": 8/);
  planScope('global', { ...options, contextEnabled: false }).plan.apply();
  assert.equal(fs.existsSync(paths.codex.global.hooks), false);
  assert.equal(fs.existsSync(paths.cursor.global.hooks), false);
  assert.doesNotMatch(fs.readFileSync(claude, 'utf8'), /onesetup-context/);
  assert.match(fs.readFileSync(claude, 'utf8'), /"timeout": 8/);
  planScope('global', options).plan.apply();
  assert.match(fs.readFileSync(claude, 'utf8'), /"timeout": 12/);
  assert.match(original, /user-guard\.mjs/);
});

test('context off disables filtering despite broken hook files and removes the readable managed hooks', async (t) => {
  const s = createSandbox(t);
  s.write('.agents/context.json', { shell: false });
  await runContext({ ...contextOn, clientsArg: 'claude-code,codex' }, s.opts);
  const codexHooks = s.read('.codex/hooks.json');
  s.write('.codex/hooks.json', '{broken managed hooks');
  s.write('.cursor/hooks.json', '{broken unrelated hooks');
  const before = snapshot(s.home);
  assert.equal(await runContext({ ...contextOff, diff: true }, s.opts), 0);
  assert.deepEqual(snapshot(s.home), before);

  assert.equal(await runContext(contextOff, s.opts), 0);
  assert.equal(s.readJson('.agents/context.json').enabled, false);
  assert.doesNotMatch(s.read('.claude/settings.json'), /onesetup-context/);
  assert.equal(s.read('.codex/hooks.json'), '{broken managed hooks');
  assert.equal(s.read('.cursor/hooks.json'), '{broken unrelated hooks');

  s.write('.codex/hooks.json', codexHooks);
  assert.equal(await runContext(contextOff, s.opts), 0);
  assert.doesNotMatch(s.read('.codex/hooks.json'), /onesetup-context/);
});

test('invalid context settings do not block sync or discard ownership of registered hooks', async (t) => {
  const s = createSandbox(t);
  s.write('.agents/context.json', { shell: false });
  await runContext({ ...contextOn, clientsArg: 'claude-code' }, s.opts);
  s.write('.agents/onesetup.config.json', { clients: ['claude-code'] });
  s.write('.agents/AGENTS.md', '# Global instructions');
  s.write('code/repo/.agents/onesetup.config.json', { clients: ['claude-code'] });
  s.write('code/repo/AGENTS.md', '# Workspace instructions');
  s.write('.agents/context.json', { enabled: false, minBytes: 4095, shell: false });

  const result = runSync({ ...s.opts, scope: 'all' });
  assert.equal(result.exitCode, 0);
  assert.match(result.warnings.join('\n'), /minBytes/);
  assert.match(s.read('.claude/CLAUDE.md'), /Global instructions/);
  assert.match(s.read('code/repo/CLAUDE.md'), /^@AGENTS\.md$/m);
  assert.match(s.read('.claude/settings.json'), /onesetup-context/);
  assert.equal(await runContext(contextOff, s.opts), 0);
  assert.doesNotMatch(s.read('.claude/settings.json'), /onesetup-context/);
});

test('context on finds newly installed agents independently of the global sync targets', async (t) => {
  const s = createSandbox(t);
  s.write('.agents/onesetup.config.json', { clients: ['claude-code'] });
  s.write('.agents/context.json', { shell: false });
  s.write('.codex/config.toml', '');

  assert.equal(await runContext(contextOn, s.opts), 0);
  assert.match(s.read('.codex/hooks.json'), /codex-usage\.mjs/);
  assert.deepEqual(s.readJson('.agents/onesetup.config.json').clients, ['claude-code']);
});

test('global CLI setup enables savings for detected agents without initializing shared configuration', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-context-default-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, PATH: '' };
  const options = { home, env, platform: process.platform };
  const paths = getClientPaths({ ...options, workspace: home });
  const root = paths.canonical.globalRoot;
  const settings = path.join(root, 'context.json');
  const backend = rtkPaths(root, options.platform, process.arch);
  const fixture = 'test-only binary bytes';
  fs.mkdirSync(backend.dir, { recursive: true });
  fs.writeFileSync(backend.executable, fixture, { mode: 0o700 });
  fs.writeFileSync(backend.digest, `${RTK_DIGEST_HEADER}\n${sha256(fixture)}\n`);
  fs.writeFileSync(backend.license, 'test fixture');
  for (const directory of [
    path.dirname(paths['claude-code'].global.settings),
    path.dirname(paths.codex.global.hooks),
    path.dirname(paths.cursor.global.hooks),
    path.dirname(paths.antigravity.global.hooks),
    path.dirname(paths.copilot.global.skills),
  ]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  const hooks = () => CONTEXT_CLIENTS.map((client) => registeredContextHooks({ paths, io: { read: readTextIfFile } }, client));
  assert.deepEqual(await enableDefaultContext(options), []);
  assert.equal(parseContextSettings(readTextIfFile(settings), settings).enabled, true);
  assert.equal((await getContextSavings(options)).collecting, true);
  assert.deepEqual(hooks(), [['shell', 'native'], ['shell', 'usage'], ['shell'], ['shell'], ['shell']]);
  assert.equal(isInitialized(root), false);
  assert.equal(fs.existsSync(paths.codex.global.configToml), false);
  assert.deepEqual(await enableDefaultContext(options), []);
  assert.deepEqual(hooks(), [['shell', 'native'], ['shell', 'usage'], ['shell'], ['shell'], ['shell']]);

  // Both first use and a reinstall must honor an opt-out, even before optimization has run.
  const off = { subcommand: 'off', clientsArg: '', dryRun: false, diff: false, scope: 'global' } as const;
  const unusedHome = path.join(home, 'opted-out');
  fs.mkdirSync(unusedHome);
  const isolatedOff = { ...options, home: unusedHome, env: { HOME: unusedHome, USERPROFILE: unusedHome, APPDATA: unusedHome, LOCALAPPDATA: unusedHome, PATH: '' } };
  const optedOutPaths = getClientPaths({ ...isolatedOff, workspace: unusedHome });
  const optedOutSettings = path.join(optedOutPaths.canonical.globalRoot, 'context.json');
  await runContext(off, { ...isolatedOff, workspace: unusedHome });
  fs.mkdirSync(path.dirname(optedOutPaths['claude-code'].global.settings), { recursive: true });
  assert.deepEqual(await enableDefaultContext({ ...isolatedOff, firstRunOnly: true }), []);
  assert.deepEqual(await enableDefaultContext(isolatedOff), []);
  assert.equal(parseContextSettings(readTextIfFile(optedOutSettings), optedOutSettings).enabled, false);
  assert.equal(fs.existsSync(optedOutPaths['claude-code'].global.settings), false);
});

test('first-use setup recognizes npm global commands and skips local and npm exec copies', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-global-cli-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const entryFor = (modules: string) => {
    const file = path.join(modules, 'onesetup', 'dist', 'bin', 'onesetup.js');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    return file;
  };
  const local = entryFor(path.join(home, 'project', 'node_modules'));
  const npmExec = entryFor(path.join(home, 'cache', '_npx', 'hash', 'node_modules'));
  const prefix = path.join(home, 'prefix');
  const modules = process.platform === 'win32' ? path.join(prefix, 'node_modules') : path.join(prefix, 'lib', 'node_modules');
  const entry = entryFor(modules);
  assert.equal(isGlobalNpmCli(entry), false);
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(prefix, 'onesetup.cmd'), '%dp0%\\node_modules\\onesetup\\dist\\bin\\onesetup.js');
  } else {
    const bin = path.join(prefix, 'bin');
    fs.mkdirSync(bin);
    const shim = path.join(bin, 'onesetup');
    fs.symlinkSync(path.relative(bin, entry), shim);
    assert.equal(isGlobalNpmCli(shim), true);
  }
  assert.equal(isGlobalNpmCli(entry), true);
  assert.equal(isGlobalNpmCli(local), false);
  assert.equal(isGlobalNpmCli(npmExec), false);
});
