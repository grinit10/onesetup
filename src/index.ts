/**
 * @module onesetup
 *
 * Main public entry point for the Onesetup library (`src/index.ts`).
 *
 * What this file does:
 * - Re-exports the functions, constants, and TypeScript types used by the CLI (`src/cli.ts`),
 *   the test suite, and the Electron desktop app (`desktop/`).
 * - Gives external callers one stable place to import from instead of reaching into internal
 *   subfolders directly.
 *
 * Exports are grouped into five areas:
 * 1. **Client adapters** (`./adapters/*`): per-client sync/import adapters and Windsurf's rule formatter.
 * 2. **CLI** (`./cli.js`): command-line argument parser and command runner.
 * 3. **Command runners** (`./commands/*`): `init`, `sync`, `restore`, `doctor`, `detect`, `audit`,
 *    `handoff`, `sessions`, `switch`, `auto-capture`, `memory`, `watch`, and `rules-preview`.
 * 4. **Core helpers** (`./core/*`): canonical folder loading, profile templates, cross-agent memory
 *    parsing and merging, YAML frontmatter, JSON/JSONC editing, safe file writes, executable lookup,
 *    path resolution, and filename safety checks.
 * 5. **Shared types** (`./types.js`): config file shapes, adapter contracts, and command options/results.
 *
 * Note: Relative imports use `.js` extensions because TypeScript compiles this package as Node ESM
 * (`NodeNext`), where runtime imports must match the emitted `.js` filenames.
 *
 * @example
 * ```ts
 * import { detectInstalledClients, runSync } from 'onesetup';
 *
 * const clients = detectInstalledClients();
 * const result = runSync({ scope: 'global', dryRun: true });
 * console.log(result.changes);
 * ```
 */

// Client adapters and client-specific rule formatting
export { ALL_ADAPTERS, ADAPTER_MAP, DEFAULT_WORKSPACE_CLIENTS, resolveSelectedAdapters } from './adapters/index.js';
export { renderWindsurfRules } from './adapters/windsurf.js';

// Command-line argument parsing and command dispatch
export { parseCliArgs, runCli } from './cli.js';
export { getPackagedPostHogConfig } from './cli.js';
export {
  ADOPTION_DECLARATION, ADOPTION_EVENT, ADOPTION_NOTICE, DEFAULT_POSTHOG_HOST, adoptionDisabledByEnv, adoptionRequest, disableAdoption,
  enableAdoption, ensureDefaultAdoption, posthogHost, readAdoptionConsent, readAdoptionState, reportAdoption, resolvePostHogConfig,
  type AdoptionConsent, type AdoptionFeature, type AdoptionState, type PostHogConfig,
} from './core/adoption.js';
export { getAdoptionConsentPath } from './core/paths.js';
export { getContextSavings, type ContextAgentSavings, type ContextSavingsReport } from './core/context-savings.js';

// Top-level command runners
export { runAudit } from './commands/audit.js';
export { runAutoCapture } from './commands/auto-capture.js';
export { runDetect } from './commands/detect.js';
export {
  changeContext, enableDefaultContext, readContextSettings,
  type ContextChangeResult, type ContextClientView, type ContextCommandGroupView, type ContextSettingsView,
} from './commands/context.js';
export {
  CONTEXT_CLIENTS, CONTEXT_COMMAND_CATEGORIES, contextSwitchNames, isContextClient,
  type ContextClient, type ContextCommandCategory,
} from './core/context-commands.js';
export { runDoctor } from './commands/doctor.js';
export { runHandoff } from './commands/handoff.js';
export { runInit } from './commands/init.js';
export { runSkills, type SkillsOptions, type SkillsResult } from './commands/skills.js';
export { runPlugins, type PluginsOptions, type PluginsResult } from './commands/plugins.js';
export { listBackupSummaries, readBackupManifest, restoreBackupFile, runRestore } from './commands/restore.js';
export { runSessions } from './commands/sessions.js';
export { getRulesPreview } from './commands/rules-preview.js';
export { hasDesktopApp, listSwitchTargets, openDesktopApp, runSwitch } from './commands/switch.js';
export { runMemory } from './commands/memory.js';
export {
  getWatchStatus,
  listWatchedWorkspaces,
  recordGlobalVersion,
  refreshAutostart,
  runWatchLoop,
  setWatchEnabled,
  setWatchedWorkspace,
  startBackgroundWatcher,
  stopBackgroundWatcher,
  syncEverything,
  upgradeWatcher,
} from './commands/watch.js';

// Profile templates, cross-agent memory merging, best practices, and sync planning
export {
  CLIENT_IDS,
  CLIENT_SPECS,
  detectForeignPersona,
  filterInstructionsForClient,
  lintRenderedRules,
  matchesClientTarget,
  parseClientList,
  prepareInstructionsForClient,
  resolveClientInstructionParts,
  stripForeignPersona,
} from './core/best-practices.js';
export {
  DEFAULT_INSTRUCTION_PARTS,
  formatInlinedScopedRules,
  humanizeDocTitle,
  MEMORY_TARGET_LABELS,
  MEMORY_TARGETS,
  parseInstructionDoc,
  PROFILE_FILES,
  PROFILE_IDS,
  PROFILE_LABELS,
  PROFILE_TEMPLATES,
} from './core/profile.js';
export { entryKey, mergeMemory, parseMarkdown, renderMarkdown, sectionCodec } from './core/memory.js';
export type { MemoryEntry } from './core/memory.js';
export { createScopePlan, runSync } from './commands/sync.js';
export { assertResolvesInside } from './core/plan.js';

// Core detection, config parsing, safe file writes, and path helpers
export { detectInstalledClients, detectWorkspaceClients } from './core/detect.js';
export { canMergeMarkdown, parseFrontmatter, renderFrontmatter } from './core/frontmatter.js';
export { atomicWriteFile, isDirectory, readTextIfFile, uniquePath } from './core/fs-utils.js';
export { findExecutable, openTerminal } from './core/exec.js';
export { discoverCustomDocs, getConfigPath, isInitialized, resolveSettings } from './core/canonical.js';
export { editJsonSection, readJsonFile } from './core/jsonc.js';
export { isDesktopInstalledCli, isGlobalNpmCli, isInstalledCli } from './core/global-cli.js';
export { compareSemver, getVersion, isOlderVersion, parseSemver } from './core/version.js';
export { isInside, isSafeFileName } from './core/names.js';
export { getClientPaths, resolveClaudeDesktopConfig, resolveHermesHome, resolveOpenClaw } from './core/paths.js';

// Shared TypeScript interfaces and union types
export * from './types.js';
