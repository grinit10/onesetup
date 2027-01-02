/**
 * `onesetup sync` — the core synchronization engine command that reads canonical files from
 * `~/.agents/` (global) and `<repo>/.agents/` (workspace), plans every change needed across all
 * selected AI client adapters, and applies them safely with backups.
 *
 * How it works:
 * 1. `selectScopes` decides whether global, workspace, or both scopes are initialized and valid.
 * 2. `planScope` loads canonical rules, MCP servers, hooks, skills, subagents, and (for global)
 *    bi-directional memory/profile files, then runs every selected adapter into a `Plan` without
 *    touching disk.
 * 3. `runSync` either prints drift (`check: true`), previews changes (`dryRun: true`), or applies
 *    the plans atomically via `applyPlans` after backing up overwritten files in `.agents/.backups/`.
 *
 * Safety rules and OS quirks:
 * - Workspace plans enforce a strict write boundary (`boundary: workspace`) so an untrusted
 *   repository cannot write files outside itself, and `assertLinksAreLinks` verifies symlink safety.
 * - Global new files use mode `0o600` (owner-only) because global configs frequently hold tokens.
 * - Windows uses directory junctions (`linkType: 'junction'`) so skill links work without admin rights.
 *
 * @example
 * ```ts
 * // Check for drift without modifying any files (returns exitCode: 1 if out of sync)
 * const res = runSync({ scope: 'all', check: true, diff: true });
 * ```
 */
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_WORKSPACE_CLIENTS, resolveSelectedAdapters } from '../adapters/index.js';
import { isInitialized, loadCanonicalRoot } from '../core/canonical.js';
import { CONTEXT_CLIENTS, isContextHookCommand, isContextHookId, planContext } from '../core/context.js';
import { detectInstalledClients } from '../core/detect.js';
import { errorMessage, isSameLocation, normalizeEol, sha256 } from '../core/fs-utils.js';
import { planGlobalMemory } from '../core/memory-sync.js';
import { composeGlobalInstructions, meaningfulText, profilePath } from '../core/profile.js';
import { readTemplate, SHIPPED_SESSION_SCRIPTS } from '../templates/index.js';
import { assertLinksAreLinks } from '../core/git.js';
import { getClientPaths } from '../core/paths.js';
import { applyPlans, Plan } from '../core/plan.js';
import { EMPTY_CLIENT_STATE, getStatePath, loadManagedState, ownedBy, renderState } from '../core/state.js';
import type { ActiveScope, ClientId, PathResolveOptions, SyncContext, SyncOptions, SyncResult } from '../types.js';
import { nextGlobalVersionText } from './watch.js';

/** Planned sync result for a single scope (`'global'` or `'workspace'`) before disk writes happen. */
export interface ScopePlan {
  /** Conflicts that can be resolved by merging into a shared source file. */
  conflictDetails?: SyncContext['conflictDetails'];
  /** Which scope this plan covers. */
  scope: ActiveScope;
  /** Batched filesystem operations (writes, replacements, deletes, backups). */
  plan: Plan;
  /** IDs of the client adapters included in this plan. */
  adapters: ClientId[];
  /** Human-managed client files left untouched unless `--adopt` is passed. */
  conflicts: string[];
  /** Non-fatal warnings emitted by adapters or memory sync. */
  warnings: string[];
  /** Informational notes (not counted as drift by `--check`). */
  notes: string[];
}

/**
 * Create a `Plan` configured with the right safety boundary, file permissions, and link type for
 * either global or workspace operations.
 *
 * @param args - Scope, command label recorded in backup manifests, canonical `.agents/` root, workspace path, and OS platform.
 * @returns An empty `Plan` ready for adapters or commands to queue changes into.
 */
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

/**
 * Work out everything one scope needs, without writing anything to disk.
 *
 * @param scope - `'global'` or `'workspace'`.
 * @param options - Path overrides, optional `--clients` filter, `check`/`adopt` flags, and command name for backup metadata.
 * @returns Planned filesystem operations, selected adapter IDs, conflicts, warnings, and notes.
 */
export function planScope(
  scope: ActiveScope,
  options: Required<PathResolveOptions> & {
    clientsArg: string; check: boolean; adopt: boolean; command: string;
    contextEnabled?: boolean;
    contextClients?: readonly ClientId[];
    reEnableContextClients?: readonly ClientId[];
  }
): ScopePlan {
  const { home, platform, env, workspace, clientsArg, check, adopt, command, contextEnabled } = options;
  const contextOnly = scope === 'global' && (contextEnabled !== undefined || options.contextClients !== undefined);
  const disableContext = contextOnly && contextEnabled === false;
  const paths = getClientPaths({ home, platform, env, workspace });
  const canonicalRoot = scope === 'global' ? paths.canonical.globalRoot : paths.canonical.workspaceRoot;
  const plan = createScopePlan({ scope, command, canonicalRoot, workspace, platform });
  const canonical = loadCanonicalRoot(canonicalRoot, scope, {
    defaultClients: scope === 'workspace' ? [...DEFAULT_WORKSPACE_CLIENTS] : null,
  });
  const statePath = getStatePath(canonicalRoot, scope);
  const prevState = loadManagedState(statePath);

  const requestedClients = disableContext
    ? CONTEXT_CLIENTS.filter((client) => {
      const owned = ownedBy(prevState, client);
      return owned.hookCommands.some(isContextHookCommand) || owned.hooks.some(isContextHookId);
    })
    : contextOnly ? options.contextClients : undefined;
  const adapters = resolveSelectedAdapters({
    clientsArg: disableContext ? '' : clientsArg,
    configClients: requestedClients ? [...requestedClients] : canonical.config.clients,
    detectedClients: detectInstalledClients({ home, platform, env, workspace }),
    scope,
  }).filter((adapter) => !contextOnly || (typeof adapter.syncGlobalHooks === 'function' &&
    (requestedClients === undefined || requestedClients.includes(adapter.id))));

  // Clients that are not part of this run keep their recorded state, so a later full sync can still prune them.
  const nextClients = { ...prevState.clients };
  for (const adapter of adapters) nextClients[adapter.id] = contextOnly ? ownedBy(prevState, adapter.id) : { ...EMPTY_CLIENT_STATE };

  let preserveContextHooks = false;
  const ctx: SyncContext = {
    scope,
    platform,
    paths,
    canonical,
    check,
    adopt,
    io: plan,
    owned: (client) => {
      const owned = ownedBy(prevState, client);
      if (contextOnly) {
        return {
          ...owned,
          hooks: owned.hooks.filter(isContextHookId),
          hookCommands: owned.hookCommands.filter(isContextHookCommand),
        };
      }
      if (preserveContextHooks) {
        return {
          ...owned,
          hooks: owned.hooks.filter((id) => !isContextHookId(id)),
          hookCommands: owned.hookCommands.filter((command) => !isContextHookCommand(command)),
        };
      }
      return owned;
    },
    record: (client, patch) => {
      if (contextOnly || preserveContextHooks) {
        const prev = ownedBy(prevState, client);
        if (patch.hookCommands) {
          const preserved = prev.hookCommands.filter((command) => isContextHookCommand(command) === preserveContextHooks);
          patch = { ...patch, hookCommands: [...preserved, ...patch.hookCommands] };
        }
        if (patch.hooks) {
          const preserved = prev.hooks.filter((id) => isContextHookId(id) === preserveContextHooks);
          patch = { ...patch, hooks: [...preserved, ...patch.hooks] };
        }
      }
      nextClients[client] = { ...nextClients[client]!, ...patch };
    },
    conflicts: [],
    conflictDetails: [],
    warnings: [],
    notes: [],
    memory: { gemini: null },
  };
  if (scope === 'global') {
    const contextHooks = planContext(ctx, adapters.map((a) => a.id), contextEnabled, !contextOnly, options.reEnableContextClients);
    if (contextHooks === null) preserveContextHooks = true;
    else if (contextOnly) canonical.hooksManifest.hooks = contextHooks;
    else canonical.hooksManifest.hooks.push(...contextHooks);
  }
  if (scope === 'global' && !contextOnly) {
    // Memory first: what agents learned can be part of the instructions every adapter writes.
    ctx.notes.push(...planGlobalMemory(ctx, adapters.map((a) => a.id), { root: workspace, isHome: isSameLocation(workspace, home) }));
    canonical.profile.user = meaningfulText(plan.read(profilePath(canonicalRoot, 'user')));
    canonical.rulesContent = composeGlobalInstructions(canonicalRoot, canonical.agentsMdContent, canonical.config.profile.instructions, (file) =>
      plan.read(file)
    );
  }
  if (scope === 'global' && !contextOnly && canonical.agentsMdContent && adapters.some((a) => a.id === 'devin') && adapters.some((a) => a.id === 'claude-code')) {
    ctx.notes.push('Devin also reads ~/.claude/CLAUDE.md globally, so syncing both devin and claude-code loads global instructions twice');
  }
  if (!contextOnly) upgradeSessionHook(plan, canonicalRoot);
  for (const adapter of adapters) {
    const firstConflict = ctx.conflictDetails?.length ?? 0;
    if (contextOnly) {
      try {
        adapter.syncGlobalHooks?.(ctx);
      } catch (error) {
        if (!disableContext) throw error;
        ctx.warnings.push(`Could not remove inactive context hooks for ${adapter.id}. ${errorMessage(error)}`);
      }
    } else if (scope === 'global') adapter.syncGlobal(ctx);
    else adapter.syncWorkspace(ctx);
    for (const conflict of ctx.conflictDetails?.slice(firstConflict) ?? []) {
      if (conflict.autoMerge) conflict.clientId = adapter.id;
    }
  }

  // State is bookkeeping, not configuration: a missing or old state file is not drift.
  plan.writeText(statePath, renderState({ ...prevState, clients: nextClients }), 'managed state', { silent: true });
  if (scope === 'global' && !contextOnly && !check) {
    const versionUpdate = nextGlobalVersionText(canonicalRoot);
    if (versionUpdate) plan.writeText(versionUpdate.filePath, versionUpdate.content, 'global version', { silent: true });
  }

  return {
    scope,
    plan,
    adapters: adapters.map((a) => a.id),
    conflicts: ctx.conflicts,
    conflictDetails: ctx.conflictDetails,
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

/**
 * Determine which scopes (`'global'`, `'workspace'`, or both) exist and should be synced.
 * Syncing from the home directory must not treat `~` as a workspace repository.
 *
 * @throws When `'workspace'` is requested inside the home directory, or a requested `.agents/` root is not initialized.
 */
function selectScopes(scope: SyncOptions['scope'], globalRoot: string, workspaceRoot: string): ActiveScope[] {
  const isHome = path.resolve(globalRoot) === path.resolve(workspaceRoot) || isSameLocation(globalRoot, workspaceRoot);
  const globalReady = scope !== 'workspace' && isInitialized(globalRoot);
  if (scope === 'workspace' && isHome) {
    throw new Error('The home directory is the global scope, not a workspace. Use --scope global or pass --workspace <repo>.');
  }
  if (scope === 'global' && !globalReady) {
    throw new Error(`Global canonical directory not found: ${globalRoot}. Run "onesetup init --scope global" first.`);
  }
  if (scope === 'workspace' && !isInitialized(workspaceRoot)) {
    throw new Error(`Workspace canonical directory not found: ${workspaceRoot}. Run "onesetup init --scope workspace" first.`);
  }
  const scopes: ActiveScope[] = [];
  if (scope !== 'workspace' && globalReady) scopes.push('global');
  if (scope !== 'global' && isInitialized(workspaceRoot) && !isHome) scopes.push('workspace');
  if (scopes.length === 0) throw new Error('No .agents/ directory found. Run "onesetup init" first.');
  return scopes;
}

/**
 * Plan and optionally apply configuration, rules, skills, hooks, MCP servers, and memory sync
 * across global and/or workspace scopes.
 *
 * @param options - Scope (`'all'`, `'global'`, `'workspace'`), `--clients` filter, `check`/`dryRun`/`adopt`/`diff` flags, and path overrides.
 * @returns Sync status (`inSync`), change/conflict/warning/note lists, optional diff text, backup folder paths, adapters per scope, and exit code (`1` when `check && !inSync`).
 *
 * @example
 * ```ts
 * // Apply workspace sync and adopt any conflicting client files
 * const result = runSync({ scope: 'workspace', adopt: true });
 * ```
 */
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
  const conflictDetails = plans.flatMap(({ scope, conflictDetails }) =>
    (conflictDetails ?? []).map((conflict) => ({ ...conflict, message: `[${scope}] ${conflict.message}` }))
  );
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
    ...(conflictDetails.length > 0 ? { conflictDetails } : {}),
    warnings,
    notes,
    ...(diffText === undefined ? {} : { diff: diffText }),
    backups,
    syncedAdapters: Object.fromEntries(plans.map((p) => [p.scope, p.adapters])),
    exitCode: check && !inSync ? 1 : 0,
  };
}
