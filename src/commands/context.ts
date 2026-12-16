/** Enable, disable, or inspect automatic context optimization for user-level agent sessions. */
import os from 'node:os';
import { CONTEXT_CLIENTS, getContextConfigPath, parseContextSettings, registeredContextHooks, writeContextPreference } from '../core/context.js';
import { installedRtk, installRtk, RTK_VERSION } from '../core/context-rtk.js';
import { detectInstalledClients } from '../core/detect.js';
import { findExecutable } from '../core/exec.js';
import { errorMessage, readTextIfFile } from '../core/fs-utils.js';
import { getClientPaths } from '../core/paths.js';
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
  const current = read.read(file);
  const config = parseContextSettings(current, file);

  if (action === 'status') {
    console.log(`Context optimization is ${config.enabled === true ? 'on' : 'off'}.`);
    if (config.enabled !== true) return 0;
    const rtk = installedRtk(root, platform, process.arch, true);
    console.log(`  Shell backend: ${config.shell === false ? 'disabled' : rtk ? `RTK OSS ${RTK_VERSION} (verified)` : 'unavailable; run onesetup context on to repair'}`);
    if (env.ONESETUP_CONTEXT_DISABLE === '1') console.log('  Context hooks are bypassed in this environment.');
    for (const client of CONTEXT_CLIENTS) {
      const hooks = registeredContextHooks({ paths, io: read }, client);
      console.log(`  ${client}: ${hooks.length ? hooks.join(', ') + ' hooks registered' : 'no Onesetup context hooks registered'}`);
    }
    return 0;
  }

  const enable = action === 'on';
  const preview = opts.dryRun || opts.diff;
  const prepare = () => planScope('global', {
    home, platform, env, workspace, clientsArg: opts.clientsArg, check: false, adopt: false, command: `context ${action}`, contextEnabled: enable,
  });
  let prepared = prepare();
  const needsShell = enable && config.shell !== false && prepared.adapters.length > 0 && !installedRtk(root, platform, process.arch, true);
  if (needsShell && !preview) {
    if (await installRtk(root, platform, process.arch, env, home)) prepared = prepare();
    else console.log(`RTK OSS has no pinned build for ${platform}/${process.arch}. Only native result hooks are available.`);
  }
  const { plan, warnings, adapters } = prepared;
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
  if (config.enabled === false || (firstRunOnly && config.enabled === true)) return [];
  if (config.enabled !== true) {
    writeContextPreference(preference, file, existing, true);
    preference.apply();
  }
  const detected = detectInstalledClients(options);
  const clients = CONTEXT_CLIENTS.filter((client) =>
    detected.some((entry) => entry.id === client && entry.installed) ||
    CONTEXT_EXECUTABLES[client].some((executable) => findExecutable(executable, env, home)),
  );
  const warnings: string[] = [];
  if (clients.length > 0 && config.shell !== false) {
    try {
      if (!(await installRtk(root, platform, process.arch, env, home, 10_000))) warnings.push('RTK OSS has no pinned build for this platform.');
    } catch (error) {
      warnings.push(`Shell filtering could not be installed. ${errorMessage(error)} Run "onesetup context on" to retry.`);
    }
  }

  for (const client of clients) {
    // An opt-out can arrive while setup is downloading the backend.
    if (parseContextSettings(readTextIfFile(file), file).enabled !== true) break;
    try {
      const { plan, warnings: details } = planScope('global', {
        ...options, contextClients: [client], clientsArg: client, check: false, adopt: false, command,
      });
      plan.apply();
      warnings.push(...details);
    } catch (error) {
      warnings.push(`Could not set up context optimization for ${client}. ${errorMessage(error)}`);
    }
  }
  return warnings;
}
