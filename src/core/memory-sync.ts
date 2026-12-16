/**
 * @module core/memory-sync
 *
 * Connects Onesetup's central memory files (`~/.agents/memory/`, `~/.agents/USER.md`, and per-repo
 * `.agents/memory/local/MEMORY.md`) to every enabled AI agent's memory location during a sync.
 *
 * How it fits into Onesetup:
 * - Finds all active agent memory stores for Hermes Agent (including named profiles), OpenClaw
 *   (`MEMORY.md`, `USER.md`, and `memory/YYYY-MM-DD*.md` daily notes), Antigravity/Gemini CLI
 *   (`## Gemini Added Memories` inside `GEMINI.md`), and Claude Code's per-repo memory folder.
 * - Reads Hermes's `memory_char_limit` and `user_char_limit` from each profile's `config.yaml` so
 *   Onesetup never overflows Hermes's character cap.
 * - Hands the documents to {@link planMemory} to merge and schedule writes, and stores Gemini's projected
 *   entries on `ctx.memory.gemini` so the Antigravity/Gemini CLI adapters can embed them when writing `GEMINI.md`.
 * - Adds a `.gitignore` (`*\n`) to `.agents/memory/local/` so personal repo memories stay out of git.
 *
 * Safety rules:
 * - If Antigravity and Gemini CLI point to the same `GEMINI.md` file on disk, only one Gemini store is
 *   registered so the same section is not merged twice.
 * - Onesetup only syncs `## Gemini Added Memories` when it already owns `GEMINI.md` (or `--adopt` is set),
 *   so it never overwrites a hand-written `GEMINI.md`.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ClientId, ClientPathsMap, MemoryTargetId, SyncContext } from '../types.js';
import { isGeneratedByOnesetup, isInitialized } from './canonical.js';
import { isDirectory, isSameLocation } from './fs-utils.js';
import {
  claudeMemoryStore,
  claudeProjectDirs,
  dailyNoteNames,
  fileStore,
  GEMINI_MEMORY_HEADING,
  listCodec,
  planMemory,
  project,
  readMarkdownSection,
  sectionCodec,
  type MemoryDocument,
  type MemoryStore,
} from './memory.js';
import { assertResolvesInside, type Plan } from './plan.js';
import { profilePath } from './profile.js';
import { readYamlScalar } from './yaml.js';

/**
 * Returns the path where global memory sync history is stored (`~/.agents/.state/memory-sync.json`).
 *
 * @param globalRoot - Path to the canonical `~/.agents` folder.
 * @returns Full path to `memory-sync.json`.
 */
export function memoryStatePath(globalRoot: string): string {
  return path.join(globalRoot, '.state', 'memory-sync.json');
}

/**
 * Returns the file paths used for personal per-repository memory (`<ws>/.agents/memory/local/`).
 * Keeping both `MEMORY.md` and `.memory-sync.json` behind a local `.gitignore` ensures personal notes
 * are never committed to the repository.
 *
 * @param workspaceRoot - Path to `<workspace>/.agents`.
 * @returns Paths for `memory` (`MEMORY.md`), `state` (`.memory-sync.json`), and `ignore` (`.gitignore`).
 */
export function projectMemoryPaths(workspaceRoot: string): { memory: string; state: string; ignore: string } {
  const local = path.join(workspaceRoot, 'memory', 'local');
  return { memory: path.join(local, 'MEMORY.md'), state: path.join(local, '.memory-sync.json'), ignore: path.join(local, '.gitignore') };
}

/** Default Hermes character caps used when `config.yaml` does not specify `memory_char_limit` or `user_char_limit`. */
const HERMES_LIMITS = { memory: 2200, user: 1375 } as const;

/** Location and display details for either the main Hermes installation or one named Hermes profile. */
interface HermesHome {
  /** Store ID used in sync state (`'hermes'` or `'hermes:<profile>'`). */
  id: string;
  /** Friendly label shown in plan logs (`'Hermes'` or `'Hermes profile <name>'`). */
  label: string;
  /** Root folder of this Hermes home or profile. */
  dir: string;
  /** Path to `config.yaml` where character limits may be set. */
  config: string;
}

/**
 * Finds the main Hermes directory plus any named profiles under `paths.hermes.global.profiles`.
 * Only directories that already have a `memories/` folder are returned so unused profiles are skipped.
 *
 * @param paths - Resolved client paths map.
 * @returns List of initialized {@link HermesHome} descriptors.
 */
function hermesHomes(paths: ClientPathsMap): HermesHome[] {
  const p = paths.hermes.global;
  const homes: HermesHome[] = [{ id: 'hermes', label: 'Hermes', dir: p.home, config: p.config }];
  if (isDirectory(p.profiles)) {
    for (const e of fs.readdirSync(p.profiles, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const dir = path.join(p.profiles, e.name);
      homes.push({ id: `hermes:${e.name}`, label: `Hermes profile ${e.name}`, dir, config: path.join(dir, 'config.yaml') });
    }
  }
  return homes.filter((h) => isDirectory(path.join(h.dir, 'memories')));
}

/**
 * Reads `memory.memory_char_limit` or `memory.user_char_limit` from a Hermes `config.yaml`,
 * falling back to {@link HERMES_LIMITS} if the setting is missing or invalid.
 *
 * @param plan - Active {@link Plan} used to read `home.config`.
 * @param home - Hermes home or profile descriptor.
 * @param key - `'memory'` for `MEMORY.md` limit or `'user'` for `USER.md` limit.
 * @returns Positive character limit for that file.
 */
function hermesLimit(plan: Plan, home: HermesHome, key: 'memory' | 'user'): number {
  const value = readYamlScalar(plan.read(home.config), home.config, ['memory', key === 'memory' ? 'memory_char_limit' : 'user_char_limit']);
  return typeof value === 'number' && value > 0 ? value : HERMES_LIMITS[key];
}

/**
 * Checks whether a memory target is enabled in `config.json` and at least one of its client adapters
 * is running in the current sync.
 *
 * @param ctx - Active sync context.
 * @param adapters - Client IDs enabled for this sync pass.
 * @param target - Memory target ID (for example, `'gemini'` or `'hermes'`).
 * @param clients - Client IDs that back `target` (for example, `['antigravity', 'gemini-cli']` for `'gemini'`).
 * @returns `true` if `target` should be synced.
 */
function targetOn(ctx: SyncContext, adapters: readonly ClientId[], target: MemoryTargetId, clients: readonly ClientId[]): boolean {
  return ctx.canonical.config.memory.targets[target] && clients.some((c) => adapters.includes(c));
}

/**
 * Creates a read-only {@link MemoryStore} for the `## Gemini Added Memories` section inside a `GEMINI.md` file.
 * It has no `write` callback because the Antigravity / Gemini CLI adapters write the full `GEMINI.md` file
 * later using `ctx.memory.gemini`.
 *
 * @param ctx - Active sync context.
 * @param file - Path to `GEMINI.md`.
 * @param id - Store ID (`'gemini'` or `'gemini-cli'`).
 * @returns Store descriptor, or `null` if `GEMINI.md` is not managed by Onesetup.
 */
function geminiStore(ctx: SyncContext, file: string, id: string): MemoryStore | null {
  const current = ctx.io.read(file);
  if (!ctx.canonical.rulesContent) return null;
  if (current !== null && !isGeneratedByOnesetup(current) && !ctx.adopt) return null;
  const section = readMarkdownSection(current, GEMINI_MEMORY_HEADING);
  return {
    id,
    label: 'Gemini memory in GEMINI.md',
    path: file,
    codec: listCodec,
    // A file without the section has never held it; the next write adds it.
    entries: current === null ? null : listCodec.parse(section ?? ''),
    canCreate: true,
  };
}

/**
 * Plans memory synchronization for the global scope (`MEMORY.md`, `USER.md`, and OpenClaw daily notes),
 * plus the current repository's personal Claude Code memory when running inside an initialized workspace.
 *
 * @example
 * // During `onesetup sync` inside a repo with `.agents/`, this syncs:
 * // 1. `~/.agents/memory/MEMORY.md` <-> Hermes, OpenClaw, Gemini/Antigravity
 * // 2. `~/.agents/USER.md` <-> Hermes, OpenClaw
 * // 3. `~/.agents/memory/daily/*.md` <-> OpenClaw `memory/*.md`
 * // 4. `<repo>/.agents/memory/local/MEMORY.md` <-> `~/.claude/projects/<repo-slug>/memory/`
 *
 * @param ctx - Global {@link SyncContext} whose `io` plan collects changes and whose `memory.gemini` receives projected Gemini entries.
 * @param adapters - Client IDs active in this global sync.
 * @param workspace - Current working directory info; when `isHome` is `false`, per-repo Claude Code memory is checked too.
 * @returns Warning notes (for example, if Hermes could not fit all entries within its character cap).
 */
export function planGlobalMemory(ctx: SyncContext, adapters: readonly ClientId[], workspace: { root: string; isHome: boolean }): string[] {
  ctx.memory.gemini = null;
  if (!ctx.canonical.config.memory.sync) return [];
  const { paths, io: plan } = ctx;
  const root = ctx.canonical.root;
  const oc = paths.openclaw.global;
  const hermes = targetOn(ctx, adapters, 'hermes', ['hermes']) ? hermesHomes(paths) : [];
  const openclaw = targetOn(ctx, adapters, 'openclaw', ['openclaw']) && isDirectory(oc.workspace);
  const antigravityRules = paths.antigravity.global.rules;
  const geminiRules = paths['gemini-cli'].global.rules;
  // Antigravity and Gemini CLI both target `~/.gemini/GEMINI.md` by default unless `GEMINI_CLI_HOME` overrides it.
  const sameGeminiFile = isSameLocation(antigravityRules, geminiRules);
  const gemini = [
    targetOn(ctx, adapters, 'gemini', sameGeminiFile ? ['antigravity', 'gemini-cli'] : ['antigravity'])
      ? geminiStore(ctx, antigravityRules, 'gemini')
      : null,
    !sameGeminiFile && targetOn(ctx, adapters, 'gemini', ['gemini-cli'])
      ? geminiStore(ctx, geminiRules, 'gemini-cli')
      : null,
  ].filter((store) => store !== null);

  const canonical = (file: string, label: string, title: string): MemoryStore => fileStore(plan, { id: 'canonical', label, path: file, canCreate: true, title });
  const memory: MemoryDocument = {
    id: 'memory',
    label: 'MEMORY.md',
    stores: [
      canonical(path.join(root, 'memory', 'MEMORY.md'), '~/.agents/memory/MEMORY.md', '# Global Agent Memory'),
      ...hermes.map((h) =>
        fileStore(plan, { id: h.id, label: `${h.label} MEMORY.md`, path: path.join(h.dir, 'memories', 'MEMORY.md'), codec: sectionCodec, limit: hermesLimit(plan, h, 'memory'), canCreate: true })
      ),
      ...(openclaw ? [fileStore(plan, { id: 'openclaw', label: 'OpenClaw MEMORY.md', path: oc.memory, canCreate: true })] : []),
      ...gemini,
    ],
  };
  const user: MemoryDocument = {
    id: 'user',
    label: 'USER.md',
    stores: [
      canonical(profilePath(root, 'user'), '~/.agents/USER.md', '# User'),
      ...hermes.map((h) =>
        fileStore(plan, { id: h.id, label: `${h.label} USER.md`, path: path.join(h.dir, 'memories', 'USER.md'), codec: sectionCodec, limit: hermesLimit(plan, h, 'user'), canCreate: true })
      ),
      ...(openclaw ? [fileStore(plan, { id: 'openclaw', label: 'OpenClaw USER.md', path: oc.user, canCreate: true })] : []),
    ],
  };
  const dailyDir = path.join(root, 'memory', 'daily');
  const daily: MemoryDocument[] = openclaw
    ? dailyNoteNames(dailyDir, oc.daily).map((name) => ({
        id: `daily/${name}`,
        label: `daily note ${name}`,
        stores: [
          canonical(path.join(dailyDir, name), `~/.agents/memory/daily/${name}`, `# ${name.replace(/\.md$/, '')}`),
          fileStore(plan, { id: 'openclaw', label: `OpenClaw memory/${name}`, path: path.join(oc.daily, name), canCreate: true }),
        ],
      }))
    : [];

  // Only documents with at least one external agent store alongside the canonical copy need syncing.
  const docs = [memory, user, ...daily].filter((d) => d.stores.length > 1);
  const result = planMemory(plan, memoryStatePath(root), docs);
  const merged = result.merged.get('memory');
  if (gemini[0]) ctx.memory.gemini = project(gemini[0], merged!).kept;

  const notes = [...result.notes];
  if (!workspace.isHome && targetOn(ctx, adapters, 'claude-code', ['claude-code'])) notes.push(...planProjectMemory(ctx, workspace.root));
  return notes;
}

/**
 * Syncs Claude Code's automatic per-repository memory folder with `<repo>/.agents/memory/local/MEMORY.md`.
 * Does nothing if the repo has not been initialized with `.agents/` or has no Claude Code memory folder yet.
 *
 * @param ctx - Active sync context.
 * @param repo - Absolute path of the repository root.
 * @returns Notes produced by {@link planMemory}.
 */
function planProjectMemory(ctx: SyncContext, repo: string): string[] {
  const workspaceRoot = ctx.paths.canonical.workspaceRoot;
  if (!isInitialized(workspaceRoot)) return [];
  const claudeHome = path.dirname(ctx.paths['claude-code'].global.settings);
  const dirs = claudeProjectDirs(claudeHome, repo);
  if (dirs.length === 0) return [];
  const { memory, state, ignore } = projectMemoryPaths(workspaceRoot);
  // Global plans have no workspace boundary, so enforce repo containment explicitly before reading or writing local repo memory.
  assertResolvesInside(memory, repo);
  assertResolvesInside(state, repo);
  assertResolvesInside(ignore, repo);
  const stores: MemoryStore[] = [
    fileStore(ctx.io, { id: 'canonical', label: '.agents/memory/local/MEMORY.md', path: memory, canCreate: true, title: '# Project Memory' }),
    ...dirs.map((dir) => {
      const project = path.basename(path.dirname(dir));
      return claudeMemoryStore(ctx.io, { id: `claude-code:${project}`, label: `Claude Code memory (${project})`, dir });
    }),
  ];
  const result = planMemory(ctx.io, state, [{ id: 'project', label: 'project memory', stores }]);
  // Personal notes about a repository are not for its git history.
  if (result.merged.get('project')!.length > 0 && ctx.io.read(ignore) === null) {
    ctx.io.writeText(ignore, '*\n', '.agents/memory/local/.gitignore', { silent: true });
  }
  return result.notes;
}
