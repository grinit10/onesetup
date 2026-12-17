/** Enable, disable, or inspect automatic context optimization for user-level agent sessions. */
import os from 'node:os';
import path from 'node:path';
import { CONTEXT_CLIENTS, getContextConfigPath, parseContextSettings, registeredContextHooks, writeContextPreference } from '../core/context.js';
import { installedRtk, installRtk, RTK_VERSION } from '../core/context-rtk.js';
import { detectInstalledClients } from '../core/detect.js';
import { findExecutable } from '../core/exec.js';
import { errorMessage, readTextIfFile } from '../core/fs-utils.js';
import { parseJsonObject } from '../core/jsonc.js';
import { getClientPaths } from '../core/paths.js';
import type { Plan } from '../core/plan.js';
import type { CliOptions, PathResolveOptions } from '../types.js';
import { createScopePlan, planScope } from './sync.js';

export async function runContext(
  opts: Pick<CliOptions, 'subcommand' | 'clientsArg' | 'dryRun' | 'diff' | 'scope'>,
  { home = os.homedir(), workspace = process.cwd(), platform = process.platform, env = process.env }: PathResolveOptions = {},
): Promise<number> {
  const action = opts.subcommand || 'status';
  if (!['on', 'off', 'status'].includes(action)) throw new Error('Usage: onesetup context on | off | status');
  if (opts.scope === 'workspace') throw new Error('Context optimization is configured at user level. Use --scope global or omit --scope.');
  if (opts.clientsArg && action !== 'on') throw new Error('--clients applies to "onesetup context on".');
  const paths = getClientPaths({ home, platform, env, workspace });
  const root = paths.canonical.globalRoot;
  const file = getContextConfigPath(root);
  const read = { read: readTextIfFile };
  const config = action === 'off' ? {} : parseContextSettings(read.read(file), file);

  if (action === 'status') {
    console.log(`Context optimization is ${config.enabled === true ? 'on' : 'off'}.`);
    if (config.enabled !== true) return 0;
    const shellFiltering = config.shell === false ? 'disabled'
      : installedRtk(root, platform, process.arch, true) ? 'available' : 'unavailable (run onesetup context on to repair)';
    console.log(`  Shell filtering: ${shellFiltering}`);
    if (env.ONESETUP_CONTEXT_DISABLE === '1') console.log('  Context hooks are bypassed in this environment.');
    for (const client of CONTEXT_CLIENTS) {
      const hooks = registeredContextHooks({ paths, io: read }, client);
      console.log(`  ${client}: ${hooks.length ? hooks.join(', ') + ' hooks registered' : 'no Onesetup context hooks registered'}`);
    }
    return 0;
  }

  const enable = action === 'on';
  const preview = opts.dryRun || opts.diff;
  const autoSelect = enable && (!opts.clientsArg || opts.clientsArg === 'auto');
  const selection = autoSelect ? { clientsArg: '', contextClients: detectContextClients({ home, platform, env, workspace }) } : { clientsArg: opts.clientsArg };
  const prepare = () => planScope('global', {
    home, platform, env, workspace, ...selection, check: false, adopt: false, command: `context ${action}`, contextEnabled: enable,
  });
  let prepared = prepare();
  const needsShell = enable && config.shell !== false && prepared.adapters.length > 0 && !installedRtk(root, platform, process.arch, true);
  if (needsShell && !preview) {
    if (await installRtk(root, platform, process.arch, env, home)) prepared = prepare();
    else console.log(`RTK OSS has no pinned build for ${platform}/${process.arch}. Only native result hooks are available.`);
  }
  const { plan, warnings, adapters } = prepared;
  writePendingSetup(plan, pendingSetupPath(root), []);
  if (!preview) plan.apply();
  console.log(preview ? `Previewing context ${action}.` : `Context optimization is ${enable ? 'on' : 'off'}.`);
  for (const message of plan.messages) console.log(`  ${message}`);
  for (const warning of warnings) console.log(`  ${warning}`);
  if (opts.diff) {
    const diff = plan.diff();
    if (diff) console.log(diff);
  }
  if (needsShell && preview) console.log(`  Enabling would install the pinned RTK OSS ${RTK_VERSION} build where available and add the shell hooks.`);
  if (enable && !preview) {
    if (adapters.length === 0) console.log('  No selected agents support context optimization. Select Claude Code, Codex, or Cursor with --clients.');
    else console.log('  Restart your agents. Codex users can review and trust the hook through /hooks.');
  }
  return 0;
}

const CONTEXT_EXECUTABLES = {
  'claude-code': ['claude'],
  codex: ['codex'],
  cursor: ['cursor', 'cursor-agent'],
} as const;

type ContextClient = (typeof CONTEXT_CLIENTS)[number];

function detectContextClients(options: Required<PathResolveOptions>): ContextClient[] {
  const { env, home } = options;
  const detected = detectInstalledClients(options);
  return CONTEXT_CLIENTS.filter((client) =>
    detected.some((entry) => entry.id === client && entry.installed) ||
    CONTEXT_EXECUTABLES[client].some((executable) => findExecutable(executable, env, home)),
  );
}

function pendingSetupPath(root: string): string {
  return path.join(root, '.state', 'context', 'pending-setup.json');
}

function readPendingSetup(io: Pick<Plan, 'read'>, file: string): ContextClient[] {
  const { pending } = parseJsonObject(io.read(file), file);
  return CONTEXT_CLIENTS.filter((client) => Array.isArray(pending) && pending.includes(client));
}

function writePendingSetup(plan: Plan, file: string, pending: readonly ContextClient[]): void {
  if (pending.length > 0) plan.writeText(file, `${JSON.stringify({ pending })}\n`, 'pending context setup', { silent: true });
  else if (plan.read(file) !== null) plan.replace(file, { kind: 'none' }, null);
}

/** Global package installs enable the feature without changing an existing opt-out or project configuration. */
export async function enableDefaultContext({
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  firstRunOnly = false,
}: Pick<PathResolveOptions, 'home' | 'platform' | 'env'> & { firstRunOnly?: boolean } = {}): Promise<string[]> {
  if (env.ONESETUP_CONTEXT_DISABLE === '1') return [];
  const options = { home, platform, env, workspace: home };
  const root = getClientPaths(options).canonical.globalRoot;
  const file = getContextConfigPath(root);
  const command = 'context default on';
  const preference = createScopePlan({ scope: 'global', command, canonicalRoot: root, workspace: home, platform });
  const existing = preference.read(file);
  const config = parseContextSettings(existing, file);
  if (config.enabled === false) return [];
  const pendingFile = pendingSetupPath(root);
  const retry = firstRunOnly && config.enabled === true;
  const clients = retry ? readPendingSetup(preference, pendingFile) : detectContextClients(options);
  if (retry && clients.length === 0) return [];
  if (config.enabled !== true) writeContextPreference(preference, file, existing, true);
  writePendingSetup(preference, pendingFile, clients);
  preference.apply();

  const warnings: string[] = [];
  if (clients.length > 0 && config.shell !== false) {
    try {
      if (!(await installRtk(root, platform, process.arch, env, home, 10_000))) warnings.push('RTK OSS has no pinned build for this platform.');
    } catch (error) {
      warnings.push(`Shell filtering could not be installed. ${errorMessage(error)} Run "onesetup context on" to retry.`);
    }
  }

  for (const client of clients) {
    // An opt-out or an explicit selection can arrive while setup is downloading the backend.
    if (parseContextSettings(readTextIfFile(file), file).enabled !== true) break;
    try {
      const { plan, warnings: details } = planScope('global', {
        ...options, contextClients: [client], clientsArg: client, check: false, adopt: false, command,
      });
      const pending = readPendingSetup(plan, pendingFile);
      if (!pending.includes(client)) continue;
      // Record completion in the same transaction as the client's hook changes.
      writePendingSetup(plan, pendingFile, pending.filter((id) => id !== client));
      plan.apply();
      warnings.push(...details);
    } catch (error) {
      warnings.push(`Could not set up context optimization for ${client}. ${errorMessage(error)}`);
    }
  }
  return warnings;
}
