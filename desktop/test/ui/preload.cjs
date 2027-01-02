// A stand-in for electron/preload.cts. It records every call and never touches the disk.
const { contextBridge } = require('electron');

const calls = [];
const capabilities = { rules: true, skills: true, mcp: true, hooks: true, subagents: true, global: true, workspace: true };
const check = { inSync: true, changes: [], conflicts: [], warnings: [], notes: [], backups: [], syncedAdapters: {}, exitCode: 0 };
const pending = { ...check, inSync: false, changes: ['updated CLAUDE.md'] };
const message = '[global] /home/.codex/AGENTS.md has its own instructions that are not in AGENTS.md';
const mcpConflict = '[global] codex already has a different MCP server called "git" in /home/.codex/config.toml';
const watchedConflict = '[workspace] /watched/.claude/CLAUDE.md has its own instructions that are not in AGENTS.md';
const warning = '[workspace] Hermes MCP servers were not synced: invalid YAML';
const conflicted = {
  ...check,
  inSync: false,
  conflicts: [message, mcpConflict],
  conflictDetails: [
    { message, clientPath: '/home/.codex/AGENTS.md', sourcePath: '/home/.agents/AGENTS.md', kind: 'text', autoMerge: true },
    { message: mcpConflict, clientPath: '/home/.codex/config.toml', sourcePath: '/home/.agents/mcp.json', kind: 'mcp' },
  ],
};

let terminal = { installed: null, other: null, pathSetting: '/home/.zshrc', folder: '/home/.local/share/onesetup-cli' };
let watcher = { running: false, pid: null, enabled: false, atLogin: false, lastSync: null, workspaces: [], logTail: [] };

const context = {
  enabled: true, shell: true, native: true, metrics: true, autoMode: false, shellBackend: 'ready', emptySavings: false,
  clients: {
    'claude-code': { detected: true, enabled: true, hooks: ['shell', 'native'], approval: null },
    codex: { detected: true, enabled: true, hooks: ['shell', 'usage'], approval: 'needs-approval' },
    cursor: { detected: false, enabled: false, hooks: [], approval: null },
    antigravity: { detected: true, enabled: true, hooks: ['shell'], approval: null },
    copilot: { detected: true, enabled: true, hooks: ['shell'], approval: null },
  },
  groups: { git: true, github: true, files: true, tests: true, build: true, lint: true, infra: true },
};
const groupInfo = [['git', 'Git'], ['github', 'GitHub and GitLab'], ['files', 'Files and search'], ['tests', 'Test runners'], ['build', 'Build and package tools'], ['lint', 'Linters and formatters'], ['infra', 'Containers, cloud and network']];
const contextSettings = () => ({
  enabled: context.enabled, shell: context.shell, native: context.native, metrics: context.metrics, autoMode: context.autoMode, bypassed: false, shellBackend: context.shellBackend,
  commands: groupInfo.map(([id, label]) => ({ id, label, description: label, enabled: context.groups[id], available: id !== 'files', unavailableOn: id === 'files' ? 'Windows' : null })),
  clients: Object.entries(context.clients).map(([client, state]) => ({ client, ...state })),
});

const api = {
  setTheme: () => undefined,
  getDashboard: ({ scope, workspace }) => ({
    home: '/home',
    platform: 'linux',
    workspace: workspace || '/repo',
    globalInitialized: true,
    workspaceInitialized: true,
    globalRoot: '/home/.agents',
    workspaceRoot: '/repo/.agents',
    clients: [{ id: 'codex', label: 'Codex', installed: true, scopeSupport: ['global', 'workspace'], primaryPath: '/p', detectedPaths: [] },
      { id: 'cursor', label: 'Cursor', installed: false, scopeSupport: ['global', 'workspace'], primaryPath: '/c', detectedPaths: [] }],
    capabilities: { codex: capabilities },
    check: scope === 'workspace' ? (workspace === '/watched' ? { ...check, warnings: [warning] } : pending) : conflicted,
    doctor: { ok: true, summary: [], issues: [], exitCode: 0 },
    counts: { rulesChars: 1, skills: scope === 'workspace' ? 0 : 1, mcpServers: 1, hooks: 0, subagents: 1 },
    inherited: scope === 'workspace' ? { rulesChars: 1, skills: 1, mcpServers: 1, hooks: 0, subagents: 1 } : null,
    configuredClients: [],
  }),
  getContextSavings: () => ({
    enabled: context.enabled, collecting: context.enabled && context.metrics, days: 7,
    agents: context.emptySavings ? [] : [
      { client: 'claude-code', nativeBytesRemoved: 2000, shellEstimatedTokensSaved: 0, toolResults: 2, provider: null },
      { client: 'codex', nativeBytesRemoved: 0, shellEstimatedTokensSaved: 1000, toolResults: 1,
        provider: { requests: 1, inputTokens: 950, outputTokens: 80, cachedInputTokens: 700 } },
    ],
  }),
  getContextSettings: () => contextSettings(),
  setContextSetting: ({ name, enabled }) => {
    if (name === 'enabled') {
      context.enabled = enabled;
      if (enabled) context.shellBackend = 'ready';
    } else if (name === 'auto-mode') context.autoMode = enabled;
    else if (['shell', 'native', 'metrics'].includes(name)) context[name] = enabled;
    else if (Object.hasOwn(context.clients, name)) {
      context.clients[name].enabled = enabled;
      context.clients[name].hooks = enabled ? (name === 'claude-code' ? ['shell', 'native'] : name === 'codex' ? ['shell', 'usage'] : ['shell']) : [];
      if (name === 'codex') context.clients[name].approval = enabled ? 'needs-approval' : null;
    } else context.groups[name] = enabled;
    return { settings: contextSettings(), messages: [] };
  },
  copyText: () => true,
  openCodexForHooks: () => ({ copied: true, launched: 'cli' }),
  syncNow: () => pending,
  mergeTextConflict: () => ({ resolved: true, warnings: [] }),
  openPathInExplorer: () => undefined,
  // The repository has a broken mcp.json, while the global one is fine.
  getMcpServers: ({ scope }) => {
    if (scope === 'workspace') throw new Error('Cannot parse mcp.json');
    return { git: { transport: 'stdio', command: 'uvx' } };
  },
  getRules: ({ scope }) => ({
    filePath: scope,
    content: `Rules of ${scope}`,
    previews: {
      claude: '',
      cursor: '',
      copilot: '',
      windsurf: '',
      antigravity: '',
      codex: '',
      devin: '',
      geminiCli: '',
      opencode: '',
      hermes: '',
      openclaw: '',
    },
    warnings: {},
  }),
  getSkills: ({ scope }) =>
    scope === 'workspace' ? [] : [{ name: 'shared-skill', path: '/s', skillMdPath: '/s/SKILL.md', description: 'Works everywhere', clientLinks: [{ clientId: 'codex', linked: true, targetPath: '/l' }, { clientId: 'cursor', linked: false, targetPath: '/m' }] }],
  readSkill: () => 'Skill text\n'.repeat(500),
  createSkill: () => {
    throw new Error('A skill called "x" already exists.');
  },
  getHooksAndSubagents: () => ({
    hooks: [],
    subagents: [{ name: 'code-reviewer', description: 'Reviews code', readonly: true, body: 'Review.', filePath: '/f' }],
  }),
  getHandoffAndMemory: () => ({ handoff: 'Saved note', decisions: '', globalMemory: '', globalActive: '', sessionLog: '', archives: [] }),
  getMemoryPage: () => ({
    initialized: true,
    docs: [],
    settings: { sync: true, instructions: [], targets: {} },
    partLabels: {},
    targetLabels: {},
    inventory: { locations: [], problem: null },
    watcher,
    workspaceWatched: false,
  }),
  syncMemoryNow: () => ({ changes: [], conflicts: [watchedConflict], conflictGroups: [{ workspace: '/watched', messages: [watchedConflict] }], error: null }),
  setWatcher: ({ action }) => {
    const running = action === 'start' && calls.filter((c) => c.name === 'setWatcher').length > 1;
    watcher = { ...watcher, running, pid: running ? 123 : null };
    return watcher;
  },
  listBackups: () => [
    { timestamp: '20260101-000000', path: '/b', restorable: true, files: [{ name: 'a.md', relPath: 'a.md', fullPath: '/b/a.md', size: 1, mtime: '2026-01-01T00:00:00Z', guessedTarget: '/a.md' }] },
  ],
  readBackupFile: () => 'Backup text',
  restoreSnapshot: () => ({ id: '20260101-000000', changes: [], conflicts: ['/repo/a.md was changed after this backup was made'] }),
  getTerminalCommand: () => terminal,
  installTerminalCommand: () => (terminal = { ...terminal, installed: '0.1.0' }),
  removeTerminalCommand: () => (terminal = { ...terminal, installed: null }),
  getSwitchTargets: () => [],
  getSessions: () => [],
  switchAgent: () => ({
    to: 'codex', handoffPath: '/h', outcome: 'kept', content: 'Note to review', setup: [], changes: [], conflicts: [], warnings: [], opened: false, nextStep: '', exitCode: 0,
  }),
  getAutoCapture: () => ({ enabled: false, changes: [], problems: [] }),
  upsertMcpServer: () => ({}),
  deleteMcpServer: () => ({}),
  saveRules: () => ({ filePath: '', saved: true }),
  // Usage reporting stays off in tests, so posthog-js never starts.
  startAnalytics: () => null,
  showAdoption: () => null,
};

// Live updates: the real preload subscribes synchronously, so this one does too.
const changeListeners = new Set();
let rulesText = null;
api.watchWorkspace = () => true;
const realGetRules = api.getRules;
api.getRules = (opts) => ({ ...realGetRules(opts), ...(rulesText === null ? {} : { content: rulesText }) });

contextBridge.exposeInMainWorld('onesetupApi', {
  ...Object.fromEntries(
    Object.entries(api).map(([name, answer]) => [
      name,
      async (opts = {}) => {
        calls.push({ name, opts });
        return answer(opts);
      },
    ])
  ),
  onChanged: (listener) => {
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
  },
});
// Tests call this to pretend AGENTS.md changed on disk (by the CLI, the watcher, or an editor).
contextBridge.exposeInMainWorld('testFiles', {
  changeRules: (text) => {
    rulesText = text;
    for (const listener of changeListeners) listener();
  },
  setContextState: (patch) => {
    Object.assign(context, patch);
    for (const listener of changeListeners) listener();
  },
});
contextBridge.exposeInMainWorld('testCalls', { of: (name) => calls.filter((c) => c.name === name).map((c) => c.opts) });
