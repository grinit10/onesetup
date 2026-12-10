import { contextBridge, ipcRenderer } from 'electron';

const invoke = <T,>(channel: string, payload?: unknown): Promise<T> => ipcRenderer.invoke(channel, payload) as Promise<T>;

contextBridge.exposeInMainWorld('braidApi', {
  getDashboard: (opts: unknown) => invoke('braid:getDashboard', opts),
  syncNow: (opts: unknown) => invoke('braid:syncNow', opts),
  initScope: (opts: unknown) => invoke('braid:initScope', opts),
  getMcpServers: (opts: unknown) => invoke('braid:getMcpServers', opts),
  upsertMcpServer: (opts: unknown) => invoke('braid:upsertMcpServer', opts),
  toggleMcpServer: (opts: unknown) => invoke('braid:toggleMcpServer', opts),
  deleteMcpServer: (opts: unknown) => invoke('braid:deleteMcpServer', opts),
  getRules: (opts: unknown) => invoke('braid:getRules', opts),
  saveRules: (opts: unknown) => invoke('braid:saveRules', opts),
  getSkills: (opts: unknown) => invoke('braid:getSkills', opts),
  readSkill: (opts: unknown) => invoke('braid:readSkill', opts),
  createSkill: (opts: unknown) => invoke('braid:createSkill', opts),
  getHooksAndSubagents: (opts: unknown) => invoke('braid:getHooksAndSubagents', opts),
  toggleHook: (opts: unknown) => invoke('braid:toggleHook', opts),
  saveSubagent: (opts: unknown) => invoke('braid:saveSubagent', opts),
  deleteSubagent: (opts: unknown) => invoke('braid:deleteSubagent', opts),
  getHandoffAndMemory: (opts: unknown) => invoke('braid:getHandoffAndMemory', opts),
  saveMemoryFile: (opts: unknown) => invoke('braid:saveMemoryFile', opts),
  initHandoff: (opts: unknown) => invoke('braid:initHandoff', opts),
  archiveHandoff: (opts: unknown) => invoke('braid:archiveHandoff', opts),
  listBackups: (opts: unknown) => invoke('braid:listBackups', opts),
  readBackupFile: (opts: unknown) => invoke('braid:readBackupFile', opts),
  restoreBackupFile: (opts: unknown) => invoke('braid:restoreBackupFile', opts),
  pickWorkspaceFolder: () => invoke<string | null>('braid:pickWorkspaceFolder'),
  openPathInExplorer: (targetPath: string) => invoke<void>('braid:openPathInExplorer', targetPath),
});
