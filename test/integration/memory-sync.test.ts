import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runHandoff } from '../../src/commands/handoff.js';
import { runInit } from '../../src/commands/init.js';
import { runMemory } from '../../src/commands/memory.js';
import { runSwitch } from '../../src/commands/switch.js';
import { runSync } from '../../src/commands/sync.js';
import { autostartEntry, autostartPath, getWatchStatus, setWatchEnabled, setWatchedWorkspace, startWatcher, stopBackgroundWatcher, upgradeWatcher, watchSignature, watchedPaths } from '../../src/commands/watch.js';
import { getVersion } from '../../src/core/version.js';
import { resolveHermesHome } from '../../src/core/paths.js';
import { createSandbox, type Sandbox } from '../helpers.js';

/** The sandbox's Hermes home, relative to the sandbox, the way the code finds it. */
const hermes = (s: Sandbox, file: string): string => path.relative(s.home, path.join(resolveHermesHome(s.opts), file));

test('updating global rules with Gemini sharing disabled preserves unsynced memories in both files', (t) => {
  const s = createSandbox(t);
  const env = { ...s.opts.env, GEMINI_CLI_HOME: path.join(s.home, 'custom-gemini') };
  const options = { ...s.opts, env, scope: 'global', clientsArg: 'antigravity,gemini-cli' } as const;
  runInit(options);
  runSync(options);
  const antigravity = '.gemini/GEMINI.md';
  const gemini = 'custom-gemini/.gemini/GEMINI.md';
  s.write(antigravity, `${s.read(antigravity)}- Only in Antigravity.\n`);
  s.write(gemini, `${s.read(gemini)}- Only in Gemini CLI.\n`);
  const config = '.agents/onesetup.config.json';
  s.write(config, { ...s.readJson(config), memory: { targets: { gemini: false } } });
  s.write('.agents/AGENTS.md', '# Rules\n\nUse clear names.\n');
  runSync(options);
  assert.match(s.read(antigravity), /Use clear names[\s\S]+Only in Antigravity/);
  assert.match(s.read(gemini), /Use clear names[\s\S]+Only in Gemini CLI/);
  assert.doesNotMatch(s.read(antigravity), /Only in Gemini CLI/);
  assert.doesNotMatch(s.read(gemini), /Only in Antigravity/);
  assert.doesNotMatch(s.read('.agents/memory/MEMORY.md'), /Only in/);
  assert.equal(runSync({ ...options, check: true }).inSync, true);
});

test('an unsupported desktop launch has no handoff or setup side effects', (t) => {
  const s = createSandbox(t);
  assert.throws(() => runSwitch({ ...s.opts, to: 'openclaw', app: true, reviewed: { note: '# My edited note', diff: '' } }), /has no desktop app/);
  assert.equal(s.exists('code/repo/.agents'), false);
});

test('the watcher retries a failed sync even when the watched files do not change', { timeout: 12_000 }, async (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'global', clientsArg: 'codex' });
  s.write('.agents/onesetup.config.json', 'invalid JSON');
  const errors: Array<string | null> = [];
  let retried!: () => void;
  const second = new Promise<void>((resolve) => { retried = resolve; });
  const watcher = startWatcher(s.opts, (report) => {
    errors.push(report.error);
    if (errors.length === 2) retried();
  });
  t.after(() => watcher.stop());
  await second;
  assert.match(errors[0] ?? '', /Cannot parse/);
  assert.equal(errors[1], errors[0]);
});

test('stale watcher identity is ignored and a real watcher stops on its own request', { timeout: 12_000 }, async (t) => {
  const s = createSandbox(t);
  const lease = '.agents/.state/watch.lock';
  s.write('.agents/.state/watch.pid', String(process.pid));
  s.write(lease, { pid: process.pid, token: 'stale-lease' });
  const old = new Date(Date.now() - 120_000);
  fs.utimesSync(path.join(s.home, lease), old, old);
  assert.equal(getWatchStatus(s.opts).running, false);
  assert.equal(stopBackgroundWatcher(s.opts), false);

  const cli = fileURLToPath(new URL('../../src/bin/onesetup.js', import.meta.url));
  const child = spawn(process.execPath, [cli, 'watch', '--background'], { cwd: s.home, env: s.opts.env, stdio: 'ignore' });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  });
  for (let i = 0; i < 100 && !getWatchStatus(s.opts).running; i += 1) await delay(50);
  assert.equal(getWatchStatus(s.opts).pid, child.pid);
  assert.equal(stopBackgroundWatcher(s.opts), true);
  assert.deepEqual(await exited, [0, null]);
  assert.equal(getWatchStatus(s.opts).running, false);
});

test('Hermes gets one SOUL.md, the MCP servers in its YAML, and shares its memory both ways', (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'global', clientsArg: 'hermes' });
  s.write('.agents/SOUL.md', '# Soul\n\nCalm and direct.\n');
  s.write('.agents/mcp.json', { version: 1, servers: { docs: { transport: 'stdio', command: 'docs-mcp', args: ['--port', '1'] } } });
  s.write(hermes(s, 'config.yaml'), '# my settings\nmodel:\n  default: m\n');
  s.write(hermes(s, 'memories/MEMORY.md'), 'Prefers tabs\r\n§\r\nWorks in UTC');
  s.write('.agents/memory/MEMORY.md', '# Global Agent Memory\n\n- Uses pnpm\n');

  const first = runSync({ ...s.opts, scope: 'global' });
  assert.deepEqual(first.conflicts, []);
  const soul = s.read(hermes(s, 'SOUL.md'));
  assert.match(soul, /^<!-- GENERATED BY Onesetup/);
  assert.match(soul, /Calm and direct\./);
  const yaml = s.read(hermes(s, 'config.yaml'));
  assert.match(yaml, /^# my settings\nmodel:\n {2}default: m\n/);
  assert.match(yaml, /mcp_servers:\n {2}docs:\n {4}command: docs-mcp\n/);

  // What Hermes learned reaches the shared memory, and what the others know reaches Hermes.
  assert.equal(s.read('.agents/memory/MEMORY.md'), '# Global Agent Memory\n\n- Prefers tabs\n- Works in UTC\n- Uses pnpm\n');
  assert.deepEqual(s.read(hermes(s, 'memories/MEMORY.md')).split(/\r?\n§\r?\n/), ['Prefers tabs', 'Works in UTC', 'Uses pnpm']);
  assert.deepEqual(runSync({ ...s.opts, scope: 'global' }).changes, [], 'a second sync changes nothing');

  // Hermes forgets something: every copy forgets it.
  s.write(hermes(s, 'memories/MEMORY.md'), 'Works in UTC\r\n§\r\nUses pnpm');
  runSync({ ...s.opts, scope: 'global' });
  assert.doesNotMatch(s.read('.agents/memory/MEMORY.md'), /Prefers tabs/);

  const inventory = runMemory(s.opts);
  const hermesMemory = inventory.locations.find((l) => l.agent === 'Hermes Agent' && l.path.endsWith('MEMORY.md'));
  assert.equal(hermesMemory?.mode, 'synced');
  assert.equal(hermesMemory?.inSync, true);
});

test('OpenClaw keeps its own AGENTS.md text, and gets the profile, servers, and daily notes', (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'global', clientsArg: 'openclaw' });
  // A JSON5 file that only OpenClaw can edit without losing something is left alone, with a warning.
  s.write('.openclaw/openclaw.json', '{\n  agents: { defaults: { model: "m" } },\n}\n');
  s.write('.agents/mcp.json', { version: 1, servers: { web: { transport: 'http', url: 'https://x/mcp' } } });
  const json5 = runSync({ ...s.opts, scope: 'global', dryRun: true });
  assert.ok(json5.warnings.some((w) => /OpenClaw MCP servers were not synced/.test(w)));
  s.write('.openclaw/openclaw.json', '{\n  // mine\n  "agents": { "defaults": { "model": "m" } },\n}\n');
  s.write('.openclaw/workspace/AGENTS.md', '# My workspace\n\nOnly in OpenClaw.\n');
  s.write('.openclaw/workspace/memory/2026-12-01.md', '- Met the team\n');
  s.write('.agents/IDENTITY.md', '# Identity\n\nName: Ada\n');

  assert.deepEqual(runSync({ ...s.opts, scope: 'global' }).conflicts, []);
  const agents = s.read('.openclaw/workspace/AGENTS.md');
  assert.match(agents, /Only in OpenClaw\./);
  assert.match(agents, /<!-- onesetup:begin/);
  assert.match(s.read('.openclaw/workspace/IDENTITY.md'), /Name: Ada/);
  const json = s.read('.openclaw/openclaw.json');
  assert.match(json, /\/\/ mine/);
  assert.match(json, /"transport": "streamable-http"/);
  assert.match(s.read('.agents/memory/daily/2026-12-01.md'), /Met the team/);
  assert.deepEqual(runSync({ ...s.opts, scope: 'global' }).changes, []);
});

test("Gemini's saved memories survive a sync and reach the other agents", (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'global', clientsArg: 'gemini-cli' });
  s.write('.agents/memory/MEMORY.md', '# Global Agent Memory\n\n- Uses pnpm\n');
  runSync({ ...s.opts, scope: 'global' });
  assert.match(s.read('.gemini/GEMINI.md'), /## Gemini Added Memories\n\n?- Uses pnpm/);

  // Gemini's save_memory adds a line under its heading.
  s.write('.gemini/GEMINI.md', `${s.read('.gemini/GEMINI.md').trimEnd()}\n- Likes short answers\n`);
  const res = runSync({ ...s.opts, scope: 'global' });
  assert.deepEqual(res.conflicts, [], 'a memory Gemini saved is not a conflict');
  assert.match(s.read('.agents/memory/MEMORY.md'), /Likes short answers/);
  assert.match(s.read('.gemini/GEMINI.md'), /- Likes short answers/);
});

test("Claude Code's memory of a project joins the project's own memory", (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'global', clientsArg: 'claude-code' });
  runInit({ ...s.opts, scope: 'workspace', clientsArg: 'claude-code' });
  const slug = path.resolve(s.repo).replace(/[^a-zA-Z0-9]/g, '-');
  s.write(`.claude/projects/${slug}/memory/build.md`, '---\nname: build\ndescription: How to build\n---\n\nRun make twice.\n');
  s.write(`.claude/projects/${slug}/memory/MEMORY.md`, '- [build](build.md) — How to build\n');
  runSync({ ...s.opts, scope: 'global' });
  const memory = s.read('code/repo/.agents/memory/local/MEMORY.md');
  assert.match(memory, /^# Project Memory/);
  assert.match(memory, /How to build/);
  assert.match(memory, /Run make twice\./);
  assert.equal(s.read('code/repo/.agents/memory/local/.gitignore').trim(), '*');
});

test('a Hermes session can be handed over, and Hermes can take one over', (t) => {
  let DatabaseSync: (new (file: string) => { exec(sql: string): void; prepare(sql: string): { run(...args: unknown[]): unknown }; close(): void }) | undefined;
  try {
    ({ DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: typeof DatabaseSync });
  } catch {
    return t.skip('node:sqlite is not available in this Node.js');
  }
  const s = createSandbox(t);
  s.write(hermes(s, 'config.yaml'), 'model:\n  default: m\n');
  const db = new DatabaseSync!(path.join(resolveHermesHome(s.opts), 'state.db'));
  db.exec(`create table sessions (id text primary key, source text, cwd text, title text, started_at real, parent_session_id text, archived integer);
    create table messages (id integer primary key autoincrement, session_id text, role text, content text, tool_calls text, timestamp real, active integer, compacted integer, display_kind text);`);
  const insert = db.prepare('insert into messages (session_id, role, content, tool_calls, timestamp, active, compacted, display_kind) values (?, ?, ?, ?, ?, ?, ?, ?)');
  db.prepare('insert into sessions values (?, ?, ?, ?, ?, ?, ?)').run('20261201_100000_abc123', 'desktop', s.repo, 'Fix the build', 1764583200, null, 0);
  db.prepare('insert into sessions values (?, ?, ?, ?, ?, ?, ?)').run('20261201_090000_cron01', 'cron', s.repo, 'Nightly', 1764579600, null, 0);
  insert.run('20261201_100000_abc123', 'user', 'Make the build pass on Windows', null, 1764583201, 1, 0, null);
  const edit = JSON.stringify([{ function: { name: 'patch', arguments: JSON.stringify({ path: path.join(s.repo, 'build.mjs') }) } }]);
  insert.run('20261201_100000_abc123', 'assistant', 'I changed the path handling.', edit, 1764583202, 1, 0, null);
  insert.run('20261201_100000_abc123', 'user', '[CONTEXT COMPACTION] earlier turns', null, 1764583203, 1, 0, null);
  insert.run('20261201_090000_cron01', 'user', 'Nightly report', null, 1764579601, 1, 0, null);
  db.close();

  const note = runHandoff({ ...s.opts, subcommand: 'capture', from: 'hermes' }).content ?? '';
  assert.match(note, /Make the build pass on Windows/);
  assert.match(note, /build\.mjs/);
  assert.doesNotMatch(note, /CONTEXT COMPACTION|Nightly report/);

  const toHermes = runSwitch({ ...s.opts, to: 'hermes', open: 'no', sync: false, dryRun: true });
  assert.match(toHermes.prompt, /HANDOFF\.md/);
  assert.throws(() => runSwitch({ ...s.opts, to: 'openclaw', app: true, sync: false, dryRun: true }), /no desktop app/);
});

test('the background watcher is set up to start at login, inside this home only', (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'global', clientsArg: 'hermes' });
  const command = { file: process.execPath, args: ['onesetup.js'] };
  const status = setWatchEnabled(true, { ...s.opts, command, startNow: false });
  assert.equal(status.enabled, true);
  assert.equal(status.atLogin, true);
  assert.ok(status.loginEntry.startsWith(s.home), 'the login entry stays in this home');
  assert.match(s.read(path.relative(s.home, status.loginEntry)), /watch/);
  assert.match(autostartEntry(command, 'win32'), /WScript\.Shell[\s\S]*watch""? ""--background/);
  assert.match(autostartEntry(command, 'darwin'), /<string>--background<\/string>/);

  // A repository that uses Onesetup joins the watch list, and a change to a memory changes what the watcher sees.
  setWatchedWorkspace(s.repo, true, s.opts);
  assert.deepEqual(getWatchStatus(s.opts).workspaces, [], 'a repository without Onesetup is not watched');
  runInit({ ...s.opts, scope: 'workspace', clientsArg: 'claude-code' });
  setWatchedWorkspace(s.repo, true, s.opts);
  assert.deepEqual(getWatchStatus(s.opts).workspaces, [s.repo]);
  const paths = watchedPaths(s.opts);
  assert.ok(paths.includes(path.join(resolveHermesHome(s.opts), 'memories')));
  const before = watchSignature(paths);
  s.write(hermes(s, 'memories/MEMORY.md'), 'New fact');
  assert.notEqual(watchSignature(paths), before);

  const off = setWatchEnabled(false, s.opts);
  assert.deepEqual([off.enabled, off.atLogin, off.running], [false, false, false]);
});

test('upgradeWatcher refreshes a stale login entry and replaces an older running watcher cleanly', { timeout: 15_000 }, async (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'global', clientsArg: 'codex' });
  const cli = fileURLToPath(new URL('../../src/bin/onesetup.js', import.meta.url));
  const oldChild = spawn(process.execPath, [cli, 'watch', '--background'], { cwd: s.home, env: s.opts.env, stdio: 'ignore' });
  const oldExited = once(oldChild, 'exit');
  t.after(async () => {
    stopBackgroundWatcher(s.opts);
    if (oldChild.exitCode === null && oldChild.signalCode === null) oldChild.kill();
    await oldExited;
    for (let i = 0; i < 40 && getWatchStatus(s.opts).running; i += 1) {
      stopBackgroundWatcher(s.opts);
      await delay(50);
    }
  });

  for (let i = 0; i < 100 && !getWatchStatus(s.opts).running; i += 1) await delay(50);
  const lock = s.readJson('.agents/.state/watch.lock') as { pid: number; token: string; version?: string };
  assert.equal(lock.pid, oldChild.pid);
  assert.equal(lock.version, getVersion());

  // Simulate a stale 0.3.0 watcher lease and login startup file pointing at an old portable .exe.
  s.write('.agents/.state/watch.lock', { ...lock, version: '0.3.0' });
  s.write('.agents/.state/version.json', { version: '0.3.0' });
  const login = autostartPath(s.opts);
  s.write(path.relative(s.home, login), autostartEntry({ file: 'C:\\old\\Onesetup-0.3.0-windows-portable.exe', args: [] }, process.platform));

  const upgraded = await upgradeWatcher({ ...s.opts, waitMs: 5_000 });
  assert.deepEqual(upgraded, { upgradedAutostart: true, restartedWatcher: true });
  assert.deepEqual(await oldExited, [0, null]);
  assert.doesNotMatch(s.read(path.relative(s.home, login)), /0\.3\.0-windows-portable/);

  for (let i = 0; i < 100; i += 1) {
    const status = getWatchStatus(s.opts);
    if (status.running && status.pid !== oldChild.pid) break;
    await delay(50);
  }
  const after = getWatchStatus(s.opts);
  assert.equal(after.running, true);
  assert.notEqual(after.pid, oldChild.pid);
  assert.equal(after.version, getVersion());
});
