import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_WORKSPACE_CLIENTS, resolveSelectedAdapters } from '../adapters/index.js';
import { loadCanonicalRoot, loadManagedState } from '../core/canonical.js';
import { detectInstalledClients } from '../core/detect.js';
import { createBackupManager, createTextWriter, nowStamp } from '../core/fs-utils.js';
import { getClientPaths } from '../core/paths.js';
import type { ClientId, ClientPathsMap, DetectedClient, SyncContext, SyncOptions, SyncResult } from '../types.js';

function syncScope(args: {
  scope: 'global' | 'workspace';
  canonicalRoot: string;
  defaultClients: ClientId[] | null;
  clientsArg: string;
  detected: DetectedClient[];
  paths: ClientPathsMap;
  home: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  workspace: string;
  check: boolean;
  dryRun: boolean;
}): { adapters: ClientId[]; changes: string[]; warnings: string[] } {
  const { scope, canonicalRoot, defaultClients, clientsArg, detected, paths, home, platform, env, workspace, check, dryRun } = args;
  const canonical = loadCanonicalRoot(canonicalRoot, { defaultClients });
  const statePath = path.join(canonicalRoot, '.state', `managed-${scope}.json`);
  const prevState = loadManagedState(statePath);

  const currentMcpIds = Object.keys(canonical.mcpRegistry.servers || {});
  const currentHookIds = (canonical.hooksManifest.hooks || []).map((h) => h.id);
  const currentAgentIds = canonical.subagents.map((a) => a.name);

  const allManagedMcp = new Set([...prevState.mcp, ...currentMcpIds]);
  const allManagedHooks = new Set([...prevState.hooks, ...currentHookIds]);
  const allManagedAgents = new Set([...prevState.agents, ...currentAgentIds]);

  const backupDir = path.join(canonicalRoot, '.backups', nowStamp());
  const backups = createBackupManager(backupDir, check || dryRun);

  const partialCtx = {
    scope,
    home,
    platform,
    env,
    workspace,
    paths,
    canonical,
    prevState,
    allManagedMcp,
    allManagedHooks,
    allManagedAgents,
    backups,
    check,
    dryRun,
    changes: [] as string[],
    warnings: [] as string[],
  };
  const ctx: SyncContext = {
    ...partialCtx,
    io: createTextWriter(partialCtx),
  };

  const adapters = resolveSelectedAdapters({
    clientsArg,
    configClients: canonical.config.clients,
    detectedClients: detected,
    scope,
  });

  for (const adapter of adapters) {
    if (scope === 'global') adapter.syncGlobal(ctx);
    else adapter.syncWorkspace(ctx);
  }

  ctx.io.writeText(
    statePath,
    JSON.stringify({ mcp: currentMcpIds, hooks: currentHookIds, agents: currentAgentIds }, null, 2) + '\n',
    `${scope} managed state`,
    { backup: false }
  );

  return {
    adapters: adapters.map((a) => a.id),
    changes: ctx.changes.map((c) => `[${scope}] ${c}`),
    warnings: ctx.warnings.map((w) => `[${scope}] ${w}`),
  };
}

export function runSync({
  scope = 'all',
  clientsArg = '',
  check = false,
  dryRun = false,
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
  quiet = false,
}: SyncOptions = {}): SyncResult {
  const paths = getClientPaths({ home, platform, env, workspace });
  const detected = detectInstalledClients({ home, platform, env, workspace });

  const allChanges: string[] = [];
  const allWarnings: string[] = [];
  const syncedAdapters: Partial<Record<'global' | 'workspace', ClientId[]>> = {};

  if (scope === 'global' || scope === 'all') {
    if (fs.existsSync(paths.canonical.globalRoot)) {
      const res = syncScope({
        scope: 'global',
        canonicalRoot: paths.canonical.globalRoot,
        defaultClients: null,
        clientsArg,
        detected,
        paths,
        home,
        platform,
        env,
        workspace,
        check,
        dryRun,
      });
      syncedAdapters.global = res.adapters;
      allChanges.push(...res.changes);
      allWarnings.push(...res.warnings);
    } else if (scope === 'global') {
      throw new Error(`Global canonical directory not found: ${paths.canonical.globalRoot}. Run "braid init --scope global" first.`);
    }
  }

  if (scope === 'workspace' || scope === 'all') {
    if (fs.existsSync(paths.canonical.workspaceRoot)) {
      const res = syncScope({
        scope: 'workspace',
        canonicalRoot: paths.canonical.workspaceRoot,
        defaultClients: [...DEFAULT_WORKSPACE_CLIENTS],
        clientsArg,
        detected,
        paths,
        home,
        platform,
        env,
        workspace,
        check,
        dryRun,
      });
      syncedAdapters.workspace = res.adapters;
      allChanges.push(...res.changes);
      allWarnings.push(...res.warnings);
    } else if (scope === 'workspace') {
      throw new Error(`Workspace canonical directory not found: ${paths.canonical.workspaceRoot}. Run "braid init --scope workspace" first.`);
    }
  }

  if (!quiet) {
    for (const w of allWarnings) console.warn(`WARN: ${w}`);
    if (check) {
      if (allChanges.length > 0) {
        console.error('DRIFT DETECTED:');
        for (const c of allChanges) console.error(`  - ${c}`);
      } else {
        console.log('IN SYNC: Zero drift detected.');
      }
    } else if (allChanges.length === 0) {
      console.log('Already in sync (0 changes).');
    } else {
      console.log(`${dryRun ? 'DRY RUN' : 'APPLIED'} (${allChanges.length} changes):`);
      for (const c of allChanges) console.log(`  - ${c}`);
    }
  }

  return {
    inSync: allChanges.length === 0,
    changes: allChanges,
    warnings: allWarnings,
    syncedAdapters,
    exitCode: check && allChanges.length > 0 ? 1 : 0,
  };
}
