/**
 * `onesetup handoff sessions` (and `onesetup sessions`) — lists recent AI agent sessions found for
 * the current repository, newest first, so you can pick a specific `--session <id>` when handing
 * off or switching clients.
 *
 * What it reads:
 * - Uses `core/sessions.ts` to inspect local transcripts from supported clients (`claude-code`,
 *   `codex`, `copilot`, `gemini-cli`, `cursor`, `hermes`) for the resolved repository root.
 * - Sessions belonging to other git worktrees are excluded so you only see sessions for this checkout.
 *
 * Safety rules:
 * - Strictly read-only.
 * - Scrubs known secret patterns (`redactSecrets`) before displaying titles or latest requests.
 *
 * @example
 * ```ts
 * const list = runSessions({ from: 'claude', limit: 5 });
 * // Returns [{ client: 'claude-code', id: '...', updatedAt: '...', title: '...', ... }]
 * ```
 */
import os from 'node:os';
import { redactSecrets } from '../core/redact.js';
import { listSessions, type SessionClient } from '../core/sessions.js';
import type { SessionInfo, SessionsOptions } from '../types.js';
import { nameClients, oneLine, pickSessionClients, resolveRepoRoot, SESSION_LABELS } from './handoff.js';

/**
 * Compute the shortest unique prefix (starting at 8 characters) for each session ID so the printed
 * list is compact while still unambiguous for `onesetup switch --session <id>`.
 *
 * @param sessions - Sessions returned by `listSessions`.
 * @returns Prefix strings aligned by index with `sessions`.
 */
function shortIds(sessions: SessionInfo[]): string[] {
  const ids = sessions.map((s) => s.id);
  return ids.map((id) => {
    for (let length = 8; length < id.length; length += 1) {
      if (ids.filter((other) => other.startsWith(id.slice(0, length))).length === 1) return id.slice(0, length);
    }
    return id;
  });
}

/**
 * List the sessions that can be handed over from this checkout, newest first.
 * Sessions of other worktrees are left out.
 *
 * @param options - Optional client filter (`--from`), max result count (`--limit`), workspace/home/env overrides, and `quiet` flag.
 * @returns Redacted session summaries ordered from most recent to oldest.
 */
export function runSessions({
  from = 'auto',
  limit = 10,
  home = os.homedir(),
  env = process.env,
  workspace = process.cwd(),
  quiet = false,
}: SessionsOptions = {}): SessionInfo[] {
  const root = resolveRepoRoot(workspace, home);
  const clients = pickSessionClients(from);
  const sessions = listSessions(clients, { root, home, env }, limit).map((s): SessionInfo => {
    const latestRequest = oneLine(redactSecrets(s.requests.at(-1)!), 160);
    return { client: s.client, id: s.id, updatedAt: s.updatedAt, title: s.title ? oneLine(redactSecrets(s.title), 100) : latestRequest, latestRequest, unfinished: s.unfinished };
  });
  if (quiet) return sessions;

  if (sessions.length === 0) {
    console.log(`No ${nameClients(clients)} sessions found for ${root}.`);
    return sessions;
  }
  const ids = shortIds(sessions);
  console.log(`Sessions in ${root}, newest first:\n`);
  sessions.forEach((s, i) => {
    const label = SESSION_LABELS[s.client as SessionClient];
    console.log(`  ${ids[i]!}  ${label.padEnd(11)}  ${s.updatedAt.slice(0, 16).replace('T', ' ')} UTC${s.unfinished ? '  (stopped midway)' : ''}`);
    console.log(`  ${' '.repeat(ids[i]!.length)}  ${s.title}`);
  });
  console.log(`\nContinue one of them with: onesetup switch <client> --session ${ids[0]}`);
  return sessions;
}
