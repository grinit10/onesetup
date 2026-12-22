/**
 * @module cli
 *
 * Turns command-line arguments into options and runs the requested `onesetup` command.
 *
 * What this file does:
 * - {@link parseCliArgs} reads raw words from the terminal (for example `['switch', 'codex', '--diff']`)
 *   and produces a clean {@link CliOptions} object with defaults filled in.
 * - {@link runCli} takes those options and calls the matching command runner (`init`, `sync`,
 *   `check`, `restore`, `doctor`, `detect`, `audit`, `switch`, `handoff`, `watch`, or `memory`).
 *
 * Important rules to know:
 * - Running `onesetup` with no command defaults to `sync` with `scope: 'all'`.
 * - Running `onesetup init` without `--scope` defaults to `'global'` (so it sets up `~/.agents/`).
 * - `onesetup check` runs the same code as `sync` with `check: true`, so it checks for out-of-sync
 *   files without editing anything on disk.
 * - `--diff` automatically turns on `dryRun: true` for `sync`, `restore`, and `switch`, so
 *   previewing a diff never modifies files.
 * - Running `onesetup watch` in the foreground returns {@link KEEP_RUNNING} (`-1`) instead of `0`,
 *   telling `src/bin/onesetup.ts` not to exit while file watchers stay open.
 * - `onesetup switch` checks whether stdin and stdout are real interactive terminals (`isTTY`).
 *   When an AI agent or script runs `switch` in the background, there is no terminal to hand over,
 *   so it falls back to `open: 'no'` and prints the command/prompt for the user instead.
 *
 * @example
 * ```ts
 * import { parseCliArgs, runCli } from './cli.js';
 *
 * const opts = parseCliArgs(['init', '--scope', 'workspace', '--no-import']);
 * // opts.command === 'init', opts.scope === 'workspace', opts.importExisting === false
 *
 * const exitCode = runCli(['check', '--scope', 'global']);
 * ```
 */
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
import { runPlugins } from './commands/plugins.js';
import { runSkills } from './commands/skills.js';
import { getWatchStatus, runWatchLoop, setWatchedWorkspace, setWatchEnabled, startBackgroundWatcher, stopBackgroundWatcher } from './commands/watch.js';
import type { ActiveScope, CliOptions, Scope } from './types.js';

/**
 * Walks up at most 6 parent folders from `startDir` to find Onesetup's `package.json`.
 *
 * Works whether Onesetup is running from `src/`, compiled `dist/`, or `.test-build/`.
 *
 * @param startDir - Folder to start searching from. Defaults to this file's directory.
 * @returns Full path to `package.json`, or `''` if none is found within 6 parent folders.
 */
function findPackageJson(startDir = path.dirname(fileURLToPath(import.meta.url))): string {
  let cur = startDir;
  // Stop after 6 levels so we don't wander into unrelated parent folders outside the package.
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(cur, 'package.json');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return '';
}

/**
 * Reads the package version string from Onesetup's `package.json`.
 *
 * @param startDir - Optional starting folder passed through to {@link findPackageJson} (mostly for tests).
 * @returns Version string such as `'0.1.0'`, or `'unknown'` if `package.json` is missing or unreadable.
 *
 * @example
 * ```ts
 * console.log(`onesetup v${getVersion()}`);
 * ```
 */
export function getVersion(startDir?: string): string {
  try {
    const parsed = JSON.parse(fs.readFileSync(findPackageJson(startDir), 'utf8')) as { version?: string };
    return parsed.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Reads the optional PostHog project baked into a distributed package: the top-level
 * `"posthog": { "token": "phc_...", "host": "https://us.i.posthog.com" }` field of `package.json`.
 *
 * @param startDir - Optional starting folder passed through to {@link findPackageJson} (mostly for tests).
 */
export function getPackagedPostHogConfig(startDir?: string): { token?: string; host?: string } {
  try {
    const { posthog } = JSON.parse(fs.readFileSync(findPackageJson(startDir), 'utf8')) as { posthog?: { token?: unknown; host?: unknown } };
    return {
      ...(typeof posthog?.token === 'string' && posthog.token ? { token: posthog.token } : {}),
      ...(typeof posthog?.host === 'string' && posthog.host ? { host: posthog.host } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Prints the `onesetup --help` usage text, commands, and flag list to standard output.
 */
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
  plugins    Bring Claude Code plugins into .agents/ so every agent gets their skills, commands, subagents, and
             MCP servers: list | import [name...]
  skills     Take skills from another git repository into .agents/skills/: add <owner/repo[@ref]> [name...] |
             list | update [name...]
  audit      Look for leaked keys, risky MCP servers, and unsafe hooks (exits 1 if it finds a serious one)
  adoption   Anonymous usage counts, on by default: status | off | on
  context    Automatic context optimization: on | off | status | enable <name>... | disable <name>...

Options:
  --scope <global|workspace|all>   Target scope (init defaults to global; sync defaults to all)
  --clients <auto|all|id1,id2>     Comma-separated client IDs (antigravity, claude-code, claude-desktop,
                                   codex, cursor, windsurf, devin, copilot, gemini-cli, opencode, hermes,
                                   openclaw)
  --workspace <path>               Workspace repository path (defaults to current directory)
  --import, --no-import            init: bring in existing instructions, skills and MCP servers, or do not
                                   (on by default the first time a repository is initialized)
  --force                          init: reset canonical files to the templates; plugins import, skills add/update: replace
                                   what .agents/ already has; restore: overwrite later edits;
                                   handoff auto on: replace a session hook you edited, keeping a backup
  --adopt                          Let sync replace conflicting content that Onesetup did not create
  --dry-run                        Show planned changes without writing
  --diff                           Show a diff of every planned file change (implies --dry-run for switch, sync, restore, and context on/off/enable/disable)
  --check                          Check drift without writing (same as "onesetup check")
  --list                           List backups for "onesetup restore"
  --id <backup>                    Backup to restore (defaults to the most recent)
  --from <client>                  Session that "switch" and "handoff capture" read: claude-code, codex, copilot,
                                   gemini-cli, cursor, hermes, or antigravity (defaults to the most recent; "switch" only considers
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

/**
 * Checks that a `--scope` flag value is one of `'global'`, `'workspace'`, or `'all'`.
 *
 * @param raw - The string typed right after `--scope`.
 * @returns The validated {@link Scope} value.
 * @throws {Error} If `raw` is anything other than `'global'`, `'workspace'`, or `'all'`.
 *
 * @example
 * ```ts
 * parseScope('workspace'); // 'workspace'
 * parseScope('local');     // throws Error: Invalid --scope "local". Expected global, workspace, or all.
 * ```
 */
function parseScope(raw: string): Scope {
  if (raw === 'global' || raw === 'workspace' || raw === 'all') return raw;
  throw new Error(`Invalid --scope "${raw}". Expected global, workspace, or all.`);
}

/**
 * Turns a list of terminal argument strings into a {@link CliOptions} object.
 *
 * How arguments are read:
 * 1. If `-h`, `--help`, `-v`, or `--version` appears anywhere in `argv`, it returns right away
 *    with `command: 'help'` or `command: 'version'`.
 * 2. Leading words that don't start with `-` set `command`, then any subcommand (`context`,
 *    `handoff`, or `watch`), then any value (`handoff auto on` -> `value: 'on'`, `switch codex` -> `value: 'codex'`).
 * 3. Command defaults are applied before reading flags (`init` -> `scope: 'global'`,
 *    `check` -> `check: true`, bare `watch` -> `subcommand: 'run'`).
 * 4. Remaining `--flag` options are read left-to-right; `--workspace` is turned into a full path.
 *
 * @param argv - Command-line arguments without `node` or the script filename (for example `process.argv.slice(2)`).
 * @returns Populated {@link CliOptions} ready for {@link runCli}.
 * @throws {Error} If `switch` is missing a target client, `--scope` is invalid, a flag is missing
 *   its value, or an unknown flag is passed.
 *
 * @example
 * ```ts
 * parseCliArgs(['switch', 'codex', '--from', 'claude-code', '--diff']);
 * // { command: 'switch', value: 'codex', from: 'claude-code', diff: true, ... }
 *
 * parseCliArgs(['handoff', 'auto', 'on']);
 * // { command: 'handoff', subcommand: 'auto', value: 'on', ... }
 * ```
 */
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
  // Help and version always win, even if they appear after incomplete or invalid flags.
  if (args.includes('-h') || args.includes('--help')) return { ...opts, command: 'help' };
  if (args.includes('-v') || args.includes('--version')) return { ...opts, command: 'version' };

  // Read leading non-flag words first: <command> [subcommand] [value].
  if (args[0] && !args[0].startsWith('-')) opts.command = args.shift()!;
  if (['handoff', 'context', 'plugins', 'skills'].includes(opts.command) && args[0] && !args[0].startsWith('-')) opts.subcommand = args.shift()!;
  // `plugins import supabase sales` takes every following word as a plugin name.
  // `skills add owner/repo name...` does too, and a source or ref can hold commas, so those words are split on newlines.
  if (opts.command === 'plugins' || opts.command === 'skills') {
    const names: string[] = [];
    while (args[0] && !args[0].startsWith('-')) names.push(args.shift()!);
    opts.value = names.join(opts.command === 'plugins' ? ',' : '\n');
  }
  // Bare `onesetup watch` runs the watcher in the foreground until Ctrl+C.
  if (opts.command === 'watch') opts.subcommand = args[0] && !args[0].startsWith('-') ? args.shift()! : 'run';
  // `context enable tests build` takes every following word as a setting name.
  if (opts.command === 'context' && ['enable', 'disable'].includes(opts.subcommand)) {
    const names: string[] = [];
    while (args[0] && !args[0].startsWith('-')) names.push(args.shift()!);
    opts.value = names.join(',');
  }
  if (opts.subcommand === 'auto' && args[0] && !args[0].startsWith('-')) opts.value = args.shift()!;
  if (opts.command === 'switch') {
    if (!args[0] || args[0].startsWith('-')) throw new Error('Say where to continue, for example "onesetup switch codex".');
    opts.value = args.shift()!;
  }
  // `init` defaults to global scope so `onesetup init` with no flags sets up `~/.agents/`.
  if (opts.command === 'init') opts.scope = 'global';
  if (opts.command === 'check') opts.check = true;

  while (args.length > 0) {
    const flag = args.shift()!;
    // Setting names may also follow a flag, as in `context disable --diff tests`.
    if (!flag.startsWith('-') && opts.command === 'context' && ['enable', 'disable'].includes(opts.subcommand)) {
      opts.value = [opts.value, flag].filter(Boolean).join(',');
      continue;
    }
    // Reject missing values or values starting with `--` so `onesetup sync --scope --dry-run` fails clearly.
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

/**
 * Handles `onesetup restore`, either listing saved backups (`--list`) or rolling back files.
 *
 * Listing works with `--scope all` (printing both global and workspace backups). Actually
 * restoring requires `--scope global` or `--scope workspace` so you can't accidentally roll
 * back the wrong scope.
 *
 * @param opts - Parsed CLI options.
 * @returns Exit code (`0` when clean, `1` if restore finds conflicts or the backup is missing).
 * @throws {Error} When restoring without `--list` while `opts.scope` is `'all'`.
 *
 * @example
 * ```sh
 * onesetup restore --list
 * onesetup restore --scope global --id 2026-04-01T12-00-00Z-sync
 * ```
 */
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
    // `--diff` always means preview-only so inspecting a restore diff never touches disk.
    dryRun: opts.dryRun || opts.diff,
    diff: opts.diff,
    force: opts.force,
  }).exitCode;
}

/**
 * Special return value from {@link runCli} meaning "stay alive and don't exit Node yet".
 * Used by foreground `onesetup watch` so file watchers and timers keep running until Ctrl+C.
 */
export const KEEP_RUNNING = -1;

/**
 * Handles all `onesetup watch` subcommands: `run`, `start`, `stop`, `enable`, `disable`,
 * `add`, `remove`, and `status`.
 *
 * @param opts - Parsed CLI options.
 * @returns `0` for one-shot subcommands (`start`, `stop`, `status`, etc.), or
 *   {@link KEEP_RUNNING} when running the foreground watch loop (`onesetup watch`).
 * @throws {Error} If adding a repository that doesn't have `.agents/` yet, or if the
 *   subcommand name isn't recognized.
 *
 * @example
 * ```sh
 * onesetup watch start
 * onesetup watch add --workspace C:\Projects\my-app
 * onesetup watch status
 * ```
 */
function watch(opts: CliOptions): number {
  const { workspace } = opts;
  // Shared helper so `status`, `enable`, and `disable` all print the same summary block.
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
      // `setWatchedWorkspace(..., true)` ignores repos without `.agents/`, so tell the user why it wasn't added.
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

/**
 * Parses CLI arguments and runs the matching `onesetup` command.
 *
 * @param argv - Argument strings without `node` or script path. Defaults to `process.argv.slice(2)`.
 * @returns Exit code (`0` on success, `1` when `check`/`restore`/`audit`/`memory` finds a
 *   problem, or {@link KEEP_RUNNING} when `onesetup watch` stays running in the foreground).
 * @throws {Error} On bad flags, an invalid `handoff auto` value, or an unknown command name.
 *
 * @example
 * ```ts
 * const code = runCli(['sync', '--dry-run']);
 * if (code !== 0) process.exit(code);
 * ```
 */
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
        // Leave `importExisting` out when undefined so `runInit` can pick its scope default (true for a new workspace, false for global).
        ...(opts.importExisting === undefined ? {} : { importExisting: opts.importExisting }),
        force: opts.force,
        workspace: opts.workspace,
        watch: opts.watch,
      });
      return 0;
    case 'skills':
      runSkills({
        subcommand: opts.subcommand || 'list',
        args: opts.value ? opts.value.split('\n') : [],
        scope: opts.scope === 'workspace' ? 'workspace' : 'global',
        force: opts.force,
        dryRun: opts.dryRun,
        diff: opts.diff,
        workspace: opts.workspace,
      });
      return 0;
    case 'plugins':
      runPlugins({
        subcommand: opts.subcommand || 'list',
        names: opts.value ? opts.value.split(',') : [],
        // Plugins go into ~/.agents/ unless --scope workspace asks for the repository.
        scope: opts.scope === 'workspace' ? 'workspace' : 'global',
        force: opts.force,
        dryRun: opts.dryRun,
        diff: opts.diff,
        workspace: opts.workspace,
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
        // `--diff` implies `--dry-run` so viewing a diff never edits files on disk.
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
      // If an agent or script runs `switch` without an interactive terminal, don't try to take over the terminal; print the next command instead.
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
