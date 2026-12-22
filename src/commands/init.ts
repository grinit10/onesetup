/**
 * `onesetup init` — sets up Onesetup's canonical source folder (`~/.agents/` for global,
 * `<repo>/.agents/` for a workspace), optionally imports your existing rules, profile docs,
 * skills, and MCP servers from installed AI tools, and updates `.gitignore` for workspace local state.
 *
 * How it fits into Onesetup:
 * - `init` creates the single source of truth that `onesetup sync` later projects into every client.
 * - By default, workspace init imports existing repo rules and MCP configs (when `.agents/` is new),
 *   whereas global init only imports existing client assets when `--import` (`importExisting: true`)
 *   is passed.
 *
 * Safety rules:
 * - Refuses to initialize a workspace inside your home directory (because `~` is the global scope).
 * - Never overwrites existing canonical files unless `--force` (`force: true`) is passed, and always
 *   backs up overwritten files via `Plan` before replacing them.
 * - When updating `.gitignore`, skill directories that already contain real (non-symlink) directories
 *   are left tracked in git so team-committed skills are not hidden.
 *
 * @example
 * ```ts
 * // Initialize global ~/.agents/ and import existing client instructions, skills, and MCP servers
 * const res = runInit({ scope: 'global', importExisting: true });
 * ```
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rulesBody } from '../adapters/_helpers.js';
import { meaningfulText, PROFILE_FILES, PROFILE_IDS, PROFILE_TEMPLATES } from '../core/profile.js';
import { ALL_ADAPTERS, DEFAULT_WORKSPACE_CLIENTS, resolveSelectedAdapters } from '../adapters/index.js';
import { DEFAULT_IGNORED_SKILL_DIRS, getConfigPath, getRulesPath, isGeneratedByOnesetup, skillsFolder } from '../core/canonical.js';
import { detectInstalledClients, detectWorkspaceClients } from '../core/detect.js';
import { deepEqual, errorMessage, isDirectory, isSameLocation, normalizeEol } from '../core/fs-utils.js';
import { parseJsonObject, readJsonFile } from '../core/jsonc.js';
import { mcpCore } from '../core/mcp.js';
import { getClientPaths } from '../core/paths.js';
import { applyPlans, type Plan } from '../core/plan.js';
import { findWorkspaceConfig, isOwnFile } from '../core/workspace-import.js';
import { readTemplate } from '../templates/index.js';
import type {
  ActiveScope,
  OnesetupConfig,
  ClientAdapter,
  ClientId,
  ClientPathsMap,
  DetectedClient,
  HookManifestEntry,
  InitOptions,
  InitResult,
  McpServerDef,
} from '../types.js';
import { createScopePlan } from './sync.js';
import { setWatchEnabled, setWatchedWorkspace } from './watch.js';

/** Pretty-print JSON with a trailing newline for newly created canonical config files. */
const json = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';

/**
 * Build the starter hook entries enabled for every new canonical root:
 * 1. `guard-dangerous-git.mjs` (blocks destructive git commands before shell tool execution)
 * 2. `session-memory-inject.mjs` (injects active memory and handoffs when a session starts)
 *
 * @param prefix - ID prefix (`'onesetup'` for global, `'workspace'` for repo) to keep hook IDs unique.
 * @returns Default hook manifest entries.
 */
function defaultHooks(prefix: string): HookManifestEntry[] {
  return [
    {
      id: `${prefix}-git-guardrails`,
      enabled: true,
      event: 'PreToolUse',
      toolCategory: 'shell',
      script: 'hooks/guard-dangerous-git.mjs',
      timeout: 10,
    },
    { id: `${prefix}-session-memory`, enabled: true, event: 'SessionStart', script: 'hooks/session-memory-inject.mjs', timeout: 10 },
  ];
}

/**
 * Return the starter files created inside a new canonical root (paths relative to `.agents/`).
 * Global scope adds shared memory, profile docs (`SOUL.md`, `IDENTITY.md`, `TOOLS.md`), and handoff
 * archives; workspace scope adds `DECISIONS.md` and `memory/local/` handoff files.
 *
 * @param scope - `'global'` or `'workspace'`.
 * @param clients - Client IDs written into `onesetup.config.json`.
 * @param configName - Config filename (`onesetup.config.json`).
 * @returns Map of relative file paths to initial file contents.
 */
function scaffoldFiles(scope: ActiveScope, clients: string[], configName: string): Record<string, string> {
  const shared = {
    [configName]: json({ version: 1, clients, ignoreSkillDirs: [] }),
    'mcp.json': json({ version: 1, servers: {} }),
    'hooks.manifest.json': json({ version: 1, hooks: defaultHooks(scope === 'global' ? 'onesetup' : 'workspace') }),
    'hooks/guard-dangerous-git.mjs': readTemplate('guard-dangerous-git.mjs'),
    'hooks/session-memory-inject.mjs': readTemplate('session-memory-inject.mjs'),
    'subagents/code-reviewer.md': readTemplate('subagent-reviewer.md'),
    'skills/agent-handoff/SKILL.md': readTemplate('agent-handoff-skill.md'),
  };
  if (scope === 'global') {
    return {
      ...shared,
      'subagents/architecture-auditor.md': readTemplate('subagent-architect.md'),
      'memory/MEMORY.md':
        '# Global Agent Memory\n\n<!-- What agents should remember everywhere. Onesetup keeps this in step with the memory of Hermes, OpenClaw, and Gemini, and agents with session hooks get it when they start. -->\n',
      ...Object.fromEntries(PROFILE_IDS.map((id) => [PROFILE_FILES[id], PROFILE_TEMPLATES[id]])),
      'memory/active-context.md':
        '# Active Cross-Project Context\n\n<!-- Populate when working across repos. Clear when finished. -->\n',
      'memory/handoffs/.gitkeep': '',
    };
  }
  return {
    ...shared,
    'memory/DECISIONS.md': '# Architectural & Agentic Decisions\n\nRecord durable project decisions here.\n',
    'memory/local/HANDOFF.md':
      '# Active Cross-Agent Handoff\n\n<!-- Populate when handing off in-progress work between agents. Leave template-only when idle. -->\n',
    'memory/local/SESSION_LOG.md': '# Session Log\n\n',
  };
}

/** Add hand-written instructions to AGENTS.md so that syncing over those files loses nothing. */
function importRules(args: { plan: Plan; rulesPath: string; files: Iterable<string>; displayRoot: string }): string[] {
  const { plan, rulesPath, files, displayRoot } = args;
  const imported: string[] = [];
  for (const filePath of files) {
    const text = plan.read(filePath);
    if (text === null || isGeneratedByOnesetup(text) || isSameLocation(filePath, rulesPath)) continue;
    const body = rulesBody(text);
    const rules = normalizeEol(plan.read(rulesPath) ?? '').trimEnd();
    if (!body || rules.includes(body) || /^@(?:\.\/)?AGENTS\.md\s*$/m.test(body)) continue;
    const name = path.relative(displayRoot, filePath).split(path.sep).join('/');
    // The first file to arrive is the project's own document, so it keeps its place and title.
    const section = rules || !body.startsWith('# ') ? `## Imported from ${name}\n\n${body}` : body;
    plan.writeText(rulesPath, `${rules ? `${rules}\n\n` : ''}${section}\n`, 'AGENTS.md');
    imported.push(name);
  }
  return imported;
}

/**
 * Bring in the SOUL.md, IDENTITY.md, and TOOLS.md that agents already have. A document that is still the template
 * takes the first one found, and each other one that differs is added below it, so nothing is lost.
 */
function importProfile(plan: Plan, root: string, paths: ClientPathsMap, home: string): string[] {
  const imported: string[] = [];
  for (const id of PROFILE_IDS) {
    const target = path.join(root, PROFILE_FILES[id]);
    for (const adapter of ALL_ADAPTERS) {
      const file = adapter.profileFiles?.(paths)[id];
      const text = file ? plan.read(file) : null;
      if (!file || text === null || isGeneratedByOnesetup(text)) continue;
      const body = meaningfulText(text);
      const current = meaningfulText(plan.read(target));
      if (!body || current.includes(rulesBody(body))) continue;
      const name = path.relative(home, file).split(path.sep).join('/');
      const next = current ? `${current}\n\n## Imported from ~/${name}\n\n${body.replace(/^#\s+.*\n+/, '')}\n` : `${body}\n`;
      plan.writeText(target, next, PROFILE_FILES[id]);
      imported.push(`${adapter.id}:${PROFILE_FILES[id]}`);
    }
  }
  return imported;
}

/** Add servers to mcp.json, keeping what is there unless `force` is set. Returns what was added. */
export function importServers(args: {
  plan: Plan;
  mcpPath: string;
  found: Array<{ client: ClientId; id: string; def: McpServerDef }>;
  force: boolean;
  warnings: string[];
}): string[] {
  const { plan, mcpPath, found, force, warnings } = args;
  const registry = parseJsonObject(plan.read(mcpPath), mcpPath) as { servers?: Record<string, McpServerDef> };
  const servers: Record<string, McpServerDef> = { ...registry.servers };
  const fromThisRun = new Set<string>();
  const added: string[] = [];
  for (const { client, id, def } of found) {
    const current = servers[id];
    if (current && deepEqual(mcpCore(current), mcpCore(def))) {
      // The same server in another client: keep that client's own extra settings as well.
      const merged = { ...current };
      if (def.native) merged.native = { ...def.native, ...current.native };
      if (current.targets && def.targets) merged.targets = [...new Set([...current.targets, ...def.targets])];
      servers[id] = merged;
      continue;
    }
    if (current && (!force || fromThisRun.has(id))) {
      warnings.push(`${client} has a different MCP server called "${id}"; kept the one already in mcp.json.`);
      continue;
    }
    servers[id] = def;
    fromThisRun.add(id);
    added.push(`${client}:${id}`);
  }
  if (!deepEqual(servers, registry.servers ?? {})) plan.writeText(mcpPath, json({ version: 1, ...registry, servers }), 'mcp.json');
  return added;
}

/**
 * Import existing skills and MCP servers from every client adapter into the global `~/.agents/` root.
 * Duplicate skills (already planned or already on disk without `--force`) are skipped.
 */
function importGlobalAssets(args: {
  plan: Plan;
  root: string;
  paths: ClientPathsMap;
  force: boolean;
  warnings: string[];
}): { skills: string[]; mcps: string[] } {
  const { plan, root, paths, force, warnings } = args;
  const skills: string[] = [];
  const foundServers: Array<{ client: ClientId; id: string; def: McpServerDef }> = [];
  const ignoredDirs = new Set(DEFAULT_IGNORED_SKILL_DIRS);
  const plannedSkills = new Set<string>();

  for (const adapter of ALL_ADAPTERS) {
    const found = adapter.importExisting!({ paths, ignoredDirs });

    for (const s of found.skills) {
      const dest = path.join(skillsFolder(root), s.name);
      if (plannedSkills.has(s.name) || (fs.existsSync(dest) && !force)) continue;
      plannedSkills.add(s.name);
      plan.replace(dest, { kind: 'dir', from: s.sourceDir }, `IMPORT skill ${s.name} (${dest})`);
      skills.push(`${adapter.id}:${s.name}`);
    }

    for (const [id, def] of Object.entries(found.mcpServers)) foundServers.push({ client: adapter.id, id, def });
  }
  const mcps = importServers({ plan, mcpPath: path.join(root, 'mcp.json'), found: foundServers, force, warnings });
  return { skills, mcps };
}

/** Keep personal state, backups, and machine-specific skill links out of git. */
function updateGitignore(plan: Plan, workspace: string, adapters: ClientAdapter[], paths: ClientPathsMap): void {
  const filePath = path.join(workspace, '.gitignore');
  const text = plan.read(filePath);
  if (text === null && !fs.existsSync(path.join(workspace, '.git'))) return;

  const skillDirs = adapters.flatMap((a) => {
    const ws = paths[a.id].workspace;
    if (!ws || !('skills' in ws) || a.id === 'antigravity') return [];
    // A folder that already has real skills in it is part of the repository, so leave it visible to git.
    const hasOwnSkills =
      isDirectory(ws.skills) && fs.readdirSync(ws.skills, { withFileTypes: true }).some((e) => e.isDirectory() && !e.isSymbolicLink());
    return hasOwnSkills ? [] : [`${path.relative(workspace, ws.skills).split(path.sep).join('/')}/`];
  });
  const wanted = ['.agents/memory/local/', '.agents/.backups/', '.claude/settings.local.json', ...skillDirs];
  const present = new Set((text ?? '').split(/\r?\n/).map((l) => l.trim()));
  const missing = wanted.filter((l) => !present.has(l));
  if (missing.length === 0) return;
  const base = (text ?? '').trimEnd();
  const block = ['# Onesetup (local and generated files)', ...missing].join('\n');
  plan.writeText(filePath, `${base ? `${base}\n\n` : ''}${block}\n`, '.gitignore');
}

/**
 * Pick the clients for a new repository: the ones it already uses, or else the ones on this machine.
 * Going by the machine first would add files for tools the rest of the team does not use.
 */
function chooseWorkspaceClients(workspace: string, installed: DetectedClient[]): { clients: ClientId[]; reason: string } {
  const used = detectWorkspaceClients(workspace);
  if (used.length > 0) return { clients: used, reason: 'already used in this repository' };
  const local = installed.filter((d) => d.installed && d.scopeSupport.includes('workspace')).map((d) => d.id);
  if (local.length > 0) return { clients: local, reason: 'installed on this machine' };
  return { clients: [...DEFAULT_WORKSPACE_CLIENTS], reason: 'the defaults' };
}

/**
 * Initialize Onesetup in global (`~/.agents/`), workspace (`<repo>/.agents/`), or both scopes.
 *
 * @param options - Target scope, client filter (`--clients`), import/force/watch flags, and path overrides.
 * @returns Summary of created files, imported assets, chosen clients per scope, warnings, notes, and backup paths.
 * @throws When `scope` is `'workspace'` (or resolves to it) while `workspace` is the user's home directory.
 *
 * @example
 * ```ts
 * // Initialize the current repository with auto-detected workspace clients
 * const result = runInit({ scope: 'workspace', workspace: '/path/to/repo' });
 * ```
 */
export function runInit({
  scope = 'global',
  clientsArg = '',
  importExisting,
  force = false,
  watch = false,
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
  quiet = false,
}: InitOptions = {}): InitResult {
  const paths = getClientPaths({ home, platform, env, workspace });
  const detected = detectInstalledClients({ home, platform, env, workspace });
  const result: InitResult = {
    created: [],
    importedSkills: [],
    importedMcps: [],
    importedRules: [],
    warnings: [],
    notes: [],
    clients: {},
    backups: [],
  };
  const messages: string[] = [];
  const plans: Plan[] = [];
  const scopes: ActiveScope[] = scope === 'all' ? ['global', 'workspace'] : [scope];

  for (const s of scopes) {
    const root = s === 'global' ? paths.canonical.globalRoot : paths.canonical.workspaceRoot;
    if (s === 'workspace' && path.resolve(root) === path.resolve(paths.canonical.globalRoot)) {
      throw new Error('The home directory is the global scope, not a workspace. Run this inside a repository or pass --workspace <repo>.');
    }
    const configPath = getConfigPath(root);
    const isNew = !fs.existsSync(configPath);
    const savedClients = isNew || force ? null : readJsonFile<OnesetupConfig>(configPath, {}).clients;
    const isAuto = !clientsArg || clientsArg === 'auto';
    const choice = s === 'workspace' && isAuto && !savedClients ? chooseWorkspaceClients(workspace, detected) : null;
    const adapters = resolveSelectedAdapters({
      clientsArg: isAuto ? '' : clientsArg,
      configClients: savedClients ?? choice?.clients ?? null,
      detectedClients: detected,
      scope: s,
    });
    const clients = adapters.map((a) => a.id);
    result.clients[s] = clients;
    if (choice) messages.push(`Clients: ${clients.join(', ')} (${choice.reason}). Change them in .agents/${path.basename(configPath)}.`);

    const plan = createScopePlan({ scope: s, command: 'init', canonicalRoot: root, workspace, platform });
    plans.push(plan);
    const rulesPath = getRulesPath(root, s);
    const mcpPath = path.join(root, 'mcp.json');
    const template = readTemplate(s === 'global' ? 'global-agents.md' : 'workspace-agents.md');

    for (const [rel, text] of Object.entries(scaffoldFiles(s, clients, path.basename(configPath)))) {
      const filePath = path.join(root, rel);
      if (plan.read(filePath) !== null && !force) continue;
      if (plan.writeText(filePath, text, path.basename(filePath))) result.created.push(filePath);
    }
    if (force && plan.writeText(rulesPath, template, 'AGENTS.md')) result.created.push(rulesPath);
    const needsRules = plan.read(rulesPath) === null;

    if (importExisting ?? (s === 'workspace' && isNew)) {
      const files = new Set(adapters.flatMap((a) => a.rulesFiles?.(paths, s) ?? []));
      if (s === 'global') {
        result.importedRules.push(...importRules({ plan, rulesPath, files, displayRoot: home }));
        result.importedRules.push(...importProfile(plan, root, paths, home));
        const assets = importGlobalAssets({ plan, root, paths, force, warnings: result.warnings });
        result.importedSkills.push(...assets.skills);
        result.importedMcps.push(...assets.mcps);
      } else {
        const found = findWorkspaceConfig({ workspace, paths, adapters: ALL_ADAPTERS });
        const own = [...files].filter((f) => isOwnFile(workspace, f));
        result.importedRules.push(...importRules({ plan, rulesPath, files: own, displayRoot: workspace }));
        const extra = importRules({ plan, rulesPath, files: found.extraRules, displayRoot: workspace });
        result.importedRules.push(...extra);
        result.importedMcps.push(...importServers({ plan, mcpPath, found: found.mcpServers, force, warnings: result.warnings }));
        result.notes.push(...found.notes, ...extra.map((f) => `${f} is now part of AGENTS.md too. Delete it so the same rules are not loaded twice.`));
      }
    }
    if (needsRules) {
      const imported = plan.read(rulesPath);
      const text = imported === null ? template : `${imported.trimEnd()}\n\n${template.replace(/^# .*/, '## Shared Agent Configuration')}`;
      plan.writeText(rulesPath, text, 'AGENTS.md');
      result.created.push(rulesPath);
    }
    if (s === 'workspace') updateGitignore(plan, workspace, adapters, paths);
  }

  result.backups = applyPlans(plans);
  if (scopes.includes('workspace')) setWatchedWorkspace(workspace, true, { home, platform, env, workspace });
  if (watch && scopes.includes('global')) {
    try {
      const status = setWatchEnabled(true, { home, platform, env, workspace, quiet: true });
      result.notes.push(`The watcher is ${status.running ? 'running' : 'starting'}, and starts when you log in: memory and setup changes reach every agent by themselves. Stop it with "onesetup watch disable".`);
    } catch (err) {
      result.warnings.push(`The background watcher was not started: ${errorMessage(err)}`);
    }
  }

  if (!quiet) {
    console.log(`Initialized Onesetup (${scope}): ${result.created.length} file(s) created.`);
    for (const m of messages) console.log(m);
    const report = (what: string, items: string[]): void => {
      if (items.length > 0) console.log(`Imported ${what} (${items.length}): ${items.join(', ')}`);
    };
    report('instructions and profile', result.importedRules);
    report('skills', result.importedSkills);
    report('MCP servers', result.importedMcps);
    for (const w of result.warnings) console.warn(`WARN: ${w}`);
    for (const n of result.notes) console.log(`NOTE: ${n}`);
    if (force && result.backups.length > 0) console.log(`Overwritten files were saved to ${result.backups.join(', ')}`);
    console.log(`Next: review ${scope === 'global' ? '~/.agents/' : 'AGENTS.md and .agents/'}, then preview with "onesetup sync${scope === 'all' ? '' : ` --scope ${scope}`} --diff".`);
  }
  return result;
}
