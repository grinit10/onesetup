/**
 * @module core/frontmatter
 *
 * Reads and writes the `---` YAML header block ("frontmatter") at the top of Markdown files,
 * used for skill files (`SKILL.md`), subagent files (`subagents/*.md`), and generated client files.
 *
 * Why a custom helper instead of a full YAML package:
 * - Onesetup only needs simple flat `key: value` metadata (strings, booleans, multiline `|`
 *   and `>` text blocks, and flat string lists when writing), so keeping this dependency-free
 *   avoids shipping a heavy YAML parser.
 */

/**
 * The two parts of a Markdown file after splitting off its `---` YAML header.
 */
export interface ParsedFrontmatter {
  /** Top-level `key: value` settings from the header, parsed as strings or booleans. */
  meta: Record<string, string | boolean>;
  /** Trimmed Markdown text after the closing `---` line (or the whole file if there was no header). */
  body: string;
}

/**
 * Converts a single YAML value string into a boolean or plain string.
 *
 * Unescapes double-quoted strings (`"..."`), single-quoted strings (`'...'`, where YAML
 * writes `''` for an apostrophe), strips trailing `# comments`, and converts `true`/`false`.
 *
 * @param raw - Raw value text after `key:`.
 * @returns `true` / `false` for booleans, or the unquoted string.
 */
function parseScalar(raw: string): string | boolean {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    try {
      return String(JSON.parse(raw));
    } catch {
      return raw.slice(1, -1);
    }
  }
  // In YAML single-quoted strings, two apostrophes (`''`) represent one literal `'`.
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replace(/''/g, "'");
  const plain = raw.replace(/\s+#.*$/, '');
  if (plain === 'true') return true;
  if (plain === 'false') return false;
  return plain;
}

/**
 * Parses the simple `key: value` YAML header used by skills and subagents, including
 * multiline `>` (folded into spaces) and `|` (keeps newlines) blocks.
 *
 * Strips a leading UTF-8 BOM and normalizes `\r\n` to `\n` first. Indented continuation
 * lines are unindented by their smallest common indent; nested YAML lists/maps (like `- item`
 * or `child: val`) are skipped instead of being smashed into the parent string.
 *
 * @example
 * parseFrontmatter('---\nname: reviewer\nreadonly: false\n---\nCheck code.\n');
 * // => { meta: { name: 'reviewer', readonly: false }, body: 'Check code.' }
 *
 * @param mdText - Full Markdown file text.
 * @returns Parsed `{ meta, body }` object.
 */
function scanFrontmatter(
  mdText: string,
  includeLists: boolean
): { meta: Record<string, string | boolean | string[]>; body: string } {
  const normalized = String(mdText || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/.exec(normalized);
  if (match?.[1] === undefined) return { meta: {}, body: normalized.trim() };

  const meta: Record<string, string | boolean | string[]> = {};
  const lines = match[1].split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^([a-zA-Z0-9_-]+):(?:\s+(.*))?$/.exec(lines[i]!);
    if (!m) continue;
    const key = m[1]!;
    const raw = (m[2] ?? '').trim();

    // Gather indented or blank lines right below this key so multiline values stay together.
    const nested: string[] = [];
    while (i + 1 < lines.length && /^(?:[ \t]+\S|\s*$)/.test(lines[i + 1]!)) {
      i += 1;
      nested.push(lines[i]!);
    }
    const indents = nested.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length);
    const indent = indents.length > 0 ? Math.min(...indents) : 0;
    const block = nested.map((l) => l.slice(indent).trimEnd());
    const nonEmptyBlock = block.filter(Boolean);
    // If the indented lines look like a nested YAML list or object, don't glue them onto the parent scalar.
    const isCollection = block.some((l) => /^(?:- |[\w-]+:(?: |$))/.test(l));

    if (includeLists && !raw && nonEmptyBlock.length > 0 && nonEmptyBlock.every((l) => /^-(?:\s+|$)/.test(l))) {
      meta[key] = nonEmptyBlock.map((l) => String(parseScalar(l.replace(/^-\s*/, '').trim())));
    } else if (includeLists && raw.startsWith('[') && raw.endsWith(']')) {
      const inner = raw.slice(1, -1).trim();
      meta[key] = inner ? inner.split(',').map((item) => String(parseScalar(item.trim()))).filter(Boolean) : [];
    } else if (/^\|[+-]?$/.test(raw)) meta[key] = block.join('\n').trimEnd();
    else if (/^>[+-]?$/.test(raw)) meta[key] = nonEmptyBlock.join(' ');
    else meta[key] = parseScalar(isCollection ? raw : [raw, ...block].join(' ').trim());
  }
  return { meta, body: (match[2] ?? '').trim() };
}

export function parseFrontmatter(mdText: string): ParsedFrontmatter {
  return scanFrontmatter(mdText, false) as ParsedFrontmatter;
}

/**
 * Parses a Markdown file's YAML header like {@link parseFrontmatter} (preserving unquoted colons
 * in scalar strings) while also decoding inline `[a, b]` and indented `- item` lists into `string[]`.
 *
 * @param mdText - Full Markdown file text.
 * @returns Parsed `{ meta, body }` object with scalar values and string arrays.
 */
export function parseYamlFrontmatter(mdText: string): { meta: Record<string, string | boolean | string[]>; body: string } {
  return scanFrontmatter(mdText, true);
}

/** Whether Markdown can be appended to another document without moving file-level metadata or invalid text. */
export function canMergeMarkdown(text: string): boolean {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  return !normalized.includes('\0') && !normalized.includes('\uFFFD') && !/^---[ \t]*\n/.test(normalized.trimStart());
}

/**
 * Formats a string for YAML so any YAML parser reads back the exact same string.
 *
 * Leaves simple strings unquoted (starting with a letter, safe characters only, no trailing
 * space, and not a YAML keyword like `true`, `null`, `yes`, `on`), and wraps anything else
 * in JSON double quotes (which is valid YAML 1.2).
 *
 * @example
 * yamlScalar('Read files'); // => 'Read files'
 * yamlScalar('yes');        // => '"yes"'
 * yamlScalar('a: b');       // => '"a: b"'
 *
 * @param value - String value to format.
 * @returns YAML-safe string (either plain or JSON-quoted).
 */
export function yamlScalar(value: string): string {
  const plainSafe =
    /^[A-Za-z][\w ,.()/&'-]*$/.test(value) && !value.endsWith(' ') && !/^(?:true|false|null|yes|no|on|off)$/i.test(value);
  return plainSafe ? value : JSON.stringify(value);
}

/**
 * Builds a complete Markdown document with a `---` YAML header block and body text.
 *
 * @example
 * renderFrontmatter({ name: 'reviewer', tools: ['Read', 'Grep'] }, 'Review the diff.', { comment: 'Generated by Onesetup' });
 * // ---
 * // # Generated by Onesetup
 * // name: reviewer
 * // tools:
 * //   - Read
 * //   - Grep
 * // ---
 * //
 * // Review the diff.
 *
 * @param meta - Header fields (`string`, `boolean`, or `string[]` rendered as a `- item` list).
 * @param body - Markdown body placed after the closing `---` line.
 * @param options - Optional formatting options.
 * @param options.comment - Optional single-line `#` comment placed right after the opening `---`.
 * @returns Formatted Markdown document ending with one trailing newline.
 */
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
