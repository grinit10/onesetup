/**
 * @module core/profile
 *
 * Manages Onesetup's shared profile documents (`SOUL.md`, `IDENTITY.md`, `USER.md`, `TOOLS.md`),
 * memory target descriptions, and how non-empty profile/memory sections are appended to agent instructions.
 *
 * How it fits into Onesetup:
 * - Hermes Agent and OpenClaw read `SOUL.md`, `USER.md`, etc. directly as separate files.
 * - Other clients (Claude Code, Codex, Antigravity, Cursor, Gemini CLI, etc.) only read a single main
 *   instructions file (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`), so {@link composeInstructions} appends
 *   any filled-in profile files and optional memory under a `# Profile` heading at the end.
 *
 * Key behavior:
 * - {@link meaningfulText} ignores HTML comments and Markdown headings, so brand-new starter template files
 *   contribute nothing until the user writes real text—leaving `AGENTS.md` unchanged for users who do not
 *   use profile files.
 */

import path from 'node:path';
import type { ClientId, InstructionPart, MemoryTargetId, ProfileDocId, ScopedRuleDef, SkillTargetFilter } from '../types.js';
import { matchesClientTarget, parseClientList, prepareInstructionsForClient } from './best-practices.js';
import { parseYamlFrontmatter } from './frontmatter.js';
import { normalizeEol } from './fs-utils.js';

/** Maps each profile document ID to its filename inside `~/.agents/` (matching Hermes and OpenClaw filenames). */
export const PROFILE_FILES: Record<ProfileDocId, string> = {
  soul: 'SOUL.md',
  identity: 'IDENTITY.md',
  user: 'USER.md',
  tools: 'TOOLS.md',
};

/** Ordered list of all profile document IDs (`['soul', 'identity', 'user', 'tools']`). */
export const PROFILE_IDS = Object.keys(PROFILE_FILES) as ProfileDocId[];

/** Short descriptions shown in setup prompts, desktop UI, and `doctor` output for each built-in instruction part. */
export const PROFILE_LABELS: Record<ProfileDocId | 'memory', string> = {
  soul: 'Soul: personality, tone, and boundaries',
  identity: 'Identity: name and style',
  user: 'User: who the agents work for',
  tools: 'Tools: local conventions',
  memory: 'Memory: what agents have learned',
};

/** Converts a document ID or filename stem (such as `'key-job'`) into a readable heading (`'Key job'`). */
export function humanizeDocTitle(id: string): string {
  const words = id.replace(/[-_]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : id;
}

/** Parsed result of a built-in or custom instruction Markdown document with optional YAML frontmatter. */
export interface ParsedInstructionDoc {
  title: string;
  description: string;
  globs?: string[];
  alwaysApply?: boolean;
  targets?: ClientId[];
  excludeTargets?: ClientId[];
  /** Meaningful Markdown body (frontmatter removed), or `''` if only comments/headings remain. */
  body: string;
}

/** Extracts a leading `# Heading` from Markdown body text, ignoring leading comments and blank lines. */
function firstHeading(body: string): string {
  const stripped = body.replace(/<!--[\s\S]*?-->/g, '').trimStart();
  const match = /^#\s+(.+?)\s*$/m.exec(stripped);
  return match ? match[1]!.trim() : '';
}

/**
 * Parses an instruction Markdown document (`SOUL.md`, `key-job.md`, etc.) with optional YAML
 * frontmatter (`title`, `description`, `targets`, `excludeTargets`).
 */
export function parseInstructionDoc(raw: string, fallbackId: string, where = fallbackId): ParsedInstructionDoc {
  const parsed = parseYamlFrontmatter(raw);
  const metaTitle = typeof parsed.meta.title === 'string' ? parsed.meta.title.trim() : '';
  const heading = firstHeading(parsed.body);
  const description = typeof parsed.meta.description === 'string' ? parsed.meta.description.trim() : '';
  const targets = parseClientList(parsed.meta.targets, `${where} targets`);
  const excludeTargets = parseClientList(parsed.meta.excludeTargets, `${where} excludeTargets`);
  return {
    title: metaTitle || heading || humanizeDocTitle(fallbackId),
    description,
    ...(typeof parsed.meta.alwaysApply === 'boolean' ? { alwaysApply: parsed.meta.alwaysApply } : {}),
    ...(targets !== undefined ? { targets } : {}),
    ...(excludeTargets !== undefined ? { excludeTargets } : {}),
    body: meaningfulText(parsed.body),
  };
}

/** Default parts appended to agent instructions (`memory` is excluded by default because it changes often). */
export const DEFAULT_INSTRUCTION_PARTS: readonly InstructionPart[] = ['soul', 'identity', 'user', 'tools'];

/** All external agent targets that support two-way memory syncing. */
export const MEMORY_TARGETS: readonly MemoryTargetId[] = ['hermes', 'openclaw', 'gemini', 'claude-code'];

/** Plain-English descriptions of what files each memory sync target reads and writes. */
export const MEMORY_TARGET_LABELS: Record<MemoryTargetId, string> = {
  hermes: 'Hermes Agent: memories/MEMORY.md and USER.md',
  openclaw: 'OpenClaw: MEMORY.md, USER.md, and daily notes',
  gemini: 'Gemini CLI and Antigravity: "Gemini Added Memories" in GEMINI.md',
  'claude-code': "Claude Code: each repository's automatic memory",
};

/**
 * Returns the full path to a profile Markdown file inside `~/.agents/`.
 *
 * @param globalRoot - Path to `~/.agents`.
 * @param id - Profile document ID (`'soul'`, `'identity'`, `'user'`, or `'tools'`).
 * @returns Full path such as `~/.agents/SOUL.md`.
 */
export function profilePath(globalRoot: string, id: ProfileDocId): string {
  return path.join(globalRoot, PROFILE_FILES[id]);
}

/**
 * Returns the trimmed document text if it contains real content, or `''` if it only contains headings
 * and HTML comments (like the default starter templates).
 *
 * @example
 * meaningfulText('# Soul\n\n<!-- Fill me in -->\n'); // -> ''
 * meaningfulText('# Soul\n\nBe direct and concise.\n'); // -> '# Soul\n\nBe direct and concise.'
 *
 * @param text - Raw Markdown file text, or `null`.
 * @returns Normalized text if at least one non-heading, non-comment line exists; otherwise `''`.
 */
export function meaningfulText(text: string | null): string {
  const normalized = normalizeEol(text ?? '').trim();
  const substance = normalized
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n')
    .filter((l) => l.trim() && !/^\s{0,3}#{1,6}(?:\s|$)/.test(l));
  return substance.length > 0 ? normalized : '';
}

/**
 * Starter Markdown files written into a fresh `~/.agents/` directory.
 * Because they only contain a heading and HTML comments, {@link composeInstructions} ignores them until
 * the user writes real instructions inside.
 */
export const PROFILE_TEMPLATES: Record<ProfileDocId, string> = {
  soul: `# Soul

<!--
Who your agents are: personality, tone, values, and boundaries. Onesetup gives this to every agent:
Hermes and OpenClaw read it as their own SOUL.md, and the others get it with their instructions.
Nothing is sent while this file holds only comments.
-->
`,
  identity: `# Identity

<!-- The agent's name, style, and how it introduces itself. OpenClaw reads it as IDENTITY.md. -->
`,
  user: `# User

<!--
Who the agents work for: name, role, time zone, and how you like to work.
Hermes and OpenClaw also add to this file as they learn about you, and Onesetup keeps every copy in step.
-->
`,
  tools: `# Tools

<!-- Local conventions for tools and commands on this computer. OpenClaw reads it as TOOLS.md. -->
`,
};

/** Section headings placed under `# Profile` when combining built-in profile docs into one instructions file. */
const SECTION_TITLES: Record<string, string> = {
  soul: 'Soul',
  identity: 'Identity',
  user: 'User',
  tools: 'Tools',
  memory: 'Memory',
};

/** Optional per-client filtering and custom doc metadata accepted by {@link composeInstructions}. */
export interface ComposeInstructionsOptions {
  clientId?: ClientId;
  sanitizePersona?: boolean;
  docTargets?: Partial<Record<string, SkillTargetFilter>>;
  docFiles?: Record<string, string>;
  docTitles?: Record<string, string>;
  onWarnings?: (part: string, warnings: string[]) => void;
}

/**
 * Formats one non-empty profile or memory document as a `## <Title>` subsection under `# Profile`,
 * stripping its leading `# ...` title so heading levels stay nested cleanly.
 */
function section(title: string, text: string, source: string): string {
  const body = text.replace(/^#\s+.*\n+/, '').trim();
  return `## ${title}\n\n<!-- From ${source} -->\n\n${body}`;
}

/** Returns the relative filename inside `~/.agents/` for a built-in or custom instruction part. */
function sourceNameForPart(part: InstructionPart, docFiles?: Record<string, string>): string {
  if (part === 'memory') return 'memory/MEMORY.md';
  if (Object.hasOwn(PROFILE_FILES, part)) return PROFILE_FILES[part as ProfileDocId];
  return docFiles?.[part] ?? `${part}.md`;
}

/**
 * Formats matching non-glob, non-`alwaysApply: false` scoped rules as `## <Title>` sections so
 * single-file clients without a `rules/` folder still receive custom instructions like `key-job.md`.
 */
export function formatInlinedScopedRules(
  rules: readonly ScopedRuleDef[] | undefined,
  clientId: ClientId,
  options: { sanitizePersona?: boolean; onWarnings?: (ruleName: string, warnings: string[]) => void } = {}
): string[] {
  if (!rules || rules.length === 0) return [];
  const sections: string[] = [];
  for (const rule of rules) {
    if (rule.globs?.length || rule.alwaysApply === false) continue;
    if (!matchesClientTarget(rule, clientId)) continue;
    const prepared = prepareInstructionsForClient(rule.body, clientId, { sanitizePersona: options.sanitizePersona });
    if (prepared.warnings.length > 0) options.onWarnings?.(rule.name, prepared.warnings);
    const cleaned = meaningfulText(prepared.text);
    if (!cleaned) continue;
    const title = rule.title?.trim() || humanizeDocTitle(rule.name);
    const body = cleaned.replace(/^#\s+.*\n+/, '').trim();
    sections.push(`## ${title}\n\n${body}`);
  }
  return sections;
}

/**
 * Combines `AGENTS.md` with any non-empty profile documents (built-in or custom `~/.agents/<name>.md`)
 * and memory listed in `parts`.
 *
 * When `options.clientId` is provided, each document's frontmatter `targets`/`excludeTargets` is
 * checked, YAML frontmatter is stripped, conditional directives and foreign persona lines are
 * processed via {@link prepareInstructionsForClient}, and any section that becomes empty is omitted.
 */
export function composeInstructions(
  agentsMd: string,
  parts: readonly InstructionPart[],
  read: (part: InstructionPart) => string,
  options: ComposeInstructionsOptions = {}
): string {
  const sections: string[] = [];
  for (const part of parts) {
    if (options.clientId && !matchesClientTarget(options.docTargets?.[part], options.clientId)) continue;
    const raw = read(part);
    const parsed = parseYamlFrontmatter(raw);
    let body = meaningfulText(parsed.body);
    if (!body) continue;
    if (options.clientId) {
      const prepared = prepareInstructionsForClient(body, options.clientId, { sanitizePersona: options.sanitizePersona });
      if (prepared.warnings.length > 0) options.onWarnings?.(part, prepared.warnings);
      body = meaningfulText(prepared.text);
      if (!body) continue;
    }
    const metaTitle = typeof parsed.meta.title === 'string' ? parsed.meta.title.trim() : '';
    const title = SECTION_TITLES[part] ?? options.docTitles?.[part] ?? (metaTitle || firstHeading(parsed.body) || humanizeDocTitle(part));
    sections.push(section(title, body, `~/.agents/${sourceNameForPart(part, options.docFiles)}`));
  }
  if (sections.length === 0) return agentsMd;
  return [agentsMd, '---', '# Profile', ...sections].filter(Boolean).join('\n\n');
}

/**
 * Convenience wrapper around {@link composeInstructions} that reads built-in and custom profile
 * and memory files from `root` (`~/.agents/`).
 */
export function composeGlobalInstructions(
  root: string,
  agentsMd: string,
  parts: readonly InstructionPart[],
  read: (file: string) => string | null,
  options: ComposeInstructionsOptions = {}
): string {
  return composeInstructions(
    agentsMd,
    parts,
    (part) => read(path.join(root, sourceNameForPart(part, options.docFiles))) ?? '',
    options
  );
}
