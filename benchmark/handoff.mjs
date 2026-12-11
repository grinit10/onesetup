// How much of an unfinished session reaches the next agent? See benchmark/README.md.
import fs from 'node:fs';
import path from 'node:path';
import { createSandbox, mustRun, runChecks } from './sandbox.mjs';

const SESSION = '7b0f3a52-6c1e-4a57-9d0b-2f4c8e1a9d63';
// Made up, and put together here so that secret scanners do not report this file.
const TOKEN = ['ghp', 'q7Lw2ZrT9xKb4Vn8Hc3Yd6Mf1Js5Pa0G'].join('_');

const REQUEST = 'Now make expired codes fail with a clear message.';
const ANSWER = 'Expired codes are rejected in applyCode(). The error text is not translated yet.';
const EARLIER_REQUEST = 'Never round a price up.';
const EARLIER_ANSWER = 'All amounts are now stored as integer cents.';

/** Each tool writes its handoff for a session of one agent that continues in another, without starting that agent. */
export const HANDOFF_TOOLS = {
  onesetup: {
    note: '.agents/memory/local/HANDOFF.md',
    create: (t, from) => t.run('switch', from === 'codex' ? 'claude-code' : 'codex', '--no-sync', '--no-open'),
  },
  continues: {
    note: '.continues-handoff.md',
    create: (t, from) => t.run('resume', SESSION, '--in', from === 'codex' ? 'claude' : 'codex', '--debug-prompt'),
  },
};

function claudeSession(t) {
  const file = path.join(t.home, '.claude', 'projects', t.repo.replace(/[^a-zA-Z0-9]/g, '-'), `${SESSION}.jsonl`);
  const start = Date.now() - 600_000;
  const rows = [];
  const add = (type, content) => {
    const uuid = `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, '0')}`;
    rows.push({
      parentUuid: rows.at(-1)?.uuid ?? null, isSidechain: false, userType: 'external', cwd: t.repo, sessionId: SESSION, version: '2.1.0', gitBranch: 'main',
      type, uuid, timestamp: new Date(start + rows.length * 5000).toISOString(),
      message: type === 'user' ? { role: 'user', content } : { id: `msg_${rows.length}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content, stop_reason: null, usage: { input_tokens: 10, output_tokens: 10 } },
    });
  };
  const say = (text) => add('assistant', [{ type: 'text', text }]);
  const use = (name, input) => {
    const id = `toolu_${rows.length}`;
    add('assistant', [{ type: 'tool_use', id, name, input }]);
    add('user', [{ type: 'tool_result', tool_use_id: id, content: 'ok' }]);
  };
  add('user', `Add discount codes to the cart. ${EARLIER_REQUEST}`);
  say('I will start with the cart model.');
  use('Edit', { file_path: path.join(t.repo, 'src', 'cart.ts'), old_string: 'a', new_string: 'b' });
  say(EARLIER_ANSWER);
  add('user', 'Also show the code in the order summary, below the list of items.');
  say('The order summary now shows the code.');
  add('user', `${REQUEST} The staging token is ${TOKEN}`);
  use('Bash', { command: 'node scripts/generate.js' });
  use('TodoWrite', { todos: [{ content: 'Reject expired codes', status: 'completed', activeForm: 'Rejecting' }, { content: 'Translate the error text', status: 'pending', activeForm: 'Translating' }] });
  say(ANSWER);
  return save(file, rows);
}

function codexSession(t) {
  const now = new Date();
  const [date, time] = now.toISOString().split('T');
  const file = path.join(t.home, '.codex', 'sessions', ...date.split('-'), `rollout-${date}T${time.slice(0, 8).replace(/:/g, '-')}-${SESSION}.jsonl`);
  const timestamp = now.toISOString();
  const message = (role, text) => ({ timestamp, type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } });
  const event = (type, text) => ({ timestamp, type: 'event_msg', payload: { type, message: text } });
  return save(file, [
    { timestamp, type: 'session_meta', payload: { id: SESSION, timestamp, cwd: t.repo, originator: 'codex_cli_rs', cli_version: '0.80.0', source: 'cli' } },
    message('user', REQUEST), event('user_message', REQUEST),
    message('assistant', ANSWER), event('agent_message', ANSWER),
  ]);
}

function save(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  return file;
}

/** Everything the next agent is given: the note, and the prompt that the tool prints. */
function handoff(t, tool, from = 'claude') {
  const result = mustRun(tool.create(t, from));
  if (!t.exists(tool.note)) throw new Error(`no note was written: ${result.output.trim().slice(-120)}`);
  return `${t.read(tool.note)}\n${result.stdout}`;
}

const CHECKS = {
  'The latest request is passed on': (t, tool) => handoff(t, tool).includes(REQUEST),
  'Where the agent stopped is passed on': (t, tool) => handoff(t, tool).includes(ANSWER),
  'Requirements from earlier requests are passed on': (t, tool) => handoff(t, tool).includes(EARLIER_REQUEST),
  'Earlier answers of the agent are passed on': (t, tool) => handoff(t, tool).includes(EARLIER_ANSWER),
  'Open to-do items are passed on': (t, tool) => handoff(t, tool).includes('Translate the error text'),
  'A file the agent edited is named': (t, tool) => /src[\\/]+cart\.ts/.test(handoff(t, tool)),
  'A file changed by a command is named': (t, tool) => /src[\\/]+generated\.ts/.test(handoff(t, tool)),
  'A token in the conversation is removed': (t, tool) => !handoff(t, tool).includes(TOKEN),
  'Git ignores the note'(t, tool) {
    handoff(t, tool);
    return t.git('check-ignore', '-q', tool.note).status === 0;
  },
  'The original session is not changed'(t, tool) {
    const before = fs.readFileSync(t.session, 'utf8');
    handoff(t, tool);
    return fs.readFileSync(t.session, 'utf8') === before;
  },
  'It also works from a Codex session'(t, tool) {
    codexSession(t);
    fs.rmSync(t.session);
    const text = handoff(t, tool, 'codex');
    return text.includes(REQUEST) && text.includes(ANSWER);
  },
};

export function runHandoff(id, cli) {
  const tool = HANDOFF_TOOLS[id];
  const checks = Object.fromEntries(Object.entries(CHECKS).map(([title, check]) => [title, (t) => check(t, tool)]));
  return runChecks(checks, () => {
    const t = createSandbox(cli);
    t.write('src/cart.ts', 'export const total = 0;\n');
    t.git('add', '.');
    t.git('commit', '-qm', 'Start');
    t.write('src/cart.ts', 'export const total = 1;\n');
    t.write('src/generated.ts', 'export {};\n');
    t.session = claudeSession(t);
    return t;
  });
}
