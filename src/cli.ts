import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDetect } from './commands/detect.js';
import { runDoctor } from './commands/doctor.js';
import { runHandoff } from './commands/handoff.js';
import { runInit } from './commands/init.js';
import { runSync } from './commands/sync.js';
import type { CliOptions, Scope } from './types.js';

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
    const pkgPath = findPackageJson();
    if (!pkgPath) return '0.1.0';
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    return parsed.version || '0.1.0';
  } catch {
    return '0.1.0';
  }
}

function printHelp(): void {
  console.log(`braid v${getVersion()} — Weave rules, skills, MCP servers, hooks, subagents & handoff memory across AI coding agents.

Usage:
  braid <command> [options]

Commands:
  init       Scaffold ~/.agents/ and/or <repo>/.agents/ (use --import to migrate existing skills & MCPs)
  sync       Sync canonical config into selected AI clients (default command)
  check      Check for drift without modifying files (exits 1 if out of sync)
  doctor     Validate canonical configs, JSON/TOML files, and symlink/junction links
  detect     Detect installed AI coding clients and show resolved config paths
  handoff    Manage cross-agent handoff memory: status | init | archive

Options:
  --scope <global|workspace|all>   Target scope (init defaults to global; sync defaults to all)
  --clients <auto|all|id1,id2>     Comma-separated client IDs (antigravity, claude-code, claude-desktop,
                                   codex, cursor, windsurf, copilot, gemini-cli, opencode)
  --workspace <path>               Workspace repository path (defaults to current directory)
  --import                         Import existing skills and MCP servers during init
  --force                          Overwrite existing canonical files during init
  --dry-run                        Show planned changes without writing
  --check                          Check drift without writing (same as "braid check")
  --slug <name>                    Slug name for "braid handoff archive"
  -h, --help                       Show this help message
  -v, --version                    Show version
`);
}

function parseScope(raw: string | undefined, fallback: Scope): Scope {
  if (raw === 'global' || raw === 'workspace' || raw === 'all') return raw;
  throw new Error(`Invalid --scope "${raw ?? ''}". Expected global, workspace, or all.`);
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  const args = [...argv];
  if (args.includes('-h') || args.includes('--help')) {
    return {
      command: 'help',
      subcommand: 'status',
      scope: 'all',
      clientsArg: '',
      workspace: process.cwd(),
      importExisting: false,
      force: false,
      dryRun: false,
      check: false,
      slug: 'session',
    };
  }
  if (args.includes('-v') || args.includes('--version')) {
    return {
      command: 'version',
      subcommand: 'status',
      scope: 'all',
      clientsArg: '',
      workspace: process.cwd(),
      importExisting: false,
      force: false,
      dryRun: false,
      check: false,
      slug: 'session',
    };
  }

  let command = 'sync';
  if (args[0] && !args[0].startsWith('-')) {
    command = args.shift() ?? 'sync';
  }
  let subcommand = 'status';
  if (command === 'handoff' && args[0] && !args[0].startsWith('-')) {
    subcommand = args.shift() ?? 'status';
  }

  const opts: CliOptions = {
    command,
    subcommand,
    scope: command === 'init' ? 'global' : 'all',
    clientsArg: '',
    workspace: process.cwd(),
    importExisting: false,
    force: false,
    dryRun: false,
    check: command === 'check',
    slug: 'session',
  };

  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--scope') {
      opts.scope = parseScope(args[++i], opts.scope);
    } else if (a === '--clients') {
      opts.clientsArg = args[++i] ?? '';
    } else if (a === '--workspace') {
      opts.workspace = path.resolve(args[++i] ?? process.cwd());
    } else if (a === '--import') {
      opts.importExisting = true;
    } else if (a === '--force') {
      opts.force = true;
    } else if (a === '--dry-run') {
      opts.dryRun = true;
    } else if (a === '--check') {
      opts.check = true;
    } else if (a === '--slug') {
      opts.slug = args[++i] ?? 'session';
    } else {
      throw new Error(`Unknown option: ${a ?? ''}`);
    }
  }
  return opts;
}

export function runCli(argv: readonly string[] = process.argv.slice(2)): number {
  const opts = parseCliArgs(argv);
  if (opts.command === 'help') {
    printHelp();
    return 0;
  }
  if (opts.command === 'version') {
    console.log(getVersion());
    return 0;
  }
  if (opts.command === 'detect') {
    runDetect({ workspace: opts.workspace });
    return 0;
  }
  if (opts.command === 'init') {
    runInit({
      scope: opts.scope,
      clientsArg: opts.clientsArg,
      importExisting: opts.importExisting,
      force: opts.force,
      workspace: opts.workspace,
    });
    return 0;
  }
  if (opts.command === 'sync' || opts.command === 'check') {
    const res = runSync({
      scope: opts.scope,
      clientsArg: opts.clientsArg,
      check: opts.check,
      dryRun: opts.dryRun,
      workspace: opts.workspace,
    });
    return res.exitCode;
  }
  if (opts.command === 'doctor') {
    const res = runDoctor({ workspace: opts.workspace });
    return res.exitCode;
  }
  if (opts.command === 'handoff') {
    runHandoff({
      subcommand: opts.subcommand,
      slug: opts.slug,
      workspace: opts.workspace,
    });
    return 0;
  }
  throw new Error(`Unknown command "${opts.command}". Run "braid --help" for usage.`);
}
