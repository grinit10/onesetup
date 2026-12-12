import fs from 'node:fs';
import path from 'node:path';
import type { ClientId, ClientPathsMap, MemoryTargetId, SyncContext } from '../types.js';
import { isGeneratedByOnesetup } from '../adapters/_helpers.js';
import { isInitialized } from './canonical.js';
import { isSameLocation } from './fs-utils.js';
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
import type { Plan } from './plan.js';
import { profilePath } from './profile.js';
import { readYamlScalar } from './yaml.js';

/** Where the memory sync keeps what it knows about each store between runs. */
export function memoryStatePath(globalRoot: string): string {
  return path.join(globalRoot, '.state', 'memory-sync.json');
}

/** A repository's own memory, beside the handoff note, and the record of its sync. Both stay out of git. */
export function projectMemoryPaths(workspaceRoot: string): { memory: string; state: string; ignore: string } {
  const local = path.join(workspaceRoot, 'memory', 'local');
  return { memory: path.join(local, 'MEMORY.md'), state: path.join(local, '.memory-sync.json'), ignore: path.join(local, '.gitignore') };
}

/** Hermes's default limits, used when its config.yaml does not set them. */
const HERMES_LIMITS = { memory: 2200, user: 1375 } as const;

interface HermesHome {
  id: string;
  label: string;
  dir: string;
  config: string;
}

/** The default Hermes home and every profile in it. Each profile has memory of its own. */
function hermesHomes(paths: ClientPathsMap): HermesHome[] {
  const p = paths.hermes.global;
  const homes: HermesHome[] = [{ id: 'hermes', label: 'Hermes', dir: p.home, config: p.config }];
  if (fs.existsSync(p.profiles)) {
    for (const e of fs.readdirSync(p.profiles, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const dir = path.join(p.profiles, e.name);
      homes.push({ id: `hermes:${e.name}`, label: `Hermes profile ${e.name}`, dir, config: path.join(dir, 'config.yaml') });
    }
  }
  return homes.filter((h) => fs.existsSync(path.join(h.dir, 'memories')));
}

function hermesLimit(plan: Plan, home: HermesHome, key: 'memory' | 'user'): number {
  const value = readYamlScalar(plan.read(home.config), home.config, ['memory', key === 'memory' ? 'memory_char_limit' : 'user_char_limit']);
  return typeof value === 'number' && value > 0 ? value : HERMES_LIMITS[key];
}

function targetOn(ctx: SyncContext, adapters: readonly ClientId[], target: MemoryTargetId, clients: readonly ClientId[]): boolean {
  return ctx.canonical.config.memory.targets[target] && clients.some((c) => adapters.includes(c));
}

/** The Gemini section is only kept in step when Onesetup writes GEMINI.md, because only then can it put entries back. */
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
 * Plan the memory sync of the global scope: MEMORY.md, USER.md, and daily notes across the agents that keep their
 * own copies, and the memory of the repository the command runs in when it uses Onesetup.
 */
export function planGlobalMemory(ctx: SyncContext, adapters: readonly ClientId[], workspace: { root: string; isHome: boolean }): string[] {
  ctx.memory.gemini = null;
  if (!ctx.canonical.config.memory.sync) return [];
  const { paths, io: plan } = ctx;
  const root = ctx.canonical.root;
  const oc = paths.openclaw.global;
  const hermes = targetOn(ctx, adapters, 'hermes', ['hermes']) ? hermesHomes(paths) : [];
  const openclaw = targetOn(ctx, adapters, 'openclaw', ['openclaw']) && fs.existsSync(oc.workspace);
  const antigravityRules = paths.antigravity.global.rules;
  const geminiRules = paths['gemini-cli'].global.rules;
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

  const docs = [memory, user, ...daily].filter((d) => d.stores.length > 1);
  const result = planMemory(plan, memoryStatePath(root), docs);
  const merged = result.merged.get('memory');
  if (gemini[0]) ctx.memory.gemini = merged ? project(gemini[0], merged).kept : gemini[0].entries ?? [];

  const notes = [...result.notes];
  if (!workspace.isHome && targetOn(ctx, adapters, 'claude-code', ['claude-code'])) notes.push(...planProjectMemory(ctx, workspace.root));
  return notes;
}

/** Claude Code's automatic memory of a repository, kept in step with the repository's `.agents/memory/local/MEMORY.md`. */
function planProjectMemory(ctx: SyncContext, repo: string): string[] {
  const workspaceRoot = ctx.paths.canonical.workspaceRoot;
  if (!isInitialized(workspaceRoot)) return [];
  const claudeHome = path.dirname(ctx.paths['claude-code'].global.settings);
  const dirs = claudeProjectDirs(claudeHome, repo);
  if (dirs.length === 0) return [];
  const { memory, state, ignore } = projectMemoryPaths(workspaceRoot);
  const stores: MemoryStore[] = [
    fileStore(ctx.io, { id: 'canonical', label: '.agents/memory/local/MEMORY.md', path: memory, canCreate: true, title: '# Project Memory' }),
    ...dirs.map((dir) => {
      const project = path.basename(path.dirname(dir));
      return claudeMemoryStore(ctx.io, { id: `claude-code:${project}`, label: `Claude Code memory (${project})`, dir });
    }),
  ];
  const result = planMemory(ctx.io, state, [{ id: 'project', label: 'project memory', stores }]);
  // Personal notes about a repository are not for its git history.
  if ((result.merged.get('project') ?? []).length > 0 && ctx.io.read(ignore) === null) {
    ctx.io.writeText(ignore, '*\n', '.agents/memory/local/.gitignore', { silent: true });
  }
  return result.notes;
}
