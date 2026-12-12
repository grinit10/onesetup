import os from 'node:os';
import path from 'node:path';
import { DEFAULT_WORKSPACE_CLIENTS, resolveSelectedAdapters } from '../adapters/index.js';
import { isInitialized, loadCanonicalRoot } from '../core/canonical.js';
import { detectInstalledClients } from '../core/detect.js';
import { isSameLocation, normalizeEol, sha256 } from '../core/fs-utils.js';
import { planGlobalMemory } from '../core/memory-sync.js';
import { composeInstructions, meaningfulText, profilePath } from '../core/profile.js';
import { readTemplate, SHIPPED_SESSION_SCRIPTS } from '../templates/index.js';
import { assertLinksAreLinks } from '../core/git.js';
import { getClientPaths } from '../core/paths.js';
import { applyPlans, Plan } from '../core/plan.js';
import { EMPTY_CLIENT_STATE, getStatePath, loadManagedState, ownedBy, renderState } from '../core/state.js';
import type { ActiveScope, ClientId, PathResolveOptions, SyncContext, SyncOptions, SyncResult } from '../types.js';

export interface ScopePlan {
  scope: ActiveScope;
  plan: Plan;
  adapters: ClientId[];
  conflicts: string[];
  warnings: string[];
  notes: string[];
}

export function createScopePlan(args: {
  scope: ActiveScope;
  command: string;
  canonicalRoot: string;
  workspace: string;
  platform: NodeJS.Platform;
}): Plan {
  const { scope, command, canonicalRoot, workspace, platform } = args;
  if (scope === 'workspace') assertLinksAreLinks(workspace);
  return new Plan({
    command,
    backupsDir: path.join(canonicalRoot, '.backups'),
    // A repository is untrusted input: nothing in it may direct a write outside the repository.
    boundary: scope === 'workspace' ? workspace : null,
    // Global client configs routinely contain tokens.
    newFileMode: scope === 'global' ? 0o600 : 0o644,
    linkType: platform === 'win32' ? 'junction' : 'dir',
  });
}

/** Work out everything one scope needs, without writing anything. */
export function planScope(
  scope: ActiveScope,
  options: Required<PathResolveOptions> & { clientsArg: string; check: boolean; adopt: boolean; command: string }
): ScopePlan {
  const { home, platform, env, workspace, clientsArg, check, adopt, command } = options;
  const paths = getClientPaths({ home, platform, env, workspace });
  const canonicalRoot = scope === 'global' ? paths.canonical.globalRoot : paths.canonical.workspaceRoot;
  const plan = createScopePlan({ scope, command, canonicalRoot, workspace, platform });
  const canonical = loadCanonicalRoot(canonicalRoot, scope, {
    defaultClients: scope === 'workspace' ? [...DEFAULT_WORKSPACE_CLIENTS] : null,
  });
  const statePath = getStatePath(canonicalRoot, scope);
  const prevState = loadManagedState(statePath);

  const adapters = resolveSelectedAdapters({
    clientsArg,
    configClients: canonical.config.clients,
    detectedClients: detectInstalledClients({ home, platform, env, workspace }),
    scope,
  });

  // Clients that are not part of this run keep their recorded state, so a later full sync can still prune them.
  const nextClients = { ...prevState.clients };
  for (const adapter of adapters) nextClients[adapter.id] = { ...EMPTY_CLIENT_STATE };

  const ctx: SyncContext = {
    scope,
    platform,
    paths,
    canonical,
    check,
    adopt,
    io: plan,
    owned: (client) => ownedBy(prevState, client),
    record: (client, patch) => {
      nextClients[client] = { ...(nextClients[client] ?? EMPTY_CLIENT_STATE), ...patch };
    },
    conflicts: [],
    warnings: [],
    notes: [],
    memory: { gemini: null },
  };
  if (scope === 'global') {
    // Memory first: what agents learned can be part of the instructions every adapter writes.
    ctx.notes.push(...planGlobalMemory(ctx, adapters.map((a) => a.id), { root: workspace, isHome: isSameLocation(workspace, home) }));
    canonical.profile.user = meaningfulText(plan.read(profilePath(canonicalRoot, 'user')));
    canonical.rulesContent = composeInstructions(canonical.agentsMdContent, canonical.config.profile.instructions, (part) =>
      part === 'memory' ? (plan.read(path.join(canonicalRoot, 'memory', 'MEMORY.md')) ?? '') : (canonical.profile[part] ?? '')
    );
  }
  upgradeSessionHook(plan, canonicalRoot);
  for (const adapter of adapters) {
    if (scope === 'global') adapter.syncGlobal(ctx);
    else adapter.syncWorkspace(ctx);
  }

  // State is bookkeeping, not configuration: a missing or old state file is not drift.
  plan.writeText(statePath, renderState({ ...prevState, clients: nextClients }), 'managed state', { silent: true });

  return {
    scope,
    plan,
    adapters: adapters.map((a) => a.id),
    conflicts: ctx.conflicts,
    warnings: ctx.warnings,
    notes: ctx.notes,
  };
}

/** Replace a session hook that Onesetup shipped and nobody edited with the current one, which also passes on memory. */
function upgradeSessionHook(plan: Plan, canonicalRoot: string): void {
  const script = path.join(canonicalRoot, 'hooks', 'session-memory-inject.mjs');
  const current = plan.read(script);
  if (current === null || !SHIPPED_SESSION_SCRIPTS.has(sha256(normalizeEol(current)))) return;
  plan.writeText(script, readTemplate('session-memory-inject.mjs'), 'session hook session-memory-inject.mjs');
}

/** Resolve which scopes exist. Syncing from the home directory must not treat it as a repository. */
function selectScopes(scope: SyncOptions['scope'], globalRoot: string, workspaceRoot: string): ActiveScope[] {
  const isHome = path.resolve(globalRoot) === path.resolve(workspaceRoot) || isSameLocation(globalRoot, workspaceRoot);
  if (scope === 'workspace' && isHome) {
    throw new Error('The home directory is the global scope, not a workspace. Use --scope global or pass --workspace <repo>.');
  }
  if (scope === 'global' && !isInitialized(globalRoot)) {
    throw new Error(`Global canonical directory not found: ${globalRoot}. Run "onesetup init --scope global" first.`);
  }
  if (scope === 'workspace' && !isInitialized(workspaceRoot)) {
    throw new Error(`Workspace canonical directory not found: ${workspaceRoot}. Run "onesetup init --scope workspace" first.`);
  }
  const scopes: ActiveScope[] = [];
  if (scope !== 'workspace' && isInitialized(globalRoot)) scopes.push('global');
  if (scope !== 'global' && isInitialized(workspaceRoot) && !isHome) scopes.push('workspace');
  if (scopes.length === 0) throw new Error('No .agents/ directory found. Run "onesetup init" first.');
  return scopes;
}

export function runSync({
  scope = 'all',
  clientsArg = '',
  check = false,
  dryRun = false,
  adopt = false,
  diff = false,
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
  quiet = false,
}: SyncOptions = {}): SyncResult {
  const { canonical } = getClientPaths({ home, platform, env, workspace });
  const plans = selectScopes(scope, canonical.globalRoot, canonical.workspaceRoot).map((s) =>
    planScope(s, { home, platform, env, workspace, clientsArg, check, adopt, command: 'sync' })
  );

  const tagged = (pick: (p: ScopePlan) => string[]): string[] => plans.flatMap((p) => pick(p).map((m) => `[${p.scope}] ${m}`));
  const changes = tagged((p) => p.plan.messages);
  const conflicts = tagged((p) => p.conflicts);
  const warnings = tagged((p) => p.warnings);
  const notes = tagged((p) => p.notes);
  const diffText = diff
    ? plans
        .map((p) => p.plan.diff())
        .filter(Boolean)
        .join('\n')
    : undefined;

  const backups = check || dryRun ? [] : applyPlans(plans.map((p) => p.plan));
  const inSync = changes.length === 0 && conflicts.length === 0;

  if (!quiet) {
    for (const w of warnings) console.warn(`WARN: ${w}`);
    if (diffText) console.log(diffText);
    if (check) {
      if (changes.length > 0) console.error(['DRIFT DETECTED:', ...changes.map((c) => `  - ${c}`)].join('\n'));
      else if (inSync) console.log('IN SYNC: Zero drift detected.');
    } else if (changes.length === 0) {
      console.log('Already in sync (0 changes).');
    } else {
      console.log([`${dryRun ? 'DRY RUN' : 'APPLIED'} (${changes.length} changes):`, ...changes.map((c) => `  - ${c}`)].join('\n'));
    }
    if (conflicts.length > 0) {
      console.error(['CONFLICTS (left untouched):', ...conflicts.map((c) => `  - ${c}`)].join('\n'));
      console.error('Move what you want to keep into .agents/ ("onesetup init --import" does that for instructions and MCP servers), or replace these with "onesetup sync --adopt".');
    }
    for (const n of notes) console.log(`NOTE: ${n} (not counted as drift).`);
    if (backups.length > 0 && changes.length > 0) console.log(`Previous state saved to ${backups.join(', ')}`);
  }

  return {
    inSync,
    changes,
    conflicts,
    warnings,
    notes,
    ...(diffText === undefined ? {} : { diff: diffText }),
    backups,
    syncedAdapters: Object.fromEntries(plans.map((p) => [p.scope, p.adapters])),
    exitCode: check && !inSync ? 1 : 0,
  };
}
