import { isObject } from './jsonc.js';
import { normalizeEol, sha256 } from './fs-utils.js';

/** Who a captured note came from. It is kept in a comment at the end of the note, which the session hook also reads. */
export interface CaptureMark {
  auto: boolean;
  client: string;
  /** When that session was last active, or when someone chose it. Only later work may replace the note by itself. */
  at: string;
}

const MARK = /\n<!-- onesetup:capture (\{.*\}) -->\s*$/;

export function addCaptureMark(note: string, mark: CaptureMark): string {
  const body = note.trimEnd();
  return `${body}\n\n<!-- onesetup:capture ${JSON.stringify({ ...mark, sha: sha256(body) })} -->\n`;
}

/** The mark of a captured note, or null when the note was written or edited by hand. */
export function readCaptureMark(note: string): CaptureMark | null {
  const text = normalizeEol(note);
  const match = MARK.exec(text);
  if (!match?.[1]) return null;
  try {
    const value: unknown = JSON.parse(match[1]);
    if (!isObject(value) || value.sha !== sha256(text.slice(0, match.index).trimEnd())) return null;
    return { auto: value.auto === true, client: String(value.client), at: String(value.at) };
  } catch {
    return null;
  }
}

/** The note as it should be saved: one that was edited is no longer a capture. */
export function dropStaleMark(note: string): string {
  return readCaptureMark(note) ? note : `${normalizeEol(note).replace(MARK, '').trimEnd()}\n`;
}
