import { normalizeEol } from './fs-utils.js';
import { privateKeyLines, redactSecrets } from './redact.js';

const CONTEXT = 3;
const MAX_CELLS = 4_000_000;

interface Line {
  op: ' ' | '-' | '+';
  text: string;
}

function diffMiddle(a: string[], b: string[]): Line[] {
  if (a.length * b.length > MAX_CELLS) {
    return [...a.map((text): Line => ({ op: '-', text })), ...b.map((text): Line => ({ op: '+', text }))];
  }
  const width = b.length + 1;
  const lcs = new Uint32Array((a.length + 1) * width);
  const at = (i: number, j: number): number => lcs[i * width + j] ?? 0;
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
      out.push({ op: ' ', text: a[i] ?? '' });
      i += 1;
      j += 1;
    } else if (i < a.length && (j >= b.length || at(i + 1, j) >= at(i, j + 1))) {
      out.push({ op: '-', text: a[i] ?? '' });
      i += 1;
    } else {
      out.push({ op: '+', text: b[j] ?? '' });
      j += 1;
    }
  }
  return out;
}

function toLines(text: string | null): string[] {
  return text ? normalizeEol(text).replace(/\n$/, '').split('\n') : [];
}

/** Render a standard unified diff; `null` means the file does not exist on that side. */
export function unifiedDiff(filePath: string, before: string | null, after: string | null): string {
  const a = toLines(before);
  const b = toLines(after);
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

  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (l.op === ' ') return;
    for (let k = i - CONTEXT; k <= i + CONTEXT; k += 1) keep.add(k);
  });

  // Redaction sees one line at a time here, which is not enough to recognize the inside of a key.
  const keyLines = new Set([before, after].flatMap((text) => [...privateKeyLines(normalizeEol(text ?? ''))]));
  const redact = (text: string): string => (keyLines.has(text) ? '<redacted private key>' : redactSecrets(text));

  const out = [`--- ${before === null ? '/dev/null' : filePath}`, `+++ ${after === null ? '/dev/null' : filePath}`];
  let oldNo = 1;
  let newNo = 1;
  for (let i = 0; i < lines.length; ) {
    if (!keep.has(i)) {
      // Everything outside a hunk is unchanged, so both sides advance together.
      oldNo += 1;
      newNo += 1;
      i += 1;
      continue;
    }
    const hunk: Line[] = [];
    for (; keep.has(i) && i < lines.length; i += 1) hunk.push(lines[i] ?? context(''));
    const oldLen = hunk.filter((l) => l.op !== '+').length;
    const newLen = hunk.filter((l) => l.op !== '-').length;
    out.push(`@@ -${oldLen ? oldNo : oldNo - 1},${oldLen} +${newLen ? newNo : newNo - 1},${newLen} @@`);
    out.push(...hunk.map((l) => l.op + redact(l.text)));
    oldNo += oldLen;
    newNo += newLen;
  }
  return out.join('\n');
}
