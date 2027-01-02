/** Enable, disable, or inspect automatic context optimization for user-level agent sessions. */
import os from 'node:os';
import path from 'node:path';
import { CONTEXT_CLIENTS, getContextConfigPath, parseContextSettings, registeredContextHooks, writeContextPreference } from '../core/context.js';
import {
  CONTEXT_COMMAND_CATEGORIES,
  CONTEXT_FEATURES,
  contextSwitchNames,
  isContextClient,
  isContextCommandCategory,
  unavailableOnName,
  type ContextClient,
  type ContextCommandCategoryId,
} from '../core/context-commands.js';
import { installedRtk, installRtk, RTK_VERSION } from '../core/context-rtk.js';
import { detectInstalledClients } from '../core/detect.js';
import { findExecutable } from '../core/exec.js';
import { errorMessage, readTextIfFile } from '../core/fs-utils.js';
import { editJsonSection, isObject, parseJsonObject } from '../core/jsonc.js';
import { getClientPaths } from '../core/paths.js';
import type { Plan } from '../core/plan.js';
import { enableCodexHooksFeature, parseToml } from '../core/toml.js';
import type { ClientId, CliOptions, PathResolveOptions } from '../types.js';
import { createScopePlan, planScope } from './sync.js';

/** One command group as the CLI and the desktop app show it. */
export interface ContextCommandGroupView {
  id: ContextCommandCategoryId;
  label: string;
  description: string;
  /** False when the user switched it off. */
  enabled: boolean;
  /** False when the group cannot work on this computer, whatever the setting says. */
  available: boolean;
  /** The platform that stops the group from working, such as "Windows", or null when it can run here. */
  unavailableOn: string | null;
}

/** Per-agent status shown in the CLI and the desktop app. */
export interface ContextClientView {
  client: ContextClient;
  /** True when the agent is installed or on PATH. */
  detected: boolean;
  /** False when the user switched this agent off in `context.json`. */
  enabled: boolean;
  /** Hook modes currently registered in this agent's config file (`shell`, `native`, `usage`). */
  hooks: string[];
  /** Codex-only check for `[features] hooks` and `[hooks.state]` trust entries in `~/.codex/config.toml`. */
  approval: 'approved' | 'needs-approval' | 'feature-disabled' | null;
}

/** Everything the settings screen needs, read from `~/.agents/context.json` and the registered hooks. */
export interface ContextSettingsView {
  enabled: boolean;
  shell: boolean;
  native: boolean;
  metrics: boolean;
  /** Opt-in: allow shell command rewriting while Claude Code runs in auto mode. */
  autoMode: boolean;
  /** `ONESETUP_CONTEXT_DISABLE=1` is set, so the hooks do nothing in this environment. */
  bypassed: boolean;
  /** Whether the RTK OSS program that shortens shell output is installed. */
  shellBackend: 'ready' | 'missing';
  commands: ContextCommandGroupView[];
  clients: ContextClientView[];
}

export type ContextChangeResult = { exitCode: number; lines: string[] };

/** The one outside action these commands take: downloading the pinned RTK OSS program. Tests replace it. */
export interface ContextDeps {
  installRtk: typeof installRtk;
}
const REAL_DEPS: ContextDeps = { installRtk };

function codexHookApproval(configTomlPath: string, hasHooks: boolean): 'approved' | 'needs-approval' | 'feature-disabled' | null {
  if (!hasHooks) return null;
  const raw = readTextIfFile(configTomlPath);
  if (raw === null) return 'needs-approval';
  try {
    const parsed = parseToml(raw, configTomlPath);
    if (isObject(parsed.features) && parsed.features.hooks === false) return 'feature-disabled';
    if (isObject(parsed.hooks) && isObject(parsed.hooks.state) &&
      Object.values(parsed.hooks.state).some((entry) => isObject(entry) && typeof entry.trusted_hash === 'string' && entry.trusted_hash.length > 0)) {
      return 'approved';
    }
  } catch {
    return 'needs-approval';
  }
  return 'needs-approval';
}

/** Read the current settings without changing anything. */
export function readContextSettings(
  { home = os.homedir(), workspace = process.cwd(), platform = process.platform, env = process.env }: PathResolveOptions = {},
): ContextSettingsView {
  const paths = getClientPaths({ home, platform, env, workspace });
  const root = paths.canonical.globalRoot;
  const file = getContextConfigPath(root);
  const read = { read: readTextIfFile };
  const config = parseContextSettings(read.read(file), file);
  const detectedClients = new Set(detectContextClients({ home, workspace, platform, env }));
  return {
    enabled: config.enabled === true,
    shell: config.shell !== false,
    native: config.native !== false,
    metrics: config.metrics !== false,
    autoMode: config.autoMode === true,
    bypassed: env.ONESETUP_CONTEXT_DISABLE === '1',
    shellBackend: installedRtk(root, platform, process.arch, true) ? 'ready' : 'missing',
    commands: CONTEXT_COMMAND_CATEGORIES.map(({ id, label, description }) => {
      const unavailableOn = unavailableOnName(id, platform) ?? null;
      return { id, label, description, enabled: config.commands?.[id] !== false, available: unavailableOn === null, unavailableOn };
    }),
    clients: CONTEXT_CLIENTS.map((client) => {
      const hooks = registeredContextHooks({ paths, io: read }, client);
      const approval = client === 'codex' ? codexHookApproval(paths.codex.global.configToml, hooks.length > 0) : null;
      return {
        client,
        detected: detectedClients.has(client),
        enabled: config.clients?.[client] !== false,
        hooks,
        approval,
      };
    }),
  };
}

function statusLines(view: ContextSettingsView): string[] {
  const lines = [`Context optimization is ${view.enabled ? 'on' : 'off'}.`];
  if (!view.enabled) return lines;
  const shellFiltering = !view.shell ? 'disabled' : view.shellBackend === 'ready' ? 'available' : 'unavailable (run onesetup context on to repair)';
  lines.push(`  Shell filtering: ${shellFiltering}`);
  lines.push(`  Native result trimming: ${view.native ? 'on' : 'off'}`);
  lines.push(`  Savings tracking: ${view.metrics ? 'on' : 'off'}`);
  lines.push(`  Claude Code auto mode: ${view.autoMode ? 'on' : 'off'}`);
  if (view.bypassed) lines.push('  Context hooks are bypassed in this environment.');
  for (const { client, hooks, approval } of view.clients) {
    const suffix = approval === 'feature-disabled'
      ? ' (enable [features] hooks in ~/.codex/config.toml)'
      : approval === 'needs-approval'
        ? ' (run /hooks in Codex to approve)'
        : '';
    lines.push(`  ${client}: ${hooks.length ? hooks.join(', ') + ' hooks registered' : 'no Onesetup context hooks registered'}${suffix}`);
  }
  lines.push('  Command groups (Claude Code uses all; other agents use only git):');
  for (const group of view.commands) {
    const state = group.unavailableOn !== null ? `unavailable on ${group.unavailableOn}` : group.enabled ? 'on' : 'off';
    lines.push(`    ${group.id.padEnd(7)} ${state.padEnd(24)} ${group.description}`);
  }
  return lines;
}

/** Turn a list of names such as `tests,build` into settings changes, rejecting anything unknown. */
function parseSwitchNames(value: string, action: string): string[] {
  const valid = contextSwitchNames();
  const names = value.split(/[,\s]+/u).filter(Boolean).flatMap((name) => name === 'commands' ? CONTEXT_COMMAND_CATEGORIES.map((category) => category.id) : [name]);
  if (names.length === 0) throw new Error(`Usage: onesetup context ${action} <name>... where a name is one of: ${valid.join(', ')} (or "commands" for every command group)`);
  const unknown = names.filter((name) => !valid.includes(name));
  if (unknown.length > 0) throw new Error(`Unknown context setting: ${unknown.join(', ')}. Choose from: ${valid.join(', ')}.`);
  return [...new Set(names)];
}

export async function runContext(
  opts: Pick<CliOptions, 'subcommand' | 'clientsArg' | 'dryRun' | 'diff' | 'scope'> & { value?: string },
  pathOptions: PathResolveOptions = {},
  deps: ContextDeps = REAL_DEPS,
): Promise<number> {
  const result = await changeContext(opts, pathOptions, deps);
  for (const line of result.lines) console.log(line);
  return result.exitCode;
}

/** Runs one context action and returns what to tell the user, so the CLI and desktop app share it. */
export async function changeContext(
  opts: Pick<CliOptions, 'subcommand' | 'clientsArg' | 'dryRun' | 'diff' | 'scope'> & { value?: string },
  pathOptions: PathResolveOptions = {},
  deps: ContextDeps = REAL_DEPS,
): Promise<ContextChangeResult> {
  return changeContextInternal(opts, pathOptions, deps, false);
}

async function changeContextInternal(
  opts: Pick<CliOptions, 'subcommand' | 'clientsArg' | 'dryRun' | 'diff' | 'scope'> & { value?: string },
  { home = os.homedir(), workspace = process.cwd(), platform = process.platform, env = process.env }: PathResolveOptions = {},
  deps: ContextDeps = REAL_DEPS,
  preserveDisabledClients: boolean,
): Promise<ContextChangeResult> {
  const action = opts.subcommand || 'status';
  const lines: string[] = [];
  if (!['on', 'off', 'status', 'enable', 'disable'].includes(action)) throw new Error('Usage: onesetup context on | off | status | enable <name>... | disable <name>...');
  if (opts.scope === 'workspace') throw new Error('Context optimization is configured at user level. Use --scope global or omit --scope.');
  if (opts.clientsArg && action !== 'on') throw new Error('--clients applies to "onesetup context on".');
  const paths = getClientPaths({ home, platform, env, workspace });
  const root = paths.canonical.globalRoot;
  const file = getContextConfigPath(root);
  const read = { read: readTextIfFile };
  const config = action === 'off' ? {} : parseContextSettings(read.read(file), file);

  if (action === 'status') {
    return { exitCode: 0, lines: statusLines(readContextSettings({ home, workspace, platform, env })) };
  }

  if (action === 'enable' || action === 'disable') {
    const names = parseSwitchNames(opts.value ?? '', action);
    const turnOn = action === 'enable';
    const patch: Record<string, unknown> = {};
    const commands: Record<string, boolean> = { ...config.commands };
    const clients: Partial<Record<ContextClient, boolean>> = { ...config.clients };
    for (const name of names) {
      if ((CONTEXT_FEATURES as readonly string[]).includes(name)) patch[name] = turnOn;
      else if (name === 'auto-mode') patch.autoMode = turnOn;
      else if (isContextClient(name)) clients[name] = turnOn;
      else commands[name] = turnOn;
    }
    if (names.some((name) => isContextCommandCategory(name))) patch.commands = commands;
    if (names.some((name) => isContextClient(name))) patch.clients = clients;
    const preview = opts.dryRun || opts.diff;
    const existing = read.read(file);
    const plan = createScopePlan({ scope: 'global', command: `context ${action}`, canonicalRoot: root, workspace, platform });
    plan.writeText(file, editJsonSection(existing, file, { section: [], set: patch, remove: [] }), 'context settings');
    if (!preview) plan.apply();
    lines.push(`${preview ? 'Previewing' : 'Turned'} ${turnOn ? 'on' : 'off'}: ${names.join(', ')}.`);
    if (opts.diff) {
      const diff = plan.diff();
      if (diff) lines.push(diff);
    }
    for (const name of names) {
      const where = isContextCommandCategory(name) ? unavailableOnName(name, platform) : undefined;
      if (where) lines.push(`  ${name} is saved but cannot run on ${where}: RTK needs the real Unix tools.`);
    }
    const touchedFeatures = names.some((name) => (CONTEXT_FEATURES as readonly string[]).includes(name));
    const touchedAutoMode = names.includes('auto-mode');
    const touchedClients = names.filter(isContextClient);
    const touchesHooks = touchedFeatures || touchedClients.length > 0;
    if (!config.enabled) {
      lines.push('  Context optimization itself is off. Run "onesetup context on" to use these settings.');
    } else if (touchesHooks && !preview) {
      // Turning something off only touches agents that have hooks. Turning something on also reaches detected agents,
      // because the last hook of an agent may be the one that was just turned off.
      const registered = CONTEXT_CLIENTS.filter((client) => registeredContextHooks({ paths, io: read }, client).length > 0);
      const detected = turnOn && touchedFeatures ? detectContextClients({ home, platform, env, workspace }) : [];
      const targetSet = new Set<ContextClient>(touchedClients);
      if (touchedFeatures) {
        for (const client of turnOn ? [...registered, ...detected] : registered) {
          if (!turnOn || clients[client] !== false) targetSet.add(client);
        }
      }
      const targets = CONTEXT_CLIENTS.filter((client) => targetSet.has(client));
      if (targets.length > 0) {
        try {
          if (turnOn || touchedFeatures) {
            const refreshed = await changeContextInternal(
              { ...opts, subcommand: 'on', clientsArg: targets.join(','), dryRun: false, diff: false },
              { home, workspace, platform, env },
              deps,
              true,
            );
            lines.push(...refreshed.lines.slice(1));
          } else {
            const { plan: clientPlan, warnings: clientWarnings } = planScope('global', {
              home, platform, env, workspace, clientsArg: targets.join(','), contextClients: targets, check: false, adopt: false, command: 'context disable',
            });
            clientPlan.apply();
            for (const warning of clientWarnings) lines.push(`  ${warning}`);
            lines.push('  Restart the affected agents so they pick up the change.');
          }
        } catch (error) {
          // The setting is already saved, so say so instead of leaving the user to guess.
          throw new Error(`Turned ${turnOn ? 'on' : 'off'}: ${names.join(', ')} (saved), but the agents' hooks could not be refreshed: ${error instanceof Error ? error.message : String(error)}\nRun "onesetup context on" to retry.`, { cause: error });
        }
      } else lines.push('  No agent has Onesetup context hooks yet. Run "onesetup context on" to register them.');
    } else if (touchesHooks) lines.push('  The agents\' hooks would also be refreshed.');
    else if (touchedAutoMode && !preview) {
      if (registeredContextHooks({ paths, io: read }, 'claude-code').length > 0) {
        try {
          const { plan: runtimePlan, warnings: runtimeWarnings } = planScope('global', {
            home, platform, env, workspace, clientsArg: 'claude-code', contextClients: ['claude-code'], check: false, adopt: false, command: `context ${action}`,
          });
          runtimePlan.apply();
          for (const warning of runtimeWarnings) lines.push(`  ${warning}`);
          lines.push('  Takes effect on the next command Claude Code runs. No restart needed.');
        } catch (error) {
          throw new Error(`Turned ${turnOn ? 'on' : 'off'}: ${names.join(', ')} (saved), but the agents' hooks could not be refreshed: ${error instanceof Error ? error.message : String(error)}\nRun "onesetup context on" to retry.`, { cause: error });
        }
      } else {
        lines.push('  Takes effect once Claude Code hooks are registered.');
      }
    } else if (!preview) lines.push('  Takes effect on the next command an agent runs. No restart needed.');
    return { exitCode: 0, lines };
  }

  const enable = action === 'on';
  const preview = opts.dryRun || opts.diff;
  const autoSelect = enable && (!opts.clientsArg || opts.clientsArg === 'auto');
  const autoTargets = autoSelect
    ? (() => {
      const detected = detectContextClients({ home, platform, env, workspace });
      return CONTEXT_CLIENTS.filter((client) => detected.includes(client) || config.clients?.[client] === true);
    })()
    : [];
  const selection = autoSelect ? { clientsArg: '', contextClients: autoTargets } : { clientsArg: opts.clientsArg };
  const reEnableContextClients = enable && !autoSelect && !preserveDisabledClients
    ? opts.clientsArg.split(',').map((id) => id.trim()).filter((id): id is ClientId => isContextClient(id))
    : undefined;
  const prepare = () => planScope('global', {
    home, platform, env, workspace, ...selection, check: false, adopt: false, command: `context ${action}`, contextEnabled: enable,
    ...(reEnableContextClients?.length ? { reEnableContextClients } : {}),
  });
  let prepared = prepare();
  const needsShell = enable && config.shell !== false && prepared.adapters.length > 0 && !installedRtk(root, platform, process.arch, true);
  if (needsShell && !preview) {
    if (await deps.installRtk(root, platform, process.arch, env, home)) prepared = prepare();
    else lines.push(`RTK OSS has no pinned build for ${platform}/${process.arch}. Only native result hooks are available.`);
  }
  const { plan, warnings, adapters } = prepared;
  if (enable && !preview && adapters.includes('codex')) {
    const configTomlPath = paths.codex.global.configToml;
    const rawToml = plan.read(configTomlPath);
    if (rawToml !== null) {
      const updatedToml = enableCodexHooksFeature(rawToml, configTomlPath);
      if (updatedToml !== null) plan.writeText(configTomlPath, updatedToml, 'Codex global config.toml [features] hooks');
    }
  }
  writePendingSetup(plan, pendingSetupPath(root), []);
  if (!preview) plan.apply();
  lines.push(preview ? `Previewing context ${action}.` : `Context optimization is ${enable ? 'on' : 'off'}.`);
  for (const message of plan.messages) lines.push(`  ${message}`);
  for (const warning of warnings) lines.push(`  ${warning}`);
  if (opts.diff) {
    const diff = plan.diff();
    if (diff) lines.push(diff);
  }
  if (needsShell && preview) lines.push(`  Enabling would install the pinned RTK OSS ${RTK_VERSION} build where available and add the shell hooks.`);
  if (enable && !preview) {
    if (adapters.length === 0) lines.push('  No selected agents support context optimization. Select Claude Code, Codex, Cursor, Antigravity, or GitHub Copilot with --clients.');
    else lines.push('  Restart your agents. Codex users can review and trust the hook through /hooks.');
  }
  return { exitCode: 0, lines };
}

const CONTEXT_EXECUTABLES = {
  'claude-code': ['claude'],
  codex: ['codex'],
  cursor: ['cursor', 'cursor-agent'],
  antigravity: ['agy', 'antigravity'],
  copilot: ['copilot'],
} as const;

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
}: Pick<PathResolveOptions, 'home' | 'platform' | 'env'> & { firstRunOnly?: boolean } = {}, deps: ContextDeps = REAL_DEPS): Promise<string[]> {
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
      if (!(await deps.installRtk(root, platform, process.arch, env, home, 10_000))) warnings.push('RTK OSS has no pinned build for this platform.');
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
