import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import zlib from 'node:zlib';
import { isSameLocation, realLocation } from './fs-utils.js';
import { isObject, type JsonObject } from './jsonc.js';
import { isInside } from './names.js';
import { resolveHermesHome } from './paths.js';
import { withDb } from './sqlite.js';

/** Clients whose local session files Onesetup can read. */
export const SESSION_CLIENTS = ['claude-code', 'codex', 'copilot', 'gemini-cli', 'cursor', 'hermes'] as const;
export type SessionClient = (typeof SESSION_CLIENTS)[number];

/** What a handoff needs to know about a session. Text is verbatim and not yet redacted. */
export interface SessionSummary {
  client: SessionClient;
  id: string;
  updatedAt: string;
  title: string | null;
  /** What the user asked for, oldest first. */
  requests: string[];
  /** The last thing the agent said about each of these requests. */
  answers: Array<string | null>;
  /** What the agent had said when the latest request arrived, which that request often refers to. */
  repliedTo: string | null;
  /** What the agent said since the latest request, oldest first. */
  replies: string[];
  /** The agent was still working, or never answered, when the session stopped. */
  unfinished: boolean;
  todos: Array<{ text: string; done: boolean }>;
  /** Files the agent edited, most recent last, as absolute paths. */
  files: string[];
}

export interface SessionLookup {
  root: string;
  home: string;
  env: NodeJS.ProcessEnv;
}

const CHUNK = 1 << 20;

/** Whether work done in this folder belongs to this checkout, and not to a worktree or other repository inside it. */
function belongsTo(cwd: string, root: string): boolean {
  if (!isInside(cwd, root)) return false;
  for (let dir = path.resolve(cwd); !isSameLocation(dir, root); dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return false;
    // Claude Code keeps its worktrees here, and removes them when they are done.
    if (path.basename(dir) === 'worktrees' && path.basename(path.dirname(dir)) === '.claude') return false;
    if (dir === path.dirname(dir)) return false;
  }
  return true;
}

function* plainLines(filePath: string): Generator<string> {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(CHUNK);
    const decoder = new StringDecoder('utf8');
    let rest: string[] = [];
    for (let size = fs.readSync(fd, buffer); size > 0; size = fs.readSync(fd, buffer)) {
      const parts = decoder.write(buffer.subarray(0, size)).split('\n');
      const last = parts.pop() ?? '';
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

/** Records of a JSONL session. Lines that do not parse are skipped: the last one may still be being written. */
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

function newestFirst(files: string[]): string[] {
  return files
    .map((file) => ({ file, time: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.time - a.time)
    .map((f) => f.file);
}

function subdirs(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
}

/** Text the user typed, without the context blocks that clients and editors add around it. */
export function userText(raw: string): string {
  const text = raw
    .replace(/<\/?pasted_content\b[^>]*>/g, '')
    .replace(/<([a-z]+(?:[-_][a-z0-9]+)+|heartbeat|instructions)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .trim();
  return /^(?:# AGENTS\.md instructions|\[Request interrupted|Caveat: The messages below)/.test(text) ? '' : text;
}

const asText = (value: unknown): string => (typeof value === 'string' ? value : '');

function textBlocks(content: unknown): JsonObject[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content.filter(isObject) : [];
}

const textOf = (content: unknown): string => textBlocks(content).map((b) => asText(b.text)).filter(Boolean).join('\n');

/** Collects the parts of a session that all formats share. */
class Collector {
  private readonly requests: string[] = [];
  private readonly answers: Array<string | null> = [];
  private readonly files = new Map<string, true>();
  private repliedTo: string | null = null;
  private replies: string[] = [];
  private unfinished = false;
  todos: SessionSummary['todos'] = [];
  title: string | null = null;
  updatedAt = '';

  constructor(private readonly cwd: string) {}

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

  reply(raw: string): void {
    if (!raw.trim()) return;
    this.replies.push(raw.trim());
    this.unfinished = false;
  }

  /** The agent started more work after its last message. */
  working(): void {
    this.unfinished = true;
  }

  file(name: string): void {
    if (!name) return;
    const full = path.resolve(this.cwd, name);
    this.files.delete(full);
    this.files.set(full, true);
  }

  setTodos(items: unknown, textKey: string): void {
    if (!Array.isArray(items)) return;
    this.todos = items
      .filter(isObject)
      .filter((t) => t.status !== 'cancelled')
      .map((t) => ({ text: asText(t[textKey]), done: t.status === 'completed' }))
      .filter((t) => t.text);
  }

  finish(client: SessionClient, id: string): SessionSummary | null {
    // Sessions without a request from a person are automations or were never used.
    if (this.requests.length === 0) return null;
    const { requests, repliedTo, replies, unfinished, todos, title, updatedAt } = this;
    return { client, id, updatedAt, title, requests, answers: [...this.answers, replies.at(-1) ?? null], repliedTo, replies, unfinished, todos, files: [...this.files.keys()] };
  }
}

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

function claudeFiles({ root, home, env }: SessionLookup): string[] {
  const projects = path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects');
  // Long names are shortened and get a suffix, so compare only the start.
  const prefix = path.resolve(root).replace(/[^a-zA-Z0-9]/g, '-').slice(0, 200).toLowerCase();
  return subdirs(projects)
    .filter((name) => name.toLowerCase().startsWith(prefix))
    .flatMap((name) => {
      const dir = path.join(projects, name);
      return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f));
    });
}

const PATCH_FILE = /\*\*\* (?:Update|Add|Delete) File: (.+?)(?=\\n|\\r|\r|\n|$)/g;

/** Codex labels each part of a user message; only parts labelled as the user's own count. */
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
      for (const m of input.matchAll(PATCH_FILE)) out.file((m[1] ?? '').replace(/\\\\/g, '\\'));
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

function codexFiles({ home, env }: SessionLookup): string[] {
  const base = path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions');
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
  const base = path.join(env.COPILOT_HOME || path.join(home, '.copilot'), 'session-state');
  return newestFirst(subdirs(base).map((id) => path.join(base, id, 'events.jsonl')).filter((file) => fs.existsSync(file)));
}

const COPILOT_EVENTS = new Set(['session.start', 'session.title_changed', 'user.message', 'assistant.message', 'tool.execution_start', 'abort']);
/** Messages that Copilot adds in the user's name, such as the text of a skill. */
const COPILOT_INJECTED = /^(?:skill|agent|system|autopilot)\b/;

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
        for (const m of patch.matchAll(PATCH_FILE)) out.file(m[1] ?? '');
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
  const base = path.join(env.GEMINI_CLI_HOME || home, '.gemini', 'tmp');
  const files = subdirs(base).flatMap((project) => {
    if (!geminiProjectRoot(path.join(base, project), root)) return [];
    const chats = path.join(base, project, 'chats');
    if (!fs.existsSync(chats)) return [];
    return fs.readdirSync(chats).filter((f) => /^session-.*\.jsonl?$/.test(f)).map((f) => path.join(chats, f));
  });
  return newestFirst(files);
}

/** The folder a Gemini CLI project belongs to, when that is in this checkout. */
function geminiProjectRoot(dir: string, root: string): string | null {
  // Older versions named the project after a hash of its location.
  if (path.basename(dir) === crypto.createHash('sha256').update(root).digest('hex')) return root;
  const marker = path.join(dir, '.project_root');
  const owner = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim() : '';
  return owner && belongsTo(owner, root) ? owner : null;
}

/** Replay a Gemini CLI recording: later records can change, remove, or replace earlier messages. */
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
    if (!fs.existsSync(dir)) return [];
    const flat = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f));
    const nested = subdirs(dir).flatMap((id) => [`${id}.jsonl`, 'transcript.jsonl'].map((f) => path.join(dir, id, f))).filter((f) => fs.existsSync(f));
    return [...flat, ...nested];
  });
  return newestFirst(files);
}

function cursorId(filePath: string): string {
  const name = path.basename(filePath, '.jsonl');
  return name === 'transcript' ? path.basename(path.dirname(filePath)) : name;
}

const CURSOR_EDITS = new Set(['write', 'edit', 'multiedit', 'strreplace', 'editfile', 'searchreplace', 'editnotebook', 'delete', 'deletefile']);

function readCursorSession(filePath: string, root: string): SessionSummary | null {
  const out = new Collector(root);
  const todos = new Map<string, JsonObject>();
  for (const r of records(filePath)) {
    const blocks = textBlocks(isObject(r.message) ? r.message.content : r.content);
    if (r.role === 'user') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => asText(b.text)).join('\n');
      // What was typed is marked, and everything around it is context.
      const typed = [...text.matchAll(/<user_query>([\s\S]*?)<\/user_query>/g)].map((m) => m[1] ?? '');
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
      if (tool === 'applypatch') for (const m of (asText(b.input) || asText(input.patch) || asText(input.input)).matchAll(PATCH_FILE)) out.file(m[1] ?? '');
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

/** Hermes stores times as seconds. */
const hermesTime = (value: unknown): string => (typeof value === 'number' && value > 0 ? new Date(value * 1000).toISOString() : '');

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

function readHermesSession(file: string, root: string): SessionSummary | null {
  const at = file.lastIndexOf('#');
  const db = file.slice(0, at);
  const id = file.slice(at + 1);
  return withDb(db, null, (d) => {
    const session = d.prepare('select id, cwd, title from sessions where id = ?').get(id);
    if (!isObject(session) || !belongsTo(asText(session.cwd), root)) return null;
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

interface SessionReader {
  /** Files that may hold a session of this checkout, newest first. */
  files(lookup: SessionLookup): string[];
  read(file: string, root: string): SessionSummary | null;
  /** Whether the session in this file can have an id that starts with this text, judged by its name alone. */
  mayStartWith(file: string, prefix: string): boolean;
}

const nameIncludes = (file: string, text: string): boolean => path.basename(file).toLowerCase().includes(text);

const READERS: Record<SessionClient, SessionReader> = {
  'claude-code': { files: (l) => newestFirst(claudeFiles(l)), read: readClaudeSession, mayStartWith: nameIncludes },
  codex: { files: codexFiles, read: readCodexSession, mayStartWith: nameIncludes },
  copilot: { files: copilotFiles, read: readCopilotSession, mayStartWith: (file, prefix) => path.basename(path.dirname(file)).toLowerCase().startsWith(prefix) },
  // Only the first 8 characters of the id are in the name.
  'gemini-cli': { files: geminiFiles, read: readGeminiSession, mayStartWith: (file, prefix) => nameIncludes(file, prefix.slice(0, 8)) },
  cursor: { files: cursorFiles, read: readCursorSession, mayStartWith: (file, prefix) => cursorId(file).toLowerCase().startsWith(prefix) },
  hermes: { files: hermesFiles, read: readHermesSession, mayStartWith: (file, prefix) => file.slice(file.lastIndexOf('#') + 1).toLowerCase().startsWith(prefix) },
};

/** Sessions of this checkout, newest first. They are read one at a time, because long ones take a while. */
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

function newestUnique(sessions: SessionSummary[]): SessionSummary[] {
  return [...new Map(sessions.map((s) => [`${s.client} ${s.id}`, s])).values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** The most recent sessions of each of these clients in a checkout. */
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

/** The most recent session in a checkout, from whichever of these clients was used last. */
export function findLatestSession(clients: readonly SessionClient[], lookup: SessionLookup): SessionSummary | null {
  return listSessions(clients, lookup, 1)[0] ?? null;
}

/** The sessions of a checkout whose id starts with this text. */
export function findSessionsById(id: string, clients: readonly SessionClient[], lookup: SessionLookup): SessionSummary[] {
  const prefix = id.toLowerCase();
  const found = lookups(lookup).flatMap((l) =>
    clients.flatMap((client) => [...sessionsOf(client, l, (file) => READERS[client].mayStartWith(file, prefix))])
  );
  return newestUnique(found.filter((s) => s.id.toLowerCase().startsWith(prefix)));
}
