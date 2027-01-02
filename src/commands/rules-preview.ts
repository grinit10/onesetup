/**
 * Generates live previews of how your canonical `AGENTS.md` instructions will look once rendered
 * for every rule-reading AI client, along with any compatibility or best-practice warnings.
 *
 * Used by the `onesetup` desktop app and CLI tooling so you can inspect the exact generated
 * header, frontmatter, per-client profile sections, custom docs, conditional directive filtering,
 * and foreign persona sanitization/warnings before running `onesetup sync`.
 *
 * Safety rules:
 * - Strictly read-only: reads files on disk and returns rendered strings without writing anything.
 */
import path from 'node:path';
import { BLOCK_END, BLOCK_START, GLOBAL_RULES_HEADER, renderRules, WORKSPACE_RULES_HEADER } from '../adapters/_helpers.js';
import { renderClaudeRules } from '../adapters/claude-code.js';
import { renderCopilotRules } from '../adapters/copilot.js';
import { renderCursorRules } from '../adapters/cursor.js';
import { HERMES_SOUL_HEADER } from '../adapters/hermes.js';
import { renderWindsurfRules } from '../adapters/windsurf.js';
import {
  lintRenderedRules,
  matchesClientTarget,
  prepareInstructionsForClient,
  resolveClientInstructionParts,
} from '../core/best-practices.js';
import {
  discoverCustomDocs,
  getConfigPath,
  getRulesPath,
  loadProfile,
  loadProfileTargets,
  loadScopedRules,
  resolveSettings,
} from '../core/canonical.js';
import { normalizeEol, readTextIfFile } from '../core/fs-utils.js';
import { readJsonFile } from '../core/jsonc.js';
import { GEMINI_MEMORY_HEADING, readMarkdownSection } from '../core/memory.js';
import { getClientPaths } from '../core/paths.js';
import { composeGlobalInstructions, formatInlinedScopedRules, meaningfulText } from '../core/profile.js';
import type {
  ActiveScope,
  ClientId,
  CustomProfileDoc,
  OnesetupConfig,
  PathResolveOptions,
  RulesPreviewKey,
  RulesPreviewResult,
  ScopedRuleDef,
  SkillTargetFilter,
} from '../types.js';

/** Builds a preview of `GEMINI.md` preserving any existing `## Gemini Added Memories` section on disk. */
function previewGeminiFile(body: string, existingPath: string): string {
  const base = renderRules(GLOBAL_RULES_HEADER, body);
  const local = readMarkdownSection(readTextIfFile(existingPath), GEMINI_MEMORY_HEADING);
  return local === null ? base : `${base}\n${GEMINI_MEMORY_HEADING}\n${local}`;
}

/** Formats enabled custom global docs for Hermes / OpenClaw previews. */
function formatCustomDocsForPersonalAgent(
  clientId: 'hermes' | 'openclaw',
  customDocs: readonly CustomProfileDoc[],
  enabledParts: readonly string[],
  profileTargets: Partial<Record<string, SkillTargetFilter>>,
  sanitizePersona: boolean,
  warnings: string[]
): string[] {
  const sections: string[] = [];
  for (const doc of customDocs) {
    if (!enabledParts.includes(doc.id) || !matchesClientTarget(profileTargets[doc.id], clientId)) continue;
    const prepared = prepareInstructionsForClient(doc.body, clientId, { sanitizePersona });
    for (const w of prepared.warnings) warnings.push(`${doc.id}: ${w}`);
    const cleaned = meaningfulText(prepared.text);
    if (!cleaned) continue;
    const body = cleaned.replace(/^#\s+.*\n+/, '').trim();
    sections.push(`## ${doc.title}\n\n<!-- From ~/.agents/${doc.file} -->\n\n${body}`);
  }
  return sections;
}

/** Runs conditional filtering, persona sanitization, and best-practice lint checks for one preview slot. */
function buildPreview(
  clientId: ClientId,
  rawSource: string,
  sanitizePersona: boolean,
  render: (prepared: string) => string,
  extraWarnings: string[] = [],
  appendSections: string[] = []
): { text: string; warnings: string[] } {
  const prepared = prepareInstructionsForClient(rawSource, clientId, { sanitizePersona });
  const combined = appendSections.length > 0 ? [prepared.text, ...appendSections].filter(Boolean).join('\n\n') : prepared.text;
  const text = render(combined);
  const lint = lintRenderedRules({ clientId, text }).map((f) => `${f.title}. ${f.fix}`);
  return { text, warnings: [...extraWarnings, ...prepared.warnings, ...lint] };
}

/**
 * Render `AGENTS.md` into the target format of every rule-reading client adapter, together
 * with per-client best-practice warnings (foreign persona overrides, size limits, invalid directives).
 *
 * @param options - Optional `scope` (`'global'` or `'workspace'`) and path overrides.
 * @returns Canonical `filePath`, normalized raw `content`, rendered `previews`, and `warnings` per client.
 */
export function getRulesPreview({ scope = 'global', ...options }: PathResolveOptions & { scope?: ActiveScope } = {}): RulesPreviewResult {
  const paths = getClientPaths(options);
  const root = scope === 'workspace' ? paths.canonical.workspaceRoot : paths.canonical.globalRoot;
  const workspaceBoundary = scope === 'workspace' ? path.resolve(root, '..') : null;
  const filePath = getRulesPath(root, scope);
  const content = normalizeEol(readTextIfFile(filePath) ?? '');
  const rules = content.trim();

  const customDocs = scope === 'global' ? discoverCustomDocs(root, 'global', null) : [];
  const docFiles: Record<string, string> = {};
  const docTitles: Record<string, string> = {};
  for (const doc of customDocs) {
    docFiles[doc.id] = doc.file;
    docTitles[doc.id] = doc.title;
  }
  const settings = resolveSettings(readJsonFile<OnesetupConfig>(getConfigPath(root), {}), customDocs.map((d) => d.id));
  const sanitizePersona = settings.profile.sanitizePersona !== false;
  const profileTargets = scope === 'global' ? loadProfileTargets(root, customDocs) : {};
  const profileDocs = scope === 'global' ? loadProfile(root) : { soul: '', identity: '', user: '', tools: '' };
  const scopedRules: ScopedRuleDef[] = loadScopedRules(root, workspaceBoundary);

  const inlineFor = (clientId: ClientId): { sections: string[]; warnings: string[] } => {
    const warnings: string[] = [];
    const sections = formatInlinedScopedRules(scopedRules, clientId, {
      sanitizePersona,
      onWarnings: (name, ws) => {
        for (const w of ws) warnings.push(`rule "${name}": ${w}`);
      },
    });
    return { sections, warnings };
  };

  const globalPrepared = (clientId: ClientId): { body: string; warnings: string[] } => {
    const warnings: string[] = [];
    const preparedAgents = prepareInstructionsForClient(rules, clientId, { sanitizePersona });
    warnings.push(...preparedAgents.warnings);
    const composed = composeGlobalInstructions(
      root,
      preparedAgents.text,
      resolveClientInstructionParts(settings.profile, clientId),
      readTextIfFile,
      {
        clientId,
        sanitizePersona,
        docTargets: profileTargets,
        docFiles,
        docTitles,
        onWarnings: (part, ws) => {
          for (const w of ws) warnings.push(`${part}: ${w}`);
        },
      }
    );
    const inlined = inlineFor(clientId);
    warnings.push(...inlined.warnings);
    const body = inlined.sections.length > 0 ? [composed, ...inlined.sections].filter(Boolean).join('\n\n') : composed;
    return { body, warnings };
  };

  const finishPrebuilt = (clientId: ClientId, body: string, warnings: string[], render: (t: string) => string) => {
    const text = render(body);
    const lint = lintRenderedRules({ clientId, text }).map((f) => `${f.title}. ${f.fix}`);
    return { text, warnings: [...warnings, ...lint] };
  };

  const claude = (() => {
    if (scope === 'workspace') {
      return { text: renderClaudeRules('workspace', rules), warnings: [] as string[] };
    }
    const g = globalPrepared('claude-code');
    return finishPrebuilt('claude-code', g.body, g.warnings, (t) => renderClaudeRules('global', t));
  })();

  const cursor = buildPreview('cursor', rules, sanitizePersona, renderCursorRules);
  const copilot = (() => {
    if (scope === 'workspace') {
      return buildPreview('copilot', rules, sanitizePersona, renderCopilotRules);
    }
    const g = globalPrepared('copilot');
    return finishPrebuilt('copilot', g.body, g.warnings, (t) => renderRules(GLOBAL_RULES_HEADER, t));
  })();
  const windsurf = buildPreview('windsurf', rules, sanitizePersona, renderWindsurfRules);

  const antigravity = (() => {
    if (scope === 'workspace') {
      return buildPreview('antigravity', rules, sanitizePersona, (t) => `<!-- Antigravity reads AGENTS.md natively -->\n\n${t}\n`);
    }
    const g = globalPrepared('antigravity');
    return finishPrebuilt('antigravity', g.body, g.warnings, (t) => previewGeminiFile(t, paths.antigravity.global.rules));
  })();

  const codex = (() => {
    if (scope === 'workspace') {
      return buildPreview('codex', rules, sanitizePersona, (t) => `<!-- Codex reads AGENTS.md natively -->\n\n${t}\n`);
    }
    const g = globalPrepared('codex');
    return finishPrebuilt('codex', g.body, g.warnings, (t) => renderRules(GLOBAL_RULES_HEADER, t));
  })();

  const devin = (() => {
    if (scope === 'workspace') {
      return buildPreview('devin', rules, sanitizePersona, (t) => `<!-- Devin reads AGENTS.md natively -->\n\n${t}\n`);
    }
    const g = globalPrepared('devin');
    return finishPrebuilt('devin', g.body, g.warnings, (t) => renderRules(GLOBAL_RULES_HEADER, t));
  })();

  const geminiCli = (() => {
    if (scope === 'workspace') {
      const inlined = inlineFor('gemini-cli');
      return buildPreview('gemini-cli', rules, sanitizePersona, (t) => renderRules(WORKSPACE_RULES_HEADER, t), inlined.warnings, inlined.sections);
    }
    const g = globalPrepared('gemini-cli');
    return finishPrebuilt('gemini-cli', g.body, g.warnings, (t) => previewGeminiFile(t, paths['gemini-cli'].global.rules));
  })();

  const opencode = buildPreview('opencode', rules, sanitizePersona, (t) => `<!-- OpenCode reads AGENTS.md natively -->\n\n${t}\n`);

  const hermes = (() => {
    if (scope === 'workspace') {
      return buildPreview('hermes', rules, sanitizePersona, (t) => `<!-- Hermes reads AGENTS.md natively -->\n\n${t}\n`);
    }
    const warnings: string[] = [];
    const override = settings.profile.perClient?.hermes;
    const enabledParts = resolveClientInstructionParts(settings.profile, 'hermes');
    const parts = (['soul', 'identity', 'tools'] as const)
      .filter((id) => (!override || override.includes(id)) && matchesClientTarget(profileTargets[id], 'hermes'))
      .map((id) => profileDocs[id])
      .filter(Boolean);
    parts.push(...formatCustomDocsForPersonalAgent('hermes', customDocs, enabledParts, profileTargets, sanitizePersona, warnings));
    const preparedAgents = prepareInstructionsForClient(rules, 'hermes', { sanitizePersona });
    warnings.push(...preparedAgents.warnings);
    const inlined = inlineFor('hermes');
    warnings.push(...inlined.warnings);
    const renderSoul = (): string => {
      if (parts.length === 0 && !preparedAgents.text && inlined.sections.length === 0) return '';
      const instructions = preparedAgents.text ? `# Instructions\n\n${preparedAgents.text.replace(/^#\s+.*\n+/, '')}` : '';
      return `${[HERMES_SOUL_HEADER, ...parts, instructions, ...inlined.sections].filter(Boolean).join('\n\n')}\n`;
    };
    const text = renderSoul();
    const lint = lintRenderedRules({ clientId: 'hermes', text }).map((f) => `${f.title}. ${f.fix}`);
    return { text, warnings: [...warnings, ...lint] };
  })();

  const openclaw = (() => {
    if (scope === 'workspace') {
      return buildPreview('openclaw', rules, sanitizePersona, (t) => (t ? `${BLOCK_START}\n\n${t}\n\n${BLOCK_END}\n` : ''));
    }
    const warnings: string[] = [];
    const enabledParts = resolveClientInstructionParts(settings.profile, 'openclaw');
    const extraDocs = formatCustomDocsForPersonalAgent('openclaw', customDocs, enabledParts, profileTargets, sanitizePersona, warnings);
    const inlined = inlineFor('openclaw');
    warnings.push(...inlined.warnings);
    return buildPreview(
      'openclaw',
      rules,
      sanitizePersona,
      (t) => (t ? `${BLOCK_START}\n\n${t}\n\n${BLOCK_END}\n` : ''),
      warnings,
      [...extraDocs, ...inlined.sections]
    );
  })();

  const entries: Record<RulesPreviewKey, { text: string; warnings: string[] }> = {
    claude,
    cursor,
    copilot,
    windsurf,
    antigravity,
    codex,
    devin,
    geminiCli,
    opencode,
    hermes,
    openclaw,
  };

  const previews = Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, v.text])) as Record<RulesPreviewKey, string>;
  const warnings = Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, v.warnings])) as Record<RulesPreviewKey, string[]>;

  return { filePath, content, previews, warnings };
}
