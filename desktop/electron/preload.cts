/**
 * Electron preload bridge for the Onesetup desktop UI (`desktop/dist-electron/preload.cjs`).
 *
 * In plain terms, this file is the safe "phone line" between the browser-like React window
 * and the Node.js main process (`main.ts`). Because the window runs with `nodeIntegration: false`
 * and `sandbox: true`, the React code cannot read files or run commands directly. Instead,
 * Electron runs this script first and attaches `window.onesetupApi` using `contextBridge`.
 *
 * How it fits into Onesetup:
 * - Every method on `window.onesetupApi` calls a matching `onesetup:*` handler registered in `main.ts`,
 *   which in turn delegates to `service.ts`, `terminal-command.ts`, or Electron OS dialogs.
 * - Compiled as CommonJS (`.cts` -> `.cjs`) because sandboxed Electron preloads require CommonJS.
 *
 * Safety rules:
 * - Only specific, named `onesetup:*` IPC channels are exposed — raw `ipcRenderer`, `fs`, and
 *   `process` are never exposed to the page.
 *
 * @example
 * // Inside a React component in `desktop/src/`:
 * const dashboard = await window.onesetupApi.getDashboard({ scope: 'global' });
 * const folder = await window.onesetupApi.pickWorkspaceFolder();
 */

import { contextBridge, ipcRenderer } from 'electron';

/**
 * Sends a typed request to an IPC handler registered with `ipcMain.handle` in `main.ts`.
 *
 * @param channel Exact `onesetup:*` channel name in `main.ts`.
 * @param payload Optional options object or argument passed to the main-process handler.
 * @returns Promise resolving with the handler's return value (or rejecting if the handler throws).
 */
const invoke = <T,>(channel: string, payload?: unknown): Promise<T> => ipcRenderer.invoke(channel, payload) as Promise<T>;

/** Safe bridge exposed on `window.onesetupApi` for the React renderer. */
contextBridge.exposeInMainWorld('onesetupApi', {
  // Dashboard, sync, and scope setup
  getDashboard: (opts: unknown) => invoke('onesetup:getDashboard', opts),
  getContextSavings: () => invoke('onesetup:getContextSavings'),
  getContextSettings: () => invoke('onesetup:getContextSettings'),
  setContextSetting: (opts: unknown) => invoke('onesetup:setContextSetting', opts),
  openCodexForHooks: () => invoke<{ copied: boolean; launched: 'cli' | 'app' | 'none' }>('onesetup:openCodexForHooks'),
  syncNow: (opts: unknown) => invoke('onesetup:syncNow', opts),
  mergeTextConflict: (opts: unknown) => invoke('onesetup:mergeTextConflict', opts),
  initScope: (opts: unknown) => invoke('onesetup:initScope', opts),

  // MCP server registry (`mcp.json`)
  getMcpServers: (opts: unknown) => invoke('onesetup:getMcpServers', opts),
  upsertMcpServer: (opts: unknown) => invoke('onesetup:upsertMcpServer', opts),
  toggleMcpServer: (opts: unknown) => invoke('onesetup:toggleMcpServer', opts),
  deleteMcpServer: (opts: unknown) => invoke('onesetup:deleteMcpServer', opts),

  // Canonical instructions (`AGENTS.md` / `INSTRUCTIONS.md`)
  getRules: (opts: unknown) => invoke('onesetup:getRules', opts),
  saveRules: (opts: unknown) => invoke('onesetup:saveRules', opts),

  // Skills (`skills/<name>/SKILL.md`)
  getSkills: (opts: unknown) => invoke('onesetup:getSkills', opts),
  readSkill: (opts: unknown) => invoke('onesetup:readSkill', opts),
  createSkill: (opts: unknown) => invoke('onesetup:createSkill', opts),

  // Lifecycle hooks (`hooks.manifest.json`) and subagent definitions (`subagents/*.md`)
  getHooksAndSubagents: (opts: unknown) => invoke('onesetup:getHooksAndSubagents', opts),
  toggleHook: (opts: unknown) => invoke('onesetup:toggleHook', opts),
  saveSubagent: (opts: unknown) => invoke('onesetup:saveSubagent', opts),
  deleteSubagent: (opts: unknown) => invoke('onesetup:deleteSubagent', opts),

  // Workspace handoffs, memory notes, and cross-agent switching
  getHandoffAndMemory: (opts: unknown) => invoke('onesetup:getHandoffAndMemory', opts),
  saveMemoryFile: (opts: unknown) => invoke('onesetup:saveMemoryFile', opts),
  initHandoff: (opts: unknown) => invoke('onesetup:initHandoff', opts),
  captureHandoff: (opts: unknown) => invoke('onesetup:captureHandoff', opts),
  getSwitchTargets: (opts: unknown) => invoke('onesetup:getSwitchTargets', opts),
  getSessions: (opts: unknown) => invoke('onesetup:getSessions', opts),
  switchAgent: (opts: unknown) => invoke('onesetup:switchAgent', opts),
  getAutoCapture: (opts: unknown) => invoke('onesetup:getAutoCapture', opts),
  setAutoCapture: (opts: unknown) => invoke('onesetup:setAutoCapture', opts),
  audit: (opts: unknown) => invoke('onesetup:audit', opts),
  archiveHandoff: (opts: unknown) => invoke('onesetup:archiveHandoff', opts),

  // Backup snapshots and single-file restores (`.agents/.backups/`)
  listBackups: (opts: unknown) => invoke('onesetup:listBackups', opts),
  readBackupFile: (opts: unknown) => invoke('onesetup:readBackupFile', opts),
  restoreSnapshot: (opts: unknown) => invoke('onesetup:restoreSnapshot', opts),
  restoreBackupFile: (opts: unknown) => invoke('onesetup:restoreBackupFile', opts),

  // Central profile (`SOUL.md`, `IDENTITY.md`, etc.), shared memory, and background watcher
  getMemoryPage: (opts: unknown) => invoke('onesetup:getMemoryPage', opts),
  saveMemorySettings: (opts: unknown) => invoke('onesetup:saveMemorySettings', opts),
  saveProfileDoc: (opts: unknown) => invoke('onesetup:saveProfileDoc', opts),
  syncMemoryNow: (opts: unknown) => invoke('onesetup:syncMemoryNow', opts),
  setWatcher: (opts: unknown) => invoke('onesetup:setWatcher', opts),
  setWorkspaceWatched: (opts: unknown) => invoke('onesetup:setWorkspaceWatched', opts),

  // Standalone `onesetup` terminal command installer
  getTerminalCommand: () => invoke('onesetup:getTerminalCommand'),
  installTerminalCommand: () => invoke('onesetup:installTerminalCommand'),
  removeTerminalCommand: () => invoke('onesetup:removeTerminalCommand'),

  // Opt-in usage reporting. Both return the renderer's PostHog settings, or null while reporting is off.
  startAnalytics: () => invoke('onesetup:startAnalytics'),
  showAdoption: () => invoke('onesetup:showAdoption'),

  // Native OS window helpers
  pickWorkspaceFolder: () => invoke<string | null>('onesetup:pickWorkspaceFolder'),
  copyText: (text: string) => invoke<boolean>('onesetup:copyText', text),
  setTheme: (theme: unknown) => invoke<void>('onesetup:setTheme', theme),
  openPathInExplorer: (targetPath: string) => invoke<void>('onesetup:openPathInExplorer', targetPath),

  // Live updates: say which project is open, then hear when its files change on disk.
  watchWorkspace: (workspace: string) => invoke<boolean>('onesetup:watchWorkspace', workspace),
  /** Calls `listener` (with no arguments, never the raw IPC event) when files change; returns an unsubscribe function. */
  onChanged: (listener: () => void) => {
    const wrapped = () => listener();
    ipcRenderer.on('onesetup:changed', wrapped);
    return () => {
      ipcRenderer.removeListener('onesetup:changed', wrapped);
    };
  },
});
