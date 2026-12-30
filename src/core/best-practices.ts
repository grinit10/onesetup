/**
 * @module core/best-practices
 *
 * Central client best-practice specifications, target filtering, conditional Markdown directive
 * parsing, and compatibility lint checks used by `sync`, `rules-preview`, and `audit`.
 *
 * Why this lives in one place:
 * - Every client has different limits and sensitivities (for example Windsurf truncates rule files
 *   over 6,000 characters, and Google Gemini / Antigravity can reject prompts containing another
 *   agent's identity text such as "You are Hermes Agent").
 * - Keeping the rules declarative in {@link CLIENT_SPECS} makes sync deterministic and offline,
 *   while letting `scripts/check-upstream-specs.mjs` verify documentation references in CI.
 */

import type {
  BestPracticeFinding,
  ClientBestPracticeSpec,
  ClientId,
  InstructionPart,
  SkillTargetFilter,
} from '../types.js';

/** Ordered list of all 12 client IDs supported by Onesetup. */
export const CLIENT_IDS: readonly ClientId[] = [
  'antigravity',
  'claude-code',
  'claude-desktop',
  'codex',
  'cursor',
  'windsurf',
  'devin',
  'copilot',
  'gemini-cli',
  'opencode',
  'hermes',
  'openclaw',
];

const CLIENT_ID_SET = new Set<string>(CLIENT_IDS);

/** Best-practice specifications for every supported AI coding client. */
export const CLIENT_SPECS: Record<ClientId, ClientBestPracticeSpec> = {
  antigravity: {
    docsUrls: ['https://ai.google.dev/gemini-api/docs'],
    personaSensitive: true,
    nativeVendorTokens: ['antigravity', 'gemini', 'google'],
    maxRuleFileChars: 32_000,
    hardRuleCharLimit: false,
    nativeWorkspaceAgentsMd: true,
    alsoReadsGlobalClaudeMd: false,
    supportsScopedRules: false,
  },
  'claude-code': {
    docsUrls: ['https://docs.anthropic.com/en/docs/claude-code/memory'],
    personaSensitive: true,
    nativeVendorTokens: ['claude', 'anthropic'],
    maxRuleFileChars: 32_000,
    hardRuleCharLimit: false,
    nativeWorkspaceAgentsMd: false,
    alsoReadsGlobalClaudeMd: false,
    supportsScopedRules: true,
  },
  'claude-desktop': {
    docsUrls: ['https://modelcontextprotocol.io/quickstart/user'],
    personaSensitive: false,
    nativeVendorTokens: [],
    maxRuleFileChars: null,
    hardRuleCharLimit: false,
    nativeWorkspaceAgentsMd: false,
    alsoReadsGlobalClaudeMd: false,
    supportsScopedRules: false,
  },
  codex: {
    docsUrls: ['https://developers.openai.com/codex'],
    personaSensitive: true,
    nativeVendorTokens: ['codex', 'openai'],
    maxRuleFileChars: 32_000,
    hardRuleCharLimit: false,
    nativeWorkspaceAgentsMd: true,
    alsoReadsGlobalClaudeMd: false,
    supportsScopedRules: false,
  },
  cursor: {
    docsUrls: ['https://docs.cursor.com/context/rules'],
    personaSensitive: true,
    nativeVendorTokens: ['cursor', 'anysphere'],
    maxRuleFileChars: 32_000,
    hardRuleCharLimit: false,
    nativeWorkspaceAgentsMd: false,
    alsoReadsGlobalClaudeMd: false,
    supportsScopedRules: true,
  },
  windsurf: {
    docsUrls: ['https://docs.windsurf.com/windsurf/cascade/memories'],
    personaSensitive: true,
    nativeVendorTokens: ['windsurf', 'cascade', 'codeium'],
    maxRuleFileChars: 6_000,
    hardRuleCharLimit: true,
    nativeWorkspaceAgentsMd: false,
    alsoReadsGlobalClaudeMd: false,
    supportsScopedRules: true,
  },
  devin: {
    docsUrls: ['https://docs.devin.ai/desktop/devin-local/customizations'],
    personaSensitive: true,
    nativeVendorTokens: ['devin', 'cognition'],
    maxRuleFileChars: 32_000,
    hardRuleCharLimit: false,
    nativeWorkspaceAgentsMd: true,
    alsoReadsGlobalClaudeMd: true,
    supportsScopedRules: false,
  },
  copilot: {
    docsUrls: ['https://docs.github.com/en/copilot/customizing-copilot/adding-repository-custom-instructions-for-github-copilot'],
    personaSensitive: true,
    nativeVendorTokens: ['copilot', 'github'],
    maxRuleFileChars: 32_000,
    hardRuleCharLimit: false,
    nativeWorkspaceAgentsMd: false,
    alsoReadsGlobalClaudeMd: false,
    supportsScopedRules: true,
  },
  'gemini-cli': {
    docsUrls: ['https://google-gemini.github.io/gemini-cli/'],
    personaSensitive: true,
    nativeVendorTokens: ['gemini', 'google'],
    maxRuleFileChars: 32_000,
    hardRuleCharLimit: false,
    nativeWorkspaceAgentsMd: false,
    alsoReadsGlobalClaudeMd: false,
    supportsScopedRules: false,
  },
  opencode: {
    docsUrls: ['https://opencode.ai/docs/'],
    personaSensitive: true,
    nativeVendorTokens: ['opencode'],
    maxRuleFileChars: 32_000,
    hardRuleCharLimit: false,
    nativeWorkspaceAgentsMd: true,
    alsoReadsGlobalClaudeMd: false,
    supportsScopedRules: false,
  },
  hermes: {
    docsUrls: ['https://hermes-agent.nousresearch.com/docs/'],
    personaSensitive: false,
    nativeVendorTokens: [],
    maxRuleFileChars: 32_000,
    hardRuleCharLimit: false,
    nativeWorkspaceAgentsMd: true,
    alsoReadsGlobalClaudeMd: false,
    supportsScopedRules: false,
  },
  openclaw: {
    docsUrls: ['https://docs.openclaw.ai/'],
    personaSensitive: false,
    nativeVendorTokens: [],
    maxRuleFileChars: 32_000,
    hardRuleCharLimit: false,
    nativeWorkspaceAgentsMd: false,
    alsoReadsGlobalClaudeMd: false,
    supportsScopedRules: false,
  },
};

/** Known AI agent product and vendor names checked when detecting foreign identity prompts. */
const KNOWN_VENDOR_NAMES = [
  'hermes',
  'openclaw',
  'nous research',
  'claude',
  'anthropic',
  'codex',
  'chatgpt',
  'openai',
  'cursor',
  'anysphere',
  'windsurf',
  'cascade',
  'codeium',
  'devin',
  'cognition',
  'copilot',
  'github',
  'antigravity',
  'gemini',
  'google',
  'opencode',
] as const;

const DIRECTIVE_OPEN = /^\s*<!--\s*onesetup:(only|exclude)\s+([^>]*?)\s*-->\s*$/i;
const DIRECTIVE_CLOSE = /^\s*<!--\s*onesetup:end-(only|exclude)\s*-->\s*$/i;
const FENCE_LINE = /^\s*(`{3,}|~{3,})/;

const YOU_ARE_SENTENCE = /^(?:you are\s+([a-z0-9][\w-]*(?:\s+[a-z0-9][\w-]*)?)(?:\s*,|\s+an?\s+(?:intelligent|helpful|powerful|autonomous|personal|ai|coding|large)\b|\s+(?:ai\s+)?(?:agent|assistant)\b))/i;
const YOUR_NAME_SENTENCE = /^(?:\*\*)?(?:your\s+name\s+is|(?:agent|assistant|bot)\s+name\s*:|name\s*:)(?:\*\*)?\s*(?:\*\*)?([a-z0-9][\w-]*(?:\s+[a-z0-9][\w-]*)?)/i;
const CREATED_BY_VENDOR = /\b(?:agent|assistant|cli|tool|model|ai)\s+(?:created|built|made|developed)\s+by\s+(nous research|anthropic|openai|google(?:\s+deepmind)?|cognition|codeium|anysphere|github|microsoft|opencode)\b/i;
const LIST_OR_QUOTE_PREFIX = /^(\s*(?:[-*>]\s+)+|\s+)/;
const IMPORTED_HEADING = /^#{2,6}\s+Imported from ~\/\S/i;
const HEADING_LINE = /^(#{1,6})\s+/;

/**
 * Parses a `targets` or `excludeTargets` frontmatter field into a deduplicated list of client IDs.
 *
 * Accepts either a comma-separated string (`"claude-code, codex"`) or an array of strings.
 * Empty strings, `null`, and `undefined` return `undefined`. An explicit empty array `[]` is
 * preserved so callers can write `targets: []` to disable a resource everywhere.
 *
 * @param raw - Parsed frontmatter value.
 * @param where - Human-readable source label used in error messages.
 * @returns Deduplicated array of validated {@link ClientId} values, or `undefined`.
 */
export function parseClientList(raw: unknown, where: string): ClientId[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  let items: string[];
  if (typeof raw === 'string') {
    if (!raw.trim()) return undefined;
    items = raw.split(',').map((s) => s.trim()).filter(Boolean);
  } else if (Array.isArray(raw)) {
    if (raw.some((v) => typeof v !== 'string')) {
      throw new Error(`Cannot use ${where}: expected client ID strings.`);
    }
    items = (raw as string[]).map((s) => s.trim()).filter(Boolean);
  } else {
    throw new Error(`Cannot use ${where}: expected a client ID string or list.`);
  }
  const out: ClientId[] = [];
  for (const item of items) {
    if (!CLIENT_ID_SET.has(item)) {
      throw new Error(`Cannot use ${where}: unknown client "${item}".`);
    }
    if (!out.includes(item as ClientId)) out.push(item as ClientId);
  }
  return out;
}

/**
 * Returns `true` when an optional `targets` / `excludeTargets` filter allows `clientId`.
 *
 * @param filter - Optional allowlist/denylist metadata.
 * @param clientId - Target client being synced.
 */
export function matchesClientTarget(filter: SkillTargetFilter | undefined, clientId: ClientId): boolean {
  if (!filter) return true;
  if (Array.isArray(filter.targets) && !filter.targets.includes(clientId)) return false;
  if (Array.isArray(filter.excludeTargets) && filter.excludeTargets.includes(clientId)) return false;
  return true;
}

/**
 * Resolves which global profile sections (`soul`, `identity`, `user`, `tools`, `memory`, or custom
 * `~/.agents/<name>.md` IDs) should be appended to `clientId`'s main instructions file.
 *
 * Explicit `profile.perClient[clientId]` overrides win; otherwise Onesetup uses `profile.instructions`.
 * Foreign agent identity lines are sanitized per client downstream by {@link prepareInstructionsForClient}.
 *
 * @param profile - Normalized global profile settings from `onesetup.config.json`.
 * @param clientId - Target client ID.
 */
export function resolveClientInstructionParts(
  profile: { instructions: readonly InstructionPart[]; perClient?: Partial<Record<ClientId, InstructionPart[]>> },
  clientId: ClientId
): InstructionPart[] {
  const override = profile.perClient?.[clientId];
  return Array.isArray(override) ? [...override] : [...profile.instructions];
}

/**
 * Evaluates inline conditional blocks inside Markdown instructions for a single `clientId`:
 * - `<!-- onesetup:only id1,id2 --> ... <!-- onesetup:end-only -->`
 * - `<!-- onesetup:exclude id1,id2 --> ... <!-- onesetup:end-exclude -->`
 *
 * Directives inside fenced code blocks (`` ``` `` or `~~~`) are ignored so documentation examples
 * are never stripped or flagged. Unknown client IDs and unclosed blocks emit warnings and keep
 * their text intact so user content is never silently dropped.
 *
 * @param markdown - Raw instruction Markdown text.
 * @param clientId - Target client ID.
 * @returns Filtered Markdown text and any directive warnings discovered.
 */
export function filterInstructionsForClient(markdown: string, clientId: ClientId): { text: string; warnings: string[] } {
  const warnings: string[] = [];
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let active: { kind: 'only' | 'exclude'; include: boolean } | null = null;

  for (const line of lines) {
    const fence = FENCE_LINE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      if (!fenceChar) {
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      if (!active || active.include) out.push(line);
      continue;
    }

    if (!fenceChar) {
      const open = DIRECTIVE_OPEN.exec(line);
      if (open) {
        const kind = open[1]!.toLowerCase() as 'only' | 'exclude';
        const ids = open[2]!.split(',').map((s) => s.trim()).filter(Boolean);
        const unknown = ids.filter((id) => !CLIENT_ID_SET.has(id));
        if (ids.length === 0 || unknown.length > 0) {
          warnings.push(
            ids.length === 0
              ? `Invalid onesetup:${kind} directive with no client IDs; kept block content.`
              : `Unknown client ID(s) in onesetup:${kind} directive (${unknown.join(', ')}); kept block content.`
          );
          active = { kind, include: true };
        } else {
          active = { kind, include: kind === 'only' ? ids.includes(clientId) : !ids.includes(clientId) };
        }
        continue;
      }

      const close = DIRECTIVE_CLOSE.exec(line);
      if (close) {
        const kind = close[1]!.toLowerCase() as 'only' | 'exclude';
        if (active && active.kind === kind) {
          active = null;
        } else {
          warnings.push(`Unexpected <!-- onesetup:end-${kind} --> directive without a matching opening block.`);
        }
        continue;
      }
    }

    if (!active || active.include) out.push(line);
  }

  if (active) {
    warnings.push(`Unclosed <!-- onesetup:${active.kind} ... --> directive; kept remaining text.`);
  }

  const text = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text, warnings };
}

/** Strips fenced code blocks and HTML comments before running persona regexes. */
function stripCodeAndComments(text: string): string {
  const withoutComments = text.replace(/<!--[\s\S]*?-->/g, '');
  const lines = withoutComments.replace(/\r\n/g, '\n').split('\n');
  const kept: string[] = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;
  for (const line of lines) {
    const fence = FENCE_LINE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      if (!fenceChar) {
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    if (!fenceChar) kept.push(line);
  }
  return kept.join('\n');
}

/**
 * Checks whether `candidate` names a known rival AI product or vendor that is not native to `clientId`.
 */
function foreignVendorMatch(candidate: string, nativeTokens: readonly string[]): boolean {
  const lower = candidate.toLowerCase();
  const matched = KNOWN_VENDOR_NAMES.filter((vendor) => lower.includes(vendor));
  return matched.some((vendor) => !nativeTokens.some((native) => vendor.includes(native)));
}

/** Checks a single sentence for foreign agent identity wording and returns the matched text or `null`. */
function matchForeignPersonaSentence(sentence: string, nativeTokens: readonly string[]): string | null {
  const trimmed = sentence.trim();
  if (!trimmed) return null;
  const youAre = YOU_ARE_SENTENCE.exec(trimmed);
  if (youAre && foreignVendorMatch(youAre[1]!, nativeTokens)) return trimmed;
  const yourName = YOUR_NAME_SENTENCE.exec(trimmed);
  if (yourName && foreignVendorMatch(yourName[1]!, nativeTokens)) return trimmed;
  const createdBy = CREATED_BY_VENDOR.exec(trimmed);
  if (createdBy && foreignVendorMatch(createdBy[1]!, nativeTokens)) return trimmed;
  return null;
}

/** Splits a single prose line into sentences, preserving leading indentation / list markers separately. */
function splitLineSentences(line: string): { prefix: string; sentences: string[] } {
  const prefixMatch = LIST_OR_QUOTE_PREFIX.exec(line);
  const prefix = prefixMatch ? prefixMatch[1]! : '';
  const body = line.slice(prefix.length);
  return { prefix, sentences: body.split(/(?<=[.!?])\s+/) };
}

/**
 * Strips foreign agent identity sentences (such as `"You are Hermes Agent, an intelligent AI
 * assistant created by Nous Research."`, `"Your name is OpenClaw."`, or `"You are Claude Code..."`
 * on non-Claude tools) while keeping shared tone, style, and job instructions intact.
 *
 * Preserves fenced code blocks and HTML comments verbatim. Drops any orphaned
 * `## Imported from ~/<path>` heading whose content lines were all stripped, and collapses runs of
 * 3+ blank lines to `\n\n`.
 *
 * @param markdown - Instruction Markdown text to sanitize.
 * @param clientId - Client receiving `markdown`.
 * @returns Sanitized Markdown text and the exact sentences removed.
 */
export function stripForeignPersona(markdown: string, clientId: ClientId): { text: string; stripped: string[] } {
  const spec = CLIENT_SPECS[clientId];
  if (!spec.personaSensitive || !markdown) return { text: markdown, stripped: [] };

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: Array<{ text: string; strippedHere: boolean; isComment: boolean }> = [];
  const stripped: string[] = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let inComment = false;

  for (const line of lines) {
    if (inComment) {
      out.push({ text: line, strippedHere: false, isComment: true });
      if (line.includes('-->')) inComment = false;
      continue;
    }

    const fence = FENCE_LINE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      if (!fenceChar) {
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      out.push({ text: line, strippedHere: false, isComment: false });
      continue;
    }

    if (fenceChar) {
      out.push({ text: line, strippedHere: false, isComment: false });
      continue;
    }

    if (line.trimStart().startsWith('<!--')) {
      out.push({ text: line, strippedHere: false, isComment: true });
      if (!line.includes('-->')) inComment = true;
      continue;
    }

    if (!line.trim()) {
      out.push({ text: line, strippedHere: false, isComment: false });
      continue;
    }

    // Do not try to strip headings as persona sentences.
    if (HEADING_LINE.test(line.trimStart())) {
      out.push({ text: line, strippedHere: false, isComment: false });
      continue;
    }

    const { prefix, sentences } = splitLineSentences(line);
    const kept: string[] = [];
    let removedAny = false;
    for (const sentence of sentences) {
      const match = matchForeignPersonaSentence(sentence, spec.nativeVendorTokens);
      if (match) {
        stripped.push(match);
        removedAny = true;
      } else {
        kept.push(sentence);
      }
    }
    if (kept.length === 0) {
      out.push({ text: '', strippedHere: true, isComment: false });
    } else if (removedAny) {
      out.push({ text: `${prefix}${kept.join(' ')}`, strippedHere: false, isComment: false });
    } else {
      out.push({ text: line, strippedHere: false, isComment: false });
    }
  }

  // Drop orphaned `## Imported from ~/<path>` headings whose content lines were all stripped.
  const dropIndices = new Set<number>();
  for (let i = 0; i < out.length; i += 1) {
    const entry = out[i]!;
    if (!IMPORTED_HEADING.test(entry.text.trim())) continue;
    const level = HEADING_LINE.exec(entry.text.trim())![1]!.length;
    let end = i + 1;
    let hadStripped = false;
    let hasContent = false;
    while (end < out.length) {
      const next = out[end]!;
      const heading = HEADING_LINE.exec(next.text.trim());
      if (heading && heading[1]!.length <= level) break;
      if (next.strippedHere) hadStripped = true;
      else if (next.text.trim() && !next.isComment) hasContent = true;
      end += 1;
    }
    if (hadStripped && !hasContent) {
      for (let j = i; j < end; j += 1) dropIndices.add(j);
      i = end - 1;
    }
  }

  const finalLines = out.filter((entry, idx) => !dropIndices.has(idx) && !entry.strippedHere).map((entry) => entry.text);
  const text = finalLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text, stripped };
}

/**
 * Evaluates inline conditional directives and optionally strips foreign agent identity sentences
 * for `clientId`.
 *
 * @param markdown - Raw instruction Markdown text.
 * @param clientId - Target client ID.
 * @param options.sanitizePersona - Set to `false` to keep foreign persona text verbatim (defaults to `true`).
 */
export function prepareInstructionsForClient(
  markdown: string,
  clientId: ClientId,
  options: { sanitizePersona?: boolean } = {}
): { text: string; warnings: string[]; stripped: string[] } {
  const filtered = filterInstructionsForClient(markdown, clientId);
  if (options.sanitizePersona === false) {
    return { text: filtered.text, warnings: filtered.warnings, stripped: [] };
  }
  const cleaned = stripForeignPersona(filtered.text, clientId);
  return { text: cleaned.text, warnings: filtered.warnings, stripped: cleaned.stripped };
}

/**
 * Detects foreign agent identity overrides (such as "You are Hermes Agent, created by Nous Research"
 * or "Your name is OpenClaw") in rules rendered for a persona-sensitive client. Generic role
 * instructions like "You are a senior TypeScript engineer" or "Name: Ada" are ignored.
 *
 * @param text - Rendered rules Markdown text.
 * @param clientId - Client receiving `text`.
 * @returns The matched foreign persona phrase, or `null` when clean.
 */
export function detectForeignPersona(text: string, clientId: ClientId): string | null {
  const spec = CLIENT_SPECS[clientId];
  if (!spec.personaSensitive) return null;
  const cleaned = stripCodeAndComments(text);
  for (const line of cleaned.split('\n')) {
    if (!line.trim() || HEADING_LINE.test(line.trimStart())) continue;
    const { sentences } = splitLineSentences(line);
    for (const sentence of sentences) {
      const match = matchForeignPersonaSentence(sentence, spec.nativeVendorTokens);
      if (match) return match;
    }
  }
  return null;
}

/**
 * Runs compatibility and best-practice checks against a rendered client rules file.
 *
 * @param args.clientId - Client receiving the rules text.
 * @param args.text - Full rendered rules text.
 * @returns Array of findings (empty when no issues are found).
 */
export function lintRenderedRules({ clientId, text }: { clientId: ClientId; text: string }): BestPracticeFinding[] {
  const findings: BestPracticeFinding[] = [];
  const spec = CLIENT_SPECS[clientId];

  const persona = detectForeignPersona(text, clientId);
  if (persona) {
    findings.push({
      rule: 'persona-override',
      severity: 'medium',
      title: `${clientId} rules include a foreign agent identity ("${persona}")`,
      fix: 'Enable persona sanitization (default), target this file with frontmatter `targets:`, or wrap it in <!-- onesetup:only hermes,openclaw -->.',
      syncWarning: true,
    });
  }

  if (spec.maxRuleFileChars !== null && text.length > spec.maxRuleFileChars) {
    findings.push({
      rule: 'rule-size-limit',
      severity: spec.hardRuleCharLimit ? 'medium' : 'low',
      title: `${clientId} rules are ${text.length} characters (limit ${spec.maxRuleFileChars})`,
      fix: spec.hardRuleCharLimit
        ? `Split long instructions into .agents/rules/*.md or shorten AGENTS.md below ${spec.maxRuleFileChars} characters to avoid truncation.`
        : `Consider splitting detailed guidance into .agents/rules/*.md or skills to keep startup context under ${spec.maxRuleFileChars} characters.`,
      syncWarning: spec.hardRuleCharLimit,
    });
  }

  return findings;
}
