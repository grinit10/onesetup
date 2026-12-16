/**
 * `onesetup memory` — lists every place AI agents store memory on this computer (canonical files in
 * `~/.agents/` and `<repo>/.agents/`, synced files in Hermes, OpenClaw, Gemini/Antigravity, and
 * Claude Code, agent-only databases like Codex `memories.sqlite`, and cloud-only accounts) and shows
 * whether each synced store is currently in step.
 *
 * Safety rules:
 * - Strictly read-only: uses a dry-run sync (`check: true`) to detect out-of-step locations without
 *   modifying any file.
 *
 * @example
 * ```ts
 * const status = runMemory({ workspace: '/path/to/repo' });
 * const outOfStep = status.locations.filter((l) => l.inSync === false);
 * ```
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInitialized, loadCanonicalRoot } from '../core/canonical.js';
import { errorMessage, isDirectory, isSameLocation, readTextIfFile } from '../core/fs-utils.js';
import { claudeProjectDirs, dailyNoteNames, GEMINI_MEMORY_HEADING, parseMarkdown, readMarkdownSection, sectionCodec } from '../core/memory.js';
import { projectMemoryPaths } from '../core/memory-sync.js';
import { getClientPaths } from '../core/paths.js';
import { PROFILE_FILES, PROFILE_IDS } from '../core/profile.js';
import { withDb } from '../core/sqlite.js';
import type { MemoryLocation, MemoryOptions, MemoryResult, MemoryTargetId } from '../types.js';
import { planScope } from './sync.js';

/**
 * Count memory entries in a Markdown file according to its client format:
 * - `'sections'`: Hermes `##` heading blocks
 * - `'gemini'`: list items under the `Gemini Added Memories` heading
 * - `'markdown'`: non-heading, non-comment Markdown entries
 *
 * @returns Entry count, or `null` if the file does not exist.
 */
function count(file: string, kind: 'markdown' | 'sections' | 'gemini'): number | null {
  const text = readTextIfFile(file);
  if (text === null) return null;
  if (kind === 'sections') return sectionCodec.parse(text).length;
  if (kind === 'gemini') return parseMarkdown(readMarkdownSection(text, GEMINI_MEMORY_HEADING) ?? '').filter((e) => e.kind === 'item').length;
  return parseMarkdown(text).filter((e) => e.kind !== 'heading' && e.kind !== 'comment').length;
}

/** Count topic Markdown files inside a Claude Code project memory folder (excluding `MEMORY.md`). */
const mdFiles = (dir: string): number => fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md').length;

/**
 * Inspect every place an agent keeps memory on this computer, and whether Onesetup keeps it in step.
 * Stores that only the agent itself can write, or that live in the cloud, are listed too so nothing is a surprise.
 *
 * @param options - Optional path overrides (`home`, `platform`, `env`, `workspace`) and `quiet` flag.
 * @returns Discovered memory locations, initialization status, any sync-check error, and exit code (`0` or `1`).
 */
export function runMemory({ home = os.homedir(), platform = process.platform, env = process.env, workspace = process.cwd(), quiet = false }: MemoryOptions = {}): MemoryResult {
  const paths = getClientPaths({ home, platform, env, workspace });
  const root = paths.canonical.globalRoot;
  const initialized = isInitialized(root);
  const settings = initialized ? loadCanonicalRoot(root, 'global').config.memory : null;
  const on = (target: MemoryTargetId): boolean => settings !== null && settings.sync && settings.targets[target];

  // What a sync would change now. A location with nothing to change is in step.
  let pending: string[] = [];
  let problem: string | null = null;
  if (initialized) {
    try {
      pending = planScope('global', { home, platform, env, workspace, clientsArg: '', check: true, adopt: false, command: 'check' }).plan.messages;
    } catch (err) {
      problem = errorMessage(err);
    }
  }
  const inStep = (file: string): boolean => !pending.some((m) => m.includes(file));

  const locations: MemoryLocation[] = [];
  const add = (l: Omit<MemoryLocation, 'inSync'> & { inSync?: boolean | null }): void => {
    locations.push({ ...l, inSync: l.inSync ?? (l.mode === 'synced' && l.exists ? inStep(l.path) : null) });
  };

  add({ agent: 'Onesetup', label: 'Shared memory', path: path.join(root, 'memory', 'MEMORY.md'), mode: 'canonical', exists: fs.existsSync(path.join(root, 'memory', 'MEMORY.md')), entries: count(path.join(root, 'memory', 'MEMORY.md'), 'markdown') });
  for (const id of PROFILE_IDS) {
    const file = path.join(root, PROFILE_FILES[id]);
    add({ agent: 'Onesetup', label: PROFILE_FILES[id], path: file, mode: 'canonical', exists: fs.existsSync(file), entries: count(file, 'markdown') });
  }
  const dailyDir = path.join(root, 'memory', 'daily');
  add({ agent: 'Onesetup', label: 'Daily notes', path: dailyDir, mode: 'canonical', exists: fs.existsSync(dailyDir), entries: dailyNoteNames(dailyDir).length });

  const hermes = paths.hermes.global;
  for (const [label, file] of [['MEMORY.md', hermes.memory], ['USER.md', hermes.user]] as const) {
    add({ agent: 'Hermes Agent', label, path: file, mode: on('hermes') ? 'synced' : 'off', exists: fs.existsSync(file), entries: count(file, 'sections') });
  }
  add({ agent: 'Hermes Agent', label: 'Session search (state.db)', path: hermes.stateDb, mode: 'agent-only', exists: fs.existsSync(hermes.stateDb), entries: null, note: 'Hermes searches its past sessions itself. Onesetup reads them only to continue work.' });

  const oc = paths.openclaw.global;
  for (const [label, file] of [['MEMORY.md', oc.memory], ['USER.md', oc.user]] as const) {
    add({ agent: 'OpenClaw', label, path: file, mode: on('openclaw') ? 'synced' : 'off', exists: fs.existsSync(file), entries: count(file, 'markdown') });
  }
  add({ agent: 'OpenClaw', label: 'Daily notes (memory/)', path: oc.daily, mode: on('openclaw') ? 'synced' : 'off', exists: fs.existsSync(oc.daily), entries: dailyNoteNames(oc.daily).length, inSync: on('openclaw') ? !pending.some((m) => m.includes(oc.daily)) : null });

  const gemini = paths.antigravity.global.rules;
  const geminiCli = paths['gemini-cli'].global.rules;
  const geminiLocations: [string, string][] = isSameLocation(gemini, geminiCli)
    ? [['Gemini CLI / Antigravity', gemini]]
    : [['Antigravity', gemini], ['Gemini CLI', geminiCli]];
  for (const [agent, file] of geminiLocations) {
    add({ agent, label: 'Gemini Added Memories', path: file, mode: on('gemini') ? 'synced' : 'off', exists: fs.existsSync(file), entries: count(file, 'gemini') });
  }
  const knowledge = path.join(home, '.gemini', 'antigravity', 'knowledge');
  add({ agent: 'Antigravity', label: 'Knowledge items', path: knowledge, mode: 'agent-only', exists: fs.existsSync(knowledge), entries: isDirectory(knowledge) ? fs.readdirSync(knowledge).filter((f) => !f.endsWith('.lock')).length : null, note: 'Antigravity writes these itself, in its own format.' });

  const claudeHome = path.dirname(paths['claude-code'].global.settings);
  const projects = path.join(claudeHome, 'projects');
  const repoDirs = isSameLocation(workspace, home) ? [] : claudeProjectDirs(claudeHome, workspace);
  const repoInitialized = isInitialized(paths.canonical.workspaceRoot);
  for (const dir of repoDirs) {
    add({
      agent: 'Claude Code',
      label: `Automatic memory of this repository`,
      path: dir,
      mode: on('claude-code') && repoInitialized ? 'synced' : 'off',
      exists: true,
      entries: mdFiles(dir),
      ...(repoInitialized ? {} : { note: 'Kept in step once this repository uses Onesetup ("onesetup init --scope workspace").' }),
    });
  }
  if (repoInitialized && !isSameLocation(workspace, home)) {
    const file = projectMemoryPaths(paths.canonical.workspaceRoot).memory;
    add({ agent: 'Onesetup', label: 'Memory of this repository', path: file, mode: 'canonical', exists: fs.existsSync(file), entries: count(file, 'markdown') });
  }
  const others = isDirectory(projects)
    ? fs.readdirSync(projects).filter((name) => isDirectory(path.join(projects, name, 'memory')) && !repoDirs.some((d) => path.basename(path.dirname(d)) === name))
    : [];
  if (others.length > 0) {
    add({ agent: 'Claude Code', label: `Automatic memory of ${others.length} other repositor${others.length === 1 ? 'y' : 'ies'}`, path: projects, mode: 'per-repository', exists: true, entries: others.reduce((n, name) => n + mdFiles(path.join(projects, name, 'memory')), 0), note: 'Each is kept in step when you sync or watch inside that repository.' });
  }

  const codexHome = path.dirname(paths.codex.global.configToml);
  const codexDb = isDirectory(codexHome) ? fs.readdirSync(codexHome).find((f) => /^memories(?:_\d+)?\.sqlite$/.test(f)) : undefined;
  if (codexDb) {
    const file = path.join(codexHome, codexDb);
    const rows = withDb(file, null as number | null, (db) => {
      const row = db.prepare('select count(*) as n from stage1_outputs').get() as { n: number };
      return Number(row.n);
    });
    add({ agent: 'Codex', label: 'Memories', path: file, mode: 'agent-only', exists: true, entries: rows, note: 'Codex builds these from its own sessions and keeps them in a database.' });
  }
  add({ agent: 'Claude Desktop, ChatGPT, Cursor', label: 'Memory in your account', path: '', mode: 'cloud', exists: false, entries: null, note: 'Kept online by the provider, so no program on this computer can read or change it.' });

  const result: MemoryResult = { locations, initialized, problem, exitCode: problem ? 1 : 0 };
  if (!quiet) printMemory(result);
  return result;
}

/** Format and print the human-readable memory inventory grouped by agent name. */
function printMemory({ locations, initialized, problem }: MemoryResult): void {
  if (!initialized) console.log('There is no ~/.agents/ yet, so nothing is kept in step. Run "onesetup init --scope global".\n');
  const mode: Record<MemoryLocation['mode'], string> = {
    canonical: 'source',
    synced: 'synced',
    off: 'not synced',
    'agent-only': 'agent only',
    'per-repository': 'per repository',
    cloud: 'online',
  };
  let agent = '';
  for (const l of locations) {
    if (l.agent !== agent) {
      agent = l.agent;
      console.log(`\n${agent}`);
    }
    const state = l.inSync === null ? '' : l.inSync ? ', in step' : ', OUT OF STEP';
    const size = l.entries === null ? '' : `, ${l.entries} entr${l.entries === 1 ? 'y' : 'ies'}`;
    console.log(`  ${l.label}: ${l.exists || l.mode === 'cloud' ? mode[l.mode] : 'not there'}${size}${state}`);
    if (l.path) console.log(`    ${l.path}`);
    if (l.note) console.log(`    ${l.note}`);
  }
  if (problem) console.error(`\nCould not check what a sync would change: ${problem}`);
  if (locations.some((l) => l.inSync === false)) console.log('\nRun "onesetup sync --scope global" to bring them in step, or "onesetup watch enable" to keep them so.');
}
