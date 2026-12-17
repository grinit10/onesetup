import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runDoctor } from '../../src/commands/doctor.js';
import { runHandoff } from '../../src/commands/handoff.js';
import { runInit } from '../../src/commands/init.js';
import { runRestore } from '../../src/commands/restore.js';
import { runSync } from '../../src/commands/sync.js';
import { deepEqual } from '../../src/core/fs-utils.js';
import { getClientPaths } from '../../src/core/paths.js';
import { applyPlans, Plan } from '../../src/core/plan.js';
import { parseToml } from '../../src/core/toml.js';
import { createSandbox, snapshot } from '../helpers.js';

const linkType = process.platform === 'win32' ? 'junction' : 'dir';
const stdio = (command: string, extra = {}): Record<string, unknown> => ({ transport: 'stdio', command, ...extra });

test('init --force --import never deletes a skill whose client copy is a link back to it', (t) => {
  const s = createSandbox(t);
  s.write('.claude/settings.json', {});
  runInit({ ...s.opts, scope: 'global', clientsArg: 'claude-code' });
  s.write('.agents/skills/aaa-mine/SKILL.md', '---\nname: aaa-mine\n---\nauthored here');
  s.write('.agents/AGENTS.md', 'MY RULES');
  runSync({ ...s.opts, scope: 'global' });

  const res = runInit({ ...s.opts, scope: 'global', clientsArg: 'claude-code', importExisting: true, force: true });
  assert.match(s.read('.agents/skills/aaa-mine/SKILL.md'), /authored here/);
  assert.deepEqual(res.importedSkills, []);

  const [backup] = res.backups;
  assert.ok(backup);
  const saved = fs.readdirSync(backup).filter((f) => f.endsWith('AGENTS.md'));
  assert.equal(fs.readFileSync(path.join(backup, saved[0] ?? ''), 'utf8'), 'MY RULES');
});

test('hand-written instructions are kept until they are imported, then replaced without loss', (t) => {
  const s = createSandbox(t);
  s.write('code/repo/CLAUDE.md', '# Mine\n\nNever touch billing.\n');
  runInit({ ...s.opts, scope: 'workspace', importExisting: false });
  const first = runSync({ ...s.opts, scope: 'workspace' });
  assert.match(s.read('code/repo/CLAUDE.md'), /Never touch billing/);
  assert.equal(first.conflicts.length, 1);
  assert.equal(runSync({ ...s.opts, scope: 'workspace', check: true }).exitCode, 1);

  const res = runInit({ ...s.opts, scope: 'workspace', importExisting: true });
  assert.deepEqual(res.importedRules, ['CLAUDE.md']);
  assert.match(s.read('code/repo/AGENTS.md'), /Never touch billing/);
  assert.deepEqual(runSync({ ...s.opts, scope: 'workspace' }).conflicts, []);
  assert.match(s.read('code/repo/CLAUDE.md'), /@AGENTS\.md/);
  assert.deepEqual(runInit({ ...s.opts, scope: 'workspace', importExisting: true }).importedRules, []);
});

test('a CLAUDE.md that already imports AGENTS.md is left alone', (t) => {
  const s = createSandbox(t);
  s.write('code/repo/CLAUDE.md', '@AGENTS.md\n\nClaude-only note.\n');
  runInit({ ...s.opts, scope: 'workspace' });
  assert.deepEqual(runSync({ ...s.opts, scope: 'workspace' }).conflicts, []);
  assert.match(s.read('code/repo/CLAUDE.md'), /Claude-only note/);
});

test('a client folder linked to .agents/skills does not destroy the canonical skills', (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'workspace', clientsArg: 'claude-code' });
  fs.mkdirSync(path.join(s.repo, '.claude'));
  fs.symlinkSync(path.join(s.repo, '.agents', 'skills'), path.join(s.repo, '.claude', 'skills'), linkType);
  runSync({ ...s.opts, scope: 'workspace', adopt: true });
  assert.ok(fs.lstatSync(path.join(s.repo, '.agents/skills/agent-handoff')).isDirectory());
  assert.ok(s.exists('code/repo/.agents/skills/agent-handoff/SKILL.md'));
});

test('a different skill with the same name is a conflict, and --adopt replaces it with a backup', (t) => {
  const s = createSandbox(t);
  s.write('.agents/onesetup.config.json', { clients: ['claude-code'] });
  s.write('.agents/skills/deploy/SKILL.md', 'canonical');
  s.write('.claude/skills/deploy/SKILL.md', 'user version');
  assert.equal(runSync({ ...s.opts, scope: 'global' }).conflicts.length, 1);
  assert.equal(s.read('.claude/skills/deploy/SKILL.md'), 'user version');

  runSync({ ...s.opts, scope: 'global', adopt: true });
  assert.equal(s.read('.claude/skills/deploy/SKILL.md'), 'canonical');
  runRestore({ ...s.opts, scope: 'global' });
  assert.equal(s.read('.claude/skills/deploy/SKILL.md'), 'user version');
});

test('restore puts back a file that skill adoption replaced with a link', (t) => {
  const s = createSandbox(t);
  const scope = { ...s.opts, scope: 'workspace', clientsArg: 'claude-code' } as const;
  s.write('code/repo/.agents/skills/deploy/SKILL.md', 'canonical');
  const skillFile = 'code/repo/.claude/skills/deploy';
  s.write(skillFile, 'user file\r\n');

  const { backups } = runSync({ ...scope, adopt: true });
  const id = path.basename(backups[0]!);
  assert.ok(fs.lstatSync(path.join(s.home, skillFile)).isSymbolicLink());
  assert.ok(runRestore({ ...scope, id, dryRun: true }).changes.some((change) => change.includes(path.join(s.home, skillFile))));
  assert.equal(runRestore({ ...scope, id }).exitCode, 0);
  assert.equal(s.read(skillFile), 'user file\r\n');
  assert.equal(s.read('code/repo/.agents/skills/deploy/SKILL.md'), 'canonical');
});

test('only links that point inside .agents/skills are pruned', (t) => {
  const s = createSandbox(t);
  s.write('.agents/onesetup.config.json', { clients: ['claude-code'] });
  s.write('.agents/skills/gone/SKILL.md', 'x');
  s.write('.agents/skills-private/foo/SKILL.md', 'x');
  fs.mkdirSync(path.join(s.home, '.claude/skills'), { recursive: true });
  fs.symlinkSync(path.join(s.home, '.agents/skills-private/foo'), path.join(s.home, '.claude/skills/foo'), linkType);
  runSync({ ...s.opts, scope: 'global' });
  assert.ok(s.exists('.claude/skills/gone'));
  fs.rmSync(path.join(s.home, '.agents/skills/gone'), { recursive: true });
  runSync({ ...s.opts, scope: 'global' });
  assert.deepEqual(fs.readdirSync(path.join(s.home, '.claude/skills')), ['foo']);
});

test('Codex servers survive import and sync with every setting intact', (t) => {
  const s = createSandbox(t);
  const original = [
    'model = "x"',
    '',
    '[mcp_servers.multi] # trailing comment',
    'command = "npx"',
    'args = [',
    '  "-y",',
    '  "a,b",',
    ']',
    'startup_timeout_sec = 60',
    '',
    '[mcp_servers.multi.tools.search]',
    'approval_mode = "approve"',
    '',
    '[mcp_servers."quoted.id"]',
    'url = "https://x/mcp"',
    'bearer_token_env_var = "TOKEN"',
    '',
    '# about the desktop app',
    '[desktop]',
    'theme = "dark"',
    '',
  ].join('\n');
  s.write('.codex/config.toml', original);
  runInit({ ...s.opts, scope: 'global', clientsArg: 'codex', importExisting: true });
  runSync({ ...s.opts, scope: 'global' });
  assert.equal(s.read('.codex/config.toml'), original);

  const registry = s.readJson('.agents/mcp.json') as { servers: Record<string, Record<string, unknown>> };
  s.write('.agents/mcp.json', { servers: { ...registry.servers, extra: stdio('uvx') } });
  runSync({ ...s.opts, scope: 'global' });
  const after = s.read('.codex/config.toml');
  assert.match(after, /# about the desktop app\n\[desktop\]/);
  const parsed = parseToml(after, 'config.toml') as { mcp_servers: Record<string, unknown> };
  const before = parseToml(original, 'config.toml') as { mcp_servers: Record<string, unknown> };
  assert.ok(deepEqual(parsed, { ...before, mcp_servers: { ...before.mcp_servers, extra: { command: 'uvx', args: [] } } }));
});

test('MCP entries Onesetup did not write are never changed or removed', (t) => {
  const s = createSandbox(t);
  s.write('.cursor/mcp.json', { mcpServers: { github: { command: 'mine' }, docs: { command: 'mine' } } });
  s.write('.agents/onesetup.config.json', { clients: ['cursor', 'codex'] });
  s.write('.agents/mcp.json', { servers: { github: stdio('x', { targets: ['codex'] }), docs: stdio('y') } });
  const res = runSync({ ...s.opts, scope: 'global' });
  assert.deepEqual(s.readJson('.cursor/mcp.json'), { mcpServers: { github: { command: 'mine' }, docs: { command: 'mine' } } });
  assert.equal(res.conflicts.length, 1);

  s.write('.agents/mcp.json', { servers: {} });
  runSync({ ...s.opts, scope: 'global' });
  assert.ok('docs' in (s.readJson('.cursor/mcp.json').mcpServers as object));
});

test('a server removed while syncing a subset of clients is still pruned from the rest later', (t) => {
  const s = createSandbox(t);
  s.write('.agents/onesetup.config.json', { clients: ['cursor', 'claude-code'] });
  s.write('.agents/mcp.json', { servers: { old: stdio('x') } });
  runSync({ ...s.opts, scope: 'global' });
  s.write('.agents/mcp.json', { servers: {} });
  runSync({ ...s.opts, scope: 'global', clientsArg: 'cursor' });
  assert.equal(runSync({ ...s.opts, scope: 'global', check: true }).inSync, false);
  runSync({ ...s.opts, scope: 'global' });
  assert.deepEqual(s.readJson('.claude.json').mcpServers, {});
});

test('v1 state files still allow pruning', (t) => {
  const s = createSandbox(t);
  s.write('.agents/onesetup.config.json', { clients: ['claude-code'] });
  s.write('.agents/.state/managed-global.json', { mcp: ['old'], hooks: ['h'], agents: ['gone'] });
  s.write('.claude.json', { mcpServers: { old: { command: 'x' }, mine: { command: 'y' } } });
  s.write('.claude/agents/gone.md', 'x');
  s.write('.claude/settings.json', {
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node "/h/.agents/hooks/a.mjs"' }, { type: 'command', command: 'mine' }] }] },
  });
  runSync({ ...s.opts, scope: 'global' });
  assert.deepEqual(s.readJson('.claude.json').mcpServers, { mine: { command: 'y' } });
  assert.equal(s.exists('.claude/agents/gone.md'), false);
  assert.deepEqual(s.readJson('.claude/settings.json').hooks, { Stop: [{ hooks: [{ type: 'command', command: 'mine' }] }] });
});

test('comments, trailing commas, formatting, BOM, and CRLF survive in client JSON', (t) => {
  const s = createSandbox(t);
  s.write('code/repo/AGENTS.md', 'hi');
  s.write('code/repo/.agents/onesetup.config.json', { clients: ['copilot'] });
  s.write('code/repo/.agents/mcp.json', { servers: { docs: stdio('uvx') } });
  s.write('code/repo/.vscode/mcp.json', '\uFEFF{\r\n\t// team servers\r\n\t"servers": {\r\n\t\t"mine": { "command": "a" },\r\n\t},\r\n}\r\n');
  runSync({ ...s.opts, scope: 'workspace' });
  const text = s.read('code/repo/.vscode/mcp.json');
  assert.ok(text.startsWith('\uFEFF{\r\n\t// team servers\r\n\t"servers": {\r\n\t\t"mine": { "command": "a" },'));
  assert.match(text, /"docs"/);
  assert.equal(/[^\r]\n/.test(text), false);
  assert.equal(runSync({ ...s.opts, scope: 'workspace', check: true }).exitCode, 0);
});

test('an unreadable client file stops the sync before anything is written, and is named in the error', (t) => {
  const s = createSandbox(t);
  s.write('.agents/onesetup.config.json', { clients: ['claude-code', 'cursor'] });
  s.write('.agents/mcp.json', { servers: { docs: stdio('uvx') } });
  s.write('.cursor/mcp.json', '{ "mcpServers": ');
  const before = snapshot(s.home);
  assert.throws(() => runSync({ ...s.opts, scope: 'global' }), /Cannot parse .*\.cursor.mcp\.json/);
  assert.deepEqual(snapshot(s.home), before);
});

test('a failure while writing rolls every file back', (t) => {
  const s = createSandbox(t);
  s.write('.agents/onesetup.config.json', { clients: ['claude-code', 'cursor'] });
  s.write('.agents/mcp.json', { servers: { docs: stdio('uvx') } });
  s.write('.claude.json', { numStartups: 1 });
  s.write('.cursor', 'a file where the .cursor directory should be');
  const before = snapshot(s.home, /\.backups/);
  assert.throws(() => runSync({ ...s.opts, scope: 'global' }));
  assert.deepEqual(snapshot(s.home, /\.backups/), before);
});

test('rollback continues across operations and plans when one undo fails', (t) => {
  const s = createSandbox(t);
  const file = (name: string) => path.join(s.home, name);
  for (const name of ['first', 'second', 'locked']) s.write(name, 'original');
  const options = { command: 'test', backupsDir: file('.agents/.backups') };
  const first = new Plan(options);
  const second = new Plan(options);
  first.writeText(file('first'), 'changed', 'first');
  second.writeText(file('second'), 'changed', 'second');
  second.writeText(file('locked'), 'changed', 'locked');

  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === file('locked')) throw new Error('locked destination');
    return rename(from, to);
  });
  try {
    assert.throws(() => applyPlans([first, second]), (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /Rollback was incomplete/);
      assert.equal(error.errors.length, 2);
      return true;
    });
  } finally {
    mock.mock.restore();
  }
  assert.equal(s.read('first'), 'original');
  assert.equal(s.read('second'), 'original');
  assert.equal(s.read('locked'), 'original');
});

test('restore skips a generated directory with later edits and a repointed link', (t) => {
  const s = createSandbox(t);
  const file = (name: string) => path.join(s.home, name);
  s.write('source/SKILL.md', 'original');
  s.write('other/SKILL.md', 'different');
  const plan = new Plan({ command: 'test', backupsDir: file('.agents/.backups'), linkType });
  plan.replace(file('installed'), { kind: 'dir', from: file('source') }, 'installed');
  plan.replace(file('linked'), { kind: 'link', target: file('source') }, 'linked');
  const { backupDir } = plan.apply();
  assert.ok(backupDir);
  const opts = { ...s.opts, scope: 'global' as const, id: path.basename(backupDir) };
  assert.equal(runRestore({ ...opts, dryRun: true }).changes.length, 2);

  s.write('installed/SKILL.md', 'user edit');
  fs.unlinkSync(file('linked'));
  fs.symlinkSync(file('other'), file('linked'), linkType);
  const result = runRestore(opts);
  assert.equal(result.conflicts.length, 2);
  assert.equal(s.read('installed/SKILL.md'), 'user edit');
  assert.equal(s.read('linked/SKILL.md'), 'different');
});

test('hook sync is idempotent wherever the script lives, and keeps user hooks in shared groups', (t) => {
  const s = createSandbox(t);
  s.write('.agents/onesetup.config.json', { clients: ['claude-code', 'codex', 'cursor'] });
  s.write('.agents/hooks.manifest.json', { hooks: [{ id: 'a', event: 'SessionStart', script: 'scripts/a.mjs' }] });
  runSync({ ...s.opts, scope: 'global' });

  const settings = s.readJson('.claude/settings.json') as { hooks: { SessionStart: Array<{ hooks: unknown[] }> } };
  settings.hooks.SessionStart[0]?.hooks.push({ type: 'command', command: 'mine' });
  s.write('.claude/settings.json', settings);
  for (let i = 0; i < 3; i += 1) runSync({ ...s.opts, scope: 'global' });
  const text = s.read('.claude/settings.json');
  assert.equal(text.match(/scripts\/a\.mjs/g)?.length, 1);
  assert.match(text, /"mine"/);

  s.write('.agents/hooks.manifest.json', { hooks: [] });
  runSync({ ...s.opts, scope: 'global' });
  assert.deepEqual(s.readJson('.claude/settings.json').hooks, { SessionStart: [{ hooks: [{ type: 'command', command: 'mine' }] }] });
  assert.deepEqual(s.readJson('.cursor/hooks.json'), { hooks: {}, version: 1 });
});

test('doctor reports broken files as issues and accepts disabled or untargeted servers', (t) => {
  const s = createSandbox(t);
  s.write('.agents/onesetup.config.json', { clients: ['codex'] });
  s.write('.agents/mcp.json', { servers: { off: stdio('x', { enabled: false }), other: stdio('x', { targets: ['cursor'] }) } });
  s.write('.codex/config.toml', 'model = "x"\n');
  runSync({ ...s.opts, scope: 'global' });
  assert.deepEqual(runDoctor(s.opts).issues, []);

  s.write('.codex/config.toml', 'model = \n');
  assert.match(runDoctor(s.opts).issues.join('\n'), /config\.toml/);
  s.write('.agents/mcp.json', '{bad');
  assert.match(runDoctor(s.opts).issues.join('\n'), /mcp\.json/);
});

test('doctor validates Hermes YAML config and reports broken YAML as an issue', (t) => {
  const s = createSandbox(t);
  s.write('.agents/onesetup.config.json', { clients: ['hermes'] });
  const hermesConfig = getClientPaths(s.opts).hermes.global.config;
  fs.mkdirSync(path.dirname(hermesConfig), { recursive: true });
  fs.writeFileSync(hermesConfig, 'model: default\n');
  runSync({ ...s.opts, scope: 'global' });
  assert.deepEqual(runDoctor(s.opts).issues, []);

  fs.writeFileSync(hermesConfig, 'model: [unterminated\n');
  assert.match(runDoctor(s.opts).issues.join('\n'), /config\.yaml/);
});

test('handoffs are never overwritten', (t) => {
  const s = createSandbox(t);
  const active = 'code/repo/.agents/memory/local/HANDOFF.md';
  const run = (subcommand: string): void => void runHandoff({ home: s.home, workspace: s.repo, quiet: true, subcommand });
  for (const content of ['first', 'second']) {
    s.write(active, content);
    run('archive');
  }
  s.write(active, 'live work');
  run('init');
  const dir = path.join(s.home, '.agents/memory/handoffs');
  const archived = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
  assert.deepEqual(archived.sort(), ['first', 'live work', 'second']);
});

test('running from the home directory does not treat it as a repository', (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'global', clientsArg: 'claude-code' });
  runSync({ ...s.opts, workspace: s.home, scope: 'all' });
  assert.equal(s.exists('CLAUDE.md'), false);
  assert.throws(() => runInit({ ...s.opts, workspace: s.home, scope: 'workspace' }), /home directory/);
});
