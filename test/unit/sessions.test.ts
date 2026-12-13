import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  findLatestSession,
  findSessionsById,
  listSessions,
  SESSION_CLIENTS,
  userText,
} from '../../src/core/sessions.js';
import { createSandbox, HERMES_DIR, loadDatabaseSync } from '../helpers.js';

/** Node's built-in SQLite, or null on Node.js versions before 22.5. Tests that need it are skipped there. */
const SQLITE = loadDatabaseSync();
const SQLITE_SKIP = SQLITE ? false : 'node:sqlite needs Node.js 22.5 or later';

function jsonl(records: unknown[]): string {
  return records.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';
}

test('userText strips wrapper blocks and client boilerplate', () => {
  assert.equal(userText('<pasted_content>hello</pasted_content><system-reminder>ignore</system-reminder><heartbeat>ping</heartbeat><instructions>meta</instructions>'), 'hello');
  assert.equal(userText('# AGENTS.md instructions for repo'), '');
  assert.equal(userText('[Request interrupted by user]'), '');
  assert.equal(userText('Caveat: The messages below were generated'), '');
});

test('Claude Code, Codex, Copilot, Gemini, Cursor, and Hermes sessions are listed, filtered, and searched', { skip: SQLITE_SKIP }, (t) => {
  const s = createSandbox(t);
  const env: NodeJS.ProcessEnv = {};
  const lookup = { root: s.repo, home: s.home, env };

  // Empty home returns null / empty
  assert.equal(findLatestSession(SESSION_CLIENTS, lookup), null);
  assert.deepEqual(findSessionsById('abc', SESSION_CLIENTS, lookup), []);

  // Sub-repo and Claude worktree inside s.repo must NOT belong to s.repo
  fs.mkdirSync(path.join(s.repo, 'nested-repo', '.git'), { recursive: true });
  fs.mkdirSync(path.join(s.repo, '.claude', 'worktrees', 'wt1'), { recursive: true });

  // 1. Claude Code sessions
  const claudeSlug = path.resolve(s.repo).replace(/[^a-zA-Z0-9]/g, '-');
  const claudeDir = `.claude/projects/${claudeSlug}`;
  s.write(
    `${claudeDir}/cl-empty.jsonl`,
    jsonl(['', '{not-json', '123', { type: 'system', message: {} }])
  );
  s.write(
    `${claudeDir}/cl-outside.jsonl`,
    jsonl([{ type: 'user', cwd: path.join(s.repo, 'nested-repo'), message: { content: 'ignore nested git' } }])
  );
  s.write(
    `${claudeDir}/cl-worktree.jsonl`,
    jsonl([{ type: 'user', cwd: path.join(s.repo, '.claude', 'worktrees', 'wt1'), message: { content: 'ignore worktree' } }])
  );
  s.write(
    `${claudeDir}/cl-main.jsonl`,
    jsonl([
      { type: 'ai-title', aiTitle: 'AI Title' },
      { type: 'custom-title', customTitle: 'Custom Claude Title' },
      { type: 'user', cwd: s.repo, timestamp: '2026-12-12T10:00:00Z', message: { content: [{ type: 'text', text: '# AGENTS.md instructions skipped' }] } },
      { type: 'user', cwd: s.repo, timestamp: '2026-12-12T10:00:00Z', message: { content: [{ type: 'text', text: 'First question' }] } },
      { type: 'user', cwd: s.repo, isSidechain: true, message: { content: 'skip sidechain' } },
      { type: 'user', cwd: s.repo, origin: { kind: 'tool' }, message: { content: 'skip non-human' } },
      { type: 'assistant', cwd: s.repo, isApiErrorMessage: true, message: { content: 'skip error' } },
      { type: 'assistant', cwd: s.repo, message: { model: '<synthetic>', content: 'skip synthetic' } },
      {
        type: 'assistant',
        cwd: s.repo,
        timestamp: '2026-12-12T10:01:00Z',
        message: {
          content: [
            { type: 'text', text: 'First answer' },
            { type: 'text', text: '   ' },
            { type: 'tool_use', name: 'Write', input: { file_path: 'a.ts' } },
            { type: 'tool_use', name: 'Write', input: { file_path: 'a.ts' } },
            { type: 'tool_use', name: 'NotebookEdit', input: { notebook_path: 'nb.ipynb' } },
            { type: 'tool_use', name: 'Write', input: { file_path: '' } },
            {
              type: 'tool_use',
              name: 'TodoWrite',
              input: {
                todos: [
                  { content: 'Done task', status: 'completed' },
                  { content: 'Open task', status: 'pending' },
                  { content: 'Dropped', status: 'cancelled' },
                  { content: '', status: 'pending' },
                  'not-an-object',
                ],
              },
            },
            { type: 'tool_use', name: 'TodoWrite', input: { todos: 'not-array' } },
          ],
        },
      },
      { type: 'user', cwd: s.repo, message: { content: 'Second question' } },
      { type: 'user', cwd: s.repo, message: { content: 'Third consecutive question' } },
    ])
  );

  // 2. Codex sessions (.jsonl and .jsonl.zst)
  const codexDir = '.codex/sessions/2026/12/12';
  s.write(
    `${codexDir}/codex-subagent.jsonl`,
    jsonl([{ type: 'session_meta', payload: { id: 'sub', cwd: s.repo, source: { parent: 'p1' } } }])
  );
  s.write(
    `${codexDir}/codex-nometa.jsonl`,
    jsonl([123, { type: 'other', payload: 'not-object' }, { type: 'other', payload: {} }])
  );
  s.write(
    `${codexDir}/rollout-cx-1.jsonl`,
    jsonl([
      { type: 'ignored_before_meta', payload: {} },
      { type: 'session_meta', payload: { id: 'cx-1', cwd: s.repo } },
      {
        type: 'response_item',
        timestamp: '2026-12-12T10:02:00Z',
        payload: {
          type: 'message',
          role: 'user',
          meta: { content_item_kinds: ['user.text', 'user.heartbeat', 'system.note'] },
          content: [
            { type: 'input_text', text: 'Fix parser' },
            { type: 'input_text', text: 'heartbeat ignored' },
            { type: 'input_text', text: 'system ignored' },
          ],
        },
      },
      {
        type: 'response_item',
        timestamp: '2026-12-12T10:02:10Z',
        payload: { type: 'message', role: 'assistant', phase: 'commentary', content: 'Working on it' },
      },
      {
        type: 'response_item',
        timestamp: '2026-12-12T10:02:20Z',
        payload: { type: 'custom_tool_call', name: 'apply_patch', input: '*** Update File: src\\\\x.ts\\n*** Add File: b.ts' },
      },
      {
        type: 'response_item',
        payload: { type: 'function_call', name: 'update_plan', arguments: JSON.stringify({ plan: [{ step: 'Verify', status: 'completed' }] }) },
      },
      {
        type: 'response_item',
        payload: { type: 'function_call', name: 'update_plan', arguments: '{bad-json' },
      },
      {
        type: 'response_item',
        payload: { type: 'item_completed', item: { type: 'FileChange', changes: { 'c.ts': 'modified' } } },
      },
      {
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Unlabeled follow-up' }] },
      },
    ])
  );
  // Compressed zstd codex session
  const zstPayload = jsonl([
    { type: 'session_meta', payload: { id: 'cx-zst', cwd: s.repo } },
    { type: 'response_item', timestamp: '2026-12-12T09:50:00Z', payload: { type: 'message', role: 'user', content: 'Zstd prompt' } },
  ]);
  fs.writeFileSync(path.join(s.home, codexDir, 'codex-zst.jsonl.zst'), zlib.zstdCompressSync(Buffer.from(zstPayload)));

  // 3. Copilot sessions
  s.write('.copilot/session-state/cp-nostart/events.jsonl', jsonl([{ type: 'user.message', data: { content: 'never started' } }]));
  s.write('.copilot/session-state/cp-nocwd/events.jsonl', jsonl([{ type: 'session.start', data: {} }, { type: 'user.message', data: { content: 'no start' } }]));
  s.write('.copilot/session-state/cp-outside/events.jsonl', jsonl([{ type: 'session.start', data: { context: { cwd: s.home } } }]));
  s.write(
    '.copilot/session-state/cp-main/events.jsonl',
    jsonl([
      { id: 'e0', type: 'session.start', data: { context: { cwd: s.repo } } },
      { id: 'e1', type: 'session.title_changed', data: { title: 'Copilot Session' } },
      { id: 'e1b', type: 'session.title_changed', data: { title: '' } },
      { id: 'e2', type: 'user.message', timestamp: '2026-12-12T10:03:00Z', data: { content: 'First cp req' } },
      { id: 'e3', type: 'user.message', data: { content: 'Rewound by id' } },
      { id: 'e4', type: 'session.snapshot_rewind', data: { eventIds: ['e3'] } },
      { id: 'e5', type: 'user.message', data: { content: 'Rewound upTo' } },
      { id: 'e6', type: 'session.snapshot_rewind', data: { upToEventId: 'e5' } },
      { id: 'e7', type: 'session.snapshot_rewind', data: { upToEventId: 'missing' } },
      { id: 'e8', type: 'user.message', agentId: 'sub', data: { content: 'subagent ignored' } },
      { id: 'e9', type: 'user.message', data: { agentAuthored: true, content: 'agent authored ignored' } },
      { id: 'e10', type: 'user.message', data: { source: 'skill', content: 'skill ignored' } },
      { id: 'e11', type: 'assistant.message', timestamp: '2026-12-12T10:03:10Z', data: { content: 'Copilot reply', phase: 'commentary' } },
      { id: 'e12', type: 'tool.execution_start', data: { toolName: 'apply_patch', arguments: '*** Update File: p1.ts' } },
      { id: 'e13', type: 'tool.execution_start', data: { toolName: 'apply_patch', arguments: { patch: '*** Add File: p2.ts' } } },
      { id: 'e14', type: 'tool.execution_start', data: { toolName: 'edit', arguments: { path: 'p3.ts' } } },
      { id: 'e15', type: 'tool.execution_start', data: { toolName: 'str_replace_editor', arguments: { command: 'view', path: 'ignored.ts' } } },
      { id: 'e16', type: 'tool.execution_start', data: { toolName: 'str_replace_editor', arguments: { command: 'str_replace', path: 'p4.ts' } } },
      { id: 'e17', type: 'tool.execution_start', data: { toolName: 'update_todo', arguments: { todos: '- [x] Done\n* [ ] Next' } } },
      { id: 'e18', type: 'abort', data: 'not-object' },
    ])
  );

  // 4. Gemini CLI sessions (sha256 dir + .project_root dir, .json + .jsonl)
  const repoHash = crypto.createHash('sha256').update(s.repo).digest('hex');
  s.write(`.gemini/tmp/${repoHash}/chats/session-bad.json`, '{broken');
  s.write(`.gemini/tmp/${repoHash}/chats/session-subagent.json`, { sessionId: 'gem-sub', kind: 'subagent', messages: [] });
  s.write(`.gemini/tmp/${repoHash}/chats/session-json.json`, {
    sessionId: 'gem-json',
    summary: 'Gemini JSON',
    messages: [
      { id: 'm1', type: 'user', timestamp: '2026-12-12T10:04:00Z', content: '/model pro' },
      { id: 'm2', type: 'user', timestamp: '2026-12-12T10:04:05Z', displayContent: 'Gemini ask', content: 'full' },
      {
        id: 'm3',
        type: 'gemini',
        timestamp: '2026-12-12T10:04:10Z',
        content: [{ text: 'Gemini reply' }],
        toolCalls: [
          { name: 'write_todos', args: { todos: [{ description: 'Step 1', status: 'completed' }] } },
          { name: 'write_file', status: 'ok', args: { file_path: 'g1.ts' } },
          { name: 'replace', status: 'error', args: { file_path: 'ignored.ts' } },
          { name: 'other', args: 'not-object' },
        ],
      },
      { id: 'm3b', type: 'gemini', content: 'Plain reply without toolCalls or timestamp' },
      { id: 'm4', type: 'info', content: 'ignored type' },
    ],
  });
  s.write('.gemini/tmp/named-proj/.project_root', s.repo);
  s.write(
    '.gemini/tmp/named-proj/chats/session-jsonl.jsonl',
    jsonl([
      { $set: { sessionId: 'gem-jsonl', summary: 'Gemini JSONL', messages: [{ id: 'a', type: 'user', content: 'Initial' }] } },
      { id: 'b', type: 'user', timestamp: '2026-12-12T10:04:20Z', content: 'Second' },
      { id: 'c', type: 'user', content: 'To rewind' },
      { $rewindTo: 'c' },
      { $patch: { id: 'a', content: 'Patched A', updates: [{ id: 'b', content: 'Patched B' }], removeIds: ['a'], orderIds: ['b', 'missing'] } },
    ])
  );
  // Gemini dir with no chats folder, no marker, & unrelated dir
  s.write('.gemini/tmp/no-chats/.project_root', s.repo);
  fs.mkdirSync(path.join(s.home, '.gemini', 'tmp', 'no-marker'), { recursive: true });
  s.write('.gemini/tmp/other-proj/.project_root', s.home);

  // 5. Cursor sessions (.workspace-trusted, repo.json, slug fallback; flat & nested transcript.jsonl)
  s.write('.cursor/projects/non-object/.workspace-trusted', '"scalar"');
  s.write('.cursor/projects/by-trust/.workspace-trusted', { workspacePath: s.repo });
  s.write(
    '.cursor/projects/by-trust/agent-transcripts/cur-flat.jsonl',
    jsonl([
      { role: 'system', content: 'ignored' },
      { role: 'user', message: { content: [{ type: 'text', text: 'ctx <user_query>Cursor ask</user_query>' }] } },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Cursor reply' },
          { type: 'tool_use', name: 'edit_file', input: { target_file: 'cur1.ts' } },
          { type: 'tool_use', name: 'edit_file', input: { target_notebook: 'cur.ipynb' } },
          { type: 'tool_use', name: 'edit_file', input: {} },
          { type: 'tool_use', name: 'apply_patch', input: { patch: '*** Update File: cur2.ts' } },
          { type: 'tool_use', name: 'apply_patch', input: { input: '*** Add File: cur4.ts' } },
          { type: 'tool_use', name: 'apply_patch', input: {} },
          { type: 'tool_use', name: 'apply_patch', input: '*** Add File: cur3.ts' },
          { type: 'tool_use', name: 'todo_write', input: { merge: false, todos: [{ id: 't1', content: 'Item 1', status: 'pending' }, { content: 'No id', status: 'pending' }] } },
          { type: 'tool_use', name: 'todo_write', input: { merge: true, todos: [{ id: 't1', status: 'completed' }] } },
          { type: 'tool_use', name: 'noop', input: 'not-object' },
        ],
      },
      { role: 'user', content: 'Plain follow-up' },
    ])
  );
  s.write('.cursor/projects/by-repo/repo.json', { rootPath: s.repo });
  s.write('.cursor/projects/by-repo/agent-transcripts/cur-nested/transcript.jsonl', jsonl([{ role: 'user', content: 'Nested transcript' }]));
  s.write('.cursor/projects/no-transcripts/.workspace-trusted', { workspacePath: s.repo });
  const slugName = path.resolve(s.repo).replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '');
  fs.mkdirSync(path.join(s.home, '.cursor', 'projects', slugName), { recursive: true });

  // 6. Hermes SQLite sessions (default + profile)
  const hermesDb = path.join(s.home, HERMES_DIR, 'state.db');
  fs.mkdirSync(path.dirname(hermesDb), { recursive: true });
  const DatabaseSync = SQLITE!;
  const db = new DatabaseSync(hermesDb);
  db.exec(`
    CREATE TABLE sessions (id TEXT, cwd TEXT, source TEXT, title TEXT, started_at REAL, archived INTEGER);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, timestamp REAL, display_kind TEXT, active INTEGER, compacted INTEGER);
  `);
  const insSess = db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)');
  const insMsg = db.prepare('INSERT INTO messages (session_id, role, content, tool_calls, timestamp, display_kind, active, compacted) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  insSess.run('hm-1', s.repo, 'cli', 'Hermes Session', 1765533900, 0);
  insSess.run('hm-cron', s.repo, 'cron', 'Ignored Cron', 1765533910, 0);
  insSess.run('hm-outside', s.home, 'cli', 'Outside', 1765533920, 0);
  insSess.run('hm-notime', s.repo, 'cli', null, null, 0);
  insSess.run(null, s.repo, 'cli', null, 1765533800, 0);
  insMsg.run('hm-1', 'user', 'Hermes ask', null, 1765533901, null, 1, 0);
  insMsg.run('hm-1', 'user', '[CONTEXT COMPACTION] summary', null, 1765533902, null, 1, 0);
  insMsg.run('hm-1', 'user', 'hidden user', null, 1765533903, 'meta', 1, 0);
  insMsg.run('hm-1', 'assistant', 'hidden asst', null, 1765533904, 'hidden', 1, 0);
  insMsg.run('hm-1', 'tool', 'tool output', null, 1765533905, null, 1, 0);
  insMsg.run(
    'hm-1',
    'assistant',
    'Hermes reply',
    JSON.stringify([
      { function: { name: 'write_file', arguments: JSON.stringify({ file_path: 'h1.ts' }) } },
      { name: 'patch', arguments: { path: 'h2.ts' } },
      { function: { name: 'todo', arguments: JSON.stringify({ todos: [{ content: 'Hermes todo', status: 'pending' }] }) } },
      { function: { name: 'bad1', arguments: '{invalid' } },
      { function: { name: 'bad2', arguments: '123' } },
    ]),
    1765533906,
    null,
    1,
    0
  );
  insMsg.run('hm-1', 'assistant', 'No tool calls', null, 0, null, 1, 0);
  insMsg.run('hm-1', 'assistant', 'Bad tool_calls JSON', '{not-json', 0, null, 1, 0);
  insMsg.run('hm-1', 'assistant', 'Non-array tool_calls', '"str"', 0, null, 1, 0);
  insMsg.run('hm-notime', 'user', 'No timestamp ask', null, null, null, 1, 0);
  db.close();

  // Profile state.db
  const profDb = path.join(s.home, HERMES_DIR, 'profiles', 'work', 'state.db');
  fs.mkdirSync(path.dirname(profDb), { recursive: true });
  const pdb = new (SQLITE!)(profDb);
  pdb.exec('CREATE TABLE sessions (id TEXT, cwd TEXT, source TEXT, title TEXT, started_at REAL, archived INTEGER); CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, timestamp REAL, display_kind TEXT, active INTEGER, compacted INTEGER);');
  pdb.close();

  const all = listSessions(SESSION_CLIENTS, lookup, 20);
  assert.ok(all.some((x) => x.client === 'claude-code' && x.id === 'cl-main' && x.title === 'Custom Claude Title'));
  assert.ok(all.some((x) => x.client === 'codex' && x.id === 'cx-1'));
  assert.ok(all.some((x) => x.client === 'codex' && x.id === 'cx-zst'));
  assert.ok(all.some((x) => x.client === 'copilot' && x.id === 'cp-main' && x.title === 'Copilot Session'));
  assert.ok(all.some((x) => x.client === 'gemini-cli' && x.id === 'gem-json'));
  assert.ok(all.some((x) => x.client === 'gemini-cli' && x.id === 'gem-jsonl'));
  assert.ok(all.some((x) => x.client === 'cursor' && x.id === 'cur-flat'));
  assert.ok(all.some((x) => x.client === 'cursor' && x.id === 'cur-nested'));
  assert.ok(all.some((x) => x.client === 'hermes' && x.id === 'hm-1' && x.title === 'Hermes Session'));

  // Limit truncation & findLatestSession
  assert.equal(listSessions(SESSION_CLIENTS, lookup, 1).length, 1);
  assert.ok(findLatestSession(SESSION_CLIENTS, lookup));

  // findSessionsById across all 6 clients
  assert.equal(findSessionsById('cl-m', ['claude-code'], lookup)[0]?.id, 'cl-main');
  assert.equal(findSessionsById('cx-1', ['codex'], lookup)[0]?.id, 'cx-1');
  assert.equal(findSessionsById('cp-m', ['copilot'], lookup)[0]?.id, 'cp-main');
  assert.equal(findSessionsById('gem-j', ['gemini-cli'], lookup).length, 0); // file name is session-json, not gem-json
  assert.equal(findSessionsById('cur-n', ['cursor'], lookup)[0]?.id, 'cur-nested');
  assert.equal(findSessionsById('hm-1', ['hermes'], lookup)[0]?.id, 'hm-1');

  // Gemini filename matching first 8 chars of id
  s.write(`.gemini/tmp/${repoHash}/chats/session-2026-abcdef12.json`, {
    sessionId: 'abcdef123456',
    messages: [{ id: '1', type: 'user', content: 'Find me by prefix' }],
  });
  assert.equal(findSessionsById('abcdef12', ['gemini-cli'], lookup)[0]?.id, 'abcdef123456');

  // Exercise newestFirst fallback when statSync returns undefined for a vanished file
  const origStat = fs.statSync;
  const statMock = t.mock.method(fs, 'statSync', (p: fs.PathLike, opts?: fs.StatSyncOptions) =>
    String(p).endsWith('cl-empty.jsonl') ? undefined : origStat(p, opts as never)
  );
  try {
    assert.ok(listSessions(['claude-code'], lookup, 1).length === 1);
  } finally {
    statMock.mock.restore();
  }
});
