/**
 * @module core/sessions
 *
 * Finds and reads past AI coding sessions from 7 different clients so `handoff` and `switch` can
 * summarize what you were working on.
 *
 * Supported session stores:
 * - Claude Code (`~/.claude/projects/.../*.jsonl`)
 * - Codex (`~/.codex/sessions/YYYY/MM/DD/*.jsonl` and compressed `.jsonl.zst`)
 * - GitHub Copilot CLI (`~/.copilot/session-state/<id>/events.jsonl`)
 * - Gemini CLI (`~/.gemini/tmp/<project>/chats/session-*.jsonl` or `.json`)
 * - Cursor (`~/.cursor/projects/.../agent-transcripts/`)
 * - Hermes Agent (`$HERMES_HOME/state.db` and `profiles/<profile>/state.db` opened read-only via SQLite)
 * - Antigravity (`~/.gemini/antigravity/conversations/<id>.db`, SQLite with protobuf steps, read-only)
 *
 * How it works:
 * - Each client reader feeds its events into a shared {@link Collector} helper that extracts user requests,
 *   agent replies, what the agent said right before the latest request (`repliedTo`), whether the agent
 *   stopped mid-task (`unfinished`), todo checklists, and edited files.
 * - {@link listSessions}, {@link findLatestSession}, and {@link findSessionsById} check both the given
 *   workspace path and its real symlink-resolved path, remove duplicates, and sort newest-first.
 *
 * Safety & privacy rules:
 * - Returned {@link SessionSummary} text is raw and NOT redacted here; callers that write handoffs or show
 *   summaries must redact secrets first.
 * - {@link belongsTo} skips nested `.git` repos and `.claude/worktrees` inside `root` so sessions from
 *   submodules or worktrees do not leak into the parent repository's history.
 * - JSONL files are streamed line by line and skip broken trailing lines, because an active agent might
 *   still be writing to the file.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { isDirectory, isSameLocation, realLocation } from './fs-utils.js';
import { isObject, type JsonObject } from './jsonc.js';
import { isInside } from './names.js';
import { resolveAgentHomes, resolveAntigravityConversations, resolveHermesHome } from './paths.js';
import { pick, pickNumber, pickText } from './protobuf.js';
import { withDb } from './sqlite.js';

/** Clients whose local conversation history Onesetup knows how to read. */
export const SESSION_CLIENTS = ['claude-code', 'codex', 'copilot', 'gemini-cli', 'cursor', 'hermes', 'antigravity'] as const;
/** Any client ID supported by session discovery and parsing. */
export type SessionClient = (typeof SESSION_CLIENTS)[number];

/** Summary of one past conversation, used to build cross-agent handoffs. Text is raw and not yet redacted. */
export interface SessionSummary {
  /** Which AI client created this session. */
  client: SessionClient;
  /** Client-native session ID (for example, a UUID, filename stem, or Hermes database session ID). */
  id: string;
  /** ISO timestamp of the last recorded message, or the file's modified time when messages have no timestamp. */
  updatedAt: string;
  /** Session title set by the client or user, or `null` if none. */
  title: string | null;
  /** Cleaned user prompts in chronological order (oldest first). */
  requests: string[];
  /** Final reply for each corresponding entry in `requests` (or `null` if the agent has not answered it yet). */
  answers: Array<string | null>;
  /** What the agent had just said before the latest user request arrived (often what "fix that" refers to). */
  repliedTo: string | null;
  /** Everything the agent said after the latest user request, oldest first. */
  replies: string[];
  /** `true` if the agent ran tools after its last reply, stopped on commentary, or never answered the last request. */
  unfinished: boolean;
  /** Most recent todo/plan items reported by the agent (cancelled items omitted). */
  todos: Array<{ text: string; done: boolean }>;
  /** Absolute paths of files edited during the session, ordered so the most recently touched file is last. */
  files: string[];
}

/** Inputs needed to find local session files for a project folder. */
export interface SessionLookup {
  /** Repository root folder to match sessions against. */
  root: string;
  /** User home directory where client session folders live. */
  home: string;
  /** Environment variables (checked for `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME`, `COPILOT_HOME`, `HERMES_HOME`). */
  env: NodeJS.ProcessEnv;
}

/** Read 1 MiB at a time when scanning JSONL transcripts so huge sessions do not load into RAM all at once. */
const CHUNK = 1 << 20;

/**
 * Checks whether a session's working directory (`cwd`) belongs to `root` directly, rather than to a nested
 * git repository or a `.claude/worktrees` checkout inside `root`.
 *
 * @param cwd - Working directory recorded in the session.
 * @param root - Target repository root folder.
 * @returns `true` if `cwd` is inside `root` without crossing an intermediate `.git` or `.claude/worktrees` folder.
 */
function belongsTo(cwd: string, root: string): boolean {
  if (!isInside(cwd, root)) return false;
  for (let dir = path.resolve(cwd); !isSameLocation(dir, root); dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return false;
    // Claude Code keeps its worktrees here, and removes them when they are done.
    if (path.basename(dir) === 'worktrees' && path.basename(path.dirname(dir)) === '.claude') return false;
  }
  return true;
}

/**
 * Yields lines from a UTF-8 file in 1 MiB chunks using `StringDecoder` so multi-byte characters split across
 * chunk boundaries are decoded cleanly.
 *
 * @param filePath - Path to a plain-text `.jsonl` file.
 * @yields Individual lines split on `\n`.
 */
function* plainLines(filePath: string): Generator<string> {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(CHUNK);
    const decoder = new StringDecoder('utf8');
    let rest: string[] = [];
    for (let size = fs.readSync(fd, buffer); size > 0; size = fs.readSync(fd, buffer)) {
      const parts = decoder.write(buffer.subarray(0, size)).split('\n');
      const last = parts.pop()!;
      for (const part of parts) {
        yield rest.join('') + part;
        rest = [];
      }
      rest.push(last);
    }
    yield rest.join('');
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Streams parsed JSON objects from a `.jsonl` or zstd-compressed `.jsonl.zst` session file.
 * Blank or unparseable lines are skipped (the final line may be half-written if the agent is still running).
 *
 * @param filePath - Path to the `.jsonl` or `.jsonl.zst` file.
 * @yields Parsed JSON objects from valid lines.
 */
function* records(filePath: string): Generator<JsonObject> {
  const lines = filePath.endsWith('.zst') ? zlib.zstdDecompressSync(fs.readFileSync(filePath)).toString('utf8').split('\n') : plainLines(filePath);
  for (const line of lines) {
    if (!line.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (isObject(value)) yield value;
  }
}

/** Sorts file paths from newest to oldest `mtimeMs` (missing files sort to the end). */
function newestFirst(files: string[]): string[] {
  return files
    .map((file) => ({ file, time: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.time - a.time)
    .map((f) => f.file);
}

/** Returns names of immediate subdirectories inside `dir`, or `[]` if `dir` does not exist. */
function subdirs(dir: string): string[] {
  if (!isDirectory(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
}

/**
 * Extracts what the user actually typed by stripping injected editor/client wrappers such as
 * `<system-reminder>`, `<environment_context>`, `<heartbeat>`, `<instructions>`, `<pasted_content>` tags,
 * and boilerplate `AGENTS.md` / interruption / caveat banners.
 *
 * @example
 * userText('<system-reminder>Secret rules</system-reminder>\nFix the login test');
 * // Returns: 'Fix the login test'
 *
 * @param raw - Raw user message string from a session transcript.
 * @returns Cleaned user prompt, or `''` if nothing real remains.
 */
export function userText(raw: string): string {
  const text = raw
    .replace(/<\/?pasted_content\b[^>]*>/g, '')
    // Strip multi-word/hyphenated/underscored XML context blocks (e.g., <environment_context>, <ide_opened_file>, <heartbeat>, <instructions>).
    .replace(/<([a-z]+(?:[-_][a-z0-9]+)+|heartbeat|instructions)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .trim();
  return /^(?:# AGENTS\.md instructions|\[Request interrupted|Caveat: The messages below)/.test(text) ? '' : text;
}

/** Returns `value` if it is a string, otherwise `''`. */
const asText = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Turns a message `content` field (either a plain string or an array of block objects) into an array of objects. */
function textBlocks(content: unknown): JsonObject[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content.filter(isObject) : [];
}

/** Joins all non-empty `text` fields from a string or block-array `content` value. */
const textOf = (content: unknown): string => textBlocks(content).map((b) => asText(b.text)).filter(Boolean).join('\n');

/**
 * Shared builder that collects requests, per-request answers, the latest reply trail,
 * whether work is unfinished, todo items, and edited files across any client's transcript format.
 */
class Collector {
  private readonly requests: string[] = [];
  private readonly answers: Array<string | null> = [];
  /** Map used as a move-to-back set so re-editing a file places it at the end (most recent). */
  private readonly files = new Map<string, true>();
  private repliedTo: string | null = null;
  private replies: string[] = [];
  private unfinished = false;
  /** Latest checklist reported by the agent. */
  todos: SessionSummary['todos'] = [];
  /** Session title if provided by the client. */
  title: string | null = null;
  /** Latest ISO timestamp seen in the transcript. */
  updatedAt = '';

  constructor(private readonly cwd: string) {}

  /**
   * Records a user prompt after stripping injected scaffolding with {@link userText}.
   * Saves the previous turn's final reply into `answers` and marks the session `unfinished` until the agent replies.
   */
  request(raw: string): void {
    const text = userText(raw);
    if (!text) return;
    if (this.requests.length > 0) this.answers.push(this.replies.at(-1) ?? null);
    this.requests.push(text);
    // Two requests in a row answer the same message.
    this.repliedTo = this.replies.at(-1) ?? this.repliedTo;
    this.replies = [];
    this.unfinished = true;
  }

  /** Records a non-empty assistant message and marks the turn answered (`unfinished = false`). */
  reply(raw: string): void {
    if (!raw.trim()) return;
    this.replies.push(raw.trim());
    this.unfinished = false;
  }

  /** Marks that the agent started tool calls or interim commentary after its last reply. */
  working(): void {
    this.unfinished = true;
  }

  /** Records an edited file path (resolved relative to `cwd`) and moves it to the end if already seen. */
  file(name: string): void {
    if (!name) return;
    const full = path.resolve(this.cwd, name);
    this.files.delete(full);
    this.files.set(full, true);
  }

  /** Replaces the current checklist from a client's todo tool array, skipping cancelled items. */
  setTodos(items: unknown, textKey: string): void {
    if (!Array.isArray(items)) return;
    this.todos = items
      .filter(isObject)
      .filter((t) => t.status !== 'cancelled')
      .map((t) => ({ text: asText(t[textKey]), done: t.status === 'completed' }))
      .filter((t) => t.text);
  }

  /**
   * Builds the final {@link SessionSummary}, or returns `null` if the session never had a real user prompt.
   */
  finish(client: SessionClient, id: string): SessionSummary | null {
    // Sessions without a request from a person are automations or were never used.
    if (this.requests.length === 0) return null;
    const { requests, repliedTo, replies, unfinished, todos, title, updatedAt } = this;
    return { client, id, updatedAt, title, requests, answers: [...this.answers, replies.at(-1) ?? null], repliedTo, replies, unfinished, todos, files: [...this.files.keys()] };
  }
}

/**
 * Reads a Claude Code `.jsonl` transcript if its `cwd` belongs to `root`.
 * Ignores sidechain branches, compacted summaries, automated prompts, and synthetic/API-error turns.
 */
function readClaudeSession(filePath: string, root: string): SessionSummary | null {
  let out: Collector | null = null;
  let title: string | null = null;
  for (const r of records(filePath)) {
    if (r.type === 'ai-title' && typeof r.aiTitle === 'string') title = r.aiTitle;
    if (r.type === 'custom-title' && typeof r.customTitle === 'string') title = r.customTitle;
    if ((r.type !== 'user' && r.type !== 'assistant') || !isObject(r.message)) continue;
    if (!out) {
      // Folder names are a lossy version of the path, so the session itself decides where it belongs.
      const cwd = asText(r.cwd);
      if (!cwd || !belongsTo(cwd, root)) return null;
      out = new Collector(cwd);
    }
    if (r.isSidechain === true || r.isMeta === true || r.isCompactSummary === true) continue;
    out.updatedAt = asText(r.timestamp) || out.updatedAt;
    const blocks = textBlocks(r.message.content);
    if (r.type === 'user') {
      if (isObject(r.origin) && r.origin.kind !== undefined && r.origin.kind !== 'human') continue;
      const text = blocks.filter((b) => b.type === 'text').map((b) => asText(b.text));
      out.request(text.join('\n'));
      continue;
    }
    // Usage-limit and API errors are stored as assistant messages.
    if (r.isApiErrorMessage === true || r.message.model === '<synthetic>') continue;
    for (const b of blocks) {
      if (b.type === 'text') out.reply(asText(b.text));
      if (b.type !== 'tool_use' || !isObject(b.input)) continue;
      out.working();
      if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(asText(b.name))) out.file(asText(b.input.file_path ?? b.input.notebook_path));
      if (b.name === 'TodoWrite') out.setTodos(b.input.todos, 'content');
    }
  }
  if (!out) return null;
  out.title = title;
  return out.finish('claude-code', path.basename(filePath, '.jsonl'));
}

/** Finds candidate Claude Code `.jsonl` files whose folder name starts with the slugified `root` prefix. */
function claudeFiles({ root, home, env }: SessionLookup): string[] {
  const projects = path.join(resolveAgentHomes({ home, env }).claudeHome, 'projects');
  // Long names are shortened and get a suffix, so compare only the start.
  const prefix = path.resolve(root).replace(/[^a-zA-Z0-9]/g, '-').slice(0, 200).toLowerCase();
  return subdirs(projects)
    .filter((name) => name.toLowerCase().startsWith(prefix))
    .flatMap((name) => {
      const dir = path.join(projects, name);
      return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f));
    });
}

/** Matches file paths in `apply_patch` headers (`*** Update File: ...`, `*** Add File: ...`, `*** Delete File: ...`). */
const PATCH_FILE = /\*\*\* (?:Update|Add|Delete) File: (.+?)(?=\\n|\\r|\r|\n|$)/g;

/**
 * Extracts only actual human-typed pieces of a Codex user message using `content_item_kinds`,
 * dropping heartbeat or system-injected items.
 */
function codexUserText(payload: JsonObject): string {
  const kinds = Object.values(payload).find((v): v is JsonObject => isObject(v) && Array.isArray(v.content_item_kinds))?.content_item_kinds;
  return textBlocks(payload.content)
    .filter((_, i) => {
      const kind: unknown = Array.isArray(kinds) ? kinds[i] : undefined;
      return typeof kind !== 'string' || (kind.startsWith('user.') && kind !== 'user.heartbeat');
    })
    .map((b) => userText(asText(b.text)))
    .filter(Boolean)
    .join('\n');
}

/**
 * Reads a Codex `.jsonl` or `.jsonl.zst` session file, skipping subagent sessions (`isObject(p.source)`).
 */
function readCodexSession(filePath: string, root: string): SessionSummary | null {
  let out: Collector | null = null;
  let id = '';
  for (const r of records(filePath)) {
    const p = r.payload;
    if (!isObject(p)) continue;
    if (!out) {
      if (r.type !== 'session_meta') continue;
      // Subagent sessions record their parent in an object instead of naming a surface.
      const cwd = asText(p.cwd);
      if (!cwd || !belongsTo(cwd, root) || isObject(p.source)) return null;
      out = new Collector(cwd);
      id = asText(p.id);
      continue;
    }
    if (r.type === 'response_item' && p.type === 'message') {
      out.updatedAt = asText(r.timestamp) || out.updatedAt;
      if (p.role === 'user') out.request(codexUserText(p));
      if (p.role === 'assistant') {
        out.reply(textBlocks(p.content).map((b) => asText(b.text)).join('\n'));
        if (p.phase === 'commentary') out.working();
      }
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
      out.updatedAt = asText(r.timestamp) || out.updatedAt;
      out.working();
      const input = asText(p.input) || asText(p.arguments);
      for (const m of input.matchAll(PATCH_FILE)) out.file(m[1]!.replace(/\\\\/g, '\\'));
      if (p.name === 'update_plan') {
        try {
          const args: unknown = JSON.parse(input);
          if (isObject(args)) out.setTodos(args.plan, 'step');
        } catch {
          // An incomplete call has no usable plan.
        }
      }
    } else if (p.type === 'item_completed' && isObject(p.item) && p.item.type === 'FileChange' && isObject(p.item.changes)) {
      for (const file of Object.keys(p.item.changes)) out.file(file);
    }
  }
  return out?.finish('codex', id) ?? null;
}

/** Compressed sessions have to be unpacked to see where they belong, so only look at recent ones. */
const MAX_COMPRESSED = 200;

/**
 * Lists Codex session files under `~/.codex/sessions/YYYY/MM/DD/` from newest to oldest,
 * capping compressed `.jsonl.zst` archives at {@link MAX_COMPRESSED} when Node supports zstd decompression.
 */
function codexFiles({ home, env }: SessionLookup): string[] {
  const base = path.join(resolveAgentHomes({ home, env }).codexHome, 'sessions');
  const files = subdirs(base).flatMap((y) =>
    subdirs(path.join(base, y)).flatMap((m) =>
      subdirs(path.join(base, y, m)).flatMap((d) => {
        const dir = path.join(base, y, m, d);
        return fs.readdirSync(dir).map((f) => path.join(dir, f));
      })
    )
  );
  // Older Node.js versions cannot read zstd, which Codex uses for sessions it has put away.
  const canUnpack = typeof (zlib as Partial<typeof zlib>).zstdDecompressSync === 'function';
  let compressed = 0;
  return newestFirst(files.filter((file) => file.endsWith('.jsonl') || (canUnpack && file.endsWith('.jsonl.zst'))))
    .filter((file) => file.endsWith('.jsonl') || compressed++ < MAX_COMPRESSED);
}

/**
 * GitHub Copilot CLI: `~/.copilot/session-state/<id>/events.jsonl`. The events are described by the types in
 * https://github.com/github/copilot-sdk (nodejs/src/generated/session-events.ts).
 */
function copilotFiles({ home, env }: SessionLookup): string[] {
  const base = path.join(resolveAgentHomes({ home, env }).copilotHome, 'session-state');
  return newestFirst(subdirs(base).map((id) => path.join(base, id, 'events.jsonl')).filter((file) => fs.existsSync(file)));
}

/** Subset of Copilot event types needed to rebuild the conversation summary. */
const COPILOT_EVENTS = new Set(['session.start', 'session.title_changed', 'user.message', 'assistant.message', 'tool.execution_start', 'abort']);
/** Source prefixes for messages Copilot sends as if they came from the user (such as skill text or autopilot nudges). */
const COPILOT_INJECTED = /^(?:skill|agent|system|autopilot)\b/;

/**
 * Reads a GitHub Copilot CLI `events.jsonl` file, rolling back rewound snapshots (`session.snapshot_rewind`)
 * and ignoring subagent events, checkpoints, and agent-injected user messages.
 */
function readCopilotSession(filePath: string, root: string): SessionSummary | null {
  let cwd = '';
  let events: Array<{ id: string; event: JsonObject | null }> = [];
  for (const r of records(filePath)) {
    const data = isObject(r.data) ? r.data : {};
    if (r.type === 'session.start' && !cwd) {
      cwd = isObject(data.context) ? asText(data.context.cwd) : '';
      if (!cwd || !belongsTo(cwd, root)) return null;
    }
    if (r.type === 'session.snapshot_rewind') {
      // The user went back to an earlier point, so what came after it no longer counts.
      const listed = Array.isArray(data.eventIds) ? new Set(data.eventIds) : null;
      const from = events.findIndex((e) => e.id === data.upToEventId);
      if (listed) events = events.filter((e) => !listed.has(e.id));
      else if (from >= 0) events = events.slice(0, from);
      continue;
    }
    // Events of subagents, and copies that were saved to restore a session, are not part of the conversation.
    const own = !r.agentId && !data.parentToolCallId && r.checkpoint !== true;
    events.push({ id: asText(r.id), event: own && COPILOT_EVENTS.has(asText(r.type)) ? r : null });
  }
  if (!cwd) return null;

  const out = new Collector(cwd);
  for (const { event } of events) {
    if (!event) continue;
    const data = isObject(event.data) ? event.data : {};
    if (event.type === 'session.title_changed') {
      out.title = asText(data.title) || out.title;
      continue;
    }
    if (event.type !== 'session.start') out.updatedAt = asText(event.timestamp) || out.updatedAt;
    if (event.type === 'user.message') {
      if (data.agentAuthored === true || data.isAutopilotContinuation === true || COPILOT_INJECTED.test(asText(data.source))) continue;
      out.request(asText(data.content));
    } else if (event.type === 'assistant.message') {
      out.reply(asText(data.content));
      if (data.phase === 'commentary') out.working();
    } else if (event.type === 'abort') {
      out.working();
    } else if (event.type === 'tool.execution_start') {
      out.working();
      const tool = asText(data.toolName);
      const args = isObject(data.arguments) ? data.arguments : {};
      if (tool === 'apply_patch') {
        const patch = asText(data.arguments) || asText(args.input) || asText(args.patch);
        for (const m of patch.matchAll(PATCH_FILE)) out.file(m[1]!);
      } else if (['edit', 'create'].includes(tool) || (tool === 'str_replace_editor' && args.command !== 'view')) {
        out.file(asText(args.path));
      } else if (tool === 'update_todo') {
        const items = [...asText(args.todos).matchAll(/^\s*[-*] \[([ xX])\] (.+)$/gm)];
        out.setTodos(items.map((m) => ({ text: m[2], status: m[1] === ' ' ? 'pending' : 'completed' })), 'text');
      }
    }
  }
  return out.finish('copilot', path.basename(path.dirname(filePath)));
}

/**
 * Gemini CLI: `~/.gemini/tmp/<project>/chats/session-*.jsonl`, or one `.json` object before that. See
 * `chatRecordingService.ts` in https://github.com/google-gemini/gemini-cli for the records.
 */
function geminiFiles({ root, home, env }: SessionLookup): string[] {
  const base = path.join(resolveAgentHomes({ home, env }).geminiHome, '.gemini', 'tmp');
  const files = subdirs(base).flatMap((project) => {
    if (!geminiProjectRoot(path.join(base, project), root)) return [];
    const chats = path.join(base, project, 'chats');
    if (!isDirectory(chats)) return [];
    return fs.readdirSync(chats).filter((f) => /^session-.*\.jsonl?$/.test(f)).map((f) => path.join(chats, f));
  });
  return newestFirst(files);
}

/** The folder a Gemini CLI project belongs to, when that is in this checkout (via `.project_root` or SHA-256 dir name). */
function geminiProjectRoot(dir: string, root: string): string | null {
  // Older versions named the project after a hash of its location.
  if (path.basename(dir) === crypto.createHash('sha256').update(root).digest('hex')) return root;
  const marker = path.join(dir, '.project_root');
  const owner = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim() : '';
  return owner && belongsTo(owner, root) ? owner : null;
}

/** Replay a Gemini CLI recording (`.jsonl` event stream or legacy `.json`): later records can change, remove, or replace earlier messages. */
function geminiMessages(filePath: string): { meta: JsonObject; messages: JsonObject[] } {
  const meta: JsonObject = {};
  const messages = new Map<string, JsonObject>();
  const add = (list: unknown): void => {
    if (Array.isArray(list)) for (const m of list.filter(isObject)) messages.set(asText(m.id), m);
  };
  const patch = (p: JsonObject): void => {
    const old = messages.get(asText(p.id));
    if (old && p.content !== undefined) messages.set(asText(p.id), { ...old, content: p.content });
  };
  const apply = (r: JsonObject): void => {
    if (typeof r.$rewindTo === 'string') {
      const ids = [...messages.keys()];
      for (const id of ids.slice(Math.max(0, ids.indexOf(r.$rewindTo)))) messages.delete(id);
    } else if (isObject(r.$patch)) {
      const p = r.$patch;
      patch(p);
      if (Array.isArray(p.updates)) p.updates.filter(isObject).forEach(patch);
      if (Array.isArray(p.removeIds)) for (const id of p.removeIds) messages.delete(asText(id));
      if (Array.isArray(p.orderIds)) {
        for (const id of p.orderIds.map(asText)) {
          const m = messages.get(id);
          messages.delete(id);
          if (m) messages.set(id, m);
        }
      }
    } else if (typeof r.id === 'string') {
      messages.set(r.id, r);
    } else {
      const values = isObject(r.$set) ? r.$set : r;
      if (isObject(r.$set) && Array.isArray(values.messages)) messages.clear();
      add(values.messages);
      Object.assign(meta, values);
    }
  };
  if (filePath.endsWith('.jsonl')) for (const r of records(filePath)) apply(r);
  else {
    try {
      const whole: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (isObject(whole)) apply(whole);
    } catch {
      // A file that is still being written can be read next time.
    }
  }
  return { meta, messages: [...messages.values()] };
}

/** Parse a Gemini CLI session recording, ignoring subagent transcripts and client slash commands. */
function readGeminiSession(filePath: string, root: string): SessionSummary | null {
  const owner = geminiProjectRoot(path.dirname(path.dirname(filePath)), root);
  const { meta, messages } = geminiMessages(filePath);
  if (!owner || meta.kind === 'subagent') return null;
  const out = new Collector(owner);
  for (const m of messages) {
    if (m.type !== 'user' && m.type !== 'gemini') continue;
    out.updatedAt = asText(m.timestamp) || out.updatedAt;
    if (m.type === 'user') {
      // What was typed, without the contents of files that were mentioned in it.
      const text = textOf(m.displayContent) || textOf(m.content);
      // Commands such as /model are for the client, not for the agent.
      if (!/^\/[a-z:-]+(?:\s|$)/i.test(text.trim())) out.request(text);
      continue;
    }
    out.reply(textOf(m.content));
    for (const call of Array.isArray(m.toolCalls) ? m.toolCalls.filter(isObject) : []) {
      out.working();
      const args = isObject(call.args) ? call.args : {};
      if (call.name === 'write_todos') out.setTodos(args.todos, 'description');
      const failed = call.status === 'error' || call.status === 'cancelled';
      if (!failed && (call.name === 'write_file' || call.name === 'replace')) out.file(asText(args.file_path));
    }
  }
  out.title = asText(meta.summary) || null;
  return out.finish('gemini-cli', asText(meta.sessionId));
}

/** A folder name made from a path. Cursor replaces everything but letters and digits. */
const cursorSlug = (value: string): string => value.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();

/** Where a Cursor project is. Only some versions write it down; otherwise the folder name has to do. */
function isCursorProject(dir: string, root: string): boolean {
  for (const [name, keys] of [['.workspace-trusted', ['workspacePath']], ['repo.json', ['workspace', 'rootPath', 'path']]] as const) {
    try {
      const info: unknown = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      const where = isObject(info) ? keys.map((k) => asText(info[k])).find(Boolean) : '';
      if (where) return belongsTo(where, root);
    } catch {
      // Missing or unreadable, so try the next one.
    }
  }
  return cursorSlug(path.basename(dir)) === cursorSlug(path.resolve(root));
}

/** Cursor: `~/.cursor/projects/<project>/agent-transcripts/<id>/<id>.jsonl`, or without the folder. The format is not documented. */
function cursorFiles({ root, home }: SessionLookup): string[] {
  const base = path.join(home, '.cursor', 'projects');
  const files = subdirs(base).filter((name) => isCursorProject(path.join(base, name), root)).flatMap((name) => {
    const dir = path.join(base, name, 'agent-transcripts');
    if (!isDirectory(dir)) return [];
    const flat = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f));
    const nested = subdirs(dir).flatMap((id) => [`${id}.jsonl`, 'transcript.jsonl'].map((f) => path.join(dir, id, f))).filter((f) => fs.existsSync(f));
    return [...flat, ...nested];
  });
  return newestFirst(files);
}

/** Extract the Cursor session ID from either `<id>.jsonl` or `<id>/transcript.jsonl`. */
function cursorId(filePath: string): string {
  const name = path.basename(filePath, '.jsonl');
  return name === 'transcript' ? path.basename(path.dirname(filePath)) : name;
}

/** Cursor tool names (lowercased with underscores removed) that create, edit, or delete files. */
const CURSOR_EDITS = new Set(['write', 'edit', 'multiedit', 'strreplace', 'editfile', 'searchreplace', 'editnotebook', 'delete', 'deletefile']);

/**
 * Reads a Cursor agent transcript `.jsonl` file.
 * Pulls user prompts out of `<user_query>` tags when present, merges incremental `todowrite` updates,
 * and uses the file's modified timestamp (`mtime`) since Cursor lines do not store timestamps.
 */
function readCursorSession(filePath: string, root: string): SessionSummary | null {
  const out = new Collector(root);
  const todos = new Map<string, JsonObject>();
  for (const r of records(filePath)) {
    const blocks = textBlocks(isObject(r.message) ? r.message.content : r.content);
    if (r.role === 'user') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => asText(b.text)).join('\n');
      // What was typed is marked, and everything around it is context.
      const typed = [...text.matchAll(/<user_query>([\s\S]*?)<\/user_query>/g)].map((m) => m[1]!);
      out.request(typed.length > 0 ? typed.join('\n') : text);
      continue;
    }
    if (r.role !== 'assistant') continue;
    for (const b of blocks) {
      if (b.type === 'text') out.reply(asText(b.text));
      if (b.type !== 'tool_use') continue;
      out.working();
      const tool = asText(b.name).replace(/_/g, '').toLowerCase();
      const input = isObject(b.input) ? b.input : {};
      if (CURSOR_EDITS.has(tool)) out.file(asText(input.path) || asText(input.file_path) || asText(input.target_file) || asText(input.target_notebook));
      if (tool === 'applypatch') for (const m of (asText(b.input) || asText(input.patch) || asText(input.input)).matchAll(PATCH_FILE)) out.file(m[1]!);
      if (tool === 'todowrite' && Array.isArray(input.todos)) {
        // An update can name only the items that changed.
        if (input.merge !== true) todos.clear();
        input.todos.filter(isObject).forEach((t, i) => {
          const id = asText(t.id) || String(i);
          todos.set(id, { ...todos.get(id), ...t });
        });
        out.setTodos([...todos.values()], 'content');
      }
    }
  }
  // Messages have no time of their own.
  out.updatedAt = fs.statSync(filePath).mtime.toISOString();
  return out.finish('cursor', cursorId(filePath));
}

/**
 * Hermes Agent, in the terminal and in Hermes Desktop: every session is a row of `sessions` in `state.db`, with the
 * folder it worked in, and its messages are rows of `messages`. A session is named `<database>#<id>` here.
 */
function hermesDatabases({ home, env }: SessionLookup): string[] {
  const base = resolveHermesHome({ home, env });
  const profiles = path.join(base, 'profiles');
  return [path.join(base, 'state.db'), ...subdirs(profiles).map((p) => path.join(profiles, p, 'state.db'))].filter((f) => fs.existsSync(f));
}

/** Sessions run by a schedule or by another agent have nobody's request in them. */
const HERMES_AUTOMATED = /^(?:cron|subagent|delegat|batch|webhook)/i;

/** Queries all Hermes `state.db` files for active, human-started sessions in `lookup.root`, newest first. */
function hermesFiles(lookup: SessionLookup): string[] {
  const found: Array<{ file: string; time: number }> = [];
  for (const db of hermesDatabases(lookup)) {
    const rows = withDb(db, [] as unknown[], (d) =>
      d.prepare(`select s.id as id, s.cwd as cwd, s.source as source,
        coalesce((select max(m.timestamp) from messages m where m.session_id = s.id), s.started_at) as updated
        from sessions s where s.cwd is not null and coalesce(s.archived, 0) = 0`).all()
    );
    for (const row of rows.filter(isObject)) {
      const cwd = asText(row.cwd);
      if (!cwd || HERMES_AUTOMATED.test(asText(row.source)) || !belongsTo(cwd, lookup.root)) continue;
      found.push({ file: `${db}#${asText(row.id)}`, time: typeof row.updated === 'number' ? row.updated : 0 });
    }
  }
  return found.sort((a, b) => b.time - a.time).map((f) => f.file);
}

/** Converts Hermes's Unix timestamps (stored in seconds) into ISO strings. */
const hermesTime = (value: unknown): string => (typeof value === 'number' && value > 0 ? new Date(value * 1000).toISOString() : '');

/** Parses tool call arguments from either OpenAI-style `call.function.arguments` or flat `call.arguments`. */
function hermesArgs(call: JsonObject): JsonObject {
  const fn = isObject(call.function) ? call.function : call;
  const raw = fn.arguments;
  if (isObject(raw)) return raw;
  try {
    const parsed: unknown = JSON.parse(asText(raw));
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Reads one Hermes session identified by `<dbPath>#<sessionId>` from its SQLite `state.db`. */
function readHermesSession(file: string): SessionSummary | null {
  const at = file.lastIndexOf('#');
  const db = file.slice(0, at);
  const id = file.slice(at + 1);
  return withDb(db, null, (d) => {
    const session = d.prepare('select id, cwd, title from sessions where id = ?').get(id);
    if (!isObject(session)) return null;
    const out = new Collector(asText(session.cwd));
    out.title = asText(session.title) || null;
    // Compressed history stays in the table with `compacted` set; rows that are neither active nor compacted were undone.
    const messages = d
      .prepare(`select role, content, tool_calls, timestamp, display_kind from messages
        where session_id = ? and (coalesce(active, 1) = 1 or coalesce(compacted, 0) = 1) order by id`)
      .all(id)
      .filter(isObject);
    for (const m of messages) {
      const content = asText(m.content);
      out.updatedAt = hermesTime(m.timestamp) || out.updatedAt;
      // Hermes adds messages in the user's name: summaries of compressed history, model switches, and continuations.
      if (m.role === 'user') {
        if (m.display_kind || content.startsWith('[CONTEXT COMPACTION')) continue;
        out.request(content);
        continue;
      }
      if (m.role !== 'assistant' || m.display_kind === 'hidden') continue;
      out.reply(content);
      let calls: unknown;
      try {
        calls = JSON.parse(asText(m.tool_calls) || '[]');
      } catch {
        calls = [];
      }
      for (const call of Array.isArray(calls) ? calls.filter(isObject) : []) {
        out.working();
        const fn = isObject(call.function) ? call.function : call;
        const name = asText(fn.name);
        const args = hermesArgs(call);
        if (['write_file', 'patch', 'edit_file', 'create_file'].includes(name)) out.file(asText(args.path) || asText(args.file_path));
        if (name === 'todo') out.setTodos(args.todos, 'content');
      }
    }
    return out.finish('hermes', id);
  });
}

/**
 * Antigravity: one SQLite database per conversation in `~/.gemini/antigravity/conversations/<id>.db`. The
 * format is not documented. Each row of `steps` holds a protobuf message, and `trajectory_metadata_blob`
 * holds the folders the conversation worked in. Only these fields are read:
 *
 * - metadata `1.1`: the workspace folder, as a `file://` URL (repeated when several folders are open)
 * - step `5.1.1`: when the step happened, in seconds
 * - step type 14, field `19.2`: what the user typed
 * - step type 15, field `20.1`: what the agent said; `20.7` its tool calls, with the name in `.2` and JSON arguments in `.3`
 * - step type 17: an error that stopped the agent, such as running out of credits
 *
 * Conversations a subagent ran have no step of type 14, so they have no request and are left out.
 */
const ANTIGRAVITY_USER = 14;
const ANTIGRAVITY_AGENT = 15;
const ANTIGRAVITY_ERROR = 17;
const ANTIGRAVITY_EDITS = new Set(['write_file', 'edit_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content']);

/** Antigravity conversation databases, newest first. Which folder each one belongs to is checked when it is read. */
function antigravityFiles({ home }: SessionLookup): string[] {
  const dir = resolveAntigravityConversations(home);
  if (!isDirectory(dir)) return [];
  return newestFirst(fs.readdirSync(dir).filter((f) => f.endsWith('.db')).map((f) => path.join(dir, f)));
}

/** A `file://` URL as a path, or `''` if it is not one. */
function fromFileUrl(value: string): string {
  try {
    return value.startsWith('file:') ? fileURLToPath(value) : '';
  } catch {
    return '';
  }
}

/** Parses a tool call's JSON arguments, or returns `{}`. */
function jsonArgs(raw: string): JsonObject {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Reads one Antigravity conversation database if it worked in `root`. */
function readAntigravitySession(file: string, root: string): SessionSummary | null {
  return withDb(file, null, (d) => {
    const meta = d.prepare(`select data from trajectory_metadata_blob where id = 'main'`).get();
    if (!isObject(meta) || !(meta.data instanceof Uint8Array)) return null;
    const cwd = pick(meta.data, 1, 1)
      .map((v) => (typeof v === 'number' ? '' : fromFileUrl(Buffer.from(v).toString('utf8'))))
      .find((folder) => folder && belongsTo(folder, root));
    if (!cwd) return null;
    const out = new Collector(cwd);
    const modified = fs.statSync(file, { throwIfNoEntry: false })?.mtime;
    out.updatedAt = modified ? modified.toISOString() : '';
    const steps = d
      .prepare('select step_type, step_payload from steps where step_type in (?, ?, ?) order by idx')
      .all(ANTIGRAVITY_USER, ANTIGRAVITY_AGENT, ANTIGRAVITY_ERROR)
      .filter(isObject);
    for (const step of steps) {
      const payload = step.step_payload;
      if (!(payload instanceof Uint8Array)) continue;
      const seconds = pickNumber(payload, 5, 1, 1);
      if (seconds) out.updatedAt = new Date(seconds * 1000).toISOString();
      if (step.step_type === ANTIGRAVITY_USER) {
        out.request(pickText(payload, 19, 2));
      } else if (step.step_type === ANTIGRAVITY_ERROR) {
        out.working();
      } else {
        out.reply(pickText(payload, 20, 1));
        for (const call of pick(payload, 20, 7)) {
          if (typeof call === 'number') continue;
          out.working();
          const name = pickText(call, 2);
          const args = jsonArgs(pickText(call, 3));
          if (ANTIGRAVITY_EDITS.has(name)) out.file(asText(args.Path) || asText(args.TargetFile));
          if (name === 'update_steps') out.setTodos(args.steps, 'title');
        }
      }
    }
    return out.finish('antigravity', path.basename(file, '.db'));
  });
}

/** Interface each client reader implements to find, pre-filter by ID, and parse sessions. */
interface SessionReader {
  /** Candidate files (or `<db>#<id>` tokens) for this repo, newest first. */
  files(lookup: SessionLookup): string[];
  /** Parse one candidate into a {@link SessionSummary}, or return `null` if empty or from another repo. */
  read(file: string, root: string): SessionSummary | null;
  /** Quick filename check used by {@link findSessionsById} before reading a whole transcript. */
  mayStartWith(file: string, prefix: string): boolean;
}

/** Case-insensitive check for whether `file`'s basename contains `text` (used when filenames include the session ID). */
const nameIncludes = (file: string, text: string): boolean => path.basename(file).toLowerCase().includes(text);

/** Reader implementation for each supported {@link SessionClient}. */
const READERS: Record<SessionClient, SessionReader> = {
  'claude-code': { files: (l) => newestFirst(claudeFiles(l)), read: readClaudeSession, mayStartWith: nameIncludes },
  codex: { files: codexFiles, read: readCodexSession, mayStartWith: nameIncludes },
  copilot: { files: copilotFiles, read: readCopilotSession, mayStartWith: (file, prefix) => path.basename(path.dirname(file)).toLowerCase().startsWith(prefix) },
  // Only the first 8 characters of the id are in the name.
  'gemini-cli': { files: geminiFiles, read: readGeminiSession, mayStartWith: (file, prefix) => nameIncludes(file, prefix.slice(0, 8)) },
  cursor: { files: cursorFiles, read: readCursorSession, mayStartWith: (file, prefix) => cursorId(file).toLowerCase().startsWith(prefix) },
  hermes: { files: hermesFiles, read: readHermesSession, mayStartWith: (file, prefix) => file.slice(file.lastIndexOf('#') + 1).toLowerCase().startsWith(prefix) },
  antigravity: { files: antigravityFiles, read: readAntigravitySession, mayStartWith: (file, prefix) => path.basename(file).toLowerCase().startsWith(prefix) },
};

/**
 * Sessions of this checkout, newest first. They are read one at a time, because long ones take a while.
 */
function* sessionsOf(client: SessionClient, lookup: SessionLookup, filter: (file: string) => boolean = () => true): Generator<SessionSummary> {
  const reader = READERS[client];
  for (const file of reader.files(lookup).filter(filter)) {
    const session = reader.read(file, lookup.root);
    if (session) yield session;
  }
}

/** A session may have been started through a link to the repository or at its real location. */
function lookups(lookup: SessionLookup): SessionLookup[] {
  return [...new Set([path.resolve(lookup.root), realLocation(lookup.root)])].map((root) => ({ ...lookup, root }));
}

/** Removes duplicate `(client, id)` entries and sorts remaining sessions from newest to oldest. */
function newestUnique(sessions: SessionSummary[]): SessionSummary[] {
  return [...new Map(sessions.map((s) => [`${s.client} ${s.id}`, s])).values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Lists the most recent sessions across `clients` for a repository checkout, newest first.
 * Checks both the given `lookup.root` and its symlink-resolved real path.
 *
 * @example
 * const recent = listSessions(['claude-code', 'codex'], { root: '/src/app', home: os.homedir(), env: process.env }, 5);
 *
 * @param clients - Which AI clients to search.
 * @param lookup - Repository root, home folder, and environment variables.
 * @param limit - Maximum number of sessions to return.
 * @returns Deduplicated {@link SessionSummary} list sorted newest-first, capped at `limit`.
 */
export function listSessions(clients: readonly SessionClient[], lookup: SessionLookup, limit: number): SessionSummary[] {
  const found: SessionSummary[] = [];
  for (const l of lookups(lookup)) {
    for (const client of clients) {
      let left = limit;
      for (const session of sessionsOf(client, l)) {
        found.push(session);
        left -= 1;
        if (left === 0) break;
      }
    }
  }
  return newestUnique(found).slice(0, limit);
}

/**
 * Returns the single most recently updated session in a checkout across all given `clients`, or `null` if none exist.
 *
 * @param clients - Which AI clients to search.
 * @param lookup - Repository root, home folder, and environment variables.
 * @returns Latest {@link SessionSummary}, or `null`.
 */
export function findLatestSession(clients: readonly SessionClient[], lookup: SessionLookup): SessionSummary | null {
  return listSessions(clients, lookup, 1)[0] ?? null;
}

/**
 * Finds all sessions in a checkout whose ID starts with `id` (case-insensitive prefix match).
 *
 * @example
 * // Match by full UUID or just the first few characters:
 * findSessionsById('a1b2c3', ['claude-code', 'codex'], { root: '/src/app', home: os.homedir(), env: process.env });
 *
 * @param id - Full session ID or prefix to look up.
 * @param clients - Which AI clients to search.
 * @param lookup - Repository root, home folder, and environment variables.
 * @returns Matching {@link SessionSummary} list, newest first.
 */
export function findSessionsById(id: string, clients: readonly SessionClient[], lookup: SessionLookup): SessionSummary[] {
  const prefix = id.toLowerCase();
  const found = lookups(lookup).flatMap((l) =>
    clients.flatMap((client) => [...sessionsOf(client, l, (file) => READERS[client].mayStartWith(file, prefix))])
  );
  return newestUnique(found.filter((s) => s.id.toLowerCase().startsWith(prefix)));
}
