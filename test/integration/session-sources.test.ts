import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { runHandoff } from '../../src/commands/handoff.js';
import { runSessions } from '../../src/commands/sessions.js';
import { runSwitch } from '../../src/commands/switch.js';
import { createSandbox, writeClaudeSession, type Sandbox } from '../helpers.js';

type Json = Record<string, unknown>;
const jsonl = (rows: unknown[]): string => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const at = (second: number): string => `2026-03-01T00:00:${String(second).padStart(2, '0')}.000Z`;
const ID = '3f2a9c10-1111-4222-8333-444455556666';

const options = (s: Sandbox) => ({ home: s.home, env: {}, workspace: s.repo, quiet: true });
const capture = (s: Sandbox, extra: Json = {}): string => runHandoff({ ...options(s), subcommand: 'capture', ...extra }).content ?? '';

function copilotSession(s: Sandbox, events: Array<[type: string, data: Json, extra?: Json]>, { cwd = s.repo, id = ID, agentHome = '.copilot' } = {}): void {
  const rows = [['session.start', { sessionId: id, context: { cwd } }] as [string, Json, Json?], ...events];
  s.write(`${agentHome}/session-state/${id}/events.jsonl`, jsonl(rows.map(([type, data, extra], i) => ({ type, data, id: `e${i}`, timestamp: at(i), parentId: null, ...extra }))));
}

test('session discovery expands an agent home override relative to the selected home', (t) => {
  const s = createSandbox(t);
  copilotSession(s, [
    ['user.message', { content: 'Continue the fixture task' }],
    ['assistant.message', { content: 'Fixture response.' }],
  ], { agentHome: 'custom-copilot' });
  const sessions = runSessions({ ...options(s), env: { COPILOT_HOME: '~/custom-copilot' } });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.client, 'copilot');
});

test('a Copilot session becomes a note, without what Copilot added itself', (t) => {
  const s = createSandbox(t);
  copilotSession(s, [
    ['user.message', { content: 'Add discount codes', transformedContent: 'HIDDEN CONTEXT' }],
    ['user.message', { content: 'SKILL TEXT', source: 'skill-pdf' }],
    ['user.message', { content: 'KEEP GOING', isAutopilotContinuation: true }],
    ['assistant.message', { content: 'Codes added. Tests next?', toolRequests: [] }],
    ['user.message', { content: 'Yes, add tests' }],
    ['assistant.message', { content: 'Writing the tests.', toolRequests: [{ name: 'create' }] }],
    ['assistant.message', { content: 'SUBAGENT TEXT' }, { agentId: 'a1' }],
    ['tool.execution_start', { toolName: 'create', arguments: { path: path.join(s.repo, 'test', 'codes.test.js') } }],
    ['tool.execution_start', { toolName: 'view', arguments: { path: path.join(s.repo, 'only-read.js') } }],
    ['tool.execution_start', { toolName: 'apply_patch', arguments: '*** Begin Patch\n*** Update File: src/codes.js\n@@\n' }],
    ['tool.execution_start', { toolName: 'update_todo', arguments: { todos: '- [x] Add codes\n- [ ] Test expired codes' } }],
    ['abort', { reason: 'user_initiated' }],
  ]);
  const note = capture(s);
  assert.match(note, new RegExp(`Last Agent:\\*\\* Copilot \\(session ${ID}`));
  assert.match(note, /stopped before finishing/);
  assert.match(note, /## Latest request\n> Yes, add tests/);
  assert.match(note, /Codes added\. Tests next\?/);
  assert.match(note, /## Remaining \/ Next Steps\n- Test expired codes/);
  assert.match(note, /- src\/codes\.js\n- test\/codes\.test\.js/);
  assert.match(note, /- Add discount codes/);
  assert.doesNotMatch(note, /HIDDEN|SKILL|KEEP GOING|SUBAGENT|only-read/);
});

test('turns that were undone in Copilot are left out', (t) => {
  const s = createSandbox(t);
  // e0 is the start of the session, so the second request is e3.
  copilotSession(s, [
    ['user.message', { content: 'First' }],
    ['assistant.message', { content: 'Done.' }],
    ['user.message', { content: 'WRONG TURN' }],
    ['assistant.message', { content: 'WRONG ANSWER' }],
    ['session.snapshot_rewind', { upToEventId: 'e3', eventsRemoved: 2 }],
  ]);
  const note = capture(s);
  assert.match(note, /## Latest request\n> First/);
  assert.doesNotMatch(note, /WRONG/);
});

test('a Gemini CLI session is replayed the way Gemini CLI does it', (t) => {
  const s = createSandbox(t);
  const message = (id: string, type: string, text: string, extra: Json = {}): Json => ({ id, type, timestamp: at(Number(id)), content: [{ text }], ...extra });
  const chats = '.gemini/tmp/repo/chats';
  s.write('.gemini/tmp/repo/.project_root', s.repo);
  s.write(`${chats}/session-2026-03-01T00-00-3f2a9c10.jsonl`, jsonl([
    { sessionId: ID, projectHash: 'x', startTime: at(0), lastUpdated: at(0), kind: 'main' },
    message('1', 'user', '<session_context>INJECTED</session_context>'),
    message('2', 'user', '/model pro'),
    message('3', 'user', 'Read @a.txt and fix it CONTENTS OF A', { displayContent: 'Read @a.txt and fix it' }),
    message('4', 'gemini', 'Fixed.'),
    message('5', 'user', 'WRONG TURN'),
    { $rewindTo: '5' },
    message('6', 'user', 'Now rename it'),
    message('7', 'gemini', 'Draft'),
    { $patch: { id: '7', content: 'Renaming.' } },
    message('7', 'gemini', 'Renaming.', {
      toolCalls: [
        { name: 'replace', args: { file_path: 'src/b.txt' }, status: 'success' },
        { name: 'write_file', args: { file_path: 'failed.txt' }, status: 'error' },
        { name: 'write_todos', args: { todos: [{ description: 'Rename', status: 'in_progress' }, { description: 'DROPPED', status: 'cancelled' }] }, status: 'success' },
      ],
    }),
    message('8', 'error', 'QUOTA EXCEEDED'),
    { $set: { summary: 'Rename a file', lastUpdated: at(59) } },
  ]));
  s.write(`${chats}/3f2a0000.jsonl`, jsonl([{ sessionId: 'sub', projectHash: 'x', kind: 'subagent' }, message('1', 'user', 'SUBAGENT')]));
  const note = capture(s, { session: ID.slice(0, 12) });
  assert.match(note, /Last Agent:\*\* Gemini CLI \(session 3f2a9c10-.*last active 2026-03-01T00:00:07/);
  assert.match(note, /Topic:\*\* Rename a file/);
  assert.match(note, /## Latest request\n> Now rename it/);
  assert.match(note, /> Renaming\./);
  assert.match(note, /- src\/b\.txt/);
  assert.match(note, /- Read @a\.txt and fix it\n/);
  assert.match(note, /## Remaining \/ Next Steps\n- Rename\n/);
  assert.doesNotMatch(note, /INJECTED|model pro|CONTENTS|WRONG|Draft|failed\.txt|DROPPED|QUOTA|SUBAGENT/);
});

test('older Gemini CLI sessions are one JSON file in a folder named after a hash', (t) => {
  const s = createSandbox(t);
  const hash = crypto.createHash('sha256').update(s.repo).digest('hex');
  s.write(`.gemini/tmp/${hash}/chats/session-2025-12-01T00-00-3f2a9c10.json`, {
    sessionId: ID,
    projectHash: hash,
    messages: [{ id: '1', type: 'user', timestamp: at(1), content: 'Old request' }, { id: '2', type: 'gemini', timestamp: at(2), content: 'Old answer' }],
  });
  assert.match(capture(s), /> Old request[\s\S]*> Old answer/);
});

test('a Cursor transcript becomes a note', (t) => {
  const s = createSandbox(t);
  const project = s.repo.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-/, '');
  const user = (text: string): Json => ({ role: 'user', message: { content: [{ type: 'text', text }] } });
  const agent = (...content: Json[]): Json => ({ role: 'assistant', message: { content } });
  s.write(`.cursor/projects/${project}/agent-transcripts/${ID}/${ID}.jsonl`, jsonl([
    user('<open_files>CONTEXT</open_files>\n<user_query>\nAdd a footer\n</user_query>'),
    agent({ type: 'text', text: 'Adding it.' }, { type: 'tool_use', name: 'StrReplace', input: { path: path.join(s.repo, 'src', 'page.js') } }),
    agent({ type: 'tool_use', name: 'TodoWrite', input: { todos: [{ id: 'a', content: 'Footer', status: 'in_progress' }, { id: 'b', content: 'Links', status: 'pending' }] } }),
    agent({ type: 'tool_use', name: 'TodoWrite', input: { merge: true, todos: [{ id: 'a', status: 'completed' }] } }),
  ]));
  s.write(`.cursor/projects/${project}/agent-transcripts/${ID}/subagents/x.jsonl`, jsonl([user('SUBAGENT')]));
  s.write('.cursor/projects/another-project/agent-transcripts/y.jsonl', jsonl([user('ANOTHER PROJECT')]));
  const note = capture(s, { session: ID.slice(0, 8) });
  assert.match(note, /Last Agent:\*\* Cursor/);
  assert.match(note, /## Latest request\n> Add a footer/);
  assert.match(note, /- src\/page\.js/);
  assert.match(note, /Next Steps\n- Links\n- \(1 earlier steps are done\)/);
  assert.equal(runSessions(options(s)).length, 1);
  assert.doesNotMatch(note, /CONTEXT|SUBAGENT|ANOTHER/);
});

test('sessions of other folders are not offered, whichever agent they are from', (t) => {
  const s = createSandbox(t);
  const other = path.join(s.home, 'code', 'other');
  s.write('code/other/README.md', 'x');
  copilotSession(s, [['user.message', { content: 'elsewhere' }]], { cwd: other });
  s.write('.gemini/tmp/other/.project_root', other);
  s.write('.gemini/tmp/other/chats/session-x-3f2a9c10.jsonl', jsonl([{ sessionId: ID, projectHash: 'x' }, { id: '1', type: 'user', content: 'elsewhere' }]));
  s.write('.cursor/projects/renamed/repo.json', { path: other });
  s.write(`.cursor/projects/renamed/agent-transcripts/${ID}.jsonl`, jsonl([{ role: 'user', message: { content: 'elsewhere' } }]));
  assert.deepEqual(runSessions(options(s)), []);
});

test('switch takes the newest session of any other agent, and automatic capture only those that report to it', (t) => {
  const s = createSandbox(t);
  writeClaudeSession(s, [['user', 'claude work'], ['assistant', 'ok']], new Date('2026-01-01T00:00:00Z'));
  copilotSession(s, [['user.message', { content: 'copilot work' }], ['assistant.message', { content: 'ok' }]]);
  assert.equal(runHandoff({ ...options(s), subcommand: 'capture', auto: true }).session, undefined, 'not a repository yet');
  s.write('code/repo/.agents/memory/DECISIONS.md', '');
  assert.equal(runHandoff({ ...options(s), subcommand: 'capture', auto: true }).session?.client, 'claude-code');
  assert.equal(runSwitch({ ...options(s), to: 'codex', open: 'no' }).session?.client, 'copilot');
  assert.equal(runSwitch({ ...options(s), to: 'copilot', open: 'no' }).session?.client, 'claude-code');
  assert.equal(runSwitch({ ...options(s), to: 'codex', from: 'claude', open: 'no' }).session?.client, 'claude-code');
  assert.throws(() => capture(s, { from: 'windsurf' }), /Expected auto, claude-code, codex, copilot, gemini-cli, cursor, or hermes/);
});
