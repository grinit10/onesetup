import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAudit } from './commands/audit.js';
import { runAutoCapture } from './commands/auto-capture.js';
import { runDetect } from './commands/detect.js';
import { runDoctor } from './commands/doctor.js';
import { runHandoff } from './commands/handoff.js';
import { runInit } from './commands/init.js';
import { listBackupSummaries, runRestore } from './commands/restore.js';
import { runSessions } from './commands/sessions.js';
import { runSwitch } from './commands/switch.js';
import { runSync } from './commands/sync.js';
import { runMemory } from './commands/memory.js';
import { getWatchStatus, runWatchLoop, setWatchedWorkspace, setWatchEnabled, startBackgroundWatcher, stopBackgroundWatcher } from './commands/watch.js';
import type { ActiveScope, CliOptions, Scope } from './types.js';

function findPackageJson(): string {
  let cur = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(cur, 'package.json');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return '';
}

function getVersion(): string {
  try {
    const parsed = JSON.parse(fs.readFileSync(findPackageJson(), 'utf8')) as { version?: string };
    return parsed.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

function printHelp(): void {
  console.log(`onesetup v${getVersion()} — Pick up unfinished work in another AI coding agent, with the same setup everywhere.

Usage:
  onesetup <command> [options]

Continue somewhere else:
  switch <client>   Capture this session, sync the setup, and continue in claude-code, codex, copilot, devin,
                    gemini-cli, or hermes. cursor, antigravity, opencode, and openclaw are opened, and you ask
                    them to continue. --app opens a desktop app instead: Claude, Codex, Hermes, or Antigravity.
  handoff           The note behind it: status | sessions | capture | auto on | auto off | init | archive

Keep agents in step:
  watch      Sync whenever an agent's memory or your setup changes. On its own it runs here until Ctrl+C;
             start | stop | status | enable (also at login) | disable | add | remove (a repository)
  memory     Show every agent's memory and whether it is in step with ~/.agents/memory/

One setup for every agent:
  init       Create ~/.agents/ or a repository's .agents/, bringing in what the repository already has
  sync       Sync canonical config into selected AI clients (default command)
  check      Check for drift without modifying files (exits 1 if out of sync)
  restore    Undo a previous sync or init: --scope global|workspace [--id <backup>] [--list]
  doctor     Validate canonical configs, client JSON/TOML files, and skill links
  detect     Detect installed AI coding clients and show resolved config paths
  audit      Look for leaked keys, risky MCP servers, and unsafe hooks (exits 1 if it finds a serious one)

Options:
  --scope <global|workspace|all>   Target scope (init defaults to global; sync defaults to all)
  --clients <auto|all|id1,id2>     Comma-separated client IDs (antigravity, claude-code, claude-desktop,
                                   codex, cursor, windsurf, devin, copilot, gemini-cli, opencode, hermes,
                                   openclaw)
  --workspace <path>               Workspace repository path (defaults to current directory)
  --import, --no-import            init: bring in existing instructions, skills and MCP servers, or do not
                                   (on by default the first time a repository is initialized)
  --force                          init: reset canonical files to the templates; restore: overwrite later edits;
                                   handoff auto on: replace a session hook you edited, keeping a backup
  --adopt                          Let sync replace conflicting content that Onesetup did not create
  --dry-run                        Show planned changes without writing
  --diff                           Show a diff of every planned file change (implies --dry-run for switch, sync, and restore)
  --check                          Check drift without writing (same as "onesetup check")
  --list                           List backups for "onesetup restore"
  --id <backup>                    Backup to restore (defaults to the most recent)
  --from <client>                  Session that "switch" and "handoff capture" read: claude-code, codex, copilot,
                                   gemini-cli, or cursor (defaults to the most recent; "switch" only considers
                                   other clients than the one it opens)
  --session <id>                   Use this session instead; "onesetup handoff sessions" lists them for this checkout
  --no-sync                        switch: leave the configuration alone
  --no-open                        switch: prepare everything, but do not start the client
  --app                            switch: open the client's desktop app, and copy what to ask it
  --no-watch                       init: do not start the background watcher
  --auto                           handoff capture: only refresh a captured note, never one written by hand
  --slug <name>                    Slug name for "onesetup handoff archive"
  -h, --help                       Show this help message
  -v, --version                    Show version
`);
}

function parseScope(raw: string): Scope {
  if (raw === 'global' || raw === 'workspace' || raw === 'all') return raw;
  throw new Error(`Invalid --scope "${raw}". Expected global, workspace, or all.`);
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  const args = [...argv];
  const opts: CliOptions = {
    command: 'sync',
    subcommand: 'status',
    value: '',
    scope: 'all',
    clientsArg: '',
    workspace: process.cwd(),
    importExisting: undefined,
    force: false,
    dryRun: false,
    diff: false,
    check: false,
    adopt: false,
    list: false,
    auto: false,
    sync: true,
    open: true,
    id: '',
    slug: 'session',
    from: 'auto',
    session: '',
    background: false,
    watch: true,
    app: false,
  };
  if (args.includes('-h') || args.includes('--help')) return { ...opts, command: 'help' };
  if (args.includes('-v') || args.includes('--version')) return { ...opts, command: 'version' };

  if (args[0] && !args[0].startsWith('-')) opts.command = args.shift() ?? 'sync';
  if (opts.command === 'handoff' && args[0] && !args[0].startsWith('-')) opts.subcommand = args.shift() ?? 'status';
  // On its own, `watch` runs here.
  if (opts.command === 'watch') opts.subcommand = args[0] && !args[0].startsWith('-') ? (args.shift() ?? 'run') : 'run';
  if (opts.subcommand === 'auto' && args[0] && !args[0].startsWith('-')) opts.value = args.shift() ?? '';
  if (opts.command === 'switch') {
    if (!args[0] || args[0].startsWith('-')) throw new Error('Say where to continue, for example "onesetup switch codex".');
    opts.value = args.shift() ?? '';
  }
  if (opts.command === 'init') opts.scope = 'global';
  if (opts.command === 'check') opts.check = true;

  while (args.length > 0) {
    const flag = args.shift() ?? '';
    const value = (): string => {
      const v = args.shift();
      if (v === undefined || v === '' || v.startsWith('--')) throw new Error(`Option ${flag} needs a value.`);
      return v;
    };
    if (flag === '--scope') opts.scope = parseScope(value());
    else if (flag === '--clients') opts.clientsArg = value();
    else if (flag === '--workspace') opts.workspace = path.resolve(value());
    else if (flag === '--slug') opts.slug = value();
    else if (flag === '--from') opts.from = value();
    else if (flag === '--session') opts.session = value();
    else if (flag === '--id') opts.id = value();
    else if (flag === '--import') opts.importExisting = true;
    else if (flag === '--no-import') opts.importExisting = false;
    else if (flag === '--force') opts.force = true;
    else if (flag === '--adopt') opts.adopt = true;
    else if (flag === '--dry-run') opts.dryRun = true;
    else if (flag === '--diff') opts.diff = true;
    else if (flag === '--check') opts.check = true;
    else if (flag === '--list') opts.list = true;
    else if (flag === '--auto') opts.auto = true;
    else if (flag === '--no-sync') opts.sync = false;
    else if (flag === '--no-open') opts.open = false;
    else if (flag === '--background') opts.background = true;
    else if (flag === '--no-watch') opts.watch = false;
    else if (flag === '--app') opts.app = true;
    else throw new Error(`Unknown option: ${flag}`);
  }
  return opts;
}

function restore(opts: CliOptions): number {
  const { scope, workspace } = opts;
  if (opts.list) {
    const scopes: ActiveScope[] = scope === 'all' ? ['global', 'workspace'] : [scope];
    for (const s of scopes) {
      const backups = listBackupSummaries(s, { workspace });
      console.log(`${s}: ${backups.length} backup(s)`);
      for (const b of backups) console.log(`  ${b.id}  ${b.command}  (${b.paths.length} paths)`);
    }
    return 0;
  }
  if (scope === 'all') throw new Error('Choose what to restore with --scope global or --scope workspace.');
  return runRestore({
    scope,
    workspace,
    ...(opts.id ? { id: opts.id } : {}),
    dryRun: opts.dryRun || opts.diff,
    diff: opts.diff,
    force: opts.force,
  }).exitCode;
}

/** Returned by `runCli` when a command keeps running, such as the watcher, so the process must not exit. */
export const KEEP_RUNNING = -1;

function watch(opts: CliOptions): number {
  const { workspace } = opts;
  const status = (): void => {
    const s = getWatchStatus({ workspace });
    console.log(`The watcher is ${s.running ? `running (process ${s.pid})` : 'not running'}, and ${s.atLogin ? 'starts' : 'does not start'} when you log in.`);
    if (s.lastSync) console.log(`Last sync: ${s.lastSync.at}, ${s.lastSync.changes.length} change(s)${s.lastSync.error ? `, with an error: ${s.lastSync.error}` : ''}`);
    console.log(`Repositories: ${s.workspaces.length > 0 ? s.workspaces.join(', ') : 'none (add one with "onesetup watch add" inside it)'}`);
    console.log(`Log: ${s.log}`);
  };
  switch (opts.subcommand) {
    case 'run':
      runWatchLoop({ workspace, quiet: opts.background });
      if (!opts.background) console.log('Press Ctrl+C to stop.');
      return KEEP_RUNNING;
    case 'start':
      console.log(`The watcher is running in the background (process ${startBackgroundWatcher({ workspace })}).`);
      return 0;
    case 'stop':
      console.log(stopBackgroundWatcher({ workspace }) ? 'Requested the watcher to stop.' : 'The watcher was not running.');
      return 0;
    case 'enable':
      setWatchEnabled(true, { workspace });
      status();
      return 0;
    case 'disable':
      setWatchEnabled(false, { workspace });
      status();
      return 0;
    case 'add':
    case 'remove': {
      const list = setWatchedWorkspace(workspace, opts.subcommand === 'add', { workspace });
      if (opts.subcommand === 'add' && !list.some((w) => w === workspace)) throw new Error(`${workspace} does not use Onesetup yet. Run "onesetup init --scope workspace" in it first.`);
      console.log(`Watched repositories: ${list.length > 0 ? list.join(', ') : 'none'}`);
      return 0;
    }
    case 'status':
      status();
      return 0;
    default:
      throw new Error(`Unknown option "${opts.subcommand}". Use start, stop, status, enable, disable, add, or remove.`);
  }
}

export function runCli(argv: readonly string[] = process.argv.slice(2)): number {
  const opts = parseCliArgs(argv);
  switch (opts.command) {
    case 'help':
      printHelp();
      return 0;
    case 'version':
      console.log(getVersion());
      return 0;
    case 'detect':
      runDetect({ workspace: opts.workspace });
      return 0;
    case 'init':
      runInit({
        scope: opts.scope,
        clientsArg: opts.clientsArg,
        ...(opts.importExisting === undefined ? {} : { importExisting: opts.importExisting }),
        force: opts.force,
        workspace: opts.workspace,
        watch: opts.watch,
      });
      return 0;
    case 'watch':
      return watch(opts);
    case 'memory':
      return runMemory({ workspace: opts.workspace }).exitCode;
    case 'sync':
    case 'check':
      return runSync({
        scope: opts.scope,
        clientsArg: opts.clientsArg,
        check: opts.check,
        dryRun: opts.dryRun || opts.diff,
        diff: opts.diff,
        adopt: opts.adopt,
        workspace: opts.workspace,
      }).exitCode;
    case 'restore':
      return restore(opts);
    case 'doctor':
      return runDoctor({ workspace: opts.workspace }).exitCode;
    case 'audit':
      return runAudit({ scope: opts.scope, workspace: opts.workspace }).exitCode;
    case 'switch': {
      // An agent running this command has no terminal to give away, so tell the person what to run instead.
      const interactive = process.stdin.isTTY && process.stdout.isTTY;
      return runSwitch({
        to: opts.value,
        from: opts.from,
        sync: opts.sync,
        open: opts.open && interactive ? 'here' : 'no',
        session: opts.session,
        dryRun: opts.dryRun || opts.diff,
        diff: opts.diff,
        app: opts.app,
        workspace: opts.workspace,
      }).exitCode;
    }
    case 'handoff':
      if (opts.subcommand === 'auto') {
        if (!['', 'on', 'off', 'status'].includes(opts.value)) throw new Error(`Unknown option "${opts.value}". Use "onesetup handoff auto on" or "onesetup handoff auto off".`);
        const enable = opts.value === 'on' ? true : opts.value === 'off' ? false : undefined;
        runAutoCapture({ ...(enable === undefined ? {} : { enable }), force: opts.force, workspace: opts.workspace });
        return 0;
      }
      if (opts.subcommand === 'sessions') {
        runSessions({ from: opts.from, workspace: opts.workspace });
        return 0;
      }
      runHandoff({
        subcommand: opts.subcommand,
        session: opts.session,
        slug: opts.slug,
        from: opts.from,
        dryRun: opts.dryRun,
        auto: opts.auto,
        workspace: opts.workspace,
      });
      return 0;
    default:
      throw new Error(`Unknown command "${opts.command}". Run "onesetup --help" for usage.`);
  }
}
