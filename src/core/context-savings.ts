/** Read the private optimizer counters and RTK reports without reading session transcripts. */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { CONTEXT_CLIENTS, getContextConfigPath, parseContextSettings } from './context.js';
import { installedRtk } from './context-rtk.js';
import { lstatOrNull, readTextIfFile } from './fs-utils.js';
import { isObject } from './jsonc.js';
import { getClientPaths } from './paths.js';
import type { PathResolveOptions } from '../types.js';

type ContextClient = (typeof CONTEXT_CLIENTS)[number];
const DAYS = 7;
const MAX_RECORD_BYTES = 1024 * 1024;
/** RTK OSS v1.3.0 excludes commands above its ~30k-char cap from `summary`/`daily`, counting them in `summary.oversized_excluded`. */
const RTK_HEADLINE_INPUT_CAP_TOKENS = 7_500;
const exec = promisify(execFile);

export interface ContextProviderUsage {
  requests: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface ContextAgentSavings {
  client: ContextClient;
  nativeBytesRemoved: number;
  shellEstimatedTokensSaved: number;
  toolResults: number;
  provider: ContextProviderUsage | null;
}

export interface ContextSavingsReport {
  enabled: boolean;
  collecting: boolean;
  days: number;
  agents: ContextAgentSavings[];
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1e12;
}

function savingsDirectory(root: string): string | null {
  let dir = root;
  for (const section of ['.state', 'context', 'savings']) {
    dir = path.join(dir, section);
    if (!lstatOrNull(dir)?.isDirectory()) return null;
  }
  return dir;
}

function recentDays(now: Date): string[] {
  return Array.from({ length: DAYS }, (_, i) => new Date(now.valueOf() - i * 86_400_000).toISOString().slice(0, 10));
}

function dailyRecords(dir: string, dates: string[], row: ContextAgentSavings): void {
  for (const date of dates) {
    const file = path.join(dir, `${date}-${row.client}.jsonl`);
    try {
      const stat = lstatOrNull(file);
      if (!stat?.isFile() || stat.size > MAX_RECORD_BYTES) continue;
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line || line.length > 120) continue;
        let record: unknown;
        try { record = JSON.parse(line); } catch { continue; }
        if (!Array.isArray(record)) continue;
        const [kind, first, second, third] = record as unknown[];
        if (kind === 'native' && record.length === 2 && count(first) && first > 0) {
          row.nativeBytesRemoved += first;
          row.toolResults += 1;
        } else if (kind === 'usage' && record.length === 4 && row.client === 'codex' &&
            count(first) && count(second) && count(third) && third <= first) {
          row.provider ??= { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, requests: 0 };
          row.provider.inputTokens += first;
          row.provider.outputTokens += second;
          row.provider.cachedInputTokens += third;
          row.provider.requests += 1;
        }
      }
    } catch {
      // Another process may have replaced the current day's file.
    }
  }
}

async function shellRecords(rtk: string, dir: string, dates: string[], row: ContextAgentSavings, env: NodeJS.ProcessEnv): Promise<void> {
  const database = path.join(dir, `${row.client}.db`);
  try {
    if (!lstatOrNull(database)?.isFile()) return;
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const stat = lstatOrNull(database + suffix);
      if (stat && !stat.isFile()) return;
    }
    const { stdout } = await exec(rtk, ['gain', '--daily', '--history', '--format', 'json'], {
      cwd: dir,
      env: { ...env, RTK_DB_PATH: database, RTK_SUPPRESS_HOOK_WARNING: '1', RTK_TELEMETRY_DISABLED: '1' },
      timeout: 4_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    const result: unknown = JSON.parse(stdout);
    if (!isObject(result) || !Array.isArray(result.daily)) return;
    const dateSet = new Set(dates);
    const remaining = new Set(dates);
    let netTokensSaved = 0;
    for (const entry of result.daily as unknown[]) {
      if (!isObject(entry) || typeof entry.date !== 'string' || !remaining.has(entry.date) || !count(entry.commands) ||
          !count(entry.input_tokens) || !count(entry.output_tokens)) continue;
      remaining.delete(entry.date);
      row.toolResults += entry.commands;
      netTokensSaved += entry.input_tokens - entry.output_tokens;
    }
    const oversizedExcluded = isObject(result.summary) && count(result.summary.oversized_excluded) ? result.summary.oversized_excluded : 0;
    if (oversizedExcluded > 0 && Array.isArray(result.commands)) {
      const seen = new Set<string>();
      let oversizedIncluded = 0;
      for (const entry of result.commands as unknown[]) {
        if (oversizedIncluded >= oversizedExcluded) break;
        if (!isObject(entry) || typeof entry.timestamp !== 'string' || !count(entry.input_tokens) || !count(entry.output_tokens)) continue;
        // Strictly above the headline cap so we never double-count commands already aggregated in `daily`.
        if (entry.input_tokens <= RTK_HEADLINE_INPUT_CAP_TOKENS) continue;
        if (!dateSet.has(entry.timestamp.slice(0, 10))) continue;
        const key = count(entry.id)
          ? `id:${entry.id}`
          : typeof entry.invocation_id === 'string' && entry.invocation_id
            ? `inv:${entry.invocation_id}`
            : '';
        if (key && seen.has(key)) continue;
        if (key) seen.add(key);
        oversizedIncluded += 1;
        row.toolResults += 1;
        netTokensSaved += entry.input_tokens - entry.output_tokens;
      }
    }
    row.shellEstimatedTokensSaved = Math.max(0, netTokensSaved);
  } catch {
    // Native counters remain available if the RTK database or backend cannot be opened.
  }
}

export async function getContextSavings({
  home = os.homedir(),
  workspace = process.cwd(),
  env = process.env,
  platform = process.platform,
  now = new Date(),
}: PathResolveOptions & { now?: Date } = {}): Promise<ContextSavingsReport> {
  const { canonical: { globalRoot } } = getClientPaths({ home, platform, env, workspace });
  const configPath = getContextConfigPath(globalRoot);
  const config = parseContextSettings(readTextIfFile(configPath), configPath);
  const dir = savingsDirectory(globalRoot);
  const dates = recentDays(now);
  const rtk = dir ? installedRtk(globalRoot, platform, process.arch, true) : null;
  const agents = await Promise.all(CONTEXT_CLIENTS.map(async (client): Promise<ContextAgentSavings> => {
    const row: ContextAgentSavings = { client, nativeBytesRemoved: 0, shellEstimatedTokensSaved: 0, toolResults: 0, provider: null };
    if (dir) dailyRecords(dir, dates, row);
    if (dir && rtk) await shellRecords(rtk, dir, dates, row, env);
    return row;
  }));
  return {
    enabled: config.enabled === true,
    collecting: config.enabled === true && config.metrics !== false,
    days: DAYS,
    agents,
  };
}
