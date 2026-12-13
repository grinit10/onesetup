import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { runHandoff } from '../../src/commands/handoff.js';
import { getTemplatePath } from '../../src/templates/index.js';
import { createSandbox, snapshot, writeClaudeSession, type Sandbox } from '../helpers.js';

type Json = Record<string, unknown>;
const ACTIVE = 'code/repo/.agents/memory/local/HANDOFF.md';
const jsonl = (rows: unknown[]): string => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

function claudeSession(s: Sandbox, rows: Json[], { cwd = s.repo, name = 'aaaa' } = {}): void {
  const dir = path.resolve(s.repo).replace(/[^a-zA-Z0-9]/g, '-');
  const full = rows.map((r, i) => ({ cwd, timestamp: `2026-01-01T00:00:${String(i).padStart(2, '0')}Z`, isSidechain: false, ...r }));
  s.write(`.claude/projects/${dir}/${name}.jsonl`, jsonl(full));
}
const user = (text: string, extra: Json = {}): Json => ({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, ...extra });
const agent = (text: string, extra: Json = {}): Json => ({ type: 'assistant', message: { model: 'm', content: [{ type: 'text', text }] }, ...extra });
const tool = (name: string, input: Json): Json => ({ type: 'assistant', message: { model: 'm', content: [{ type: 'tool_use', name, input }] } });

function codexRows(s: Sandbox, request: string, meta: Json = {}): unknown[] {
  const message = (role: string, text: string, kinds: string[]): Json => ({
    timestamp: '2026-02-01T00:00:00Z',
    type: 'response_item',
    payload: { type: 'message', role, content: kinds.map(() => ({ type: 'text', text })), extra: { content_item_kinds: kinds } },
  });
  return [
    { type: 'session_meta', payload: { id: 'cx-1', cwd: s.repo, source: 'cli', ...meta } },
    message('user', 'INJECTED RULES', ['agents_md.instructions']),
    message('user', request, ['user.text']),
    { type: 'response_item', payload: { type: 'function_call', name: 'update_plan', arguments: JSON.stringify({ plan: [{ step: 'Write parser', status: 'completed' }, { step: 'Add tests', status: 'pending' }] }) } },
    { type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: src/parser.ts\n@@\n' } },
    message('assistant', 'Parser done.', ['x']),
  ];
}
const capture = (s: Sandbox, extra = {}): string =>
  runHandoff({ subcommand: 'capture', home: s.home, env: {}, workspace: s.repo, quiet: true, ...extra }).content ?? '';

test('capture turns an interrupted Claude Code session into a usable note', (t) => {
  const s = createSandbox(t);
  claudeSession(s, [
    { type: 'ai-title', aiTitle: 'Login rework' },
    user('<ide_opened_file>The user opened x</ide_opened_file>\nPlan the login rework'),
    agent('I suggest PKCE with a refresh queue. Should I build it?'),
    user('SUMMARY OF EARLIER TURNS', { isCompactSummary: true }),
    user('do that'),
    user('NOT TYPED BY A PERSON', { origin: { kind: 'coordinator' } }),
    agent('Starting with the token store.'),
    tool('Edit', { file_path: path.join(s.repo, 'src', 'auth.ts') }),
    tool('Write', { file_path: path.join(s.home, 'outside.txt') }),
    tool('TodoWrite', { todos: [{ content: 'Token store', status: 'completed' }, { content: 'Refresh queue', status: 'in_progress' }] }),
    agent("You've hit your usage limit", { isApiErrorMessage: true }),
  ]);
  const note = capture(s);
  assert.match(note, /Last Agent:\*\* Claude Code/);
  assert.match(note, /Topic:\*\* Login rework/);
  assert.match(note, /stopped before finishing/);
  assert.match(note, /## Latest request\n> do that/);
  assert.match(note, /PKCE with a refresh queue/, 'a short request needs the message it answered');
  assert.match(note, /> Starting with the token store/);
  assert.match(note, /- Refresh queue\n- \(1 earlier steps are done\)/);
  assert.match(note, /- src\/auth\.ts/);
  assert.doesNotMatch(note, /usage limit|outside\.txt|SUMMARY OF|NOT TYPED|ide_opened/);
  assert.equal(s.read(ACTIVE), note);
});

test('capture reads Codex sessions, and auto uses whichever client was active last', (t) => {
  const s = createSandbox(t);
  claudeSession(s, [user('older work'), agent('done')]);
  s.write('.codex/sessions/2026/02/01/rollout-sub.jsonl', jsonl(codexRows(s, 'SUBAGENT', { source: { subagent: 'review' } })));
  s.write('.codex/sessions/2026/02/01/rollout-x.jsonl', jsonl(codexRows(s, 'Write the parser')) + '{"half a li');
  const note = capture(s);
  assert.match(note, /Last Agent:\*\* Codex \(session cx-1/);
  assert.match(note, /> Write the parser/);
  assert.match(note, /## The answer\n> Parser done\./);
  assert.match(note, /- Add tests/);
  assert.match(note, /- src\/parser\.ts/);
  assert.doesNotMatch(note, /INJECTED|SUBAGENT/);
  assert.match(capture(s, { from: 'claude-code' }), /older work/);
});

test('capture reads Codex sessions that were compressed', { skip: typeof (zlib as Partial<typeof zlib>).zstdCompressSync !== 'function' }, (t) => {
  const s = createSandbox(t);
  const dir = path.join(s.home, '.codex/sessions/2026/02/01');
  fs.mkdirSync(dir, { recursive: true });
  const plain = path.join(dir, 'rollout-old.jsonl');
  fs.writeFileSync(plain, jsonl(codexRows(s, 'Older plain session')));
  fs.utimesSync(plain, new Date(0), new Date(0));
  fs.writeFileSync(path.join(dir, 'rollout-x.jsonl.zst'), zlib.zstdCompressSync(Buffer.from(jsonl(codexRows(s, 'Write the parser')))));
  assert.match(capture(s), /> Write the parser/);
});

test('capture ignores sessions from other folders, and fails clearly when there is nothing to read', (t) => {
  const s = createSandbox(t);
  claudeSession(s, [user('someone else'), agent('x')], { cwd: `${s.repo}-old` });
  assert.throws(() => capture(s), /No Claude Code, Codex, Copilot, Gemini CLI, Cursor, Hermes, or Antigravity session found/);
  assert.throws(() => capture(s, { from: 'windsurf' }), /Cannot capture from "windsurf"/);
  assert.equal(s.exists(ACTIVE), false);
});

test('rules in the middle of a longer request stay in the note, which still fits the session hook', (t) => {
  const s = createSandbox(t);
  const filler = 'Some background about the shop. '.repeat(8);
  claudeSession(s, [
    user(`${filler}Never change the cart module. ${filler}`), agent('ok'),
    user(`${filler}Errors start with SHOP. ${filler}`), agent('ok'),
    user(`${filler}${filler}Round refunds down. ${filler}${filler}`), agent('done'),
  ]);
  const note = capture(s);
  for (const rule of ['Never change the cart module', 'Errors start with SHOP', 'Round refunds down']) assert.ok(note.includes(rule), rule);
  assert.doesNotMatch(note, /\[\.\.\.\]/);

  claudeSession(s, [user('Keep this rule. '.repeat(30)), agent('ok'), user('A very long paste. '.repeat(2000)), agent('done')]);
  const long = capture(s);
  assert.ok(long.length <= 5000, `${long.length} characters`);
  assert.ok(long.includes('Keep this rule. '.repeat(30).trim()), 'a long paste does not push out a shorter request');
});

test('capture removes credentials before anything is shortened or written', (t) => {
  const s = createSandbox(t);
  const key = `sk-proj-${'a1B2'.repeat(10)}`;
  claudeSession(s, [
    user(`Use ${key} and postgres://admin:hunter2@db/x`),
    agent(`Set API_KEY=abc123secret\n-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----\nAuthorization: Bearer ${'t'.repeat(30)}`),
    user(`${'long '.repeat(135)}${key}${' more'.repeat(200)}`),
  ]);
  const note = capture(s);
  assert.doesNotMatch(note, /a1B2|hunter2|abc123secret|MIIabc|tttttt/);
  assert.match(note, /<redacted>/);
});

test('capture keeps the previous note, stays out of git, and can preview', (t) => {
  const s = createSandbox(t);
  execFileSync('git', ['init', '-q'], { cwd: s.repo });
  claudeSession(s, [user('work'), agent('done')]);
  const before = snapshot(s.home, /\.git\//);
  assert.match(capture(s, { dryRun: true }), /> work/);
  assert.deepEqual(snapshot(s.home, /\.git\//), before);

  fs.mkdirSync(path.join(s.repo, 'src'));
  s.write(ACTIVE, 'my own note');
  capture(s, { workspace: path.join(s.repo, 'src') });
  assert.match(s.read(ACTIVE), /> work/, 'a run from a subfolder writes to the repository root');
  const archive = path.join(s.home, '.agents/memory/handoffs');
  assert.deepEqual(fs.readdirSync(archive).map((f) => fs.readFileSync(path.join(archive, f), 'utf8')), ['my own note']);
  assert.equal(execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: s.repo, encoding: 'utf8' }), '');
});

test('a repository cannot redirect a handoff outside itself', (t) => {
  const s = createSandbox(t);
  claudeSession(s, [user('work'), agent('done')]);
  const outside = path.join(s.home, 'outside');
  fs.mkdirSync(outside);
  fs.mkdirSync(path.join(s.repo, '.agents/memory'), { recursive: true });
  fs.symlinkSync(outside, path.join(s.repo, '.agents/memory/local'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => capture(s), /resolves outside/);
  assert.throws(() => runHandoff({ subcommand: 'init', home: s.home, workspace: s.repo, quiet: true }), /resolves outside/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('the session hook hands the whole captured note to the next agent', (t) => {
  const s = createSandbox(t);
  claudeSession(s, [user('first'), agent('Proposal. '.repeat(80)), user('go'), agent('Result. '.repeat(120)), tool('Edit', { file_path: 'src/last.ts' })]);
  const note = capture(s);
  const res = spawnSync(process.execPath, [getTemplatePath('session-memory-inject.mjs')], {
    input: JSON.stringify({ cwd: s.repo }),
    encoding: 'utf8',
    env: s.opts.env,
  });
  assert.equal(res.status, 0);
  assert.ok(res.stdout.includes(note.replace(/<!-- onesetup:capture .*/, '').trim()));
});

test('a session started through a link to the repository is found, also from a subfolder', (t) => {
  const s = createSandbox(t);
  execFileSync('git', ['init', '-q'], { cwd: s.repo });
  fs.mkdirSync(path.join(s.repo, 'src'));
  const link = path.join(s.home, 'link');
  fs.symlinkSync(s.repo, link, process.platform === 'win32' ? 'junction' : 'dir');
  writeClaudeSession(s, [['user', 'Fix the linked build'], ['assistant', 'On it.']], undefined, 'linked', link);
  assert.match(capture(s, { workspace: path.join(link, 'src') }), /> Fix the linked build/);
  assert.ok(s.exists(ACTIVE), 'the note is in the repository itself');
});
