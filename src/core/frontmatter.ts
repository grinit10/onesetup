export interface ParsedFrontmatter {
  meta: Record<string, string | boolean>;
  body: string;
}

function parseScalar(raw: string): string | boolean {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    try {
      return String(JSON.parse(raw));
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replace(/''/g, "'");
  const plain = raw.replace(/\s+#.*$/, '');
  if (plain === 'true') return true;
  if (plain === 'false') return false;
  return plain;
}

/** Parse the flat `key: value` YAML subset used by skills and subagents, including `>` and `|` blocks. */
export function parseFrontmatter(mdText: string): ParsedFrontmatter {
  const normalized = String(mdText || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/.exec(normalized);
  if (match?.[1] === undefined) return { meta: {}, body: normalized.trim() };

  const meta: Record<string, string | boolean> = {};
  const lines = match[1].split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^([a-zA-Z0-9_-]+):(?:\s+(.*))?$/.exec(lines[i] ?? '');
    if (!m?.[1]) continue;
    const key = m[1];
    const raw = (m[2] ?? '').trim();

    const nested: string[] = [];
    while (i + 1 < lines.length && /^(?:[ \t]+\S|\s*$)/.test(lines[i + 1] ?? '')) {
      i += 1;
      nested.push(lines[i] ?? '');
    }
    const indents = nested.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length);
    const indent = indents.length > 0 ? Math.min(...indents) : 0;
    const block = nested.map((l) => l.slice(indent).trimEnd());
    const isCollection = block.some((l) => /^(?:- |[\w-]+:(?: |$))/.test(l));

    if (/^\|[+-]?$/.test(raw)) meta[key] = block.join('\n').trimEnd();
    else if (/^>[+-]?$/.test(raw)) meta[key] = block.filter(Boolean).join(' ');
    else meta[key] = parseScalar(isCollection ? raw : [raw, ...block].join(' ').trim());
  }
  return { meta, body: (match[2] ?? '').trim() };
}

/** Render a string so any YAML parser reads back exactly the same value. */
export function yamlScalar(value: string): string {
  const plainSafe =
    /^[A-Za-z][\w ,.()/&'-]*$/.test(value) && !value.endsWith(' ') && !/^(?:true|false|null|yes|no|on|off)$/i.test(value);
  return plainSafe ? value : JSON.stringify(value);
}

export function renderFrontmatter(
  meta: Record<string, string | boolean | string[]>,
  body: string,
  { comment = '' }: { comment?: string } = {}
): string {
  const lines = ['---'];
  if (comment) lines.push(`# ${comment}`);
  for (const [key, value] of Object.entries(meta)) {
    if (Array.isArray(value)) lines.push(`${key}:`, ...value.map((v) => `  - ${yamlScalar(v)}`));
    else lines.push(`${key}: ${typeof value === 'boolean' ? String(value) : yamlScalar(value)}`);
  }
  return [...lines, '---', '', body.trim(), ''].join('\n');
}
