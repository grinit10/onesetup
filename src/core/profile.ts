import path from 'node:path';
import type { InstructionPart, MemoryTargetId, ProfileDocId } from '../types.js';
import { normalizeEol } from './fs-utils.js';

/** Central profile documents, kept in `~/.agents/`. Hermes and OpenClaw read files of the same names. */
export const PROFILE_FILES: Record<ProfileDocId, string> = {
  soul: 'SOUL.md',
  identity: 'IDENTITY.md',
  user: 'USER.md',
  tools: 'TOOLS.md',
};

export const PROFILE_IDS = Object.keys(PROFILE_FILES) as ProfileDocId[];

export const PROFILE_LABELS: Record<InstructionPart, string> = {
  soul: 'Soul: personality, tone, and boundaries',
  identity: 'Identity: name and style',
  user: 'User: who the agents work for',
  tools: 'Tools: local conventions',
  memory: 'Memory: what agents have learned',
};

/** Profile documents that every agent gets unless the config says otherwise. Memory changes often, so it is opt-in. */
export const DEFAULT_INSTRUCTION_PARTS: readonly InstructionPart[] = ['soul', 'identity', 'user', 'tools'];

export const MEMORY_TARGETS: readonly MemoryTargetId[] = ['hermes', 'openclaw', 'gemini', 'claude-code'];

export const MEMORY_TARGET_LABELS: Record<MemoryTargetId, string> = {
  hermes: 'Hermes Agent: memories/MEMORY.md and USER.md',
  openclaw: 'OpenClaw: MEMORY.md, USER.md, and daily notes',
  gemini: 'Gemini CLI and Antigravity: "Gemini Added Memories" in GEMINI.md',
  'claude-code': "Claude Code: each repository's automatic memory",
};

export function profilePath(globalRoot: string, id: ProfileDocId): string {
  return path.join(globalRoot, PROFILE_FILES[id]);
}

/** The text of a document, or an empty string when it only holds headings and comments, as the templates do. */
export function meaningfulText(text: string | null): string {
  const normalized = normalizeEol(text ?? '').trim();
  const substance = normalized
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n')
    .filter((l) => l.trim() && !/^\s{0,3}#{1,6}(?:\s|$)/.test(l));
  return substance.length > 0 ? normalized : '';
}

/** Templates for a new `~/.agents/`. They only hold comments, so nothing reaches an agent until they are filled in. */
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

const SECTION_TITLES: Record<InstructionPart, string> = {
  soul: 'Soul',
  identity: 'Identity',
  user: 'User',
  tools: 'Tools',
  memory: 'Memory',
};

/** A document inside generated instructions. Its own top heading is replaced, so the outline stays in order. */
function section(part: InstructionPart, text: string, source: string): string {
  const body = text.replace(/^#\s+.*\n+/, '').trim();
  return `## ${SECTION_TITLES[part]}\n\n<!-- From ${source} -->\n\n${body}`;
}

/**
 * The instructions an agent gets: AGENTS.md, then the chosen profile documents and memory, each when it has
 * something in it. Without any of them the result is AGENTS.md exactly, as it was before profiles existed.
 */
export function composeInstructions(agentsMd: string, parts: readonly InstructionPart[], read: (part: InstructionPart) => string): string {
  const sections = parts
    .map((part) => ({ part, text: meaningfulText(read(part)) }))
    .filter((s) => s.text)
    .map((s) => section(s.part, s.text, s.part === 'memory' ? '~/.agents/memory/MEMORY.md' : `~/.agents/${PROFILE_FILES[s.part]}`));
  if (sections.length === 0) return agentsMd;
  return [agentsMd, '---', '# Profile', ...sections].filter(Boolean).join('\n\n');
}
