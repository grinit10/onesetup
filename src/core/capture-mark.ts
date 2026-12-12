/**
 * @module core/capture-mark
 *
 * Tags auto-captured handoff notes with a small hidden HTML comment at the end of the file
 * so Onesetup can tell a machine-captured snapshot apart from a note you wrote or edited
 * yourself.
 *
 * How it fits into Onesetup:
 * - When a background watcher or hook saves a session note automatically, {@link addCaptureMark}
 *   appends `{ auto, client, at, sha }` inside `<!-- onesetup:capture ... -->`.
 * - If a person later edits that note by hand, the body's SHA-256 hash no longer matches `sha`.
 * - {@link readCaptureMark} treats a mismatched hash as `null`, and {@link dropStaleMark} strips
 *   the outdated comment before saving so future auto-captures will not overwrite manual edits.
 */

import { isObject } from './jsonc.js';
import { normalizeEol, sha256 } from './fs-utils.js';

/** Metadata stored in the hidden HTML comment at the bottom of a captured handoff note. */
export interface CaptureMark {
  /** `true` if captured automatically by a hook or watcher; `false` if picked manually by the user. */
  auto: boolean;
  /** Name/ID of the client where the session came from (for example, `'codex'` or `'claude-code'`). */
  client: string;
  /** ISO timestamp of when the session was last active or selected. Only newer work may overwrite it. */
  at: string;
}

/** Matches the trailing `<!-- onesetup:capture {...} -->` HTML comment at the end of a note. */
const MARK = /\n<!-- onesetup:capture (\{.*\}) -->\s*$/;

/**
 * Appends a signed `<!-- onesetup:capture ... -->` comment to the end of a handoff note.
 *
 * Computes a SHA-256 fingerprint of the trimmed note body (`note.trimEnd()`) and stores it
 * alongside `mark` so any future manual edit to the note body can be detected.
 *
 * @example
 * addCaptureMark('# Handoff\nWorking on tests.\n', {
 *   auto: true,
 *   client: 'codex',
 *   at: '2026-12-12T10:00:00Z',
 * });
 * // => '# Handoff\nWorking on tests.\n\n<!-- onesetup:capture {"auto":true,"client":"codex","at":"2026-12-12T10:00:00Z","sha":"..."} -->\n'
 *
 * @param note - Markdown note text (trailing whitespace is trimmed before hashing).
 * @param mark - Capture info (`auto`, `client`, `at`) to embed.
 * @returns Note text followed by a blank line and the trailing HTML capture comment.
 */
export function addCaptureMark(note: string, mark: CaptureMark): string {
  const body = note.trimEnd();
  return `${body}\n\n<!-- onesetup:capture ${JSON.stringify({ ...mark, sha: sha256(body) })} -->\n`;
}

/**
 * Reads the capture tag from a note, or returns `null` if the note was written or edited by hand.
 *
 * Converts `\r\n` to `\n` before hashing so opening/saving the file across Windows and macOS/Linux
 * does not break the fingerprint on an unedited capture.
 *
 * @example
 * const tagged = addCaptureMark('Done step 1', { auto: true, client: 'codex', at: '2026-12-12T10:00:00Z' });
 * readCaptureMark(tagged);                 // => { auto: true, client: 'codex', at: '2026-12-12T10:00:00Z' }
 * readCaptureMark(tagged + '\nMy note');   // => null (body was edited, so the hash no longer matches)
 *
 * @param note - Full text of the handoff note to check.
 * @returns Parsed {@link CaptureMark} if the comment is valid and matches the body hash; otherwise `null`.
 */
export function readCaptureMark(note: string): CaptureMark | null {
  const text = normalizeEol(note);
  const match = MARK.exec(text);
  if (!match?.[1]) return null;
  try {
    const value: unknown = JSON.parse(match[1]);
    // Check the hash against everything before the comment; any edit to the body invalidates the mark.
    if (!isObject(value) || value.sha !== sha256(text.slice(0, match.index).trimEnd())) return null;
    return { auto: value.auto === true, client: String(value.client), at: String(value.at) };
  } catch {
    return null;
  }
}

/**
 * Prepares a note for saving: if someone edited the body, strips the outdated capture comment
 * so the note is clearly treated as hand-written from now on.
 *
 * @example
 * // If `note` was NOT edited since capture -> returns `note` untouched.
 * // If `note` WAS edited -> removes the trailing `<!-- onesetup:capture ... -->` line.
 * const clean = dropStaleMark(editedNote);
 *
 * @param note - Note text to clean before writing to disk.
 * @returns The original note if its capture mark is still valid, or the body without the stale mark.
 */
export function dropStaleMark(note: string): string {
  return readCaptureMark(note) ? note : `${normalizeEol(note).replace(MARK, '').trimEnd()}\n`;
}
