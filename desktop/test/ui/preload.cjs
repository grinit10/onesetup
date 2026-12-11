// A stand-in for electron/preload.cts. It records every call and never touches the disk.
const { contextBridge } = require('electron');

const calls = [];
const capabilities = { rules: true, skills: true, mcp: true, hooks: true, subagents: true, global: true, workspace: true };
const check = { inSync: true, changes: [], conflicts: [], warnings: [], notes: [], backups: [], syncedAdapters: {}, exitCode: 0 };

let terminal = { installed: null, other: null, pathSetting: '/home/.zshrc', folder: '/home/.local/share/onesetup-cli' };

const api = {
  getDashboard: ({ workspace }) => ({
    home: '/home',
    platform: 'linux',
    workspace: workspace || '/repo',
    globalInitialized: true,
    workspaceInitialized: true,
    globalRoot: '/home/.agents',
    workspaceRoot: '/repo/.agents',
    clients: [{ id: 'codex', label: 'Codex', installed: true, scopeSupport: ['global', 'workspace'], primaryPath: '/p', detectedPaths: [] }],
    capabilities: { codex: capabilities },
    check,
    doctor: { ok: true, summary: [], issues: [], exitCode: 0 },
    counts: { rulesChars: 1, skills: 0, mcpServers: 1, hooks: 0, subagents: 1 },
    configuredClients: [],
  }),
  syncNow: () => check,
  // The repository has a broken mcp.json, while the global one is fine.
  getMcpServers: ({ scope }) => {
    if (scope === 'workspace') throw new Error('Cannot parse mcp.json');
    return { git: { transport: 'stdio', command: 'uvx' } };
  },
  getRules: ({ scope }) => ({ filePath: scope, content: `Rules of ${scope}`, previews: { claude: '', cursor: '', copilot: '', windsurf: '' } }),
  getSkills: () => [],
  createSkill: () => {
    throw new Error('A skill called "x" already exists.');
  },
  getHooksAndSubagents: () => ({
    hooks: [],
    subagents: [{ name: 'code-reviewer', description: 'Reviews code', readonly: true, body: 'Review.', filePath: '/f' }],
  }),
  getHandoffAndMemory: () => ({ handoff: 'Saved note', decisions: '', globalMemory: '', globalActive: '', sessionLog: '', archives: [] }),
  listBackups: () => [
    { timestamp: '20260101-000000', path: '/b', restorable: true, files: [{ name: 'a.md', relPath: 'a.md', fullPath: '/b/a.md', size: 1, mtime: '2026-01-01T00:00:00Z', guessedTarget: '/a.md' }] },
  ],
  readBackupFile: () => 'Backup text',
  getTerminalCommand: () => terminal,
  installTerminalCommand: () => (terminal = { ...terminal, installed: '0.1.0' }),
  removeTerminalCommand: () => (terminal = { ...terminal, installed: null }),
  getSwitchTargets: () => [],
  getSessions: () => [],
  getAutoCapture: () => ({ enabled: false, changes: [], problems: [] }),
  upsertMcpServer: () => ({}),
  deleteMcpServer: () => ({}),
  saveRules: () => ({ filePath: '', saved: true }),
};

contextBridge.exposeInMainWorld(
  'onesetupApi',
  Object.fromEntries(
    Object.entries(api).map(([name, answer]) => [
      name,
      async (opts = {}) => {
        calls.push({ name, opts });
        return answer(opts);
      },
    ])
  )
);
contextBridge.exposeInMainWorld('testCalls', { of: (name) => calls.filter((c) => c.name === name).map((c) => c.opts) });
