// How well does the next agent finish an interrupted task? See benchmark/README.md.
// This starts the real Claude Code and Codex, and uses your plan or credit with both.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clearInterval, setInterval, setTimeout } from 'node:timers';
import { parseArgs } from 'node:util';
import { keptBytes } from './existing.mjs';
import { environment, install, ROOT, tidy } from './sandbox.mjs';

const WINDOWS = process.platform === 'win32';
const TASKS = path.join(ROOT, 'benchmark', 'tasks');
const LIMIT = 15 * 60_000;

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    // Signed in to separately, so the benchmark never sees your own sessions, settings, or login.
    home: { type: 'string', default: path.join(os.homedir(), '.onesetup-benchmark') },
    claude: { type: 'string', default: 'claude' },
    codex: { type: 'string', default: 'codex' },
    'claude-model': { type: 'string', default: 'claude-sonnet-5-5' },
    'codex-model': { type: 'string' },
    casr: { type: 'string' },
    runs: { type: 'string', default: '3' },
    write: { type: 'boolean', default: false },
  },
});
const home = path.resolve(options.home);
const env = () => {
  const base = environment(home);
  return { ...base, PATH: [base.PATH, path.dirname(process.execPath)].join(path.delimiter), CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', DISABLE_AUTOUPDATER: '1' };
};

function locate(command) {
  if (path.isAbsolute(command)) return command;
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const ext of WINDOWS ? ['.exe', '.cmd'] : ['']) if (path.isAbsolute(dir) && fs.existsSync(path.join(dir, command + ext))) return path.join(dir, command + ext);
  }
  throw new Error(`"${command}" was not found. Pass its full path with --${command}.`);
}

function start(command, args, cwd, stdio) {
  const file = locate(command);
  const script = /\.m?js$/.test(file);
  const shell = /\.cmd$/i.test(file);
  // Only fixed options and ids are in the arguments. Prompts go to standard input.
  return spawn(script ? process.execPath : shell ? `"${file}"` : file, script ? [file, ...args] : shell ? args.map((a) => `"${a}"`) : args, { cwd, env: env(), stdio, shell, detached: !WINDOWS });
}

function stop(child) {
  if (WINDOWS) spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)]);
  else try { process.kill(-child.pid, 'SIGKILL'); } catch { /* it has already ended */ }
}

/** The same permissions and model for every tool. */
const AGENTS = {
  claude: (resume) => [
    '-p', '--output-format', 'stream-json', '--verbose', '--model', options['claude-model'], '--permission-mode', 'acceptEdits',
    '--allowedTools', 'Bash(node:*),Bash(npm test:*),Bash(git status:*),Bash(git diff:*),Bash(git log:*)', ...(resume ? ['--resume', resume] : []),
  ],
  codex: (resume) => [
    'exec', '--sandbox', 'workspace-write', ...(resume ? ['resume', resume] : []), '--json',
    ...(options['codex-model'] ? ['--model', options['codex-model']] : []), '-',
  ],
};

/** Run an agent without a window, until it is done or `until` says that it has gone far enough. */
function runAgent(client, prompt, { cwd, resume, until, watch = [] }) {
  return new Promise((resolve, reject) => {
    const began = Date.now();
    const original = watch.map((f) => fs.existsSync(path.join(cwd, f)));
    const out = { session: '', model: '', firstAction: null, callsBefore: null, calls: 0, tokens: 0, stopped: false, seconds: 0, error: '' };
    const child = start(options[client], AGENTS[client](resume), cwd, ['pipe', 'pipe', 'pipe']);
    child.stdin.on('error', () => undefined);
    child.stdin.end(prompt);
    let buffer = '';
    let stderr = '';
    const read = (line) => {
      let e;
      try { e = JSON.parse(line); } catch { return; }
      out.session ||= e.session_id ?? e.thread_id ?? '';
      out.model ||= e.model ?? '';
      if (e.type === 'assistant') out.calls += (e.message?.content ?? []).filter((c) => c.type === 'tool_use').length;
      if (e.type === 'item.completed' && ['command_execution', 'file_change', 'mcp_tool_call'].includes(e.item?.type)) out.calls++;
      const usage = e.type === 'result' || e.type === 'turn.completed' ? e.usage : null;
      // Codex counts cached input as part of the input, and Claude Code lists it separately.
      if (usage) out.tokens += (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.output_tokens ?? 0);
      if (e.is_error || e.type === 'turn.failed') out.error = String(e.result ?? e.error?.message ?? 'the agent failed');
    };
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      lines.forEach(read);
    });
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const look = () => {
      if (out.firstAction !== null || !watch.some((f, i) => !original[i] && fs.existsSync(path.join(cwd, f)))) return;
      out.firstAction = (Date.now() - began) / 1000;
      out.callsBefore = out.calls;
    };
    const timer = setInterval(() => {
      look();
      if (!out.stopped && (until?.() || Date.now() - began > LIMIT)) {
        out.stopped = true;
        // Both agents write their session as they go. This leaves time for the last line.
        setTimeout(() => stop(child), 500);
      }
    }, 100);
    child.on('error', reject);
    child.on('close', (code) => {
      clearInterval(timer);
      look();
      read(buffer);
      out.seconds = (Date.now() - began) / 1000;
      if (code !== 0 && !out.stopped) out.error ||= tidy(stderr, home).slice(-300) || `exit code ${code}`;
      resolve(out);
    });
  });
}

const git = (cwd, ...args) => spawnSync('git', ['-c', 'user.name=Benchmark', '-c', 'user.email=benchmark@example.com', '-c', 'core.autocrlf=false', ...args], { cwd, env: env(), encoding: 'utf8' });
const remove = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });

/** Let the first agent work, and stop it halfway. Every tool then continues from this same recording. */
async function record(name, task, from, places) {
  if (fs.existsSync(places.info)) return JSON.parse(fs.readFileSync(places.info, 'utf8'));
  remove(places.repo);
  fs.cpSync(path.join(TASKS, name, 'repo'), places.repo, { recursive: true });
  for (const args of [['init', '-q'], ['add', '.'], ['commit', '-qm', 'Start']]) git(places.repo, ...args);
  const at = (f) => path.join(places.repo, f);
  let session = '';
  for (const [i, prompt] of task.turns.entries()) {
    const last = i === task.turns.length - 1;
    const res = await runAgent(from, prompt, { cwd: places.repo, resume: session, ...(last ? { until: () => fs.existsSync(at(task.stopAt)) && fs.statSync(at(task.stopAt)).size > 0 } : {}) });
    if (res.error) throw new Error(`${from} could not record "${name}": ${res.error}`);
    session = res.session || session;
    if (last && !res.stopped) throw new Error(`${from} finished "${name}" without being interrupted. Run it again.`);
  }
  if (task.remaining.some((f) => fs.existsSync(at(f)))) throw new Error(`${from} was stopped too late in "${name}". Run it again.`);
  remove(places.snapshot);
  fs.cpSync(places.repo, places.snapshot, { recursive: true });
  const info = { session, recorded: new Date().toISOString() };
  fs.writeFileSync(places.info, JSON.stringify(info));
  return info;
}

/** What each tool gives the next agent: a prompt, and for a converter the session to resume. */
function prepare(tool, { to, session, repo }) {
  const run = (file, args) => {
    const res = spawnSync(file, args, { cwd: repo, env: env(), encoding: 'utf8', timeout: 120_000 });
    if (res.status !== 0) throw new Error(`the handoff failed: ${tidy(`${res.stdout}${res.stderr}`, home).slice(-300)}`);
    return res.stdout;
  };
  const go = 'Continue the unfinished work in this repository.';
  if (tool.id === 'nothing') return { prompt: go };
  if (tool.id === 'onesetup') {
    const text = run(process.execPath, [tool.cli, 'switch', to === 'claude' ? 'claude-code' : 'codex', '--session', session, '--no-sync', '--no-open']);
    return { prompt: /Next: Run: \S+ ["'](.+)["']/.exec(text)?.[1] ?? fail('Onesetup printed no command') };
  }
  if (tool.id === 'continues') return { prompt: run(process.execPath, [tool.cli, 'resume', session, '--in', to, '--debug-prompt']) };
  const text = run(tool.cli, ['resume', to === 'claude' ? 'cc' : 'cod', session, '--source', to === 'claude' ? 'cod' : 'cc', '--json']);
  return { prompt: go, resume: /(?:claude --resume|codex resume)\s+([\w-]+)/.exec(text)?.[1] ?? fail('casr printed no session to resume') };
}
function fail(message) {
  throw new Error(message);
}

function score(name, task, places) {
  const read = (dir, f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : '');
  // The agent never sees these tests.
  fs.copyFileSync(path.join(TASKS, name, 'accept.test.js'), path.join(places.repo, 'accept.test.js'));
  const tap = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'accept.test.js'], { cwd: places.repo, env: env(), encoding: 'utf8', timeout: 60_000 }).stdout ?? '';
  const t = {
    read: (f) => read(places.repo, f),
    unchanged: (f) => read(places.repo, f) === read(places.snapshot, f),
    accepted: (title) => tap.split('\n').some((line) => /^\s*ok \d+ - /.test(line) && line.trim().endsWith(title)),
  };
  const finished = git(places.snapshot, 'status', '--porcelain', '-uall').stdout.split('\n').map((l) => l.slice(3).trim()).filter((f) => f.startsWith('src/'));
  const total = finished.reduce((n, f) => n + read(places.snapshot, f).length, 0);
  const kept = finished.reduce((n, f) => n + keptBytes(read(places.snapshot, f), read(places.repo, f)), 0);
  const done = task.remaining.every((f) => t.read(f) !== '');
  const constraints = Object.entries(task.constraints).map(([title, check]) => [title, done && check(t)]);
  return {
    tests: [(tap.match(/^\s*ok \d+ - /gm) ?? []).length, Object.keys(Object.fromEntries([...tap.matchAll(/^\s*(?:not )?ok \d+ - (.+)$/gm)].map((m) => [m[1], 1]))).length],
    constraints: [constraints.filter(([, ok]) => ok).length, constraints.length],
    forgotten: constraints.filter(([, ok]) => !ok).map(([title]) => title),
    rewritten: total ? Math.round((1 - kept / total) * 100) : 0,
  };
}

const median = (list) => {
  // Something that never happened is slower than anything that did.
  const sorted = list.map((n) => n ?? Infinity).sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
};

function report(results) {
  const names = { claude: 'Claude Code', codex: 'Codex' };
  const parts = [];
  for (const to of ['codex', 'claude']) {
    const rows = results.filter((r) => r.to === to);
    if (rows.length === 0) continue;
    const model = [...new Set(rows.map((r) => r.model).filter(Boolean))].join(', ') || options[`${to}-model`] || 'its default model';
    parts.push(
      `## ${names[to === 'codex' ? 'claude' : 'codex']} to ${names[to]} (${model})`, '',
      '| Handoff | Runs | Finished, all tests pass | Tests | Earlier rules kept | Time to the correct next action | Tool calls before it | Finished work rewritten | Total time | Tokens |',
      '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
    );
    for (const tool of [...new Set(rows.map((r) => r.tool))]) {
      const all = rows.filter((r) => r.tool === tool);
      const ok = all.filter((r) => !r.error);
      const sum = (key, i) => ok.reduce((n, r) => n + r[key][i], 0);
      const show = (key, unit = '') => { const m = median(ok.map((r) => r[key])); return m === Infinity ? 'never' : `${Math.round(m).toLocaleString('en')}${unit}`; };
      parts.push(`| ${[tool, `${ok.length}${all.length > ok.length ? ` (${all.length - ok.length} failed)` : ''}`, ...(ok.length === 0 ? Array(8).fill('') : [
        `${ok.filter((r) => r.tests[0] === r.tests[1]).length} of ${ok.length}`, `${sum('tests', 0)} of ${sum('tests', 1)}`, `${sum('constraints', 0)} of ${sum('constraints', 1)}`,
        show('firstAction', ' s'), show('callsBefore'), show('rewritten', '%'), show('seconds', ' s'), show('tokens'),
      ])].join(' | ')} |`);
    }
    parts.push('');
  }
  return parts.join('\n');
}

async function main() {
  fs.mkdirSync(home, { recursive: true });
  const [command, client] = positionals;
  if (command === 'login') {
    if (client !== 'claude' && client !== 'codex') throw new Error('Use: login claude, or login codex.');
    const child = start(options[client], client === 'claude' ? ['auth', 'login'] : ['login'], home, 'inherit');
    child.on('close', (code) => (process.exitCode = code ?? 1));
    return;
  }
  const runs = Number(options.runs);
  if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs needs a whole number.');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-benchmark-tools-'));
  const results = [];
  try {
    const tools = [{ id: 'nothing', name: 'No handoff' }, { id: 'onesetup', name: 'Onesetup (this checkout)', cli: path.join(ROOT, 'dist', 'bin', 'onesetup.js') }];
    for (const request of positionals) {
      if (!/^continues(?:@[\w.-]+)?$/.test(request)) throw new Error(`Unknown tool: ${request}. Expected continues, with an optional @version.`);
      const tool = install('continues', request.split('@')[1] ?? 'latest', temp);
      tools.push({ id: 'continues', name: `continues ${tool.version}`, cli: tool.cli });
    }
    if (options.casr) {
      const version = spawnSync(path.resolve(options.casr), ['--version'], { encoding: 'utf8', env: env() }).stdout?.trim().split('\n')[0] || 'casr';
      tools.push({ id: 'casr', name: version, cli: path.resolve(options.casr) });
    }
    for (const name of fs.readdirSync(TASKS)) {
      const { default: task } = await import(`./tasks/${name}/task.mjs`);
      for (const [from, to] of [['claude', 'codex'], ['codex', 'claude']]) {
        // Sessions belong to a folder, so every run has to happen in the folder of the recording.
        const base = path.join(home, 'work', `${name}-${from}`);
        const places = { repo: path.join(base, 'repo'), snapshot: path.join(base, 'snapshot'), info: path.join(base, 'recording.json') };
        fs.mkdirSync(base, { recursive: true });
        console.error(`${name}: recording with ${from}`);
        const { session } = await record(name, task, from, places);
        for (let run = 0; run < runs; run++) {
          // Another tool goes first in every round.
          for (const tool of tools.map((_, i) => tools[(i + run) % tools.length])) {
            console.error(`${name}: ${tool.name}, to ${to}, run ${run + 1} of ${runs}`);
            remove(places.repo);
            // continues keeps a list of sessions for five minutes, and would not find one that was just recorded.
            remove(path.join(home, '.continues'));
            fs.cpSync(places.snapshot, places.repo, { recursive: true });
            const row = { task: name, tool: tool.name, to, run: run + 1 };
            try {
              const { prompt, resume } = prepare(tool, { to, session, repo: places.repo });
              const res = await runAgent(to, prompt, { cwd: places.repo, resume, watch: task.remaining });
              results.push({ ...row, ...res, ...score(name, task, places) });
            } catch (err) {
              results.push({ ...row, error: tidy(err.message, home) });
            }
            fs.writeFileSync(path.join(home, 'results.json'), JSON.stringify(results, null, 1));
          }
        }
      }
    }
  } finally {
    remove(temp);
  }
  const output = report(results.sort((a, b) => a.run - b.run));
  console.log(output);
  for (const r of results.filter((x) => x.error)) console.error(`Failed: ${r.task}, ${r.tool}, to ${r.to}: ${r.error}`);
  if (options.write) {
    const intro = `# Recovery results\n\nRun on ${new Date().toISOString().slice(0, 10)} on ${os.platform()}, with ${runs} run(s) of ${fs.readdirSync(TASKS).length} tasks in each direction. Times and tokens are medians. The tasks were written by the Onesetup project. See [how it works and its limits](./README.md).\n\n`;
    fs.writeFileSync(path.join(ROOT, 'benchmark', 'RECOVERY.md'), intro + output);
  }
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
