/**
 * @module core/memory
 *
 * Keeps agent memory files in sync across different formats without losing edits or accidentally
 * wiping memories when a file does not exist yet.
 *
 * How it fits into Onesetup:
 * - Agents store memories differently: `~/.agents/memory/MEMORY.md` and OpenClaw use Markdown, Hermes uses
 *   plain text blocks separated by `§` lines with strict character limits, Gemini uses a bullet list under
 *   `## Gemini Added Memories`, and Claude Code keeps one Markdown file per memory inside a project folder.
 * - {@link mergeMemory} merges all copies of a document using the last-synced hash list (`MemoryState` v2):
 *   if an agent had a memory during the last sync and deleted it, it gets deleted everywhere; anything
 *   still present or newly added is kept, keeping the canonical order first and placing new foreign items
 *   right after the item they followed in their original file.
 * - {@link project} filters and formats the merged list for each store (and stops if a character limit is
 *   reached), and {@link planMemory} queues the file updates through {@link Plan}.
 *
 * Safety rules:
 * - A store whose `entries` is `null` (the file or folder does not exist yet) never causes deletions or
 *   additions, so a fresh or missing agent folder will never erase memories from other agents.
 * - If a store already contains an entry, Onesetup writes it back in that store's own wording (`own.get(...)`)
 *   so minor formatting differences do not cause needless rewrites.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseFrontmatter, yamlScalar } from './frontmatter.js';
import { isDirectory, normalizeEol } from './fs-utils.js';
import { isObject } from './jsonc.js';
import type { Plan } from './plan.js';

/** The kind of block a single memory entry represents inside a Markdown document. */
export type EntryKind = 'heading' | 'item' | 'para' | 'code' | 'comment';

/** One piece of a memory file (a heading, bullet item, paragraph, code block, or HTML comment). */
export interface MemoryEntry {
  /** Block type, which controls how {@link entryKey}, {@link plainText}, and store codecs handle it. */
  kind: EntryKind;
  /** Raw text of the block, without trailing blank lines. */
  text: string;
}

/** Matches Markdown bullet (`-`, `*`, `+`) or numbered (`1.`, `1)`) list prefixes, plus optional `[ ]` / `[x]` checkboxes. */
const LIST_MARKER = /^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/;
/** Matches the opening or closing line of a fenced code block (``` or ~~~). */
const FENCE = /^\s{0,3}(```|~~~)/;
/** Matches Markdown headings (`#` through `######`). */
const HEADING = /^\s{0,3}#{1,6}(?:\s|$)/;
/** Matches a Markdown horizontal rule (`---`, `***`, `___`); treated like a heading for layout, not a memory. */
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;

/**
 * Builds a normalized comparison key for a {@link MemoryEntry} so the same fact matches across different
 * formats (for example, `- Use pnpm` in Markdown and `Use pnpm` in Hermes plain text both produce `'Use pnpm'`).
 *
 * @param entry - Entry to build a comparison key for.
 * @returns Normalized identity string (`#...` for headings/rules, `code:`/`comment:` for those blocks, or plain text).
 */
export function entryKey(entry: MemoryEntry): string {
  if (entry.kind === 'heading') return RULE.test(entry.text) ? '#---' : `#${entry.text.replace(/^\s*#+/, '').replace(/\s+/g, ' ').trim()}`;
  if (entry.kind === 'code' || entry.kind === 'comment') return `${entry.kind}:${normalizeEol(entry.text).trim()}`;
  return plainText(entry).replace(/\s+/g, ' ').trim();
}

/**
 * Strips list bullets and hanging indentation from an entry to get its plain text.
 *
 * @example
 * plainText({ kind: 'item', text: '- First line\n  second line' });
 * // Returns: 'First line\nsecond line'
 *
 * @param entry - Entry to unwrap.
 * @returns Plain text without list markers or continuation indentation.
 */
export function plainText(entry: MemoryEntry): string {
  if (entry.kind !== 'item') return entry.text.trim();
  const [first = '', ...rest] = entry.text.split('\n');
  const marker = LIST_MARKER.exec(first)?.[0].length ?? 0;
  // Dedent wrapped continuation lines by at least 2 spaces (or the list marker width) so multi-line items round-trip cleanly.
  const dedent = rest.map((line) => line.replace(new RegExp(`^ {0,${Math.max(2, marker)}}`), ''));
  return [first.slice(marker), ...dedent].join('\n').trim();
}

/**
 * Splits a Markdown document into individual blocks (headings, list items, paragraphs, code blocks, and HTML comments).
 * Multi-line list items stay together as one entry even across indented continuation lines or blank lines followed by
 * indented text.
 *
 * @param text - Raw Markdown document text.
 * @returns Ordered list of parsed {@link MemoryEntry} blocks.
 */
export function parseMarkdown(text: string): MemoryEntry[] {
  const lines = normalizeEol(text).replace(/^\uFEFF/, '').split('\n');
  const out: MemoryEntry[] = [];
  let i = 0;
  const isBlank = (n: number): boolean => !lines[n]!.trim();
  const startsBlock = (line: string): boolean => HEADING.test(line) || RULE.test(line) || FENCE.test(line) || LIST_MARKER.test(line) || /^\s*<!--/.test(line);
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const start = i;
    let kind: EntryKind;
    if (FENCE.test(line)) {
      kind = 'code';
      const fence = FENCE.exec(line)![1]!;
      i += 1;
      while (i < lines.length && !lines[i]!.trimStart().startsWith(fence)) i += 1;
      i += 1;
    } else if (/^\s*<!--/.test(line)) {
      kind = 'comment';
      while (i < lines.length && !lines[i]!.includes('-->')) i += 1;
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
        if (j < lines.length && /^\s{2,}\S/.test(lines[j]!) && !HEADING.test(lines[j]!)) i = j;
        else break;
      }
    } else {
      kind = 'para';
      i += 1;
      while (i < lines.length && !isBlank(i) && !startsBlock(lines[i]!)) i += 1;
    }
    const body = lines.slice(start, Math.min(i, lines.length)).join('\n').replace(/\s+$/, '');
    if (body.trim()) out.push({ kind, text: body });
  }
  return out;
}

/**
 * Turns a list of {@link MemoryEntry} blocks back into Markdown text.
 * Consecutive list items are placed on adjacent lines; all other blocks have a blank line between them.
 *
 * @param entries - Blocks to turn into Markdown.
 * @returns Markdown text ending with a newline, or `''` if `entries` is empty.
 */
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

/**
 * Turns plain text from another store into a Markdown bullet item, indenting any extra lines by 2 spaces.
 *
 * @param text - Plain text (one or more lines).
 * @returns A {@link MemoryEntry} with `kind: 'item'`.
 */
export function toItem(text: string): MemoryEntry {
  const [first = '', ...rest] = text.trim().split('\n');
  return { kind: 'item', text: [`- ${first}`, ...rest.map((l) => (l.trim() ? `  ${l}` : ''))].join('\n') };
}

/** Defines how a specific memory store reads, writes, filters, and converts entries. */
export interface MemoryCodec {
  /** Parse raw file text into {@link MemoryEntry} blocks. */
  parse(text: string): MemoryEntry[];
  /** Format entries back into the store's native file text. */
  render(entries: readonly MemoryEntry[]): string;
  /** Return `true` if this store can hold `entry`; unsupported blocks stay in the other stores. */
  accepts(entry: MemoryEntry): boolean;
  /** Convert an entry from another store into the shape this store expects. */
  adapt(entry: MemoryEntry): MemoryEntry;
}

/** Full Markdown codec used for `~/.agents/` files; keeps every block kind (including comments and headings) as-is. */
export const markdownCodec: MemoryCodec = {
  parse: parseMarkdown,
  render: renderMarkdown,
  accepts: () => true,
  adapt: (entry) => entry,
};

/** Markdown codec for other agents' files: drops HTML guidance comments from the canonical template. */
export const targetMarkdownCodec: MemoryCodec = { ...markdownCodec, accepts: (entry) => entry.kind !== 'comment' };

/** Boilerplate sentence from older template files that should not be copied as a real memory. */
const TEMPLATE_TEXT = new Set(['Durable machine-wide preferences and context.']);

/**
 * Checks whether an entry contains real information rather than an empty template label (`**Name:**`)
 * or an italic hint (`*Fill this in*`), so unfilled starter forms are not copied into plain-fact stores.
 *
 * @param entry - Entry to check.
 * @returns `true` if at least one word of two or more letters/digits remains after removing form labels and hints.
 */
export function hasSubstance(entry: MemoryEntry): boolean {
  const text = plainText(entry);
  // Reject entries wrapped entirely in italics (`*...*` or `_..._`), which represent template placeholder hints.
  if (/^([_*])(?!\1)[\s\S]*\1$/.test(text)) return false;
  // Strip bold form keys (`**Name:**`, `**Name**:`), emphasis markers, and `(optional)` annotations before checking for content.
  const words = text.replace(/\*\*[^*]*:\*\*|\*\*[^*]*\*\*:|[_*`]/g, '').replace(/\([^)]*optional[^)]*\)/gi, '');
  return /[\p{L}\p{N}]{2,}/u.test(words);
}

/**
 * Codec for Hermes memory files (`memories/MEMORY.md` and `memories/USER.md`),
 * which store plain text entries separated by a line containing only `§`.
 */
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

/** Codec for a plain Markdown bullet list, such as the `## Gemini Added Memories` section in `GEMINI.md`. */
export const listCodec: MemoryCodec = {
  parse: (text) => parseMarkdown(text).filter((e) => e.kind === 'item'),
  render: (entries) => renderMarkdown(entries.map((e) => (e.kind === 'item' ? e : toItem(plainText(e))))),
  accepts: (entry) => (entry.kind === 'item' || entry.kind === 'para') && hasSubstance(entry),
  adapt: (entry) => (entry.kind === 'item' ? entry : toItem(plainText(entry))),
};

/**
 * Converts a plain-text entry from a non-Markdown store (like Hermes) into a Markdown bullet item
 * unless it spans multiple paragraphs, in which case it stays a paragraph.
 *
 * @param entry - Entry coming from a foreign store.
 * @returns Bullet item or unchanged multi-paragraph entry.
 */
export function fromForeign(entry: MemoryEntry): MemoryEntry {
  return entry.kind === 'para' && !entry.text.includes('\n\n') ? toItem(entry.text) : entry;
}

/** Describes one place on disk (a file or directory) that holds a copy of a memory document. */
export interface MemoryStore {
  /** Stable ID saved in sync state (for example, `'canonical'`, `'hermes'`, `'openclaw'`). */
  id: string;
  /** Friendly name shown in plan messages and character-limit notes. */
  label: string;
  /** File or folder path for this store. */
  path: string;
  /** Entries currently in this store, or `null` if the file/folder does not exist yet (so it cannot vote to delete). */
  entries: MemoryEntry[] | null;
  /** Codec used to parse, filter, convert, and format entries for this store. */
  codec: MemoryCodec;
  /** Optional maximum character count (such as Hermes's `memory_char_limit`). */
  limit?: number;
  /** Plans writing updated entries; omitted for stores written indirectly by another adapter (like `GEMINI.md`). */
  write?(entries: MemoryEntry[]): void;
  /** `true` if Onesetup may create this file when it does not exist yet and there are entries to write. */
  canCreate: boolean;
}

/**
 * Filters and formats a merged entry list for one store, stopping before `store.limit` characters are exceeded.
 *
 * @param store - Target store's `codec` and optional `limit`.
 * @param entries - Full merged list of entries for the document.
 * @returns `kept` entries that fit, and `left` (how many entries were left out because of `store.limit`).
 */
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

/** Extracts the normalized comparison key for every entry in `entries`. */
const keysOf = (entries: readonly MemoryEntry[]): string[] => entries.map(entryKey);

/**
 * Creates a short 20-character SHA-256 hash of a normalized entry key so sync state files stay small
 * and do not store private memory text on disk.
 *
 * @param key - Normalized key from {@link entryKey}.
 * @returns First 20 hex characters of the SHA-256 hash.
 */
export const hashKey = (key: string): string => createHash('sha256').update(key).digest('hex').slice(0, 20);

/**
 * Merges multiple copies of a memory document while respecting deletions.
 *
 * How it works:
 * 1. If a store had a memory hash in its last-synced snapshot (`last`) and no longer has it now, that
 *    memory is treated as deleted and removed from all stores.
 * 2. Remaining and newly added entries are combined, keeping the canonical store's order first and inserting
 *    new entries from other stores right after the entry they followed there.
 *
 * @example
 * // Canonical has ['- A', '- B']; Hermes added 'C' after 'A' -> ['- A', '- C', '- B'].
 * // If Hermes previously synced ['A', 'B'] and now only has ['A'], 'B' is deleted -> ['- A'].
 *
 * @param stores - Stores to merge, with the canonical store listed first.
 * @returns Merged, deduplicated list of surviving {@link MemoryEntry} items.
 */
export function mergeMemory(
  stores: ReadonlyArray<Pick<MemoryStore, 'entries'> & { codec?: MemoryCodec; last?: ReadonlySet<string> | undefined }>
): MemoryEntry[] {
  // Phase 1: Collect deletions. Any hash present in a store's last-synced baseline (`last`) but absent now was deleted.
  const removed = new Set<string>();
  for (const store of stores) {
    if (!store.entries || !store.last) continue;
    const has = new Set(keysOf(store.entries).map(hashKey));
    for (const hash of store.last) if (!has.has(hash)) removed.add(hash);
  }
  // Phase 2: Merge surviving and newly added entries using anchor-based insertion so relative order is preserved.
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

/** One logical memory document (like `MEMORY.md` or a daily note) synced across multiple stores. */
export interface MemoryDocument {
  /** Unique document ID saved in {@link MemoryState.documents} (such as `'memory'`, `'user'`, or `'daily/2026-01-01.md'`). */
  id: string;
  /** Friendly document name used in warning notes. */
  label: string;
  /** Participating stores, with the canonical store first. */
  stores: MemoryStore[];
}

/** Saved sync state (version 2) recording which entry hashes each store had after the previous sync. */
export interface MemoryState {
  /** State file format version (`2`). */
  version: 2;
  /** Map of `documentId -> storeId -> entryHashes[]` from the last completed sync. */
  documents: Record<string, Record<string, string[]>>;
}

/**
 * Reads a saved `memory-sync.json` state string, falling back to an empty v2 state if the file is missing
 * or unreadable.
 *
 * @param text - Raw JSON file text, or `null` if the state file does not exist yet.
 * @returns Validated {@link MemoryState} object.
 */
export function parseMemoryState(text: string | null): MemoryState {
  try {
    const value: unknown = text === null ? null : JSON.parse(text);
    if (isObject(value) && value.version === 2 && isObject(value.documents)) return value as unknown as MemoryState;
  } catch {
    // A damaged state file only means that no store has a say in removals this time.
  }
  return { version: 2, documents: {} };
}

/** Result returned by {@link planMemory} with merged entries and any character-limit warnings. */
export interface MemoryPlanResult {
  /** Merged entries for each document, keyed by document ID. */
  merged: Map<string, MemoryEntry[]>;
  /** Warnings for stores (like Hermes) that could not fit every entry within their character limit. */
  notes: string[];
}

/** Checks whether two entry lists have the exact same length and matching {@link entryKey} at every position. */
const sameList = (a: readonly MemoryEntry[], b: readonly MemoryEntry[]): boolean =>
  a.length === b.length && a.every((e, i) => entryKey(e) === entryKey(b[i]!));

/**
 * Merges every document in `documents`, queues file writes on `plan` for stores that need updating,
 * and saves the updated hash snapshot to `statePath`.
 *
 * @param plan - Active {@link Plan} used to read/write files and the sync state.
 * @param statePath - Path to `memory-sync.json` (global) or `.memory-sync.json` (project).
 * @param documents - Memory documents to merge and sync.
 * @returns Merged entries per document plus any character-limit overflow notes.
 */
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
      if (store.write && (exists ? !sameList(kept, store.entries!) : kept.length > 0 && store.canCreate)) store.write(kept);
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

/**
 * Builds a {@link MemoryStore} for a single file on disk.
 * For Markdown files, any leading `# Title` line is kept as the file's title header instead of being
 * treated as a synced memory entry.
 *
 * @param plan - Active {@link Plan} for reading and writing the file.
 * @param args - Store settings (`id`, `label`, `path`, optional `codec`/`limit`/`title`, and `canCreate`).
 * @returns Ready-to-sync {@link MemoryStore}.
 */
export function fileStore(plan: Plan, args: { id: string; label: string; path: string; codec?: MemoryCodec; limit?: number; canCreate: boolean; title?: string }): MemoryStore {
  const codec = args.codec ?? markdownCodec;
  const text = plan.read(args.path);
  let entries = text === null ? null : codec.parse(text);
  let title = args.title ?? '';
  // Detach a leading level-1 heading so it acts as a file header rather than a syncable memory entry.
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

/** Heading inside a generated `GEMINI.md` where Gemini CLI / Antigravity stores its memories. */
export const GEMINI_MEMORY_HEADING = '## Gemini Added Memories';

/**
 * Extracts the text under a specific Markdown heading up to the next heading of the same or higher level.
 *
 * @example
 * readMarkdownSection('# Rules\n\n## Gemini Added Memories\n- Prefer pnpm\n\n## Notes\n...', '## Gemini Added Memories');
 * // Returns: '- Prefer pnpm\n'
 *
 * @param text - Full Markdown document, or `null`.
 * @param heading - Exact trimmed heading line to look for (for example, {@link GEMINI_MEMORY_HEADING}).
 * @returns Body text beneath `heading`, or `null` if the file or heading is missing.
 */
export function readMarkdownSection(text: string | null, heading: string): string | null {
  if (text === null) return null;
  const lines = normalizeEol(text).split('\n');
  const start = lines.findIndex((l) => l.trim() === heading);
  if (start < 0) return null;
  const level = /^#+/.exec(heading)?.[0].length ?? 2;
  let end = start + 1;
  while (end < lines.length && !new RegExp(`^#{1,${level}}\\s`).test(lines[end]!)) end += 1;
  return lines.slice(start + 1, end).join('\n');
}

/**
 * Builds a {@link MemoryStore} for Claude Code's per-project `memory/` folder.
 * Claude Code stores one `.md` file per memory (with `name` and `description` YAML frontmatter) plus a
 * `MEMORY.md` index listing links to every file.
 *
 * @param plan - Active {@link Plan} used to read, create, and delete individual memory files and `MEMORY.md`.
 * @param args - Store settings (`id`, `label`, and `dir` pointing to Claude Code's project `memory/` directory).
 * @returns Directory-backed {@link MemoryStore} (`canCreate` is `false` because Onesetup only syncs existing folders).
 */
export function claudeMemoryStore(plan: Plan, args: { id: string; label: string; dir: string }): MemoryStore {
  const { dir } = args;
  const index = path.join(dir, 'MEMORY.md');
  const files = isDirectory(dir)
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
    entries: isDirectory(dir) ? entries : null,
    canCreate: false,
    write(next) {
      const wanted = new Set(next.map(entryKey));
      let indexText = plan.read(index) ?? '';
      // Remove files whose entries were deleted in another store and prune their links from MEMORY.md.
      for (const [key, file] of byKey) {
        if (wanted.has(key)) continue;
        plan.deleteFile(path.join(dir, file), `${args.label} ${file}`);
        indexText = indexText
          .split('\n')
          .filter((l) => !l.includes(`](${file})`))
          .join('\n');
      }
      // Write new entries as slugged `.md` files with `onesetup: true` frontmatter and append links to MEMORY.md.
      const taken = new Set(files);
      for (const entry of next) {
        if (byKey.has(entryKey(entry))) continue;
        const text = plainText(entry);
        const first = text.split('\n')[0]!;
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

/**
 * Parses one Claude Code memory file into a {@link MemoryEntry}.
 * Files created by Onesetup have `onesetup: true` in their frontmatter and store the entry directly as the body;
 * files created by Claude Code combine `name`, `description`, and body so nothing is dropped when importing.
 *
 * @param text - Raw Markdown with YAML frontmatter from a Claude Code memory file.
 * @returns Parsed {@link MemoryEntry}, or `null` if the file has no text.
 */
function claudeEntry(text: string): MemoryEntry | null {
  const { meta, body } = parseFrontmatter(text);
  if (meta.onesetup === true || meta.onesetup === 'true') return body.trim() ? { kind: 'para', text: body.trim() } : null;
  const name = typeof meta.name === 'string' ? meta.name : '';
  const description = typeof meta.description === 'string' ? meta.description : '';
  const head = [name && `**${name}**`, description].filter(Boolean).join(': ');
  const whole = [head, body.trim()].filter(Boolean).join('\n\n');
  return whole ? { kind: 'para', text: whole } : null;
}

/**
 * Finds existing Claude Code `memory/` directories for a repository by converting `repo` into Claude's
 * project folder slug (every non-alphanumeric character replaced with `-`, lowercased).
 *
 * @example
 * // On Windows, `C:\Projects\braid` maps to `~/.claude/projects/c--projects-braid/memory`.
 *
 * @param claudeHome - Resolved Claude Code config folder (usually `~/.claude`).
 * @param repo - Repository root path to look up.
 * @returns Existing `memory/` directory paths matching `repo`.
 */
export function claudeProjectDirs(claudeHome: string, repo: string): string[] {
  const projects = path.join(claudeHome, 'projects');
  if (!isDirectory(projects)) return [];
  const slug = path.resolve(repo).replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();
  return fs
    .readdirSync(projects, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.toLowerCase() === slug)
    .map((e) => path.join(projects, e.name, 'memory'))
    .filter((dir) => isDirectory(dir));
}

/** Matches OpenClaw daily note filenames such as `2026-01-01.md` or `2026-01-01-deploy.md`. */
export const DAILY_NOTE = /^\d{4}-\d{2}-\d{2}(?:[-_][\w-]+)?\.md$/;

/**
 * Collects all unique, sorted daily note filenames found in any of `dirs`.
 *
 * @param dirs - Directories to scan for files matching {@link DAILY_NOTE}.
 * @returns Sorted list of filenames (for example, `['2026-01-01.md', '2026-01-02-notes.md']`).
 */
export function dailyNoteNames(...dirs: string[]): string[] {
  const names = new Set<string>();
  for (const dir of dirs) {
    if (!isDirectory(dir)) continue;
    for (const name of fs.readdirSync(dir)) if (DAILY_NOTE.test(name)) names.add(name);
  }
  return [...names].sort();
}
