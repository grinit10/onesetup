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
import type { InstructionPart, MemoryTargetId, ProfileDocId } from '../types.js';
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

/** Short descriptions shown in setup prompts, desktop UI, and `doctor` output for each instruction part. */
export const PROFILE_LABELS: Record<InstructionPart, string> = {
  soul: 'Soul: personality, tone, and boundaries',
  identity: 'Identity: name and style',
  user: 'User: who the agents work for',
  tools: 'Tools: local conventions',
  memory: 'Memory: what agents have learned',
};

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

/** Section headings placed under `# Profile` when combining profile docs into one instructions file. */
const SECTION_TITLES: Record<InstructionPart, string> = {
  soul: 'Soul',
  identity: 'Identity',
  user: 'User',
  tools: 'Tools',
  memory: 'Memory',
};

/**
 * Formats one non-empty profile or memory document as a `## <Title>` subsection under `# Profile`,
 * stripping its leading `# ...` title so heading levels stay nested cleanly.
 *
 * @param part - Profile or memory part being formatted.
 * @param text - Meaningful Markdown text for `part`.
 * @param source - Canonical file path shown in the `<!-- From ... -->` comment.
 * @returns Formatted Markdown subsection.
 */
function section(part: InstructionPart, text: string, source: string): string {
  const body = text.replace(/^#\s+.*\n+/, '').trim();
  return `## ${SECTION_TITLES[part]}\n\n<!-- From ${source} -->\n\n${body}`;
}

/**
 * Combines `AGENTS.md` with any non-empty profile documents and memory listed in `parts`.
 * If every requested part is empty, returns `agentsMd` untouched.
 *
 * @example
 * composeInstructions('# Repo Rules', ['soul', 'user'], (p) => (p === 'user' ? '# User\n\n- Prefers TypeScript' : ''));
 * // Returns:
 * // "# Repo Rules\n\n---\n\n# Profile\n\n## User\n\n<!-- From ~/.agents/USER.md -->\n\n- Prefers TypeScript"
 *
 * @param agentsMd - Base `AGENTS.md` text.
 * @param parts - Ordered list of profile/memory parts to append when non-empty.
 * @param read - Callback returning the raw file text for a given part.
 * @returns Combined Markdown instructions.
 */
export function composeInstructions(agentsMd: string, parts: readonly InstructionPart[], read: (part: InstructionPart) => string): string {
  const sections = parts
    .map((part) => ({ part, text: meaningfulText(read(part)) }))
    .filter((s) => s.text)
    .map((s) => section(s.part, s.text, s.part === 'memory' ? '~/.agents/memory/MEMORY.md' : `~/.agents/${PROFILE_FILES[s.part]}`));
  if (sections.length === 0) return agentsMd;
  return [agentsMd, '---', '# Profile', ...sections].filter(Boolean).join('\n\n');
}

/**
 * Convenience wrapper around {@link composeInstructions} that reads profile and memory files from `root` (`~/.agents/`).
 *
 * @param root - Path to `~/.agents`.
 * @param agentsMd - Base `AGENTS.md` text.
 * @param parts - Ordered list of parts to include when non-empty.
 * @param read - Reader function taking an absolute file path and returning its text or `null`.
 * @returns Combined Markdown instructions.
 */
export function composeGlobalInstructions(root: string, agentsMd: string, parts: readonly InstructionPart[], read: (file: string) => string | null): string {
  return composeInstructions(agentsMd, parts, (part) =>
    read(part === 'memory' ? path.join(root, 'memory', 'MEMORY.md') : profilePath(root, part)) ?? ''
  );
}
