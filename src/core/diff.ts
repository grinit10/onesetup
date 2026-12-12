/**
 * @module core/diff
 *
 * Builds standard unified diffs (`---` / `+++` / `@@ ... @@`) with zero external packages
 * so `diff`, `plan`, and `sync --dry-run` can preview file changes safely.
 *
 * Safety & performance guards:
 * - Memory cap: identical lines at the start and end of both files are skipped first, and if
 *   the remaining middle section is still too large (`> MAX_CELLS`), it falls back to showing
 *   old lines as removed and new lines as added instead of allocating huge tables.
 * - Secret masking: hides single-line secrets (`redactSecrets`) and interior lines of
 *   multi-line private keys (`privateKeyLines`) before printing any diff lines.
 */

import { normalizeEol } from './fs-utils.js';
import { privateKeyLines, redactSecrets } from './redact.js';

/** Number of unchanged lines shown above and below each changed line in a diff hunk. */
const CONTEXT = 3;
/** Maximum grid cells (`a.length * b.length`) allowed for line matching before falling back to replace-all. */
const MAX_CELLS = 4_000_000;

/** A single line inside the computed diff stream. */
interface Line {
  /** `' '` = unchanged context line, `'-'` = deleted line, `'+'` = added line. */
  op: ' ' | '-' | '+';
  /** Line content without its trailing newline. */
  text: string;
}

/**
 * Finds the best line-by-line match between the changed middle sections of two files
 * (after identical leading and trailing lines have already been trimmed off).
 *
 * If `a.length * b.length` exceeds {@link MAX_CELLS}, skips the grid search and simply marks
 * every line in `a` as `-` followed by every line in `b` as `+` so huge files cannot blow up memory.
 *
 * @param a - Changed middle lines from the old file.
 * @param b - Changed middle lines from the new file.
 * @returns Ordered list of unchanged, removed, and added {@link Line} items turning `a` into `b`.
 */
function diffMiddle(a: string[], b: string[]): Line[] {
  if (a.length * b.length > MAX_CELLS) {
    return [...a.map((text): Line => ({ op: '-', text })), ...b.map((text): Line => ({ op: '+', text }))];
  }
  const width = b.length + 1;
  // Build a flat bottom-up table of Longest Common Subsequence lengths, indexed as `i * width + j`.
  const lcs = new Uint32Array((a.length + 1) * width);
  const at = (i: number, j: number): number => lcs[i * width + j]!;
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lcs[i * width + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const out: Line[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ op: ' ', text: a[i]! });
      i += 1;
      j += 1;
    } else if (i < a.length && (j >= b.length || at(i + 1, j) >= at(i, j + 1))) {
      // On a tie, emit deletions (`-`) before additions (`+`) to match standard git/unified diff order.
      out.push({ op: '-', text: a[i]! });
      i += 1;
    } else {
      out.push({ op: '+', text: b[j]! });
      j += 1;
    }
  }
  return out;
}

/**
 * Splits file text into normalized lines.
 *
 * Converts `\r\n` to `\n` and removes one trailing `\n` first so an empty file gives `[]`
 * and a normal newline-terminated file does not get an extra fake blank line at the end.
 *
 * @param text - File content, or `null` if the file does not exist.
 * @returns Array of line strings without newline characters.
 */
function toLines(text: string | null): string[] {
  return text ? normalizeEol(text).replace(/\n$/, '').split('\n') : [];
}

/**
 * Builds a standard unified diff string comparing `before` and `after`.
 * Pass `null` for `before` (new file) or `after` (deleted file) to show `/dev/null` on that side.
 *
 * Multi-line private keys and single-line tokens/passwords are masked before returning
 * so secrets are never printed in diff previews.
 *
 * @example
 * unifiedDiff('CLAUDE.md', 'line 1\nold\n', 'line 1\nnew\n');
 * // --- CLAUDE.md
 * // +++ CLAUDE.md
 * // @@ -1,2 +1,2 @@
 * //  line 1
 * // -old
 * // +new
 *
 * @param filePath - File path shown in the `---` and `+++` header lines.
 * @param before - Original text, or `null` if the file is being created.
 * @param after - New text, or `null` if the file is being deleted.
 * @returns Unified diff text (or just the `---`/`+++` headers if both sides have identical lines).
 */
export function unifiedDiff(filePath: string, before: string | null, after: string | null): string {
  const a = toLines(before);
  const b = toLines(after);
  // Skip matching lines at the start and end first so diffMiddle only compares the changed center.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;

  const context = (text: string): Line => ({ op: ' ', text });
  const lines = [
    ...a.slice(0, start).map(context),
    ...diffMiddle(a.slice(start, a.length - end), b.slice(start, b.length - end)),
    ...a.slice(a.length - end).map(context),
  ];

  // Mark each changed line plus CONTEXT lines around it; nearby changes automatically merge into one hunk.
  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (l.op === ' ') return;
    for (let k = i - CONTEXT; k <= i + CONTEXT; k += 1) keep.add(k);
  });

  // Collect PEM private-key lines from the full text first, because line-by-line redaction cannot see BEGIN/END headers.
  const keyLines = new Set([before, after].flatMap((text) => [...privateKeyLines(normalizeEol(text ?? ''))]));
  const redact = (text: string): string => (keyLines.has(text) ? '<redacted private key>' : redactSecrets(text));

  const out = [`--- ${before === null ? '/dev/null' : filePath}`, `+++ ${after === null ? '/dev/null' : filePath}`];
  let oldNo = 1;
  let newNo = 1;
  for (let i = 0; i < lines.length; ) {
    if (!keep.has(i)) {
      // Unchanged lines outside any hunk advance old and new line numbers equally.
      oldNo += 1;
      newNo += 1;
      i += 1;
      continue;
    }
    const hunk: Line[] = [];
    for (; keep.has(i) && i < lines.length; i += 1) hunk.push(lines[i]!);
    const oldLen = hunk.filter((l) => l.op !== '+').length;
    const newLen = hunk.filter((l) => l.op !== '-').length;
    // Unified diff uses line number 0 when a side has 0 lines in the hunk (pure add or pure delete).
    out.push(`@@ -${oldLen ? oldNo : oldNo - 1},${oldLen} +${newLen ? newNo : newNo - 1},${newLen} @@`);
    out.push(...hunk.map((l) => l.op + redact(l.text)));
    oldNo += oldLen;
    newNo += newLen;
  }
  return out.join('\n');
}
