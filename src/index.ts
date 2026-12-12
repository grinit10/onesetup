export { ALL_ADAPTERS, ADAPTER_MAP, DEFAULT_WORKSPACE_CLIENTS, resolveSelectedAdapters } from './adapters/index.js';
export { renderWindsurfRules } from './adapters/windsurf.js';
export { parseCliArgs, runCli } from './cli.js';
export { runAudit } from './commands/audit.js';
export { runAutoCapture } from './commands/auto-capture.js';
export { runDetect } from './commands/detect.js';
export { runDoctor } from './commands/doctor.js';
export { runHandoff } from './commands/handoff.js';
export { runInit } from './commands/init.js';
export { listBackupSummaries, readBackupManifest, runRestore } from './commands/restore.js';
export { runSessions } from './commands/sessions.js';
export { hasDesktopApp, listSwitchTargets, openDesktopApp, runSwitch } from './commands/switch.js';
export { runMemory } from './commands/memory.js';
export {
  getWatchStatus,
  listWatchedWorkspaces,
  runWatchLoop,
  setWatchEnabled,
  setWatchedWorkspace,
  startBackgroundWatcher,
  stopBackgroundWatcher,
  syncEverything,
} from './commands/watch.js';
export { DEFAULT_INSTRUCTION_PARTS, MEMORY_TARGET_LABELS, MEMORY_TARGETS, PROFILE_FILES, PROFILE_IDS, PROFILE_LABELS, PROFILE_TEMPLATES } from './core/profile.js';
export { entryKey, mergeMemory, parseMarkdown, renderMarkdown, sectionCodec } from './core/memory.js';
export type { MemoryEntry } from './core/memory.js';
export { createScopePlan, runSync } from './commands/sync.js';
export { detectInstalledClients, detectWorkspaceClients } from './core/detect.js';
export { parseFrontmatter, renderFrontmatter } from './core/frontmatter.js';
export { atomicWriteFile, uniquePath } from './core/fs-utils.js';
export { findExecutable } from './core/exec.js';
export { getConfigPath, isInitialized, resolveSettings } from './core/canonical.js';
export { editJsonSection, readJsonFile } from './core/jsonc.js';
export { isInside, isSafeFileName } from './core/names.js';
export { getClientPaths, resolveClaudeDesktopConfig, resolveHermesHome, resolveOpenClaw } from './core/paths.js';
export * from './types.js';
