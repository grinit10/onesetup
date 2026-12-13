/**
 * `onesetup handoff` — manages cross-agent handoff notes so you can stop working in one AI coding
 * tool (like Claude Code or Codex) and pick up seamlessly in another.
 *
 * Subcommands handled here:
 * - `status` (default): shows whether global (`~/.agents/memory/active-context.md`) and workspace
 *   (`<repo>/.agents/memory/local/HANDOFF.md`) handoff notes exist, and prints the workspace note.
 * - `capture`: reads a client's latest (or `--session <id>`) transcript, scrubs known secret formats,
 *   and writes a structured summary to `.agents/memory/local/HANDOFF.md`.
 * - `init`: creates a blank human-editable `HANDOFF.md` template (and `SESSION_LOG.md` if missing),
 *   archiving any active note first.
 * - `archive`: moves the active `HANDOFF.md` into `~/.agents/memory/handoffs/` and resets the
 *   workspace file to the idle template.
 *
 * Safety rules:
 * - Handoff notes are only written inside `repoRoot` (`assertResolvesInside`) with `0o600`
 *   permissions and are automatically added to `.agents/memory/local/.gitignore` so private
 *   transcript quotes are never committed to git.
 * - Hand-written notes (notes without an auto-capture mark) are archived before being replaced,
 *   and automatic capture (`--auto`) refuses to overwrite a hand-written note or run outside a repo.
 *
 * @example
 * ```ts
 * // Capture the latest Claude Code session into .agents/memory/local/HANDOFF.md
 * const res = runHandoff({ subcommand: 'capture', from: 'claude-code' });
 * ```
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addCaptureMark, dropStaleMark, readCaptureMark } from '../core/capture-mark.js';
import { atomicWriteFile, ensureDir, isSameLocation, normalizeEol, uniquePath } from '../core/fs-utils.js';
import { git } from '../core/git.js';
import { isInside } from '../core/names.js';
import { assertResolvesInside } from '../core/plan.js';
import { redactSecrets } from '../core/redact.js';
import { findLatestSession, findSessionsById, SESSION_CLIENTS, type SessionClient, type SessionSummary } from '../core/sessions.js';
import type { HandoffOptions, HandoffResult } from '../types.js';

/** Idle template written when a handoff is archived so hooks know there is no active handoff. */
const EMPTY_HANDOFF =
  '# Active Cross-Agent Handoff\n\n<!-- Populate when handing off in-progress work between agents. Leave template-only when idle. -->\n';

/** Human-friendly display names for each client whose session logs Onesetup can read. */
export const SESSION_LABELS: Record<SessionClient, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  copilot: 'Copilot',
  'gemini-cli': 'Gemini CLI',
  cursor: 'Cursor',
  hermes: 'Hermes',
  antigravity: 'Antigravity',
};

/**
 * Format a list of session client IDs as natural English with "or".
 *
 * @param clients - Client IDs to format.
 * @returns Formatted list, for example `"Claude Code, Codex, or Copilot"`.
 */
export const nameClients = (clients: readonly SessionClient[]): string =>
  new Intl.ListFormat('en', { type: 'disjunction' }).format(clients.map((c) => SESSION_LABELS[c]));

/** Clients that report every answer. The others cannot say which agent is asking, and one must not get its own note back. */
const AUTO_CAPTURE_CLIENTS = ['claude-code', 'codex'] as const satisfies readonly SessionClient[];

/**
 * Find the repository root for a command, even if invoked from a subfolder, so a handoff written
 * from a subdirectory is still found by session hooks running at the repo root.
 *
 * @param workspace - Current working directory or `--workspace` path.
 * @param home - User home directory (excluded so `~` itself is not treated as a git repo root).
 * @returns Resolved path to the repository root (preserving symlink spelling if `workspace` is inside it).
 */
export function resolveRepoRoot(workspace: string, home: string): string {
  const dir = path.resolve(workspace);
  if (fs.existsSync(path.join(dir, '.agents'))) return dir;
  const top = git(dir, 'rev-parse', '--show-toplevel');
  if (!top || isSameLocation(top, home)) return dir;
  // Git reports the real location. Agents record the path they were started with, so keep that one when it leads there.
  for (let d = dir; d !== path.dirname(d); d = path.dirname(d)) if (isSameLocation(d, top)) return d;
  return path.resolve(top);
}

/**
 * Shorten long text, keeping the start and the end: replies open with the result and close with what is next.
 *
 * @param text - Input text to trim if longer than `max`.
 * @param max - Maximum character budget.
 * @returns Original `text` or a clipped version with `[...]` in the middle.
 */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const tail = Math.floor(max / 3);
  // Cut at word boundaries so the middle marker never splits a word in half.
  const head = text.slice(0, max - tail).replace(/\s+\S*$/, '');
  return `${head}\n[...]\n${text.slice(-tail).replace(/^\S*\s+/, '')}`;
}

/** Collapse whitespace and clip text so it fits cleanly on a single bullet or heading line. */
export const oneLine = (text: string, max: number): string => clip(text, max).replace(/\s+/g, ' ').trim();
/** Format multi-line text as Markdown blockquotes (`> ...`). */
const quote = (text: string): string => text && text.split('\n').map((l) => `> ${l}`.trimEnd()).join('\n');
/** Return at most `max` non-empty lines, appending `"... and N more"` if truncated. */
const firstLines = (text: string, max: number): string[] => {
  const lines = text.split('\n').filter(Boolean);
  return lines.length > max ? [...lines.slice(0, max), `... and ${lines.length - max} more`] : lines;
};

/** The session hook passes on 5,000 characters of a note, including the mark at its end. */
const NOTE_ROOM = 4800;

/**
 * Divide spare room between texts that were cut. Short ones get all they need, and longer ones share the rest.
 *
 * @param texts - Full unclipped strings corresponding to `limits`.
 * @param limits - Base character limits for each string.
 * @param room - Extra characters left inside `NOTE_ROOM` after rendering at base limits.
 * @returns Expanded character limits for each item in `texts`.
 */
function widen(texts: string[], limits: number[], room: number): number[] {
  const out = [...limits];
  const cut = texts.map((text, i) => ({ i, need: text.length - limits[i]! })).filter((c) => c.need > 0).sort((a, b) => a.need - b.need);
  cut.forEach(({ i, need }, n) => {
    const share = Math.max(0, Math.min(need, Math.floor(room / (cut.length - n))));
    out[i] = out[i]! + share;
    room -= share;
  });
  return out;
}

/**
 * Render a Markdown handoff note from a captured session transcript.
 * The most useful parts (last agent, branch, latest request, progress/answer, todos, key files) come
 * first in case a downstream hook truncates long output.
 *
 * @param session - Parsed session summary from `core/sessions.ts`.
 * @param repoRoot - Repository root used to make file paths relative and read git status/branch.
 * @returns Redacted Markdown content sized to fit within `NOTE_ROOM`.
 */
function renderCapture(session: SessionSummary, repoRoot: string): string {
  const requests = session.requests.map(redactSecrets);
  const latest = requests.at(-1)!;
  const open = session.todos.filter((t) => !t.done);
  const done = session.todos.length - open.length;
  const replies = session.replies.map(redactSecrets);
  // A finished answer speaks for itself; interrupted work is better described by its last few updates.
  const progress = session.unfinished ? replies.slice(-4).map((r) => clip(r, 400)) : replies.slice(-1).map((r) => clip(r, 1500));
  const context = session.repliedTo && (session.unfinished || latest.length < 200) ? redactSecrets(session.repliedTo) : '';
  // The first request usually carries the goal and the constraints, so it stays however long the session was.
  const exchanges = requests.slice(0, -1).map((request, i) => ({
    request,
    // The last answer is quoted in full above when it matters.
    answer: context && i === requests.length - 2 ? '' : redactSecrets(session.answers[i] ?? ''),
  }));
  const earlier = exchanges.length > 5 ? [...exchanges.slice(0, 1), ...exchanges.slice(-4)] : exchanges;
  const files = session.files
    .filter((f) => isInside(f, repoRoot))
    .map((f) => path.relative(repoRoot, f).split(path.sep).join('/'))
    .reverse();
  const branch = git(repoRoot, 'branch', '--show-current');
  const status = firstLines(git(repoRoot, 'status', '--short'), 12);

  const section = (title: string, body: string): string[] => (body ? ['', `## ${title}`, body] : []);
  const bullets = (items: string[]): string => items.map((i) => `- ${i}`).join('\n');
  const render = (limits: number[]): string => [
    '# Active Cross-Agent Handoff',
    '',
    `- **Last Agent:** ${SESSION_LABELS[session.client]} (session ${session.id}, last active ${session.updatedAt || 'unknown'})`,
    ...(session.title ? [`- **Topic:** ${oneLine(redactSecrets(session.title), 160)}`] : []),
    ...(branch ? [`- **Branch:** ${branch}`] : []),
    `- **State:** ${session.unfinished ? 'the agent stopped before finishing the latest request' : 'the agent answered the latest request'}`,
    '',
    'Captured automatically. Quoted text records the earlier session; check it against the code before relying on it.',
    ...section('Latest request', quote(clip(latest, limits[0]!))),
    ...section('The message that request answered', quote(clip(context, 900))),
    ...section(session.unfinished ? 'Progress since then' : 'The answer', progress.map(quote).join('\n\n')),
    ...section('Remaining / Next Steps', bullets([...open.slice(0, 8).map((t) => oneLine(redactSecrets(t.text), 140)), ...(open.length > 0 && done > 0 ? [`(${done} earlier steps are done)`] : [])])),
    ...section('Key Files', bullets(firstLines(files.join('\n'), 12))),
    ...section('Earlier requests', earlier.map((e, i) => [`- ${oneLine(e.request, limits[i + 1]!)}`, ...(e.answer ? [`  - Answer: ${oneLine(e.answer, 200)}`] : [])].join('\n')).join('\n')),
    ...section('Uncommitted changes', status.length > 0 ? ['```', ...status, '```'].join('\n') : ''),
    '',
  ].join('\n');
  // Rules are usually in the user's own words, so requests get all the room that the rest of the note leaves.
  const asked = [latest, ...earlier.map((e) => e.request)];
  const limits = asked.map((_, i) => (i === 0 ? 700 : 240));
  return render(widen(asked, limits, NOTE_ROOM - render(limits).length));
}

/** The note in use, or an empty string when there is none or only the template. */
function readActive(handoffPath: string): string {
  const content = fs.existsSync(handoffPath) ? fs.readFileSync(handoffPath, 'utf8') : '';
  return normalizeEol(content).trim() === EMPTY_HANDOFF.trim() ? '' : content.trim() && content;
}

/** Copy the active handoff to the archive under a name that is not taken, or return null if it is idle. */
function archiveActive(handoffPath: string, archiveDir: string, slug: string): string | null {
  const content = readActive(handoffPath);
  if (!content) return null;
  const safeSlug = slug.replace(/[^a-zA-Z0-9_-]/g, '-') || 'session';
  ensureDir(archiveDir);
  const dest = uniquePath(archiveDir, `${new Date().toISOString().slice(0, 10)}-${safeSlug}`, '.md');
  fs.writeFileSync(dest, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  return dest;
}

/** An agent that writes its own note says a few more words afterwards, so its session looks slightly newer. */
const NOTE_GRACE_MS = 15 * 60_000;

/** Like `HandoffOptions`, with what `onesetup switch` needs on top. */
interface InternalOptions extends HandoffOptions {
  sources?: readonly SessionClient[];
  /** Keep a note written by hand when the session has not moved on since. */
  preferOwnNote?: boolean;
  /** Use this text instead of reading a session. */
  note?: string;
}

/**
 * Resolve which session clients a `--from` flag refers to (supporting shortcuts like `claude` and
 * `gemini`, or `auto` for the default list).
 *
 * @param from - Value passed to `--from` (for example `'auto'`, `'claude'`, `'codex'`).
 * @param all - Fallback list when `from === 'auto'`.
 * @returns Matching client IDs to inspect.
 * @throws When `from` is not `'auto'` or a recognized client name/alias.
 */
export function pickSessionClients(from: string, all: readonly SessionClient[] = SESSION_CLIENTS): readonly SessionClient[] {
  const alias = { claude: 'claude-code', gemini: 'gemini-cli', agy: 'antigravity' }[from] ?? from;
  const picked = SESSION_CLIENTS.find((c) => c === alias);
  if (!picked && from !== 'auto') throw new Error(`Cannot capture from "${from}". Expected ${new Intl.ListFormat('en', { type: 'disjunction' }).format(['auto', ...SESSION_CLIENTS])}.`);
  return picked ? [picked] : all;
}

/**
 * Look up a single session by an ID prefix (at least 4 characters), failing clearly if none or
 * multiple sessions match.
 *
 * @param id - Full or partial session ID (at least 4 characters).
 * @param from - Client filter (`'auto'` or a client name).
 * @param lookup - Repository root, home folder, and environment variables for session discovery.
 * @returns The single matching `SessionSummary`.
 * @throws When `id` is too short, ambiguous, or not found in `lookup.root`.
 */
function chooseSession(id: string, from: string, lookup: { root: string; home: string; env: NodeJS.ProcessEnv }): SessionSummary {
  const found = id.length < 4 ? [] : findSessionsById(id, pickSessionClients(from), lookup);
  const list = 'Run "onesetup handoff sessions" to list them.';
  if (id.length < 4) throw new Error(`Give at least 4 characters of the session id. ${list}`);
  if (found.length > 1) throw new Error(`"${id}" matches ${found.length} sessions: ${found.map((s) => s.id).join(', ')}.`);
  if (!found[0]) throw new Error(`No session "${id}" in ${lookup.root}. ${list}`);
  return found[0];
}

/**
 * Run a `onesetup handoff` subcommand (`status`, `capture`, `init`, or `archive`).
 *
 * @param options - Subcommand name, source client/session filters, dry-run flag, and workspace paths.
 * @returns Paths, note content, archive path (if any), capture outcome, and matched session metadata.
 * @throws When an unknown subcommand is given, a requested session cannot be found, or a supplied `note` is empty.
 *
 * @example
 * ```ts
 * // Archive the current handoff after finishing work
 * runHandoff({ subcommand: 'archive', slug: 'auth-fix' });
 * ```
 */
export function runHandoff({
  subcommand = 'status',
  slug = 'session',
  from = 'auto',
  session: sessionId = '',
  dryRun = false,
  auto = false,
  home = os.homedir(),
  env = process.env,
  workspace = process.cwd(),
  quiet = false,
  sources = SESSION_CLIENTS,
  preferOwnNote = false,
  note,
}: InternalOptions = {}): HandoffResult {
  const repoRoot = resolveRepoRoot(workspace, home);
  const localDir = path.join(repoRoot, '.agents', 'memory', 'local');
  const handoffPath = path.join(localDir, 'HANDOFF.md');
  const sessionLogPath = path.join(localDir, 'SESSION_LOG.md');
  const globalActivePath = path.join(home, '.agents', 'memory', 'active-context.md');
  const archiveDir = path.join(home, '.agents', 'memory', 'handoffs');
  const log = (message: string): void => {
    if (!quiet) console.log(message);
  };
  /** Handoffs can quote private work, so they are only written inside the repository and kept out of git. */
  const writeActive = (content: string): void => {
    assertResolvesInside(handoffPath, repoRoot);
    atomicWriteFile(handoffPath, content, 0o600);
    const inGit = fs.existsSync(path.join(repoRoot, '.git')) || git(repoRoot, 'rev-parse', '--git-dir') !== '';
    if (inGit && !git(repoRoot, 'check-ignore', '--', handoffPath)) {
      const ignoreFile = path.join(localDir, '.gitignore');
      assertResolvesInside(ignoreFile, repoRoot);
      atomicWriteFile(ignoreFile, '*\n');
    }
  };

  if (subcommand === 'capture') {
    const clients = pickSessionClients(from, auto ? AUTO_CAPTURE_CLIENTS : sources);
    const active = readActive(handoffPath);
    const mark = readCaptureMark(active);
    /** Replace the note. An untouched captured one can be captured again, so only notes someone worked on are archived. */
    const replace = (content: string): string | null => {
      const archivedTo = mark ? null : archiveActive(handoffPath, archiveDir, `${path.basename(repoRoot)}-replaced`);
      if (archivedTo) log(`The existing handoff was archived to ${archivedTo}`);
      writeActive(content);
      return archivedTo;
    };
    if (note !== undefined) {
      if (!note.trim()) throw new Error('The handoff note is empty.');
      const content = dropStaleMark(note);
      if (normalizeEol(active).trim() === content.trim()) return { handoffPath, content: active, outcome: 'kept' };
      return { handoffPath, archivedTo: replace(content), content, outcome: 'captured' };
    }
    // Automatic capture runs in every repository an agent is used in, so it stays out of folders that are not one.
    const isRepo = !isSameLocation(repoRoot, home) && ['.agents', '.git'].some((name) => fs.existsSync(path.join(repoRoot, name)));
    if (auto && (!isRepo || (active && !mark))) return { handoffPath, content: active, outcome: 'kept' };

    const lookup = { root: repoRoot, home, env };
    const found = sessionId ? chooseSession(sessionId, from, lookup) : findLatestSession(clients, lookup);
    if (!found) {
      if (auto || preferOwnNote) return { handoffPath, content: active, outcome: 'no-session' };
      throw new Error(`No ${nameClients(clients)} session found for ${repoRoot}.`);
    }
    const session = { client: found.client, id: found.id, updatedAt: found.updatedAt };
    if (auto && mark && mark.at >= found.updatedAt) return { handoffPath, content: active, outcome: 'kept', session };
    if (preferOwnNote && !sessionId && active && !mark && fs.statSync(handoffPath).mtimeMs + NOTE_GRACE_MS >= Date.parse(found.updatedAt)) {
      return { handoffPath, content: active, outcome: 'kept', session };
    }

    // Choosing a session is a decision that automatic capture must not undo with a more recent one.
    const at = sessionId ? new Date().toISOString() : found.updatedAt;
    const content = addCaptureMark(renderCapture(found, repoRoot), { auto, client: found.client, at });
    if (dryRun) {
      log(content);
      return { handoffPath, content, outcome: 'captured', session };
    }
    const archivedTo = replace(content);
    log(`Captured the ${sessionId ? '' : 'latest '}${SESSION_LABELS[found.client]} session in ${handoffPath}`);
    log('Known credential formats were removed, but read the note before sharing it.');
    return { handoffPath, archivedTo, content, outcome: 'captured', session };
  }

  if (subcommand === 'init') {
    const archivedTo = archiveActive(handoffPath, archiveDir, `${path.basename(repoRoot)}-replaced`);
    if (archivedTo) log(`The existing handoff was archived to ${archivedTo}`);
    const content = [
      '# Active Cross-Agent Handoff',
      '',
      `- **Timestamp:** ${new Date().toISOString()}`,
      '- **Last Agent:** <antigravity | claude | codex | cursor>',
      `- **Branch:** ${git(repoRoot, 'branch', '--show-current') || 'unknown'}`,
      '- **Goal:** <1-2 sentence objective>',
      '',
      '## Completed',
      '- ',
      '',
      '## Remaining / Next Steps',
      '1. ',
      '',
      '## Key Files',
      '- ',
      '',
      '## Open Risks / Blockers',
      '- None',
      '',
      '<!-- Recent git context at init:',
      git(repoRoot, 'status', '-sb'),
      git(repoRoot, 'log', '-n', '3', '--oneline'),
      '-->',
      '',
    ].join('\n');
    writeActive(content);
    if (!fs.existsSync(sessionLogPath)) {
      assertResolvesInside(sessionLogPath, repoRoot);
      atomicWriteFile(sessionLogPath, '# Session Log\n\n', 0o600);
    }
    log(`Initialized handoff at ${handoffPath}`);
    return { handoffPath, archivedTo };
  }

  if (subcommand === 'archive') {
    const archivedTo = archiveActive(handoffPath, archiveDir, slug);
    if (!archivedTo) {
      log('No active HANDOFF.md to archive.');
      return { archivedTo: null };
    }
    writeActive(EMPTY_HANDOFF);
    log(`Archived handoff to ${archivedTo} and reset ${handoffPath}`);
    return { archivedTo };
  }

  if (subcommand !== 'status') {
    throw new Error(`Unknown handoff subcommand "${subcommand}". Expected status, sessions, capture, auto, init, or archive.`);
  }

  const globalContent = fs.existsSync(globalActivePath) ? fs.readFileSync(globalActivePath, 'utf8').trim() : '';
  const wsContent = fs.existsSync(handoffPath) ? fs.readFileSync(handoffPath, 'utf8').trim() : '';
  log('=== Cross-Agent Handoff Status ===');
  log(`Global active-context (${globalActivePath}): ${globalContent ? 'present' : 'missing'}`);
  log(`Workspace HANDOFF.md (${handoffPath}): ${wsContent ? 'present' : 'missing'}`);
  if (wsContent) log('\n' + wsContent);
  return { globalActivePath, handoffPath, globalContent, wsContent };
}
