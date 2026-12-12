/**
 * Generates live previews of how your canonical `AGENTS.md` instructions will look once rendered
 * for Claude Code, Cursor, Copilot, and Windsurf.
 *
 * Used by the `onesetup` desktop app and CLI tooling so you can see the exact generated banner,
 * frontmatter, or composed profile instructions (`SOUL.md`, `IDENTITY.md`, `TOOLS.md` in global
 * scope) before running `onesetup sync`.
 *
 * Safety rules:
 * - Strictly read-only: reads files on disk and returns rendered strings without writing anything.
 *
 * @example
 * ```ts
 * const { filePath, previews } = getRulesPreview({ scope: 'workspace', workspace: '/path/to/repo' });
 * console.log(previews.cursor); // Includes Cursor .mdc frontmatter + AGENTS.md content
 * ```
 */
import fs from 'node:fs';
import { renderClaudeRules } from '../adapters/claude-code.js';
import { renderCopilotRules } from '../adapters/copilot.js';
import { renderCursorRules } from '../adapters/cursor.js';
import { renderWindsurfRules } from '../adapters/windsurf.js';
import { getConfigPath, getRulesPath, resolveSettings } from '../core/canonical.js';
import { normalizeEol } from '../core/fs-utils.js';
import { readJsonFile } from '../core/jsonc.js';
import { getClientPaths } from '../core/paths.js';
import { composeGlobalInstructions } from '../core/profile.js';
import type { ActiveScope, OnesetupConfig, PathResolveOptions } from '../types.js';

/**
 * Render `AGENTS.md` into the target format of each rule-rendering client adapter (`claude`,
 * `cursor`, `copilot`, `windsurf`).
 *
 * For global scope, Claude Code's preview also composes profile files (`SOUL.md`, `IDENTITY.md`,
 * `TOOLS.md`) according to `config.profile.instructions`.
 *
 * @param options - Optional `scope` (`'global'` or `'workspace'`) and path overrides.
 * @returns Canonical `filePath`, normalized raw `content`, and rendered `previews` per client.
 */
export function getRulesPreview({ scope = 'global', ...options }: PathResolveOptions & { scope?: ActiveScope } = {}) {
  const { canonical } = getClientPaths(options);
  const root = scope === 'workspace' ? canonical.workspaceRoot : canonical.globalRoot;
  const filePath = getRulesPath(root, scope);
  const read = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  const content = normalizeEol(read(filePath) ?? '');
  const rules = content.trim();
  const claude = scope === 'workspace' ? rules : composeGlobalInstructions(
    root, rules, resolveSettings(readJsonFile<OnesetupConfig>(getConfigPath(root), {})).profile.instructions, read
  );
  return {
    filePath,
    content,
    previews: {
      claude: renderClaudeRules(scope, claude),
      cursor: renderCursorRules(rules),
      copilot: renderCopilotRules(rules),
      windsurf: renderWindsurfRules(rules),
    },
  };
}
