import {
  ALL_ADAPTERS,
  atomicWriteFile,
  createScopePlan,
  getClientPaths,
  isInitialized,
  isInside,
  listSwitchTargets,
  isSafeFileName,
  parseFrontmatter,
  readBackupManifest,
  readJsonFile,
  renderFrontmatter,
  renderWindsurfRules,
  runAudit,
  runAutoCapture,
  runDetect,
  runDoctor,
  getConfigPath,
  editJsonSection,
  getWatchStatus,
  MEMORY_TARGETS,
  MEMORY_TARGET_LABELS,
  PROFILE_FILES,
  PROFILE_IDS,
  PROFILE_LABELS,
  PROFILE_TEMPLATES,
  resolveSettings,
  runMemory,
  setWatchEnabled,
  setWatchedWorkspace,
  startBackgroundWatcher,
  stopBackgroundWatcher,
  syncEverything,
  runHandoff,
  runInit,
  runRestore,
  runSessions,
  runSwitch,
  runSync,
  uniquePath,
  type AuditResult,
  type AutoCaptureResult,
  type ClientId,
  type DetectedClient,
  type DoctorResult,
  type HookManifestEntry,
  type HooksManifest,
  type InstructionPart,
  type MemoryResult,
  type MemoryTargetId,
  type OnesetupConfig,
  type ProfileDocId,
  type WatchStatus,
  type WatchOptions,
  type InitResult,
  type McpRegistry,
  type McpServerDef,
  type RestoreResult,
  type Scope,
  type SessionInfo,
  type SwitchResult,
  type SwitchTarget,
  type SyncResult,
} from 'onesetup';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export interface BaseServiceOpts {
  scope?: 'global' | 'workspace';
  workspace?: string;
  home?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

export interface SetupCounts {
  rulesChars: number;
  skills: number;
  mcpServers: number;
  hooks: number;
  subagents: number;
}

export interface DashboardData {
  home: string;
  platform: NodeJS.Platform;
  workspace: string;
  globalInitialized: boolean;
  workspaceInitialized: boolean;
  globalRoot: string;
  workspaceRoot: string;
  clients: DetectedClient[];
  capabilities: Record<ClientId, {
    rules: boolean;
    skills: boolean;
    mcp: boolean;
    hooks: boolean;
    subagents: boolean;
    global: boolean;
    workspace: boolean;
  }>;
  check: SyncResult;
  doctor: DoctorResult;
  counts: SetupCounts;
  /** What the global setup adds to a workspace. Null in the global scope. */
  inherited: SetupCounts | null;
  configuredClients: ClientId[];
}

export interface SkillEntry {
  name: string;
  path: string;
  skillMdPath: string;
  description: string;
  clientLinks: Array<{ clientId: ClientId; linked: boolean; targetPath: string }>;
}

export interface SubagentItem {
  name: string;
  description: string;
  readonly: boolean;
  body: string;
  filePath: string;
}

export interface BackupEntry {
  timestamp: string;
  path: string;
  /** The whole run can be undone, because it recorded where everything came from. */
  restorable: boolean;
  files: Array<{
    name: string;
    relPath: string;
    fullPath: string;
    size: number;
    mtime: string;
    guessedTarget: string | null;
  }>;
}

function writeJson(filePath: string, data: unknown): void {
  atomicWriteFile(filePath, JSON.stringify(data, null, 2) + '\n', 0o600);
}

/** The dashboard must still open when a config file is broken; Doctor reports the actual problem. */
function orElse<T>(fn: () => T, fallback: (message: string) => T): T {
  try {
    return fn();
  } catch (err) {
    return fallback(err instanceof Error ? err.message : String(err));
  }
}

function getCanonicalRoot(opts: BaseServiceOpts): string {
  const home = opts.home || os.homedir();
  const workspace = opts.workspace || process.cwd();
  const paths = getClientPaths({ home, platform: opts.platform, env: opts.env, workspace });
  return opts.scope === 'workspace' ? paths.canonical.workspaceRoot : paths.canonical.globalRoot;
}

/** Changes to the canonical files that go through a backup, so they can be undone from the Backups page. */
function planChange(opts: BaseServiceOpts, command: string): ReturnType<typeof createScopePlan> {
  return createScopePlan({
    scope: opts.scope ?? 'global',
    command,
    canonicalRoot: getCanonicalRoot(opts),
    workspace: opts.workspace || process.cwd(),
    platform: opts.platform || process.platform,
  });
}

function getRulesFilePath(opts: BaseServiceOpts): string {
  const home = opts.home || os.homedir();
  const workspace = opts.workspace || process.cwd();
  const paths = getClientPaths({ home, platform: opts.platform, env: opts.env, workspace });
  return opts.scope === 'workspace'
    ? paths.canonical.workspaceAgentsMd
    : path.join(paths.canonical.globalRoot, 'AGENTS.md');
}

function countDirEntries(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  return fs.readdirSync(dirPath, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(dirPath, e.name, 'SKILL.md'))).length;
}

/** How much one scope holds itself. */
function countSetup(opts: BaseServiceOpts): SetupCounts {
  const canonicalRoot = getCanonicalRoot(opts);
  const rulesPath = getRulesFilePath(opts);
  const mcpReg = orElse(
    () => readJsonFile<McpRegistry>(path.join(canonicalRoot, 'mcp.json'), { servers: {} }),
    () => ({ servers: {} })
  );
  const hooksReg = orElse(
    () => readJsonFile<HooksManifest>(path.join(canonicalRoot, 'hooks.manifest.json'), { hooks: [] }),
    () => ({ hooks: [] })
  );
  const subagentsDir = path.join(canonicalRoot, 'subagents');
  return {
    rulesChars: fs.existsSync(rulesPath) ? fs.readFileSync(rulesPath, 'utf8').length : 0,
    skills: countDirEntries(path.join(canonicalRoot, 'skills')),
    mcpServers: Object.keys(mcpReg.servers || {}).length,
    hooks: (hooksReg.hooks || []).length,
    subagents: fs.existsSync(subagentsDir) ? fs.readdirSync(subagentsDir).filter((f) => f.endsWith('.md')).length : 0,
  };
}

export function getDashboard(opts: BaseServiceOpts = {}): DashboardData {
  const home = opts.home || os.homedir();
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const workspace = path.resolve(opts.workspace || process.cwd());
  const scope = opts.scope || 'global';

  const paths = getClientPaths({ home, platform, env, workspace });
  const globalInitialized = isInitialized(paths.canonical.globalRoot);
  const workspaceInitialized = isInitialized(paths.canonical.workspaceRoot);

  const clients = runDetect({ home, platform, env, workspace, quiet: true });
  const capabilities = Object.fromEntries(
    ALL_ADAPTERS.map((a) => [a.id, a.capabilities])
  ) as DashboardData['capabilities'];

  const activeScopeInit = scope === 'workspace' ? workspaceInitialized : globalInitialized;
  const emptyCheck: SyncResult = {
    inSync: true,
    changes: [],
    conflicts: [],
    warnings: [],
    notes: [],
    backups: [],
    syncedAdapters: {},
    exitCode: 0,
  };
  const check = activeScopeInit
    ? orElse(
        () => runSync({ scope, check: true, home, platform, env, workspace, quiet: true }),
        (message) => ({ ...emptyCheck, inSync: false, conflicts: [message], exitCode: 1 })
      )
    : emptyCheck;

  const doctor = runDoctor({ home, platform, env, workspace, quiet: true });

  const fullOpts = { ...opts, home, platform, env, workspace };
  const canonicalRoot = getCanonicalRoot({ ...fullOpts, scope });
  const cfg = orElse(
    () => readJsonFile<{ clients?: ClientId[] }>(getConfigPath(canonicalRoot), {}),
    (): { clients?: ClientId[] } => ({})
  );

  return {
    home,
    platform,
    workspace,
    globalInitialized,
    workspaceInitialized,
    globalRoot: paths.canonical.globalRoot,
    workspaceRoot: paths.canonical.workspaceRoot,
    clients,
    capabilities,
    check,
    doctor,
    counts: countSetup({ ...fullOpts, scope }),
    inherited: scope === 'workspace' ? countSetup({ ...fullOpts, scope: 'global' }) : null,
    configuredClients: cfg.clients || [],
  };
}

export function syncNow(
  opts: BaseServiceOpts & { dryRun?: boolean; clientsArg?: string; scopeAll?: Scope } = {}
): SyncResult {
  return runSync({
    scope: opts.scopeAll || opts.scope || 'all',
    clientsArg: opts.clientsArg || '',
    dryRun: Boolean(opts.dryRun),
    diff: Boolean(opts.dryRun),
    home: opts.home || os.homedir(),
    platform: opts.platform || process.platform,
    env: opts.env || process.env,
    workspace: opts.workspace || process.cwd(),
    quiet: true,
  });
}

export function initScope(
  opts: BaseServiceOpts & { importExisting?: boolean; clientsArg?: string; force?: boolean } = {}
): InitResult {
  return runInit({
    scope: opts.scope || 'global',
    clientsArg: opts.clientsArg || '',
    ...(opts.importExisting ? { importExisting: true } : {}),
    force: Boolean(opts.force),
    home: opts.home || os.homedir(),
    platform: opts.platform || process.platform,
    env: opts.env || process.env,
    workspace: opts.workspace || process.cwd(),
    quiet: true,
  });
}

export function getMcpServers(opts: BaseServiceOpts = {}): Record<string, McpServerDef> {
  const root = getCanonicalRoot(opts);
  const reg = readJsonFile<McpRegistry>(path.join(root, 'mcp.json'), { version: 1, servers: {} });
  return reg.servers || {};
}

export function upsertMcpServer(
  opts: BaseServiceOpts & { id: string; def: McpServerDef }
): Record<string, McpServerDef> {
  const cleanId = opts.id.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!cleanId) throw new Error('Server ID cannot be empty.');
  const root = getCanonicalRoot(opts);
  const mcpPath = path.join(root, 'mcp.json');
  const reg = readJsonFile<McpRegistry>(mcpPath, { version: 1, servers: {} });
  const previous = reg.servers?.[cleanId];
  const next: McpServerDef = { ...opts.def };
  // The editor does not show these fields, so carry them over instead of silently dropping them.
  if (previous?.native && !next.native) next.native = previous.native;
  if (previous && 'url' in previous && 'url' in next && previous.headers && !next.headers) next.headers = previous.headers;
  reg.servers = { ...(reg.servers || {}), [cleanId]: next };
  writeJson(mcpPath, reg);
  return reg.servers;
}

export function toggleMcpServer(
  opts: BaseServiceOpts & { id: string; enabled: boolean }
): Record<string, McpServerDef> {
  const root = getCanonicalRoot(opts);
  const mcpPath = path.join(root, 'mcp.json');
  const reg = readJsonFile<McpRegistry>(mcpPath, { version: 1, servers: {} });
  const existing = reg.servers?.[opts.id];
  if (!existing) throw new Error(`MCP server "${opts.id}" not found.`);
  reg.servers[opts.id] = { ...existing, enabled: opts.enabled };
  writeJson(mcpPath, reg);
  return reg.servers;
}

export function deleteMcpServer(opts: BaseServiceOpts & { id: string }): Record<string, McpServerDef> {
  const root = getCanonicalRoot(opts);
  const mcpPath = path.join(root, 'mcp.json');
  const reg = readJsonFile<McpRegistry>(mcpPath, { version: 1, servers: {} });
  const { [opts.id]: removed, ...servers } = reg.servers || {};
  if (!removed) return servers;
  const plan = planChange(opts, `delete MCP server ${opts.id}`);
  plan.writeText(mcpPath, JSON.stringify({ ...reg, servers }, null, 2) + '\n', 'mcp.json');
  plan.apply();
  return servers;
}

export function getRules(opts: BaseServiceOpts = {}): {
  filePath: string;
  content: string;
  previews: {
    claude: string;
    cursor: string;
    copilot: string;
    windsurf: string;
  };
} {
  const filePath = getRulesFilePath(opts);
  const content = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n') : '';
  const trimmed = content.trim();
  const isWorkspace = opts.scope === 'workspace';
  return {
    filePath,
    content,
    previews: {
      claude: isWorkspace
        ? '<!-- GENERATED BY Onesetup — Edit AGENTS.md instead -->\n@AGENTS.md\n'
        : `<!-- GENERATED BY Onesetup FROM ~/.agents/AGENTS.md — DO NOT EDIT DIRECTLY -->\n\n${trimmed}\n`,
      cursor: `---\ndescription: Workspace instructions synced by Onesetup from AGENTS.md\nalwaysApply: true\n---\n\n<!-- GENERATED BY Onesetup — Edit AGENTS.md instead -->\n\n${trimmed}\n`,
      copilot: `<!-- GENERATED BY Onesetup — Edit AGENTS.md instead -->\n\n${trimmed}\n`,
      windsurf: renderWindsurfRules(trimmed),
    },
  };
}

export function saveRules(opts: BaseServiceOpts & { content: string }): { filePath: string; saved: boolean } {
  const filePath = getRulesFilePath(opts);
  atomicWriteFile(filePath, opts.content.replace(/\r\n/g, '\n'));
  return { filePath, saved: true };
}

export function getSkills(opts: BaseServiceOpts = {}): SkillEntry[] {
  const home = opts.home || os.homedir();
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const workspace = opts.workspace || process.cwd();
  const paths = getClientPaths({ home, platform, env, workspace });
  const root = getCanonicalRoot({ ...opts, home, platform, env, workspace });
  const skillsDir = path.join(root, 'skills');
  if (!fs.existsSync(skillsDir)) return [];

  const linkTargets: Array<{ clientId: ClientId; dir: string }> =
    opts.scope === 'workspace'
      ? [
          { clientId: 'claude-code', dir: paths['claude-code'].workspace.skills },
          { clientId: 'cursor', dir: paths.cursor.workspace.skills },
          { clientId: 'copilot', dir: paths.copilot.workspace.skills },
        ]
      : [
          { clientId: 'antigravity', dir: paths.antigravity.global.skills },
          { clientId: 'claude-code', dir: paths['claude-code'].global.skills },
          { clientId: 'codex', dir: paths.codex.global.skills },
          { clientId: 'cursor', dir: paths.cursor.global.skills },
          { clientId: 'copilot', dir: paths.copilot.global.skills },
          { clientId: 'opencode', dir: paths.opencode.global.skills },
          { clientId: 'hermes', dir: paths.hermes.global.skills },
        ];

  const entries: SkillEntry[] = [];
  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const skillPath = path.join(skillsDir, entry.name);
    const skillMdPath = path.join(skillPath, 'SKILL.md');
    if (!fs.existsSync(skillMdPath)) continue;
    const parsed = parseFrontmatter(fs.readFileSync(skillMdPath, 'utf8'));
    const clientLinks = linkTargets.map((lt) => {
      const targetPath = path.join(lt.dir, entry.name);
      let linked = false;
      try {
        if (fs.lstatSync(targetPath).isSymbolicLink() && fs.existsSync(targetPath)) {
          linked = path.resolve(fs.realpathSync(targetPath)).toLowerCase() === path.resolve(skillPath).toLowerCase();
        }
      } catch {
        linked = false;
      }
      return { clientId: lt.clientId, linked, targetPath };
    });
    entries.push({
      name: entry.name,
      path: skillPath,
      skillMdPath,
      description: String(parsed.meta.description || ''),
      clientLinks,
    });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

export function readSkill(opts: { skillMdPath: string }): string {
  if (path.basename(opts.skillMdPath) !== 'SKILL.md') throw new Error('Access denied: only SKILL.md files can be read.');
  if (!fs.existsSync(opts.skillMdPath)) return '';
  return fs.readFileSync(opts.skillMdPath, 'utf8');
}

export function createSkill(
  opts: BaseServiceOpts & { name: string; description: string; body: string }
): SkillEntry[] {
  const slug = opts.name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
  if (!slug) throw new Error('Skill name must contain letters or digits.');
  const root = getCanonicalRoot(opts);
  const skillDir = path.join(root, 'skills', slug);
  if (fs.existsSync(skillDir)) throw new Error(`A skill called "${slug}" already exists.`);
  const md = renderFrontmatter(
    { name: slug, description: opts.description.trim() || `Skill instructions for ${slug}` },
    opts.body.trim() || `# ${slug}\n\nDescribe steps here.`
  );
  atomicWriteFile(path.join(skillDir, 'SKILL.md'), md);
  return getSkills(opts);
}

export function getHooksAndSubagents(opts: BaseServiceOpts = {}): {
  hooks: HookManifestEntry[];
  subagents: SubagentItem[];
} {
  const root = getCanonicalRoot(opts);
  const hooksReg = readJsonFile<HooksManifest>(path.join(root, 'hooks.manifest.json'), { version: 1, hooks: [] });
  const subagentsDir = path.join(root, 'subagents');
  const subagents: SubagentItem[] = [];
  if (fs.existsSync(subagentsDir)) {
    for (const f of fs.readdirSync(subagentsDir)) {
      if (!f.endsWith('.md')) continue;
      const fp = path.join(subagentsDir, f);
      const parsed = parseFrontmatter(fs.readFileSync(fp, 'utf8'));
      subagents.push({
        name: String(parsed.meta.name || f.replace(/\.md$/, '')),
        description: String(parsed.meta.description || ''),
        readonly: parsed.meta.readonly !== false,
        body: parsed.body,
        filePath: fp,
      });
    }
  }
  return {
    hooks: hooksReg.hooks || [],
    subagents: subagents.sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export function toggleHook(
  opts: BaseServiceOpts & { id: string; enabled: boolean }
): HookManifestEntry[] {
  const root = getCanonicalRoot(opts);
  const manifestPath = path.join(root, 'hooks.manifest.json');
  const reg = readJsonFile<HooksManifest>(manifestPath, { version: 1, hooks: [] });
  reg.hooks = (reg.hooks || []).map((h) => (h.id === opts.id ? { ...h, enabled: opts.enabled } : h));
  writeJson(manifestPath, reg);
  return reg.hooks;
}

export function saveSubagent(
  opts: BaseServiceOpts & { name: string; description: string; readonly: boolean; body: string }
): SubagentItem[] {
  const slug = opts.name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
  if (!slug) throw new Error('Subagent name cannot be empty.');
  const root = getCanonicalRoot(opts);
  // The file can have another name than the subagent. Two files for one subagent would stop every sync.
  const known = getHooksAndSubagents(opts).subagents;
  const existing = known.find((s) => s.name === opts.name.trim()) ?? known.find((s) => s.name.toLowerCase() === slug);
  const filePath = existing?.filePath ?? uniquePath(path.join(root, 'subagents'), slug, '.md');
  const md = renderFrontmatter({ name: existing?.name ?? slug, description: opts.description.trim(), readonly: opts.readonly }, opts.body);
  atomicWriteFile(filePath, md);
  return getHooksAndSubagents(opts).subagents;
}

export function deleteSubagent(opts: BaseServiceOpts & { name: string }): SubagentItem[] {
  if (!isSafeFileName(opts.name)) throw new Error(`Invalid subagent name ${JSON.stringify(opts.name)}.`);
  // The displayed name comes from frontmatter and can differ from the file name.
  const match = getHooksAndSubagents(opts).subagents.find((s) => s.name === opts.name);
  if (match) {
    const plan = planChange(opts, `delete subagent ${opts.name}`);
    plan.deleteFile(match.filePath, `subagent ${opts.name}`);
    plan.apply();
  }
  return getHooksAndSubagents(opts).subagents;
}

/** The active handoff belongs to the repository, even when the selected folder is inside one. */
function activeHandoffPath(workspace: string, home: string): string {
  return runHandoff({ workspace, home, quiet: true }).handoffPath ?? path.join(workspace, '.agents', 'memory', 'local', 'HANDOFF.md');
}

export function getHandoffAndMemory(opts: { workspace?: string; home?: string } = {}): {
  handoff: string;
  decisions: string;
  globalMemory: string;
  globalActive: string;
  sessionLog: string;
  archives: Array<{ name: string; fullPath: string; mtime: string }>;
} {
  const home = opts.home || os.homedir();
  const ws = path.resolve(opts.workspace || process.cwd());
  const readText = (p: string): string => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
  const archiveDir = path.join(home, '.agents', 'memory', 'handoffs');
  const archives = fs.existsSync(archiveDir)
    ? fs
        .readdirSync(archiveDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.md'))
        .map((e) => {
          const fp = path.join(archiveDir, e.name);
          return { name: e.name, fullPath: fp, mtime: fs.statSync(fp).mtime.toISOString() };
        })
        .sort((a, b) => b.name.localeCompare(a.name))
    : [];

  return {
    handoff: readText(activeHandoffPath(ws, home)),
    decisions: readText(path.join(ws, '.agents', 'memory', 'DECISIONS.md')),
    globalMemory: readText(path.join(home, '.agents', 'memory', 'MEMORY.md')),
    globalActive: readText(path.join(home, '.agents', 'memory', 'active-context.md')),
    sessionLog: readText(path.join(ws, '.agents', 'memory', 'local', 'SESSION_LOG.md')),
    archives,
  };
}

export function saveMemoryFile(opts: {
  kind: 'handoff' | 'decisions' | 'global-memory' | 'global-active';
  content: string;
  workspace?: string;
  home?: string;
}): { savedPath: string } {
  const home = opts.home || os.homedir();
  const ws = path.resolve(opts.workspace || process.cwd());
  const map: Record<typeof opts.kind, string> = {
    handoff: activeHandoffPath(ws, home),
    decisions: path.join(ws, '.agents', 'memory', 'DECISIONS.md'),
    'global-memory': path.join(home, '.agents', 'memory', 'MEMORY.md'),
    'global-active': path.join(home, '.agents', 'memory', 'active-context.md'),
  };
  const target = map[opts.kind];
  atomicWriteFile(target, opts.content.replace(/\r\n/g, '\n'));
  return { savedPath: target };
}

export function initHandoff(opts: { workspace?: string; home?: string } = {}): void {
  runHandoff({
    subcommand: 'init',
    workspace: opts.workspace || process.cwd(),
    home: opts.home || os.homedir(),
    quiet: true,
  });
}

/** Write the handoff from the latest session in the repository. */
export function captureHandoff(
  opts: { workspace?: string; home?: string; env?: NodeJS.ProcessEnv; from?: string } = {}
): { archivedTo: string | null } {
  const res = runHandoff({
    subcommand: 'capture',
    from: opts.from || 'auto',
    workspace: opts.workspace || process.cwd(),
    home: opts.home || os.homedir(),
    env: opts.env || process.env,
    quiet: true,
  });
  return { archivedTo: res.archivedTo ?? null };
}

export function getSwitchTargets(opts: BaseServiceOpts = {}): SwitchTarget[] {
  return listSwitchTargets({ home: opts.home, env: opts.env });
}

/** The sessions of the selected checkout that can be handed over, newest first. */
export function getSessions(opts: BaseServiceOpts = {}): SessionInfo[] {
  return runSessions({ home: opts.home, env: opts.env, workspace: opts.workspace, limit: 15, quiet: true });
}

/**
 * Hand the work over to another agent, in a new terminal window. A dry run returns the note and the exact setup
 * changes without writing anything; passing those back as `reviewed` hands over precisely that.
 */
export function switchAgent(
  opts: BaseServiceOpts & {
    to: string;
    session?: string;
    sync?: boolean;
    open?: boolean;
    /** Open the agent's desktop app instead of its terminal command. */
    app?: boolean;
    dryRun?: boolean;
    reviewed?: { note: string; diff: string };
  }
): SwitchResult {
  return runSwitch({
    to: opts.to,
    session: opts.session,
    sync: opts.sync,
    open: opts.open === false ? 'no' : 'window',
    app: opts.app,
    dryRun: opts.dryRun,
    diff: opts.dryRun,
    reviewed: opts.reviewed,
    home: opts.home,
    platform: opts.platform,
    env: opts.env,
    workspace: opts.workspace,
    quiet: true,
  });
}

export function getAutoCapture(opts: BaseServiceOpts = {}): AutoCaptureResult {
  return runAutoCapture({ home: opts.home, env: opts.env, workspace: opts.workspace, quiet: true });
}

/** Turn automatic capture on or off, and bring the agents' hooks in line right away. */
export function setAutoCapture(opts: BaseServiceOpts & { enable: boolean; force?: boolean }): AutoCaptureResult {
  const common = { home: opts.home, env: opts.env, workspace: opts.workspace, quiet: true };
  runAutoCapture({ ...common, enable: opts.enable, force: opts.force });
  runSync({ ...common, scope: 'global' });
  return runAutoCapture(common);
}

export function audit(opts: BaseServiceOpts = {}): AuditResult {
  return runAudit({ scope: 'all', home: opts.home, env: opts.env, workspace: opts.workspace, quiet: true });
}

export function archiveHandoff(opts: { workspace?: string; home?: string; slug?: string } = {}): { archivedTo: string | null } {
  const res = runHandoff({
    subcommand: 'archive',
    slug: opts.slug || 'session',
    workspace: opts.workspace || process.cwd(),
    home: opts.home || os.homedir(),
    quiet: true,
  });
  return { archivedTo: res.archivedTo ?? null };
}

export function listBackups(opts: BaseServiceOpts = {}): BackupEntry[] {
  const root = getCanonicalRoot(opts);
  const backupsDir = path.join(root, '.backups');
  if (!fs.existsSync(backupsDir)) return [];

  const result: BackupEntry[] = [];
  for (const stamp of fs.readdirSync(backupsDir, { withFileTypes: true })) {
    if (!stamp.isDirectory()) continue;
    const stampPath = path.join(backupsDir, stamp.name);
    const files: BackupEntry['files'] = [];
    const entries = orElse(() => readBackupManifest(stampPath)?.entries ?? [], () => []);
    const originalPath = (rel: string): string | null => {
      const [top = '', ...rest] = rel.split('/');
      const entry = entries.find((e) => e.backup === top);
      return entry ? path.join(entry.path, ...rest) : null;
    };
    const walk = (dir: string, prefix: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fp = path.join(dir, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          walk(fp, rel);
        } else if (entry.isFile() && rel !== 'manifest.json') {
          const st = fs.statSync(fp);
          files.push({
            name: entry.name,
            relPath: rel,
            fullPath: fp,
            size: st.size,
            mtime: st.mtime.toISOString(),
            guessedTarget: originalPath(rel),
          });
        }
      }
    };
    walk(stampPath, '');
    result.push({ timestamp: stamp.name, path: stampPath, files, restorable: entries.length > 0 });
  }
  return result.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

export function readBackupFile(opts: BaseServiceOpts & { filePath: string }): string {
  const root = getCanonicalRoot(opts);
  const backupsDir = path.resolve(root, '.backups');
  const resolved = path.resolve(opts.filePath);
  if (!isInside(resolved, backupsDir)) {
    throw new Error('Access denied: backup file must reside inside .agents/.backups.');
  }
  return fs.existsSync(resolved) ? fs.readFileSync(resolved, 'utf8') : '';
}

/** Undo one whole Onesetup run. Files edited since then are skipped and reported as conflicts. */
export function restoreSnapshot(opts: BaseServiceOpts & { id: string }): RestoreResult {
  return runRestore({
    scope: opts.scope || 'global',
    id: opts.id,
    home: opts.home || os.homedir(),
    platform: opts.platform || process.platform,
    env: opts.env || process.env,
    workspace: opts.workspace || process.cwd(),
    quiet: true,
  });
}

export function restoreBackupFile(
  opts: BaseServiceOpts & { backupFilePath: string; targetPath: string }
): { restoredTo: string } {
  const root = getCanonicalRoot(opts);
  const backupsDir = path.resolve(root, '.backups');
  const resolvedBackup = path.resolve(opts.backupFilePath);
  if (!isInside(resolvedBackup, backupsDir)) {
    throw new Error('Access denied: backup file must reside inside .agents/.backups.');
  }
  if (!fs.existsSync(resolvedBackup)) {
    throw new Error(`Backup file not found: ${resolvedBackup}`);
  }
  const target = path.resolve(opts.targetPath);
  if (!opts.targetPath.trim()) {
    throw new Error('Target restore path is required.');
  }
  if (fs.existsSync(target)) {
    const preRestoreDir = path.join(backupsDir, `pre-restore-${Date.now()}`);
    fs.mkdirSync(preRestoreDir, { recursive: true });
    fs.copyFileSync(target, path.join(preRestoreDir, path.basename(target)));
  }
  // Bytes, because skill folders can hold images and other files that are not text.
  atomicWriteFile(target, fs.readFileSync(resolvedBackup));
  return { restoredTo: target };
}

// ---------------------------------------------------------------------------------------------------------------
// Memory, the central profile (SOUL.md and the rest), and the background watcher

export type ProfileDocKind = ProfileDocId | 'memory';

export interface MemorySettings {
  /** The central documents that are added to every agent's instructions. */
  instructions: InstructionPart[];
  /** Keep the agents' memories in step with ~/.agents/memory/MEMORY.md. */
  sync: boolean;
  targets: Record<MemoryTargetId, boolean>;
  watch: boolean;
}

export interface ProfileDoc {
  id: ProfileDocKind;
  label: string;
  path: string;
  content: string;
}

export interface MemoryPageData {
  initialized: boolean;
  globalRoot: string;
  configPath: string;
  settings: MemorySettings;
  /** Labels for the settings, so the page uses the same words as the command line. */
  partLabels: Record<InstructionPart, string>;
  targetLabels: Record<MemoryTargetId, string>;
  docs: ProfileDoc[];
  inventory: MemoryResult;
  watcher: WatchStatus;
  /** Whether the selected folder is synced by the watcher too. */
  workspaceWatched: boolean;
}

function globalRootOf(opts: BaseServiceOpts): string {
  return getCanonicalRoot({ ...opts, scope: 'global' });
}

function profileDocPath(globalRoot: string, id: ProfileDocKind): string {
  return id === 'memory' ? path.join(globalRoot, 'memory', 'MEMORY.md') : path.join(globalRoot, PROFILE_FILES[id]);
}

const PROFILE_DOC_IDS: readonly ProfileDocKind[] = [...PROFILE_IDS, 'memory'];

function readSettings(globalRoot: string): MemorySettings {
  const config = readJsonFile<OnesetupConfig>(getConfigPath(globalRoot), {});
  const { profile, memory } = resolveSettings(config);
  return { instructions: profile.instructions, sync: memory.sync, targets: memory.targets, watch: memory.watch };
}

export function getMemoryPage(opts: BaseServiceOpts = {}): MemoryPageData {
  const home = opts.home || os.homedir();
  const common = { home, platform: opts.platform, env: opts.env, workspace: opts.workspace };
  const globalRoot = globalRootOf(opts);
  const watcher = getWatchStatus(common);
  const workspace = path.resolve(opts.workspace || process.cwd());
  return {
    initialized: isInitialized(globalRoot),
    globalRoot,
    configPath: getConfigPath(globalRoot),
    // A broken config file still opens the page with the defaults; Home reports the problem.
    settings: orElse(
      () => readSettings(globalRoot),
      () => {
        const { profile, memory } = resolveSettings({});
        return { instructions: profile.instructions, ...memory };
      }
    ),
    partLabels: PROFILE_LABELS,
    targetLabels: MEMORY_TARGET_LABELS,
    docs: PROFILE_DOC_IDS.map((id) => {
      const filePath = profileDocPath(globalRoot, id);
      return {
        id,
        label: id === 'memory' ? 'Shared memory' : PROFILE_LABELS[id],
        path: filePath,
        content: fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : id === 'memory' ? '' : PROFILE_TEMPLATES[id],
      };
    }),
    inventory: runMemory({ ...common, quiet: true }),
    watcher,
    workspaceWatched: watcher.workspaces.some((w) => path.resolve(w).toLowerCase() === workspace.toLowerCase()),
  };
}

/** Change the profile and memory settings, then bring every agent in line with them. */
export function saveMemorySettings(opts: BaseServiceOpts & { settings: Partial<Omit<MemorySettings, 'watch'>> }): SyncResult {
  const globalRoot = globalRootOf(opts);
  if (!isInitialized(globalRoot)) throw new Error('Set up "All projects" first; the settings are kept there.');
  const { instructions, sync, targets } = opts.settings;
  if (instructions && !instructions.every((p) => (PROFILE_DOC_IDS as readonly string[]).includes(p))) {
    throw new Error('Unknown instruction part.');
  }
  if (targets && !Object.keys(targets).every((t) => (MEMORY_TARGETS as readonly string[]).includes(t))) {
    throw new Error('Unknown memory target.');
  }
  const configPath = getConfigPath(globalRoot);
  let text = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null;
  if (instructions) text = editJsonSection(text, configPath, { section: ['profile'], set: { instructions }, remove: [] });
  if (sync !== undefined) text = editJsonSection(text, configPath, { section: ['memory'], set: { sync }, remove: [] });
  if (targets) text = editJsonSection(text, configPath, { section: ['memory', 'targets'], set: targets, remove: [] });
  if (text !== null) atomicWriteFile(configPath, text);
  return runSync({ home: opts.home, env: opts.env, workspace: opts.workspace, scope: 'global', quiet: true });
}

/** Save SOUL.md, IDENTITY.md, USER.md, TOOLS.md, or the shared memory, then pass it on to every agent. */
export function saveProfileDoc(opts: BaseServiceOpts & { id: ProfileDocKind; content: string }): SyncResult {
  if (!PROFILE_DOC_IDS.includes(opts.id)) throw new Error(`Unknown document "${String(opts.id)}".`);
  const globalRoot = globalRootOf(opts);
  if (!isInitialized(globalRoot)) throw new Error('Set up "All projects" first; these documents are kept there.');
  const filePath = profileDocPath(globalRoot, opts.id);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  atomicWriteFile(filePath, opts.content.endsWith('\n') ? opts.content : `${opts.content}\n`);
  return runSync({ home: opts.home, env: opts.env, workspace: opts.workspace, scope: 'global', quiet: true });
}

/** Sync memory now: everything in ~/.agents/, and every project the watcher keeps in step. */
export function syncMemoryNow(opts: BaseServiceOpts = {}): { changes: string[]; conflicts: string[]; error: string | null } {
  const { changes, conflicts, error } = syncEverything({ home: opts.home, platform: opts.platform, env: opts.env, workspace: opts.workspace });
  return { changes, conflicts, error };
}

/** Wait for the watcher to register or acknowledge the stop request. */
export async function setWatcher(
  opts: BaseServiceOpts & { action: 'enable' | 'disable' | 'start' | 'stop' },
  command?: WatchOptions['command']
): Promise<WatchStatus> {
  const common = { home: opts.home, platform: opts.platform, env: opts.env, workspace: opts.workspace, command };
  switch (opts.action) {
    case 'enable':
      setWatchEnabled(true, common);
      break;
    case 'disable':
      setWatchEnabled(false, common);
      break;
    case 'start':
      startBackgroundWatcher(common);
      break;
    case 'stop':
      stopBackgroundWatcher(common);
      break;
  }
  const shouldRun = opts.action === 'enable' || opts.action === 'start';
  const deadline = Date.now() + 5000;
  let status = getWatchStatus(common);
  while (status.running !== shouldRun && Date.now() < deadline) {
    await delay(100);
    status = getWatchStatus(common);
  }
  return status;
}

/** Also keep the memory of the selected project in step while the watcher runs. */
export function setWorkspaceWatched(opts: BaseServiceOpts & { watched: boolean }): WatchStatus {
  const workspace = opts.workspace || process.cwd();
  const common = { home: opts.home, platform: opts.platform, env: opts.env, workspace };
  setWatchedWorkspace(workspace, opts.watched, common);
  return getWatchStatus(common);
}
