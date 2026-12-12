/**
 * Memory that several agents write to, kept in step entry by entry.
 *
 * Each store (a file, a section of a file, or a folder) is read as a list of entries. A copy of the last merged list
 * is kept as the base, so a store that dropped an entry since then removed it, and an entry the base does not have
 * was added. Additions from every store are kept, and a removal anywhere removes the entry everywhere. A store that
 * does not exist yet has no say, so deleting a file never empties the others.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseFrontmatter, yamlScalar } from './frontmatter.js';
import { normalizeEol } from './fs-utils.js';
import { isObject } from './jsonc.js';
import type { Plan } from './plan.js';

export type EntryKind = 'heading' | 'item' | 'para' | 'code' | 'comment';

export interface MemoryEntry {
  kind: EntryKind;
  /** The entry as written, without trailing blank lines. */
  text: string;
}

const LIST_MARKER = /^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/;
const FENCE = /^\s{0,3}(```|~~~)/;
const HEADING = /^\s{0,3}#{1,6}(?:\s|$)/;
/** A horizontal rule. It structures a file like a heading does, and is not a memory. */
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;

/** The entry without list markers and layout, which is what makes two entries the same one. */
export function entryKey(entry: MemoryEntry): string {
  if (entry.kind === 'heading') return RULE.test(entry.text) ? '#---' : `#${entry.text.replace(/^\s*#+/, '').replace(/\s+/g, ' ').trim()}`;
  if (entry.kind === 'code' || entry.kind === 'comment') return `${entry.kind}:${normalizeEol(entry.text).trim()}`;
  return plainText(entry).replace(/\s+/g, ' ').trim();
}

/** The words of an entry, for stores that have no list markers. Continuation lines lose their list indent. */
export function plainText(entry: MemoryEntry): string {
  if (entry.kind !== 'item') return entry.text.trim();
  const [first = '', ...rest] = entry.text.split('\n');
  const marker = LIST_MARKER.exec(first)?.[0].length ?? 0;
  const dedent = rest.map((line) => line.replace(new RegExp(`^ {0,${Math.max(2, marker)}}`), ''));
  return [first.slice(marker), ...dedent].join('\n').trim();
}

/** Split Markdown into headings, list items, paragraphs, code blocks, and comments. */
export function parseMarkdown(text: string): MemoryEntry[] {
  const lines = normalizeEol(text).replace(/^\uFEFF/, '').split('\n');
  const out: MemoryEntry[] = [];
  let i = 0;
  const isBlank = (n: number): boolean => !(lines[n] ?? '').trim();
  const startsBlock = (line: string): boolean => HEADING.test(line) || RULE.test(line) || FENCE.test(line) || LIST_MARKER.test(line) || /^\s*<!--/.test(line);
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const start = i;
    let kind: EntryKind;
    if (FENCE.test(line)) {
      kind = 'code';
      const fence = FENCE.exec(line)?.[1] ?? '```';
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trimStart().startsWith(fence)) i += 1;
      i += 1;
    } else if (/^\s*<!--/.test(line)) {
      kind = 'comment';
      while (i < lines.length && !(lines[i] ?? '').includes('-->')) i += 1;
      i += 1;
    } else if (HEADING.test(line) || RULE.test(line)) {
      kind = 'heading';
      i += 1;
    } else if (LIST_MARKER.test(line)) {
      kind = 'item';
      i += 1;
      for (;;) {
        const next = lines[i];
        if (next === undefined) break;
        if (next.trim() && /^\s{2,}/.test(next)) {
          i += 1;
          continue;
        }
        if (next.trim()) {
          // A line that is not indented continues the item, unless it starts something new.
          if (startsBlock(next)) break;
          i += 1;
          continue;
        }
        // A blank line: the item goes on only if what follows is indented.
        let j = i;
        while (j < lines.length && isBlank(j)) j += 1;
        if (j < lines.length && /^\s{2,}\S/.test(lines[j] ?? '') && !HEADING.test(lines[j] ?? '')) i = j;
        else break;
      }
    } else {
      kind = 'para';
      i += 1;
      while (i < lines.length && !isBlank(i) && !startsBlock(lines[i] ?? '')) i += 1;
    }
    const body = lines.slice(start, Math.min(i, lines.length)).join('\n').replace(/\s+$/, '');
    if (body.trim()) out.push({ kind, text: body });
  }
  return out;
}

export function renderMarkdown(entries: readonly MemoryEntry[]): string {
  if (entries.length === 0) return '';
  const parts: string[] = [];
  entries.forEach((entry, n) => {
    const previous = entries[n - 1];
    if (previous) parts.push(previous.kind === 'item' && entry.kind === 'item' ? '\n' : '\n\n');
    parts.push(entry.text);
  });
  return `${parts.join('')}\n`;
}

/** Make a plain entry from another store into a Markdown list item. */
export function toItem(text: string): MemoryEntry {
  const [first = '', ...rest] = text.trim().split('\n');
  return { kind: 'item', text: [`- ${first}`, ...rest.map((l) => (l.trim() ? `  ${l}` : ''))].join('\n') };
}

/** How one store holds entries. */
export interface MemoryCodec {
  parse(text: string): MemoryEntry[];
  render(entries: readonly MemoryEntry[]): string;
  /** Entries this store can hold. The rest stay in the other stores. */
  accepts(entry: MemoryEntry): boolean;
  /** Bring an entry into the form this store uses. */
  adapt(entry: MemoryEntry): MemoryEntry;
}

export const markdownCodec: MemoryCodec = {
  parse: parseMarkdown,
  render: renderMarkdown,
  accepts: () => true,
  adapt: (entry) => entry,
};

/** Markdown in another agent's file: the guidance comments of the canonical templates stay out of it. */
export const targetMarkdownCodec: MemoryCodec = { ...markdownCodec, accepts: (entry) => entry.kind !== 'comment' };

/** Text from the templates of earlier versions, which is not a memory and stays out of other stores. */
const TEMPLATE_TEXT = new Set(['Durable machine-wide preferences and context.']);

/**
 * Whether an entry says something. Forms that agents fill in have empty fields (`**Name:**`) and guidance in
 * italics, which are part of the file but are not memories, so stores of plain facts do not get them.
 */
export function hasSubstance(entry: MemoryEntry): boolean {
  const text = plainText(entry);
  if (/^([_*])(?!\1)[\s\S]*\1$/.test(text)) return false;
  const words = text.replace(/\*\*[^*]*:\*\*|\*\*[^*]*\*\*:|[_*`]/g, '').replace(/\([^)]*optional[^)]*\)/gi, '');
  return /[\p{L}\p{N}]{2,}/u.test(words);
}

/** Entries made of plain text, such as Hermes's, which separates them with a line holding only `§`. */
export const sectionCodec: MemoryCodec = {
  parse: (text) =>
    normalizeEol(text)
      .split(/^§[ \t]*$/m)
      .map((chunk) => chunk.trim())
      .filter(Boolean)
      .map((chunk) => ({ kind: 'para', text: chunk })),
  render: (entries) => entries.map(plainText).join('\n§\n'),
  accepts: (entry) => (entry.kind === 'item' || entry.kind === 'para' || entry.kind === 'code') && hasSubstance(entry),
  adapt: (entry) => ({ kind: 'para', text: plainText(entry) }),
};

/** A plain list, like the section that Gemini's `save_memory` writes to. */
export const listCodec: MemoryCodec = {
  parse: (text) => parseMarkdown(text).filter((e) => e.kind === 'item'),
  render: (entries) => renderMarkdown(entries.map((e) => (e.kind === 'item' ? e : toItem(plainText(e))))),
  accepts: (entry) => (entry.kind === 'item' || entry.kind === 'para') && hasSubstance(entry),
  adapt: (entry) => (entry.kind === 'item' ? entry : toItem(plainText(entry))),
};

/** Entries of a Markdown file, in their own order, ready for any store. Paragraphs from plain stores become items. */
export function fromForeign(entry: MemoryEntry): MemoryEntry {
  return entry.kind === 'para' && !entry.text.includes('\n\n') ? toItem(entry.text) : entry;
}

/** One place that holds a copy of a memory document. */
export interface MemoryStore {
  id: string;
  label: string;
  path: string;
  /** Current entries, or null when the store does not exist and so has no say. */
  entries: MemoryEntry[] | null;
  codec: MemoryCodec;
  /** Characters the store can hold, such as Hermes's memory_char_limit. */
  limit?: number;
  /** Plan writing these entries. Leave out for stores written by someone else, such as a generated file. */
  write?(entries: MemoryEntry[]): void;
  /** Whether the store can be created when it does not exist yet. */
  canCreate: boolean;
}

/** The entries a store gets from a list: the ones it accepts, in its own form, as many as fit. */
export function project(store: Pick<MemoryStore, 'codec' | 'limit'>, entries: readonly MemoryEntry[]): { kept: MemoryEntry[]; left: number } {
  const accepted = entries
    .filter((e) => store.codec.accepts(e) && (store.codec === markdownCodec || !TEMPLATE_TEXT.has(entryKey(e))))
    .map((e) => store.codec.adapt(e));
  if (store.limit === undefined) return { kept: accepted, left: 0 };
  const kept: MemoryEntry[] = [];
  let left = 0;
  for (const entry of accepted) {
    if (store.codec.render([...kept, entry]).length <= store.limit) kept.push(entry);
    else left += 1;
  }
  return { kept, left };
}

const keysOf = (entries: readonly MemoryEntry[]): string[] => entries.map(entryKey);

/** What is remembered about a store between runs: the entries it was last brought in line with, as hashes. */
export const hashKey = (key: string): string => createHash('sha256').update(key).digest('hex').slice(0, 20);

/**
 * Merge the stores. A store that no longer has an entry it was last synced with removed it, everywhere. Anything else
 * a store has is kept. Stores are listed with the canonical one first: its order wins, and an entry from another
 * store goes after the entry it followed there.
 */
export function mergeMemory(
  stores: ReadonlyArray<Pick<MemoryStore, 'entries'> & { codec?: MemoryCodec; last?: ReadonlySet<string> | undefined }>
): MemoryEntry[] {
  const removed = new Set<string>();
  for (const store of stores) {
    if (!store.entries || !store.last) continue;
    const has = new Set(keysOf(store.entries).map(hashKey));
    for (const hash of store.last) if (!has.has(hash)) removed.add(hash);
  }
  const result: MemoryEntry[] = [];
  for (const store of stores) {
    if (!store.entries) continue;
    // Plain text, such as Hermes's, becomes a list item. Markdown from another agent keeps its form.
    const plain = store.codec === sectionCodec;
    let anchor = -1;
    for (const entry of store.entries) {
      const hash = hashKey(entryKey(entry));
      if (removed.has(hash)) continue;
      const found = result.findIndex((e) => hashKey(entryKey(e)) === hash);
      if (found >= 0) {
        anchor = found;
        continue;
      }
      result.splice(anchor + 1, 0, plain ? fromForeign(entry) : entry);
      anchor += 1;
    }
  }
  return result;
}

export interface MemoryDocument {
  id: string;
  label: string;
  /** The canonical store comes first. */
  stores: MemoryStore[];
}

export interface MemoryState {
  version: 2;
  /** Per document, per store: hashes of the entries it was last brought in line with. */
  documents: Record<string, Record<string, string[]>>;
}

export function parseMemoryState(text: string | null): MemoryState {
  try {
    const value: unknown = text === null ? null : JSON.parse(text);
    if (isObject(value) && value.version === 2 && isObject(value.documents)) return value as unknown as MemoryState;
  } catch {
    // A damaged state file only means that no store has a say in removals this time.
  }
  return { version: 2, documents: {} };
}

export interface MemoryPlanResult {
  /** The merged entries of each document. */
  merged: Map<string, MemoryEntry[]>;
  /** Stores that could not take every entry. */
  notes: string[];
}

const sameList = (a: readonly MemoryEntry[], b: readonly MemoryEntry[]): boolean =>
  a.length === b.length && a.every((e, i) => entryKey(e) === entryKey(b[i] ?? { kind: 'para', text: '' }));

/** Merge every document, plan the writes that bring each store in line, and record what each store now holds. */
export function planMemory(plan: Plan, statePath: string, documents: readonly MemoryDocument[]): MemoryPlanResult {
  const previous = parseMemoryState(plan.read(statePath));
  const next: MemoryState = { version: 2, documents: {} };
  const merged = new Map<string, MemoryEntry[]>();
  const notes: string[] = [];
  for (const doc of documents) {
    const last = previous.documents[doc.id] ?? {};
    const result = mergeMemory(doc.stores.map((store) => ({ entries: store.entries, codec: store.codec, last: last[store.id] ? new Set(last[store.id]) : undefined })));
    merged.set(doc.id, result);
    const record: Record<string, string[]> = {};
    for (const store of doc.stores) {
      const projected = project(store, result);
      const own = new Map((store.entries ?? []).map((e) => [entryKey(e), e]));
      // Entries the store already has are written back as it wrote them.
      const kept = projected.kept.map((e) => own.get(entryKey(e)) ?? e);
      const { left } = projected;
      if (left > 0) notes.push(`${store.label} holds ${store.limit} characters, so ${left} entr${left === 1 ? 'y' : 'ies'} of ${doc.label} stay in the other copies only`);
      const exists = store.entries !== null;
      // A store without `write` is written by its adapter, from the merged entries.
      if (store.write && (exists ? !sameList(kept, store.entries ?? []) : kept.length > 0 && store.canCreate)) store.write(kept);
      // Nothing synced and no record mean the same, so an empty list is not kept: the state only changes with the entries.
      if ((exists || store.canCreate) && kept.length > 0) record[store.id] = keysOf(kept).map(hashKey);
    }
    if (Object.keys(record).length > 0) next.documents[doc.id] = record;
  }
  // Documents that were not part of this run keep what is known about them.
  for (const [id, record] of Object.entries(previous.documents)) if (!(id in next.documents) && !documents.some((d) => d.id === id)) next.documents[id] = record;
  plan.writeText(statePath, `${JSON.stringify(next, null, 2)}\n`, 'memory sync state', { silent: true });
  return { merged, notes };
}

/** A file as a store. A Markdown file keeps its own top heading, which is not an entry. */
export function fileStore(plan: Plan, args: { id: string; label: string; path: string; codec?: MemoryCodec; limit?: number; canCreate: boolean; title?: string }): MemoryStore {
  const codec = args.codec ?? markdownCodec;
  const text = plan.read(args.path);
  let entries = text === null ? null : codec.parse(text);
  let title = args.title ?? '';
  if (entries && codec === markdownCodec && entries[0]?.kind === 'heading' && /^\s*#\s/.test(entries[0].text)) {
    title = entries[0].text;
    entries = entries.slice(1);
  }
  return {
    id: args.id,
    label: args.label,
    path: args.path,
    codec: args.codec ?? (args.id === 'canonical' ? markdownCodec : targetMarkdownCodec),
    ...(args.limit === undefined ? {} : { limit: args.limit }),
    canCreate: args.canCreate,
    entries,
    write: (next) => {
      const body = codec.render(next);
      plan.writeText(args.path, title && codec === markdownCodec ? `${title}\n\n${body}` : body, args.label);
    },
  };
}

/** A section of a file that something else writes, such as `## Gemini Added Memories` in a generated GEMINI.md. */
export const GEMINI_MEMORY_HEADING = '## Gemini Added Memories';

export function readMarkdownSection(text: string | null, heading: string): string | null {
  if (text === null) return null;
  const lines = normalizeEol(text).split('\n');
  const start = lines.findIndex((l) => l.trim() === heading);
  if (start < 0) return null;
  const level = /^#+/.exec(heading)?.[0].length ?? 2;
  let end = start + 1;
  while (end < lines.length && !new RegExp(`^#{1,${level}}\\s`).test(lines[end] ?? '')) end += 1;
  return lines.slice(start + 1, end).join('\n');
}

/**
 * Claude Code's automatic memory for one project: a folder with one file per memory, each with `name` and
 * `description` in its frontmatter, and an index in MEMORY.md that Claude Code reads at the start of a session.
 */
export function claudeMemoryStore(plan: Plan, args: { id: string; label: string; dir: string }): MemoryStore {
  const { dir } = args;
  const index = path.join(dir, 'MEMORY.md');
  const files = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md').sort()
    : [];
  const byKey = new Map<string, string>();
  const entries: MemoryEntry[] = [];
  for (const file of files) {
    const text = plan.read(path.join(dir, file));
    if (text === null) continue;
    const entry = claudeEntry(text);
    if (!entry) continue;
    byKey.set(entryKey(entry), file);
    entries.push(entry);
  }
  const codec: MemoryCodec = { ...listCodec, parse: () => entries };
  return {
    id: args.id,
    label: args.label,
    path: dir,
    codec,
    entries: fs.existsSync(dir) ? entries : null,
    canCreate: false,
    write(next) {
      const wanted = new Set(next.map(entryKey));
      let indexText = plan.read(index) ?? '';
      for (const [key, file] of byKey) {
        if (wanted.has(key)) continue;
        plan.deleteFile(path.join(dir, file), `${args.label} ${file}`);
        indexText = indexText
          .split('\n')
          .filter((l) => !l.includes(`](${file})`))
          .join('\n');
      }
      const taken = new Set(files);
      for (const entry of next) {
        if (byKey.has(entryKey(entry))) continue;
        const text = plainText(entry);
        const first = text.split('\n')[0] ?? '';
        const slug = first.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'memory';
        let file = `${slug}.md`;
        for (let n = 2; taken.has(file); n += 1) file = `${slug}-${n}.md`;
        taken.add(file);
        const description = first.replace(/\*\*/g, '').slice(0, 150);
        const body = ['---', `name: ${yamlScalar(slug)}`, `description: ${yamlScalar(description)}`, 'onesetup: true', '---', '', text, ''].join('\n');
        plan.writeText(path.join(dir, file), body, `${args.label} ${file}`);
        indexText = `${indexText.trimEnd()}${indexText.trim() ? '\n' : ''}- [${slug}](${file}) — ${description}\n`;
      }
      if (indexText !== (plan.read(index) ?? '')) plan.writeText(index, indexText, `${args.label} MEMORY.md`);
    },
  };
}

/** One Claude Code memory file as an entry. Files written by Onesetup hold the entry itself as their body. */
function claudeEntry(text: string): MemoryEntry | null {
  const { meta, body } = parseFrontmatter(text);
  if (meta.onesetup === true || meta.onesetup === 'true') return body.trim() ? { kind: 'para', text: body.trim() } : null;
  const name = typeof meta.name === 'string' ? meta.name : '';
  const description = typeof meta.description === 'string' ? meta.description : '';
  const head = [name && `**${name}**`, description].filter(Boolean).join(': ');
  const whole = [head, body.trim()].filter(Boolean).join('\n\n');
  return whole ? { kind: 'para', text: whole } : null;
}

/** Claude Code names a project's folder after its path, with everything but letters and digits replaced. */
export function claudeProjectDirs(claudeHome: string, repo: string): string[] {
  const projects = path.join(claudeHome, 'projects');
  if (!fs.existsSync(projects)) return [];
  const slug = path.resolve(repo).replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();
  return fs
    .readdirSync(projects, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.toLowerCase() === slug)
    .map((e) => path.join(projects, e.name, 'memory'))
    .filter((dir) => fs.existsSync(dir));
}

/** Daily notes, named after their date, as OpenClaw keeps them in `memory/`. */
export const DAILY_NOTE = /^\d{4}-\d{2}-\d{2}(?:[-_][\w-]+)?\.md$/;

export function dailyNoteNames(...dirs: string[]): string[] {
  const names = new Set<string>();
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) if (DAILY_NOTE.test(name)) names.add(name);
  }
  return [...names].sort();
}
