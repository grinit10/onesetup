import {
  ALL_ADAPTERS,
  getClientPaths,
  runDetect,
  runDoctor,
  runHandoff,
  runInit,
  runSync,
  type ClientId,
  type DetectedClient,
  type DoctorResult,
  type HookManifestEntry,
  type HooksManifest,
  type InitResult,
  type McpRegistry,
  type McpServerDef,
  type Scope,
  type SyncResult,
} from 'agent-braid';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface BaseServiceOpts {
  scope?: 'global' | 'workspace';
  workspace?: string;
  home?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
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
  counts: {
    rulesChars: number;
    skills: number;
    mcpServers: number;
    hooks: number;
    subagents: number;
  };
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
  files: Array<{
    name: string;
    relPath: string;
    fullPath: string;
    size: number;
    mtime: string;
    guessedTarget: string | null;
  }>;
}

function readJson<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return fallback;
  return JSON.parse(raw) as T;
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function getCanonicalRoot(opts: BaseServiceOpts): string {
  const home = opts.home || os.homedir();
  const workspace = opts.workspace || process.cwd();
  const paths = getClientPaths({ home, platform: opts.platform, env: opts.env, workspace });
  return opts.scope === 'workspace' ? paths.canonical.workspaceRoot : paths.canonical.globalRoot;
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

function extractSimpleFrontmatter(md: string): { meta: Record<string, string | boolean>; body: string } {
  const norm = md.replace(/\r\n/g, '\n');
  const m = norm.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m || m[1] === undefined || m[2] === undefined) return { meta: {}, body: norm.trim() };
  const meta: Record<string, string | boolean> = {};
  const lines = m[1].split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!kv || !kv[1]) continue;
    const raw = (kv[2] ?? '').trim();
    if (raw === '>-' || raw === '|') {
      const folded: string[] = [];
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1] ?? '')) {
        i += 1;
        folded.push((lines[i] ?? '').trim());
      }
      meta[kv[1]] = folded.join(raw === '|' ? '\n' : ' ');
    } else if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
      meta[kv[1]] = raw.slice(1, -1);
    } else if (raw === 'true') {
      meta[kv[1]] = true;
    } else if (raw === 'false') {
      meta[kv[1]] = false;
    } else {
      meta[kv[1]] = raw;
    }
  }
  return { meta, body: m[2].trim() };
}

export function getDashboard(opts: BaseServiceOpts = {}): DashboardData {
  const home = opts.home || os.homedir();
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const workspace = path.resolve(opts.workspace || process.cwd());
  const scope = opts.scope || 'global';

  const paths = getClientPaths({ home, platform, env, workspace });
  const globalInitialized = fs.existsSync(paths.canonical.globalRoot);
  const workspaceInitialized = fs.existsSync(paths.canonical.workspaceRoot);

  const clients = runDetect({ home, platform, env, workspace, quiet: true });
  const capabilities = Object.fromEntries(
    ALL_ADAPTERS.map((a) => [a.id, a.capabilities])
  ) as DashboardData['capabilities'];

  const activeScopeInit = scope === 'workspace' ? workspaceInitialized : globalInitialized;
  const check: SyncResult = activeScopeInit
    ? runSync({ scope, check: true, home, platform, env, workspace, quiet: true })
    : { inSync: true, changes: [], warnings: [], syncedAdapters: {}, exitCode: 0 };

  const doctor = runDoctor({ home, platform, env, workspace, quiet: true });

  const canonicalRoot = getCanonicalRoot({ ...opts, scope, home, platform, env, workspace });
  const rulesPath = getRulesFilePath({ ...opts, scope, home, platform, env, workspace });
  const rulesChars = fs.existsSync(rulesPath) ? fs.readFileSync(rulesPath, 'utf8').length : 0;
  const skills = countDirEntries(path.join(canonicalRoot, 'skills'));
  const mcpReg = readJson<McpRegistry>(path.join(canonicalRoot, 'mcp.json'), { servers: {} });
  const hooksReg = readJson<HooksManifest>(path.join(canonicalRoot, 'hooks.manifest.json'), { hooks: [] });
  const subagentsDir = path.join(canonicalRoot, 'subagents');
  const subagents = fs.existsSync(subagentsDir)
    ? fs.readdirSync(subagentsDir).filter((f) => f.endsWith('.md')).length
    : 0;
  const cfg = readJson<{ clients?: ClientId[] }>(path.join(canonicalRoot, 'braid.config.json'), {});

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
    counts: {
      rulesChars,
      skills,
      mcpServers: Object.keys(mcpReg.servers || {}).length,
      hooks: (hooksReg.hooks || []).length,
      subagents,
    },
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
    importExisting: Boolean(opts.importExisting),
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
  const reg = readJson<McpRegistry>(path.join(root, 'mcp.json'), { version: 1, servers: {} });
  return reg.servers || {};
}

export function upsertMcpServer(
  opts: BaseServiceOpts & { id: string; def: McpServerDef }
): Record<string, McpServerDef> {
  const cleanId = opts.id.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!cleanId) throw new Error('Server ID cannot be empty.');
  const root = getCanonicalRoot(opts);
  const mcpPath = path.join(root, 'mcp.json');
  const reg = readJson<McpRegistry>(mcpPath, { version: 1, servers: {} });
  reg.servers = { ...(reg.servers || {}), [cleanId]: opts.def };
  writeJson(mcpPath, reg);
  return reg.servers;
}

export function toggleMcpServer(
  opts: BaseServiceOpts & { id: string; enabled: boolean }
): Record<string, McpServerDef> {
  const root = getCanonicalRoot(opts);
  const mcpPath = path.join(root, 'mcp.json');
  const reg = readJson<McpRegistry>(mcpPath, { version: 1, servers: {} });
  const existing = reg.servers?.[opts.id];
  if (!existing) throw new Error(`MCP server "${opts.id}" not found.`);
  reg.servers[opts.id] = { ...existing, enabled: opts.enabled };
  writeJson(mcpPath, reg);
  return reg.servers;
}

export function deleteMcpServer(opts: BaseServiceOpts & { id: string }): Record<string, McpServerDef> {
  const root = getCanonicalRoot(opts);
  const mcpPath = path.join(root, 'mcp.json');
  const reg = readJson<McpRegistry>(mcpPath, { version: 1, servers: {} });
  if (reg.servers) {
    delete reg.servers[opts.id];
  }
  writeJson(mcpPath, reg);
  return reg.servers || {};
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
        ? '<!-- GENERATED BY braid — Edit AGENTS.md instead -->\n@AGENTS.md\n'
        : `<!-- GENERATED BY braid FROM ~/.agents/AGENTS.md — DO NOT EDIT DIRECTLY -->\n\n${trimmed}\n`,
      cursor: `---\ndescription: Workspace instructions synced by braid from AGENTS.md\nalwaysApply: true\n---\n\n${trimmed}\n`,
      copilot: `<!-- GENERATED BY braid — Edit AGENTS.md instead -->\n\n${trimmed}\n`,
      windsurf: `<!-- GENERATED BY braid — Edit AGENTS.md instead -->\n\n${trimmed}\n`,
    },
  };
}

export function saveRules(opts: BaseServiceOpts & { content: string }): { filePath: string; saved: boolean } {
  const filePath = getRulesFilePath(opts);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, opts.content.replace(/\r\n/g, '\n'), 'utf8');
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
        ];

  const entries: SkillEntry[] = [];
  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const skillPath = path.join(skillsDir, entry.name);
    const skillMdPath = path.join(skillPath, 'SKILL.md');
    if (!fs.existsSync(skillMdPath)) continue;
    const parsed = extractSimpleFrontmatter(fs.readFileSync(skillMdPath, 'utf8'));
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
  fs.mkdirSync(skillDir, { recursive: true });
  const md = [
    '---',
    `name: ${slug}`,
    `description: ${opts.description.trim() || `Skill instructions for ${slug}`}`,
    '---',
    '',
    opts.body.trim() || `# ${slug}\n\nDescribe steps here.`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), md, 'utf8');
  return getSkills(opts);
}

export function getHooksAndSubagents(opts: BaseServiceOpts = {}): {
  hooks: HookManifestEntry[];
  subagents: SubagentItem[];
} {
  const root = getCanonicalRoot(opts);
  const hooksReg = readJson<HooksManifest>(path.join(root, 'hooks.manifest.json'), { version: 1, hooks: [] });
  const subagentsDir = path.join(root, 'subagents');
  const subagents: SubagentItem[] = [];
  if (fs.existsSync(subagentsDir)) {
    for (const f of fs.readdirSync(subagentsDir)) {
      if (!f.endsWith('.md')) continue;
      const fp = path.join(subagentsDir, f);
      const parsed = extractSimpleFrontmatter(fs.readFileSync(fp, 'utf8'));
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
  const reg = readJson<HooksManifest>(manifestPath, { version: 1, hooks: [] });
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
  const filePath = path.join(root, 'subagents', `${slug}.md`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const md = [
    '---',
    `name: ${slug}`,
    `description: ${opts.description.trim()}`,
    `readonly: ${opts.readonly ? 'true' : 'false'}`,
    '---',
    '',
    opts.body.trim(),
    '',
  ].join('\n');
  fs.writeFileSync(filePath, md, 'utf8');
  return getHooksAndSubagents(opts).subagents;
}

export function deleteSubagent(opts: BaseServiceOpts & { name: string }): SubagentItem[] {
  const root = getCanonicalRoot(opts);
  const filePath = path.join(root, 'subagents', `${opts.name}.md`);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  return getHooksAndSubagents(opts).subagents;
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
    handoff: readText(path.join(ws, '.agents', 'memory', 'local', 'HANDOFF.md')),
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
    handoff: path.join(ws, '.agents', 'memory', 'local', 'HANDOFF.md'),
    decisions: path.join(ws, '.agents', 'memory', 'DECISIONS.md'),
    'global-memory': path.join(home, '.agents', 'memory', 'MEMORY.md'),
    'global-active': path.join(home, '.agents', 'memory', 'active-context.md'),
  };
  const target = map[opts.kind];
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, opts.content.replace(/\r\n/g, '\n'), 'utf8');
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

function guessOriginalPath(fileName: string, home: string): string | null {
  const normHome = home.replace(/^[A-Za-z]:\\?/, '').replace(/[\\/:]/g, '_');
  if (fileName.startsWith(`${normHome}_`)) {
    const rest = fileName.slice(normHome.length + 1);
    // Common known backed-up filenames
    if (rest === '.claude.json') return path.join(home, '.claude.json');
    if (rest === '.claude_settings.json') return path.join(home, '.claude', 'settings.json');
    if (rest === '.claude_CLAUDE.md') return path.join(home, '.claude', 'CLAUDE.md');
    if (rest === '.codex_config.toml') return path.join(home, '.codex', 'config.toml');
    if (rest === '.codex_hooks.json') return path.join(home, '.codex', 'hooks.json');
    if (rest === '.codex_AGENTS.md') return path.join(home, '.codex', 'AGENTS.md');
    if (rest === '.gemini_GEMINI.md') return path.join(home, '.gemini', 'GEMINI.md');
    if (rest === '.gemini_config_mcp_config.json') return path.join(home, '.gemini', 'config', 'mcp_config.json');
    if (rest === '.gemini_config_hooks.json') return path.join(home, '.gemini', 'config', 'hooks.json');
  }
  return null;
}

export function listBackups(opts: BaseServiceOpts = {}): BackupEntry[] {
  const home = opts.home || os.homedir();
  const root = getCanonicalRoot(opts);
  const backupsDir = path.join(root, '.backups');
  if (!fs.existsSync(backupsDir)) return [];

  const result: BackupEntry[] = [];
  for (const stamp of fs.readdirSync(backupsDir, { withFileTypes: true })) {
    if (!stamp.isDirectory()) continue;
    const stampPath = path.join(backupsDir, stamp.name);
    const files: BackupEntry['files'] = [];
    const walk = (dir: string, prefix: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fp = path.join(dir, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          walk(fp, rel);
        } else if (entry.isFile()) {
          const st = fs.statSync(fp);
          files.push({
            name: entry.name,
            relPath: rel,
            fullPath: fp,
            size: st.size,
            mtime: st.mtime.toISOString(),
            guessedTarget: guessOriginalPath(entry.name, home),
          });
        }
      }
    };
    walk(stampPath, '');
    result.push({ timestamp: stamp.name, path: stampPath, files });
  }
  return result.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

export function readBackupFile(opts: BaseServiceOpts & { filePath: string }): string {
  const root = getCanonicalRoot(opts);
  const backupsDir = path.resolve(root, '.backups');
  const resolved = path.resolve(opts.filePath);
  if (!resolved.startsWith(backupsDir + path.sep)) {
    throw new Error('Access denied: backup file must reside inside .agents/.backups.');
  }
  return fs.existsSync(resolved) ? fs.readFileSync(resolved, 'utf8') : '';
}

export function restoreBackupFile(
  opts: BaseServiceOpts & { backupFilePath: string; targetPath: string }
): { restoredTo: string } {
  const root = getCanonicalRoot(opts);
  const backupsDir = path.resolve(root, '.backups');
  const resolvedBackup = path.resolve(opts.backupFilePath);
  if (!resolvedBackup.startsWith(backupsDir + path.sep)) {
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
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(resolvedBackup, target);
  return { restoredTo: target };
}
