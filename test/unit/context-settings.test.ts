/** Tests the context settings file, hook detection and hook planning on their own, with hostile and broken inputs. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { planScope } from '../../src/commands/sync.js';
import { CONTEXT_CLIENTS, contextHookFiles, getContextConfigPath, isContextHookCommand, parseContextSettings, registeredContextHooks } from '../../src/core/context.js';
import { getClientPaths } from '../../src/core/paths.js';
import { rtkPaths, RTK_DIGEST_HEADER } from '../../src/core/context-rtk.js';
import { readTextIfFile, sha256 } from '../../src/core/fs-utils.js';
import { createSandbox, type Sandbox } from '../helpers.js';

const parse = (value: unknown) => parseContextSettings(typeof value === 'string' ? value : JSON.stringify(value), 'context.json');

test('settings parsing accepts a missing file, a byte-order mark and every valid field', () => {
  assert.deepEqual(parseContextSettings(null, 'context.json'), {});
  assert.deepEqual(parse('\uFEFF{"enabled":true}'), { enabled: true });
  assert.deepEqual(
    parse({ enabled: true, shell: false, native: false, metrics: false, autoMode: true, clients: { codex: false, cursor: true }, commands: { git: false }, minBytes: 4096, logPreviewLines: 20 }),
    { enabled: true, shell: false, native: false, metrics: false, autoMode: true, clients: { codex: false, cursor: true }, commands: { git: false }, minBytes: 4096, logPreviewLines: 20 },
  );
  assert.equal(getContextConfigPath('/root'), path.join('/root', 'context.json'));
});

test('settings parsing explains what is wrong with the file', () => {
  assert.throws(() => parse('{ nope'), /Cannot use context\.json: expected valid JSON\./);
  for (const bad of ['[]', 'null', '5', '"text"']) assert.throws(() => parse(bad), /expected a JSON object/, bad);
  for (const name of ['enabled', 'shell', 'native', 'metrics', 'autoMode']) assert.throws(() => parse({ [name]: 'yes' }), new RegExp(`"${name}" must be true or false`));
  assert.throws(() => parse({ clients: ['codex'] }), /"clients" must be an object/);
  assert.throws(() => parse({ clients: { gemini: false } }), /"clients\.gemini" is not a supported context agent/);
  assert.throws(() => parse({ clients: { codex: 'no' } }), /"clients\.codex" must be true or false/);
  assert.throws(() => parse({ minBytes: 4095 }), /"minBytes" must be an integer of at least 4096/);
  assert.throws(() => parse({ minBytes: 5000.5 }), /"minBytes" must be an integer/);
  assert.throws(() => parse({ minBytes: '9000' }), /"minBytes" must be an integer/);
  assert.throws(() => parse({ logPreviewLines: 19 }), /"logPreviewLines" must be an integer of at least 20/);
  assert.throws(() => parse({ logPreviewLines: 'many' }), /"logPreviewLines" must be an integer/);
});

test('hook detection recognises only the commands Onesetup generated, whatever shape the host file has', (t) => {
  const s = createSandbox(t);
  const paths = getClientPaths({ home: s.home, platform: process.platform, env: s.opts.env, workspace: s.repo });
  const registered = () => CONTEXT_CLIENTS.map((client) => registeredContextHooks({ paths, io: { read: readTextIfFile } }, client));
  const shell = 'node "C:/x/.agents/hooks/onesetup-context/claude-code-shell.mjs"';
  const native = 'node "C:/x/.agents/hooks/onesetup-context/claude-code-native.mjs"';

  assert.deepEqual(registered(), [[], [], [], [], []], 'no host files at all');
  s.write('.claude/settings.json', { hooks: 'not an object' });
  assert.deepEqual(registered()[0], []);
  s.write('.claude/settings.json', {
    hooks: {
      PreToolUse: 'not a list',
      PostToolUse: [5, null, { hooks: [{ command: 7 }, 'text', { type: 'command', command: native }] }, { command: shell }, { hooks: 'nothing' }],
    },
  });
  assert.deepEqual(registered()[0], ['shell', 'native']);
  s.write('.claude/settings.json', { hooks: { PreToolUse: [{ hooks: [{ command: 'node "C:/x/hooks/user-hook.mjs"' }] }] } });
  assert.deepEqual(registered()[0], []);

  const agyShell = 'node "C:/x/.agents/hooks/onesetup-context/antigravity-shell.mjs"';
  s.write('.gemini/config/hooks.json', {
    'onesetup-context-antigravity-shell': { enabled: true, PreToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: agyShell }] }] },
  });
  assert.deepEqual(registered()[3], ['shell']);
  s.write('.gemini/config/hooks.json', {
    'onesetup-context-antigravity-shell': { enabled: false, PreToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: agyShell }] }] },
  });
  assert.deepEqual(registered()[3], []);

  const copilotShell = 'node "C:/x/.agents/hooks/onesetup-context/copilot-shell.mjs"';
  s.write('.copilot/hooks/onesetup.json', {
    version: 1,
    hooks: { preToolUse: [{ type: 'command', bash: copilotShell, powershell: copilotShell, timeoutSec: 3 }] },
  });
  assert.deepEqual(registered()[4], ['shell']);

  assert.deepEqual(Object.keys(contextHookFiles(paths)), ['claude-code', 'codex', 'cursor', 'antigravity', 'copilot']);
  assert.ok(isContextHookCommand(`${native}`));
  assert.ok(isContextHookCommand(`${agyShell}`));
  assert.ok(isContextHookCommand(`${copilotShell}`));
  assert.equal(isContextHookCommand('node "C:/x/hooks/user-hook.mjs"'), false);
});

const base = (s: Sandbox, clientsArg: string) => ({
  home: s.home, env: s.opts.env, platform: process.platform, workspace: s.repo, clientsArg, check: false, adopt: false, command: 'context',
});

function installFakeRtk(s: Sandbox): void {
  const paths = getClientPaths({ home: s.home, platform: process.platform, env: s.opts.env, workspace: s.repo });
  const files = rtkPaths(paths.canonical.globalRoot, process.platform, process.arch);
  fs.mkdirSync(files.dir, { recursive: true });
  fs.writeFileSync(files.executable, 'test-only binary bytes', { mode: 0o700 });
  fs.writeFileSync(files.digest, `${RTK_DIGEST_HEADER}\n${sha256('test-only binary bytes')}\n`);
  fs.writeFileSync(files.license, 'test fixture');
}

test('hook planning skips a client that already has an RTK hook and keeps the other hooks', (t) => {
  const s = createSandbox(t);
  installFakeRtk(s);
  s.write('.claude/settings.json', { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk hook claude' }] }] } });
  const planned = planScope('global', { ...base(s, 'claude-code'), contextEnabled: true });
  assert.match(planned.warnings.join('\n'), /claude-code: found an existing RTK hook; skipped Onesetup shell filtering for this client\./);
  planned.plan.apply();
  assert.match(s.read('.claude/settings.json'), /claude-code-native\.mjs/);
  assert.doesNotMatch(s.read('.claude/settings.json'), /claude-code-shell\.mjs/);
  assert.match(s.read('.claude/settings.json'), /rtk hook claude/);
});

test('hook planning refuses to overwrite a script the user wrote at a generated path', (t) => {
  const s = createSandbox(t);
  installFakeRtk(s);
  s.write('.agents/hooks/onesetup-context/claude-code-shell.mjs', 'console.log("mine");\n');
  assert.throws(() => planScope('global', { ...base(s, 'claude-code'), contextEnabled: true }), /already contains user content/);
  assert.equal(s.read('.agents/hooks/onesetup-context/claude-code-shell.mjs'), 'console.log("mine");\n');
});

test('hook planning refuses a canonical hook that claims a generated path', (t) => {
  const s = createSandbox(t);
  installFakeRtk(s);
  s.write('.agents/hooks.manifest.json', { version: 1, hooks: [{ id: 'mine', event: 'PreToolUse', script: 'hooks/onesetup-context/claude-code-shell.mjs', timeout: 5 }] });
  s.write('.agents/hooks/onesetup-context/claude-code-shell.mjs', 'console.log("mine");\n');
  assert.throws(() => planScope('global', { ...base(s, 'claude-code'), contextEnabled: true }), /reserved for Onesetup context optimization/);
});

test('explicit changes stop on invalid settings, while an ordinary sync only warns and leaves hooks alone', (t) => {
  const s = createSandbox(t);
  s.write('.agents/context.json', { enabled: true, minBytes: 1 });
  assert.throws(() => planScope('global', { ...base(s, 'claude-code'), contextEnabled: true }), /"minBytes" must be an integer of at least 4096/);
  s.write('.agents/onesetup.config.json', { clients: ['claude-code'] });
  s.write('.agents/AGENTS.md', '# Global');
  const ordinary = planScope('global', base(s, 'claude-code'));
  assert.match(ordinary.warnings.join('\n'), /Context hooks were left unchanged\./);
});

test('an ordinary sync does nothing for context while it is off, and installs hooks only for agents that are selected', (t) => {
  const s = createSandbox(t);
  installFakeRtk(s);
  s.write('.agents/onesetup.config.json', { clients: ['claude-code', 'codex'] });
  s.write('.agents/AGENTS.md', '# Global');
  planScope('global', base(s, 'claude-code,codex')).plan.apply();
  assert.equal(fs.existsSync(path.join(s.home, '.agents', 'hooks', 'onesetup-context')), false);

  s.write('.agents/context.json', { enabled: true, shell: false });
  planScope('global', base(s, 'claude-code,codex')).plan.apply();
  assert.match(s.read('.claude/settings.json'), /claude-code-native\.mjs/);
  assert.match(s.read('.codex/hooks.json'), /codex-usage\.mjs/);
  assert.doesNotMatch(s.read('.claude/settings.json'), /claude-code-shell\.mjs/);
  assert.equal(fs.existsSync(path.join(s.home, '.agents', 'hooks', 'onesetup-context', 'shell-runner.mjs')), false, 'the runner is only written when a shell hook exists');
});

test('context off removes Antigravity context hook IDs while preserving user hooks in global hooks.json', (t) => {
  const s = createSandbox(t);
  installFakeRtk(s);
  s.write('.agents/hooks.manifest.json', {
    version: 1,
    hooks: [{ id: 'user-guard', event: 'PreToolUse', toolCategory: 'shell', script: 'hooks/user-guard.mjs' }],
  });
  s.write('.agents/hooks/user-guard.mjs', '// user hook\n');
  s.write('.agents/onesetup.config.json', { clients: ['antigravity'] });
  s.write('.agents/AGENTS.md', '# Global');
  planScope('global', base(s, 'antigravity')).plan.apply();
  planScope('global', { ...base(s, 'antigravity'), contextEnabled: true }).plan.apply();
  const withContext = s.readJson('.gemini/config/hooks.json');
  assert.ok('user-guard' in withContext);
  assert.ok('onesetup-context-antigravity-shell' in withContext);

  // Turning context off removes only the context hook ID, keeping user-guard intact.
  planScope('global', { ...base(s, 'antigravity'), contextEnabled: false }).plan.apply();
  const afterOff = s.readJson('.gemini/config/hooks.json');
  assert.ok('user-guard' in afterOff);
  assert.equal('onesetup-context-antigravity-shell' in afterOff, false);

  // Re-enabling context and running an ordinary sync with invalid context.json preserves both.
  planScope('global', { ...base(s, 'antigravity'), contextEnabled: true }).plan.apply();
  s.write('.agents/context.json', { enabled: true, minBytes: 1 });
  const ordinary = planScope('global', base(s, 'antigravity'));
  ordinary.plan.apply();
  const afterInvalid = s.readJson('.gemini/config/hooks.json');
  assert.ok('user-guard' in afterInvalid);
  assert.ok('onesetup-context-antigravity-shell' in afterInvalid);
});
