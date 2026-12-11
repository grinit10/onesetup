import os from 'node:os';
import { ADAPTER_MAP, DEFAULT_WORKSPACE_CLIENTS, resolveSelectedAdapters } from '../adapters/index.js';
import { getConfigPath, isInitialized, loadCanonicalRoot } from '../core/canonical.js';
import { detectInstalledClients } from '../core/detect.js';
import { displayCommand, findExecutable, openTerminal, runHere, type AgentCommand } from '../core/exec.js';
import { isSameLocation } from '../core/fs-utils.js';
import { getClientPaths } from '../core/paths.js';
import { SESSION_CLIENTS } from '../core/sessions.js';
import type { ActiveScope, ClientCapabilities, ClientId, PathResolveOptions, SetupReport, SwitchOptions, SwitchResult, SwitchTarget } from '../types.js';
import { nameClients, resolveRepoRoot, runHandoff, SESSION_LABELS } from './handoff.js';
import { runSync } from './sync.js';

/** A fixed sentence: the work itself is in the note, so nothing from a session ever reaches a command line. */
const PROMPT =
  'Continue the work described in .agents/memory/local/HANDOFF.md. Read that file first, then check git status before you change anything.';

interface Launcher {
  command: string;
  /** Arguments for a session that starts with a prompt, or null when the client has no documented way to do that. */
  withPrompt: ((prompt: string) => string[]) | null;
  args?: string[];
}

/** Clients that can be opened on a repository from the command line. */
const LAUNCHERS: Partial<Record<ClientId, Launcher>> = {
  'claude-code': { command: 'claude', withPrompt: (p) => [p] },
  codex: { command: 'codex', withPrompt: (p) => [p] },
  cursor: { command: 'cursor', withPrompt: null, args: ['.'] },
  antigravity: { command: 'agy', withPrompt: null },
  copilot: { command: 'copilot', withPrompt: (p) => ['-i', p] },
  opencode: { command: 'opencode', withPrompt: null },
  devin: { command: 'devin', withPrompt: (p) => [p] },
  'gemini-cli': { command: 'gemini', withPrompt: (p) => ['-i', p] },
};

const NO_CAPABILITIES: ClientCapabilities = { rules: false, skills: false, mcp: false, hooks: false, subagents: false, global: false, workspace: false };

const ALIASES: Record<string, ClientId> = { claude: 'claude-code', gemini: 'gemini-cli', agy: 'antigravity' };

export function listSwitchTargets({ home = os.homedir(), env = process.env }: PathResolveOptions = {}): SwitchTarget[] {
  return (Object.entries(LAUNCHERS) as Array<[ClientId, Launcher]>).map(([id, l]) => ({
    id,
    label: ADAPTER_MAP.get(id)?.label ?? id,
    available: findExecutable(l.command, env, home) !== null,
    takesPrompt: l.withPrompt !== null,
    readable: SESSION_CLIENTS.some((c) => c === id),
    capabilities: ADAPTER_MAP.get(id)?.capabilities ?? NO_CAPABILITIES,
  }));
}

interface SetupOptions extends Required<PathResolveOptions> {
  id: ClientId;
  dryRun: boolean;
  diff: boolean;
}

/** Bring one client up to date in both scopes. A problem is reported instead of thrown: it must not hold up the work. */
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
      return without('failed', err instanceof Error ? err.message : String(err));
    }
  });
  return { setup, warnings, diff: diffs.join('\n') };
}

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

/** Capture the current session, bring the next client's configuration up to date, and continue there. */
export function runSwitch({
  to,
  from = 'auto',
  session: sessionId = '',
  sync = true,
  open = 'here',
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
  const content = handoff.content ?? '';
  if (!content) throw new Error(`Nothing to hand over: ${repoRoot} has no handoff note and no session from another agent that Onesetup can read (${nameClients(SESSION_CLIENTS)}).`);
  const { session } = handoff;
  const outcome = reviewed ? 'reviewed' : handoff.outcome === 'captured' ? 'captured' : 'kept';
  const handoffPath = handoff.handoffPath ?? '';
  // Two sections of output need to be told apart from the note itself.
  if (dryRun) log(`--- The note ---\n\n${content.trim()}\n\n--- What would happen ---\n`);
  if (outcome === 'reviewed') log(`Handoff: the note you reviewed is in ${handoffPath}`);
  else if (outcome === 'kept') log(`Handoff: using the note already in ${handoffPath}`);
  else if (session) {
    const source = SESSION_CLIENTS.find((c) => c === session.client);
    log(`Handoff: ${dryRun ? 'would capture' : 'captured'} ${source ? SESSION_LABELS[source] : session.client} session ${session.id}, last active ${session.updatedAt}`);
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

  // 3. The next agent.
  const file = findExecutable(launcher.command, env, home);
  const command: AgentCommand = {
    file: file ?? launcher.command,
    args: launcher.withPrompt ? launcher.withPrompt(PROMPT) : (launcher.args ?? []),
    cwd: repoRoot,
  };
  const ask = `Ask ${label} to: ${PROMPT}`;
  let nextStep = launcher.withPrompt ? `Run: ${displayCommand(command)}` : ask;
  let opened = false;
  // When the agent is not opened here, this is the only way for a script to notice.
  let exitCode = setup.some((r) => r.status === 'failed') ? 1 : 0;
  if (open !== 'no' && !dryRun) {
    if (!file) {
      const problem = `"${launcher.command}" was not found, so ${label} was not opened.`;
      warnings.push(problem);
      nextStep = `The note is ready. Open ${label} in ${repoRoot} and ask it to: ${PROMPT}`;
      log(`Agent: ${problem}`);
      exitCode = 1;
    } else {
      log(`Agent: ${displayCommand(command)}`);
      if (!launcher.withPrompt) log(`       ${ask}`);
      opened = true;
      if (open === 'window') openTerminal(command, env);
      else exitCode = runHere(command, env);
      if (launcher.withPrompt) nextStep = '';
    }
  }
  if (nextStep && !(opened && !launcher.withPrompt)) log(`Next: ${nextStep}`);
  if (dryRun) log('\nNothing was written or started.');
  return { to: id, handoffPath, outcome, ...(session ? { session } : {}), content, setup, changes, conflicts, ...(diff ? { diff: diffText } : {}), warnings, opened, nextStep, exitCode };
}
