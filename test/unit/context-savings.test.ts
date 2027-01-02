/** Tests the savings report: private counters, RTK's own daily report, and every kind of damaged input. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { getClientPaths } from '../../src/core/paths.js';
import { rtkPaths, RTK_DIGEST_HEADER } from '../../src/core/context-rtk.js';
import { getContextSavings } from '../../src/core/context-savings.js';
import { sha256 } from '../../src/core/fs-utils.js';
import { createSandbox, type Sandbox } from '../helpers.js';

const NOW = new Date('2026-07-10T12:00:00Z');
const DAY = '2026-07-10';

function layout(s: Sandbox) {
  const paths = getClientPaths({ home: s.home, platform: process.platform, env: s.opts.env, workspace: s.repo });
  const root = paths.canonical.globalRoot;
  return { root, savings: path.join(root, '.state', 'context', 'savings') };
}

const report = (s: Sandbox) => getContextSavings({ home: s.home, env: s.opts.env, now: NOW });
const agent = async (s: Sandbox, client: string) => (await report(s)).agents.find((row) => row.client === client)!;

/**
 * A "backend" that is really Node.js: `rtk gain ...` runs the file named `gain` in the savings folder, which prints
 * `gain.json`. That lets the real code start a real program on every operating system.
 */
function installFakeBackend(s: Sandbox, gain: unknown): string {
  const { root, savings } = layout(s);
  const files = rtkPaths(root, process.platform, process.arch);
  fs.mkdirSync(files.dir, { recursive: true });
  fs.copyFileSync(process.execPath, files.executable);
  fs.chmodSync(files.executable, 0o755);
  fs.writeFileSync(files.digest, `${RTK_DIGEST_HEADER}\n${sha256(fs.readFileSync(files.executable))}\n`);
  fs.writeFileSync(files.license, 'test fixture');
  fs.mkdirSync(savings, { recursive: true });
  fs.writeFileSync(path.join(savings, 'gain'), "process.stdout.write(require('fs').readFileSync('gain.json', 'utf8'));\n");
  if (gain !== undefined) fs.writeFileSync(path.join(savings, 'gain.json'), typeof gain === 'string' ? gain : JSON.stringify(gain));
  fs.writeFileSync(path.join(savings, 'claude-code.db'), '');
  return savings;
}

test('the report is empty and not collecting until context optimization is switched on', async (t) => {
  const s = createSandbox(t);
  assert.deepEqual(await report(s), { enabled: false, collecting: false, days: 7, agents: CLIENTS.map((client) => ({ client, nativeBytesRemoved: 0, shellEstimatedTokensSaved: 0, toolResults: 0, provider: null })) });
  s.write('.agents/context.json', { enabled: true });
  assert.equal((await report(s)).collecting, true);
  s.write('.agents/context.json', { enabled: true, metrics: false });
  assert.equal((await report(s)).collecting, false);
  assert.equal((await report(s)).enabled, true);
});
const CLIENTS = ['claude-code', 'codex', 'cursor', 'antigravity', 'copilot'];

test('private counters add up only well-formed rows from the last seven days', async (t) => {
  const s = createSandbox(t);
  const { savings } = layout(s);
  s.write('.agents/context.json', { enabled: true });
  fs.mkdirSync(savings, { recursive: true });
  const write = (date: string, client: string, rows: Array<string | unknown[]>) =>
    fs.writeFileSync(path.join(savings, `${date}-${client}.jsonl`), rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n'));

  write(DAY, 'claude-code', [
    '', 'x'.repeat(130), '{ broken', '{"kind":"native"}', '"text"',
    ['native', 100], ['native', 0], ['native', -5], ['native', 1.5], ['native', 5, 6], ['native', 2 ** 60], ['mystery', 4],
    ['usage', 10, 2, 1],
  ]);
  const claude = await agent(s, 'claude-code');
  assert.equal(claude.nativeBytesRemoved, 100);
  assert.equal(claude.toolResults, 1);
  assert.equal(claude.provider, null, 'only Codex reports provider usage');

  write('2026-07-04', 'claude-code', [['native', 40]]);
  write('2026-07-03', 'claude-code', [['native', 900]]);
  assert.equal((await agent(s, 'claude-code')).nativeBytesRemoved, 140, 'the eighth day back is too old');

  write(DAY, 'codex', [['usage', 100, 20, 30], ['usage', 10, 2, 11], ['usage', 10, 2], ['usage', -1, 2, 0], ['usage', 5, 1, 0], ['native', 7]]);
  const codex = await agent(s, 'codex');
  assert.deepEqual(codex.provider, { inputTokens: 105, outputTokens: 21, cachedInputTokens: 30, requests: 2 });
  assert.equal(codex.nativeBytesRemoved, 7);

  fs.writeFileSync(path.join(savings, `${DAY}-cursor.jsonl`), `${JSON.stringify(['native', 9])}\n${' '.repeat(1024 * 1024 + 1)}`);
  assert.equal((await agent(s, 'cursor')).nativeBytesRemoved, 0, 'an oversized file is ignored');
  fs.rmSync(path.join(savings, `${DAY}-cursor.jsonl`));
  fs.mkdirSync(path.join(savings, `${DAY}-cursor.jsonl`));
  assert.equal((await agent(s, 'cursor')).nativeBytesRemoved, 0, 'a folder is not a counter file');
  fs.rmdirSync(path.join(savings, `${DAY}-cursor.jsonl`));
  write(DAY, 'cursor', [['native', 3]]);
  const real = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', ((file: string, ...rest: unknown[]) => {
    if (String(file).endsWith('-cursor.jsonl')) throw new Error('replaced while reading');
    return (real as (...args: unknown[]) => unknown)(file, ...rest);
  }) as never);
  assert.equal((await agent(s, 'cursor')).nativeBytesRemoved, 0, 'a file that changes under the reader is skipped');
});

test('without a savings folder or a backend the report still lists every agent', async (t) => {
  const s = createSandbox(t);
  const { savings, root } = layout(s);
  s.write('.agents/context.json', { enabled: true });
  assert.ok((await report(s)).agents.every((row) => row.toolResults === 0));
  fs.mkdirSync(path.join(root, '.state', 'context'), { recursive: true });
  fs.writeFileSync(path.join(root, '.state', 'context', 'savings'), 'a file where the folder belongs');
  assert.ok((await report(s)).agents.every((row) => row.toolResults === 0));
  fs.rmSync(path.join(root, '.state', 'context', 'savings'));
  fs.mkdirSync(savings);
  fs.writeFileSync(path.join(savings, 'claude-code.db'), '');
  assert.equal((await agent(s, 'claude-code')).shellEstimatedTokensSaved, 0, 'no backend is installed');
});

test('the backend report adds up commands and net tokens saved for the days in range', { timeout: 60_000 }, async (t) => {
  const s = createSandbox(t);
  s.write('.agents/context.json', { enabled: true });
  const savings = installFakeBackend(s, {
    daily: [
      { date: DAY, commands: 3, input_tokens: 1000, output_tokens: 200 },
      { date: '2026-07-09', commands: 2, input_tokens: 500, output_tokens: 100 },
      { date: DAY, commands: 50, input_tokens: 9000, output_tokens: 0 },
      { date: '2020-01-01', commands: 50, input_tokens: 9000, output_tokens: 0 },
      { date: 5, commands: 1, input_tokens: 1, output_tokens: 0 },
      { date: '2026-07-08', commands: -1, input_tokens: 1, output_tokens: 0 },
      { date: '2026-07-07', commands: 1, input_tokens: 'many', output_tokens: 0 },
      { date: '2026-07-06', commands: 1, input_tokens: 1, output_tokens: 1.5 },
      'not an entry', null,
    ],
  });
  const row = await agent(s, 'claude-code');
  assert.equal(row.toolResults, 5);
  assert.equal(row.shellEstimatedTokensSaved, 1200);

  fs.writeFileSync(path.join(savings, 'gain.json'), JSON.stringify({ daily: [{ date: DAY, commands: 1, input_tokens: 10, output_tokens: 50 }] }));
  assert.equal((await agent(s, 'claude-code')).shellEstimatedTokensSaved, 0, 'a report that grew the output saves nothing');

  for (const unusable of ['[]', '{"daily":"none"}', '{ broken', '']) {
    fs.writeFileSync(path.join(savings, 'gain.json'), unusable);
    assert.equal((await agent(s, 'claude-code')).shellEstimatedTokensSaved, 0, unusable);
  }
  fs.rmSync(path.join(savings, 'gain.json'));
  assert.equal((await agent(s, 'claude-code')).toolResults, 0, 'a backend that fails is ignored');

  // A client with no database has nothing to ask the backend about.
  assert.equal((await agent(s, 'codex')).shellEstimatedTokensSaved, 0);
  // A database whose side files are not plain files is never opened.
  fs.writeFileSync(path.join(savings, 'gain.json'), JSON.stringify({ daily: [{ date: DAY, commands: 1, input_tokens: 90, output_tokens: 10 }] }));
  assert.equal((await agent(s, 'claude-code')).shellEstimatedTokensSaved, 80);
  fs.mkdirSync(path.join(savings, 'claude-code.db-wal'));
  assert.equal((await agent(s, 'claude-code')).shellEstimatedTokensSaved, 0);
  fs.rmdirSync(path.join(savings, 'claude-code.db-wal'));
  fs.writeFileSync(path.join(savings, 'claude-code.db-shm'), '');
  assert.equal((await agent(s, 'claude-code')).shellEstimatedTokensSaved, 80, 'side files that are plain files are fine');
});

test('oversized commands excluded from RTK daily totals are still counted without double-counting', { timeout: 60_000 }, async (t) => {
  const s = createSandbox(t);
  s.write('.agents/context.json', { enabled: true });
  const savings = installFakeBackend(s, {
    summary: { oversized_excluded: 3 },
    daily: [
      { date: DAY, commands: 1, input_tokens: 1000, output_tokens: 400 },
    ],
    commands: [
      // Headline-eligible (<= 7500) — already counted in `daily`, must NOT be double-counted.
      { id: 1, timestamp: `${DAY}T10:00:00Z`, invocation_id: 'inv-1', input_tokens: 1000, output_tokens: 400 },
      // Exactly at the cap (7500) — still headline-eligible, must NOT be double-counted.
      { id: 2, timestamp: `${DAY}T10:01:00Z`, invocation_id: 'inv-2', input_tokens: 7500, output_tokens: 2000 },
      // Oversized within 7 days — MUST be added.
      { id: 3, timestamp: `${DAY}T11:00:00Z`, invocation_id: 'inv-3', input_tokens: 24228, output_tokens: 8315 },
      // Duplicate id — must NOT be double-counted.
      { id: 3, timestamp: `${DAY}T11:00:00Z`, invocation_id: 'inv-3', input_tokens: 24228, output_tokens: 8315 },
      // Oversized within 7 days with a different invocation_id and no numeric id — MUST be added.
      { timestamp: '2026-07-04T09:00:00Z', invocation_id: 'inv-4', input_tokens: 18711, output_tokens: 8236 },
      // Too old (8th day back) — ignored.
      { id: 5, timestamp: '2026-07-03T09:00:00Z', invocation_id: 'inv-5', input_tokens: 20000, output_tokens: 5000 },
      // Malformed entries — ignored.
      { id: 6, timestamp: 123, input_tokens: 20000, output_tokens: 5000 },
      { id: 7, timestamp: `${DAY}T11:05:00Z`, input_tokens: 'many', output_tokens: 5000 },
      null,
      // Third oversized entry — added.
      { id: 8, timestamp: `${DAY}T11:10:00Z`, invocation_id: 'inv-8', input_tokens: 10000, output_tokens: 9000 },
      // Fourth oversized entry exceeds summary.oversized_excluded (3) — ignored.
      { id: 9, timestamp: `${DAY}T11:15:00Z`, invocation_id: 'inv-9', input_tokens: 10000, output_tokens: 1000 },
    ],
  });
  const row = await agent(s, 'claude-code');
  assert.equal(row.toolResults, 4);
  assert.equal(row.shellEstimatedTokensSaved, (1000 - 400) + (24228 - 8315) + (18711 - 8236) + (10000 - 9000));

  // Oversized command that grew output does not make shellEstimatedTokensSaved negative.
  fs.writeFileSync(path.join(savings, 'gain.json'), JSON.stringify({
    summary: { oversized_excluded: 1 },
    daily: [],
    commands: [
      { id: 1, timestamp: `${DAY}T12:00:00Z`, invocation_id: 'grow-1', input_tokens: 8000, output_tokens: 12000 },
    ],
  }));
  const grew = await agent(s, 'claude-code');
  assert.equal(grew.toolResults, 1);
  assert.equal(grew.shellEstimatedTokensSaved, 0);
});
