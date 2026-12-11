import os from 'node:os';
import { redactSecrets } from '../core/redact.js';
import { listSessions, SESSION_CLIENTS } from '../core/sessions.js';
import type { SessionInfo, SessionsOptions } from '../types.js';
import { nameClients, oneLine, pickSessionClients, resolveRepoRoot, SESSION_LABELS } from './handoff.js';

/** The start of each id that is enough to tell it from the others. */
function shortIds(sessions: SessionInfo[]): string[] {
  const ids = sessions.map((s) => s.id);
  return ids.map((id) => {
    for (let length = 8; length < id.length; length += 1) {
      if (ids.filter((other) => other.startsWith(id.slice(0, length))).length === 1) return id.slice(0, length);
    }
    return id;
  });
}

/** List the sessions that can be handed over from this checkout, newest first. Sessions of other worktrees are left out. */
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
    const latestRequest = oneLine(redactSecrets(s.requests.at(-1) ?? ''), 160);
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
    const client = SESSION_CLIENTS.find((c) => c === s.client);
    const label = client ? SESSION_LABELS[client] : s.client;
    console.log(`  ${ids[i]}  ${label.padEnd(11)}  ${s.updatedAt.slice(0, 16).replace('T', ' ')} UTC${s.unfinished ? '  (stopped midway)' : ''}`);
    console.log(`  ${' '.repeat(ids[i]?.length ?? 8)}  ${s.title}`);
  });
  console.log(`\nContinue one of them with: onesetup switch <client> --session ${ids[0]}`);
  return sessions;
}
