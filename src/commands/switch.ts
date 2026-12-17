/**
 * `onesetup switch <client>` — hands your current work off from one AI coding agent to another in
 * three steps:
 * 1. **Handoff**: captures the latest (or `--session <id>`) transcript from another agent into
 *    `<repo>/.agents/memory/local/HANDOFF.md` (or keeps your existing hand-written note if newer).
 * 2. **Setup**: syncs global and workspace Onesetup configuration for the target client (unless
 *    `sync: false`).
 * 3. **Launch**: opens the target client CLI (here, in a new terminal window, or printed as a
 *    command) or its desktop app (`--app`), pointing it at `HANDOFF.md`.
 *
 * Safety rules and OS quirks:
 * - Passes only a fixed, constant prompt sentence on the command line (`PROMPT` or `promptFor`) so
 *   untrusted text from a session transcript never becomes a shell argument.
 * - Desktop app detection checks Windows Registry URL schemes (`HKCU`/`HKLM\Software\Classes`),
 *   macOS `/Applications` & `~/Applications`, and Linux `xdg-mime`.
 * - If the caller passes `reviewed` (note + expected setup diff from a UI preview), `runSwitch`
 *   verifies that the live setup diff still matches before writing anything.
 *
 * @example
 * ```ts
 * // Preview switching from the latest Claude Code session to Codex without modifying files
 * const preview = runSwitch({ to: 'codex', dryRun: true, diff: true });
 * ```
 */
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ADAPTER_MAP, DEFAULT_WORKSPACE_CLIENTS, resolveSelectedAdapters } from '../adapters/index.js';
import { getConfigPath, isInitialized, loadCanonicalRoot } from '../core/canonical.js';
import { detectInstalledClients } from '../core/detect.js';
import { displayCommand, findExecutable, openTerminal, runHere, type AgentCommand } from '../core/exec.js';
import { errorMessage, isSameLocation } from '../core/fs-utils.js';
import { getClientPaths } from '../core/paths.js';
import { SESSION_CLIENTS, type SessionClient } from '../core/sessions.js';
import type { ActiveScope, ClientId, PathResolveOptions, SetupReport, SwitchOptions, SwitchResult, SwitchTarget } from '../types.js';
import { nameClients, resolveRepoRoot, runHandoff, SESSION_LABELS } from './handoff.js';
import { runSync } from './sync.js';

/** A fixed sentence: the work itself is in the note, so nothing from a session ever reaches a command line. */
const PROMPT =
  'Continue the work described in .agents/memory/local/HANDOFF.md. Read that file first, then check git status before you change anything.';

/** How to launch one AI client's CLI or desktop app from `onesetup switch`. */
interface Launcher {
  /** Executable name searched on `PATH` (for example `'claude'`, `'codex'`, `'agy'`). */
  command: string;
  /** Arguments for a session that starts with a prompt, or null when the client has no documented way to do that. */
  withPrompt: ((prompt: string) => string[]) | null;
  /** Fixed arguments used when `withPrompt` is `null` (for example `['.']` for Cursor). */
  args?: string[];
  /** The agent does not work in the repository's folder, so what to ask it names the note by its full path. */
  elsewhere?: boolean;
  /** The client's desktop app, which opens through the link scheme it registers. */
  app?: DesktopApp;
}

/** Metadata needed to detect and launch a client's GUI desktop application. */
export interface DesktopApp {
  /** Display name shown in terminal output and warnings (for example `'Claude'`). */
  label: string;
  /** Link scheme the app registers, such as `claude` for claude://. */
  scheme: string;
  /** Name of the app in /Applications on macOS. */
  macName: string;
}

/** Clients that can be opened on a repository from the command line, and the desktop apps that come with them. */
const LAUNCHERS: Partial<Record<ClientId, Launcher>> = {
  'claude-code': { command: 'claude', withPrompt: (p) => [p], app: { label: 'Claude', scheme: 'claude', macName: 'Claude' } },
  codex: { command: 'codex', withPrompt: (p) => [p], app: { label: 'Codex', scheme: 'codex', macName: 'Codex' } },
  cursor: { command: 'cursor', withPrompt: null, args: ['.'] },
  antigravity: { command: 'agy', withPrompt: null, app: { label: 'Antigravity', scheme: 'antigravity', macName: 'Antigravity' } },
  copilot: { command: 'copilot', withPrompt: (p) => ['-i', p] },
  opencode: { command: 'opencode', withPrompt: null },
  devin: { command: 'devin', withPrompt: (p) => [p] },
  'gemini-cli': { command: 'gemini', withPrompt: (p) => ['-i', p] },
  // `chat -q` starts an interactive session with the first message already sent, when it runs in a terminal.
  hermes: { command: 'hermes', withPrompt: (p) => ['chat', '-q', p], app: { label: 'Hermes Desktop', scheme: 'hermes', macName: 'Hermes' } },
  // OpenClaw works in its own workspace, whatever folder it is started in.
  openclaw: { command: 'openclaw', withPrompt: null, args: ['tui'], elsewhere: true },
};

/**
 * Check whether a desktop app is installed on this OS:
 * - Windows: checks `HKCU` / `HKLM\Software\Classes\<scheme>` for a `URL Protocol` value.
 * - macOS: checks `/Applications/<macName>.app` and `~/Applications/<macName>.app`.
 * - Linux: queries `xdg-mime query default x-scheme-handler/<scheme>`.
 *
 * @param app - Desktop app descriptor from `LAUNCHERS`.
 * @param options - Optional `home` and `platform` overrides.
 * @returns `true` if the desktop app appears to be installed.
 */
export function hasDesktopApp(app: DesktopApp, { home = os.homedir(), platform = process.platform }: PathResolveOptions = {}): boolean {
  if (platform === 'win32') {
    const reg = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
    return ['HKCU\\Software\\Classes', 'HKLM\\Software\\Classes'].some(
      (base) => childProcess.spawnSync(reg, ['query', `${base}\\${app.scheme}`, '/v', 'URL Protocol'], { stdio: 'ignore', windowsHide: true }).status === 0
    );
  }
  if (platform === 'darwin') return ['/Applications', path.join(home, 'Applications')].some((dir) => fs.existsSync(path.join(dir, `${app.macName}.app`)));
  const xdg = findExecutable('xdg-mime');
  return xdg !== null && childProcess.spawnSync(xdg, ['query', 'default', `x-scheme-handler/${app.scheme}`], { encoding: 'utf8' }).stdout.trim() !== '';
}

/**
 * Open a desktop app without waiting for it.
 * Only the fixed link scheme (such as `claude://`) is passed, never text from a session.
 *
 * @param app - Desktop app descriptor.
 * @param platform - Target OS platform (defaults to `process.platform`).
 */
export function openDesktopApp(app: DesktopApp, platform: NodeJS.Platform = process.platform): void {
  const url = `${app.scheme}://`;
  const [file, args, verbatim]: [string, string[], boolean] =
    platform === 'win32'
      // `start "" "scheme://"` needs an empty title "" so cmd.exe does not treat the quoted URL as the window title.
      ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'), [`/d /s /c "start "" "${url}""`], true]
      : platform === 'darwin'
        ? ['/usr/bin/open', ['-a', app.macName], false]
        : [findExecutable('xdg-open') ?? 'xdg-open', [url], false];
  const child = childProcess.spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: verbatim });
  child.on('error', () => undefined);
  child.unref();
}

/** What to ask an agent that does not start in the repository: the same request, with the full paths. */
function promptFor(repoRoot: string): string {
  return `Continue the work in ${repoRoot}, described in ${path.join(repoRoot, '.agents', 'memory', 'local', 'HANDOFF.md')}. Read that file first, then check git status in that folder before you change anything.`;
}

/** Short names users can pass to `onesetup switch <to>` (for example `claude` -> `claude-code`). */
const ALIASES: Record<string, ClientId> = { claude: 'claude-code', gemini: 'gemini-cli', agy: 'antigravity', claw: 'openclaw' };

/**
 * List every client supported by `onesetup switch`, along with whether its CLI executable and
 * desktop app are installed and whether it accepts an initial prompt or has readable sessions.
 *
 * @param options - Optional `home`, `env`, and `platform` overrides.
 * @returns Target metadata for all switchable clients.
 */
export function listSwitchTargets({ home = os.homedir(), env = process.env, platform = process.platform }: PathResolveOptions = {}): SwitchTarget[] {
  return (Object.entries(LAUNCHERS) as Array<[ClientId, Launcher]>).map(([id, l]) => {
    const adapter = ADAPTER_MAP.get(id)!;
    return {
      id,
      label: adapter.label,
      available: findExecutable(l.command, env, home) !== null,
      takesPrompt: l.withPrompt !== null,
      readable: SESSION_CLIENTS.some((c) => c === id),
      capabilities: adapter.capabilities,
      app: l.app && hasDesktopApp(l.app, { home, platform }) ? l.app.label : null,
    };
  });
}

/** Options for syncing a single client across global and workspace scopes during `switch`. */
interface SetupOptions extends Required<PathResolveOptions> {
  id: ClientId;
  dryRun: boolean;
  diff: boolean;
}

/**
 * Bring one client up to date in both scopes. A problem is reported instead of thrown so it does not hold up the work.
 *
 * @returns Per-scope `SetupReport` list, accumulated warnings, and combined diff text.
 */
function syncSetup({ id, dryRun, diff, ...paths }: SetupOptions): { setup: SetupReport[]; warnings: string[]; diff: string } {
  const { canonical } = getClientPaths(paths);
  const detectedClients = detectInstalledClients(paths);
  const warnings: string[] = [];
  const diffs: string[] = [];
  const setup = (['global', 'workspace'] satisfies ActiveScope[]).map((scope): SetupReport => {
    const root = scope === 'global' ? canonical.globalRoot : canonical.workspaceRoot;
    const without = (status: 'skipped' | 'failed', reason: string): SetupReport => ({ scope, status, changes: [], conflicts: [], reason });
    if (!isInitialized(root)) return without('skipped', `there is no Onesetup configuration in ${root}`);
    try {
      const { config } = loadCanonicalRoot(root, scope, { defaultClients: scope === 'workspace' ? [...DEFAULT_WORKSPACE_CLIENTS] : null });
      const selected = resolveSelectedAdapters({ configClients: config.clients, detectedClients, scope });
      if (!selected.some((a) => a.id === id)) return without('skipped', `it does not include ${id}. Add it to "clients" in ${getConfigPath(root)} to change that`);
      const result = runSync({ ...paths, scope, clientsArg: id, dryRun, diff, quiet: true });
      warnings.push(...result.warnings);
      if (result.diff) diffs.push(result.diff);
      const { changes, conflicts } = result;
      const status = changes.length > 0 ? (dryRun ? 'pending' : 'applied') : conflicts.length > 0 ? 'conflict' : 'matched';
      return { scope, status, changes, conflicts };
    } catch (err) {
      return without('failed', errorMessage(err));
    }
  });
  return { setup, warnings, diff: diffs.join('\n') };
}

/** Format a single scope's `SetupReport` into a readable one-line status summary. */
function describeSetup({ scope, status, changes, conflicts, reason }: SetupReport): string {
  const kept = conflicts.length > 0 ? `, and ${conflicts.length} conflict(s) left untouched` : '';
  const text = {
    applied: `applied ${changes.length} change(s)${kept}`,
    pending: `would apply ${changes.length} change(s)${kept}`,
    matched: 'already matched, nothing to change',
    conflict: `nothing applied: ${conflicts.length} conflict(s) left untouched`,
    skipped: `skipped: ${reason}`,
    failed: `FAILED, nothing applied: ${reason}`,
  }[status];
  return `${scope === 'global' ? 'Global' : 'Repository'} setup: ${text}`;
}

/**
 * Capture the current session (or reuse the active handoff note), bring the target client's
 * configuration up to date, and launch the next client.
 *
 * @param options - Target client (`to`), optional source filter (`from`, `session`), `sync`/`open`/`app`/`dryRun`/`diff` flags, and optional `reviewed` preview check.
 * @returns Full switch summary including handoff path/content, per-scope setup results, launch status, next-step text, and exit code.
 * @throws When `to` is unknown, `--app` is passed for a client without a desktop app, the command is run outside a repository (at home), `reviewed.diff` changed since preview, or no handoff/session is available.
 *
 * @example
 * ```ts
 * const res = runSwitch({ to: 'claude', from: 'codex', open: 'no' });
 * ```
 */
export function runSwitch({
  to,
  from = 'auto',
  session: sessionId = '',
  sync = true,
  open = 'here',
  app = false,
  dryRun = false,
  diff = false,
  reviewed,
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
  quiet = false,
}: SwitchOptions): SwitchResult {
  const id = ALIASES[to] ?? (to as ClientId);
  const launcher = LAUNCHERS[id];
  const label = ADAPTER_MAP.get(id)?.label;
  if (!launcher || !label) {
    throw new Error(`Cannot switch to "${to}". Expected one of: ${Object.keys(LAUNCHERS).join(', ')}.`);
  }
  const desktop = app ? launcher.app : undefined;
  if (app && !desktop) throw new Error(`${label} has no desktop app that Onesetup can open. Leave out --app to open it in a terminal.`);
  const repoRoot = resolveRepoRoot(workspace, home);
  if (isSameLocation(repoRoot, home)) throw new Error('Run this inside the repository you are working in, or pass --workspace <repo>.');
  const log = (message: string): void => {
    if (!quiet) console.log(message);
  };

  const paths = { home, platform, env, workspace: repoRoot };
  if (reviewed && sync && !dryRun && syncSetup({ ...paths, id, dryRun: true, diff: true }).diff !== reviewed.diff) {
    throw new Error('The setup changes are different from the ones you reviewed, so nothing was done. Review them again.');
  }

  // 1. The work. Unless told otherwise, continue from a different client than the one being opened.
  const handoff = runHandoff({
    subcommand: 'capture',
    from,
    session: sessionId,
    ...(reviewed ? { note: reviewed.note } : {}),
    sources: SESSION_CLIENTS.filter((c) => c !== id),
    preferOwnNote: true,
    dryRun,
    home,
    env,
    workspace: repoRoot,
    quiet: true,
  });
  const content = handoff.content!;
  if (!content) throw new Error(`Nothing to hand over: ${repoRoot} has no handoff note and no session from another agent that Onesetup can read (${nameClients(SESSION_CLIENTS)}).`);
  const { session } = handoff;
  const outcome = reviewed ? 'reviewed' : handoff.outcome === 'captured' ? 'captured' : 'kept';
  const handoffPath = handoff.handoffPath!;
  // Two sections of output need to be told apart from the note itself.
  if (dryRun) log(`--- The note ---\n\n${content.trim()}\n\n--- What would happen ---\n`);
  if (outcome === 'reviewed') log(`Handoff: the note you reviewed is in ${handoffPath}`);
  else if (outcome === 'kept') log(`Handoff: using the note already in ${handoffPath}`);
  else if (session) {
    log(`Handoff: ${dryRun ? 'would capture' : 'captured'} ${SESSION_LABELS[session.client as SessionClient]} session ${session.id}, last active ${session.updatedAt}`);
    if (!sessionId) log('         Not the right one? Run "onesetup handoff sessions", then switch with --session <id>.');
  }

  // 2. The setup. It only concerns the client being opened.
  const reason = 'you asked to leave it alone';
  const leaveAlone = (scope: ActiveScope): SetupReport => ({ scope, status: 'skipped', changes: [], conflicts: [], reason });
  const { setup, warnings, diff: diffText } = sync
    ? syncSetup({ ...paths, id, dryRun, diff })
    : { setup: [leaveAlone('global'), leaveAlone('workspace')], warnings: [], diff: '' };
  const changes = setup.flatMap((s) => s.changes);
  const conflicts = setup.flatMap((s) => s.conflicts);
  if (!sync) log(`Setup: skipped: ${reason}`);
  else {
    for (const report of setup) {
      log(describeSetup(report));
      for (const c of report.changes) log(`  - ${c}`);
      for (const c of report.conflicts) log(`  - CONFLICT: ${c}`);
    }
  }
  for (const w of warnings) log(`WARN: ${w}`);
  if (diff && diffText) log(`\n${diffText}\n`);

  // 3. The next agent: its desktop app, when asked for. An app cannot be given the request, so it is shown to copy.
  if (desktop) {
    const ask = promptFor(repoRoot);
    let opened = false;
    let exitCode = setup.some((r) => r.status === 'failed') ? 1 : 0;
    if (open !== 'no' && !dryRun) {
      if (hasDesktopApp(desktop, { home, platform })) {
        openDesktopApp(desktop, platform);
        opened = true;
        log(`Agent: opened ${desktop.label}`);
      } else {
        warnings.push(`${desktop.label} was not found, so it was not opened.`);
        log(`Agent: ${desktop.label} was not found.`);
        exitCode = 1;
      }
    }
    const nextStep = `In ${desktop.label}, open ${repoRoot} and send: ${ask}`;
    log(`Next: ${nextStep}`);
    if (dryRun) log('\nNothing was written or started.');
    return { to: id, handoffPath, outcome, ...(session ? { session } : {}), content, setup, changes, conflicts, ...(diff ? { diff: diffText } : {}), warnings, opened, nextStep, prompt: ask, exitCode };
  }
  const file = findExecutable(launcher.command, env, home);
  const command: AgentCommand = {
    file: file ?? launcher.command,
    args: launcher.withPrompt ? launcher.withPrompt(PROMPT) : (launcher.args ?? []),
    cwd: repoRoot,
  };
  const request = launcher.elsewhere ? promptFor(repoRoot) : PROMPT;
  const ask = `Ask ${label} to: ${request}`;
  let nextStep = launcher.withPrompt ? `Run: ${displayCommand(command)}` : ask;
  let opened = false;
  // When the agent is not opened here, this is the only way for a script to notice.
  let exitCode = setup.some((r) => r.status === 'failed') ? 1 : 0;
  if (open !== 'no' && !dryRun) {
    if (!file) {
      const problem = `"${launcher.command}" was not found, so ${label} was not opened.`;
      warnings.push(problem);
      nextStep = `The note is ready. Open ${label} in ${repoRoot} and ask it to: ${request}`;
      log(`Agent: ${problem}`);
      exitCode = 1;
    } else {
      log(`Agent: ${displayCommand(command)}`);
      if (!launcher.withPrompt) log(`       ${ask}`);
      opened = true;
      if (open === 'window') openTerminal(command, env);
      else exitCode = runHere(command, env) || exitCode;
      if (launcher.withPrompt) nextStep = '';
    }
  }
  if (nextStep && !(opened && !launcher.withPrompt)) log(`Next: ${nextStep}`);
  if (dryRun) log('\nNothing was written or started.');
  return { to: id, handoffPath, outcome, ...(session ? { session } : {}), content, setup, changes, conflicts, ...(diff ? { diff: diffText } : {}), warnings, opened, nextStep, prompt: request, exitCode };
}
