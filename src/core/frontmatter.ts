export interface ParsedFrontmatter {
  meta: Record<string, string | boolean>;
  body: string;
}

export function parseFrontmatter(mdText: string): ParsedFrontmatter {
  const normalized = String(mdText || '').replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match || match[1] === undefined || match[2] === undefined) {
    return { meta: {}, body: normalized.trim() };
  }
  const meta: Record<string, string | boolean> = {};
  const lines = match[1].split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const m = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!m || !m[1]) continue;
    const key = m[1];
    const rawVal = (m[2] ?? '').trim();

    if (rawVal === '>-' || rawVal === '|') {
      const folded: string[] = [];
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1] ?? '')) {
        i += 1;
        folded.push((lines[i] ?? '').trim());
      }
      meta[key] = folded.join(rawVal === '|' ? '\n' : ' ');
      continue;
    }

    if ((rawVal.startsWith('"') && rawVal.endsWith('"')) || (rawVal.startsWith("'") && rawVal.endsWith("'"))) {
      meta[key] = rawVal.slice(1, -1);
    } else if (rawVal === 'true') {
      meta[key] = true;
    } else if (rawVal === 'false') {
      meta[key] = false;
    } else {
      meta[key] = rawVal;
    }
  }
  return { meta, body: match[2].trim() };
}
