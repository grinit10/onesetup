/**
 * `onesetup handoff auto [on|off]` — manages automatic cross-agent handoff capture.
 *
 * When turned on, Onesetup installs a `Stop` hook in `~/.agents/hooks.manifest.json` so that after
 * Claude Code or Codex finishes answering, it automatically updates `.agents/memory/local/HANDOFF.md`
 * in the repository it was working in. That way, switching to another agent later picks up right where
 * the previous agent left off.
 *
 * Safety rules:
 * - Stored only in the personal global root (`~/.agents/`), never in a repository, so a repo cannot
 *   silently read your local session history.
 * - Requires the `onesetup` CLI binary to be available on `PATH` when enabling.
 * - Checks whether `~/.agents/hooks/session-memory-inject.mjs` matches the latest shipped template
 *   so truncated sessions or self-echo loops are avoided.
 *
 * @example
 * ```ts
 * // Enable automatic capture and report whether clients still need `onesetup sync --scope global`.
 * const status = runAutoCapture({ enable: true });
 * ```
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isInitialized } from '../core/canonical.js';
import { findExecutable } from '../core/exec.js';
import { deepEqual, errorMessage, normalizeEol, sha256 } from '../core/fs-utils.js';
import { editJsonSection, readJsonFile } from '../core/jsonc.js';
import { getClientPaths } from '../core/paths.js';
import { readTemplate, SHIPPED_SESSION_SCRIPTS } from '../templates/index.js';
import type { AutoCaptureOptions, AutoCaptureResult, HookManifestEntry, HooksManifest } from '../types.js';
import { createScopePlan, planScope } from './sync.js';

/** Relative path to the Stop hook script inside `~/.agents/`. */
const SCRIPT = 'hooks/auto-capture.mjs';
/** Relative path to the SessionStart hook script that feeds captured handoffs into the next agent. */
const SESSION_SCRIPT = 'hooks/session-memory-inject.mjs';


/** Hook manifest entry added to `~/.agents/hooks.manifest.json` when auto-capture is enabled. */
const ENTRY: HookManifestEntry = {
  id: 'onesetup-auto-capture',
  enabled: true,
  event: 'Stop',
  script: SCRIPT,
  timeout: 10,
  // The only clients whose sessions can be read.
  targets: ['claude-code', 'codex'],
};

/**
 * Turn automatic capture on or off, or report its current state.
 *
 * It is a personal setting in `~/.agents/` because it reads your local sessions: a repository
 * cannot turn it on. Client configs receive the hook on the next `onesetup sync --scope global`.
 *
 * @param options - Set `enable: true` to turn on, `enable: false` to turn off, or omit `enable` to inspect status. Pass `force: true` to overwrite a customized `session-memory-inject.mjs`.
 * @returns Whether auto-capture is currently enabled, any files changed in `~/.agents/`, and any setup problems found.
 * @throws When enabling before `~/.agents/` is initialized or when `onesetup` is missing from `PATH`.
 *
 * @example
 * ```ts
 * // Check current auto-capture status without changing anything
 * const { enabled, problems } = runAutoCapture();
 * ```
 */
export function runAutoCapture({
  enable,
  force = false,
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
  quiet = false,
}: AutoCaptureOptions = {}): AutoCaptureResult {
  const root = getClientPaths({ home, platform, env, workspace }).canonical.globalRoot;
  const manifestPath = path.join(root, 'hooks.manifest.json');
  const sessionScript = path.join(root, SESSION_SCRIPT);
  const changes: string[] = [];
  const problems: string[] = [];

  if (enable !== undefined) {
    if (!isInitialized(root)) throw new Error('Automatic capture is kept in ~/.agents/, which does not exist yet. Run "onesetup init --scope global" first.');
    if (enable && !findExecutable('onesetup', env, home)) {
      throw new Error('Automatic capture runs the "onesetup" command after each answer, and it was not found on your PATH. Install the command-line tool first.');
    }
    const plan = createScopePlan({ scope: 'global', command: `handoff auto ${enable ? 'on' : 'off'}`, canonicalRoot: root, workspace, platform });
    const hooks = readJsonFile<HooksManifest>(manifestPath, { hooks: [] }).hooks ?? [];
    const others = hooks.filter((h) => h.script !== SCRIPT);
    const next = enable ? [...others, ENTRY] : others;
    if (!deepEqual(hooks, next)) {
      const text = editJsonSection(plan.read(manifestPath), manifestPath, { section: [], set: { hooks: next }, remove: [] });
      plan.writeText(manifestPath, text, 'hooks.manifest.json');
    }
    if (enable) {
      plan.writeText(path.join(root, SCRIPT), readTemplate('auto-capture.mjs'), 'auto-capture.mjs');
      const current = plan.read(sessionScript);
      // Only auto-upgrade the session hook if it is missing, forced, or still an unmodified Onesetup-shipped version.
      if (current === null || force || SHIPPED_SESSION_SCRIPTS.has(sha256(normalizeEol(current)))) {
        plan.writeText(sessionScript, readTemplate('session-memory-inject.mjs'), 'session-memory-inject.mjs');
      }
    }
    changes.push(...plan.messages);
    plan.apply();
  }

  const manifest = readJsonFile<HooksManifest>(manifestPath, { hooks: [] }).hooks ?? [];
  const enabled = manifest.some((h) => h.script === SCRIPT && h.enabled !== false);
  if (enabled) {
    if (!findExecutable('onesetup', env, home)) problems.push('The "onesetup" command was not found on your PATH, so nothing is captured.');
    if (!manifest.some((h) => h.script === SESSION_SCRIPT && h.enabled !== false)) {
      problems.push('The session hook is turned off, so the next agent does not receive the note by itself.');
    }
    const script = fs.existsSync(sessionScript) ? normalizeEol(fs.readFileSync(sessionScript, 'utf8')) : '';
    if (script !== readTemplate('session-memory-inject.mjs')) {
      problems.push(`${sessionScript} is not the current version. Sessions cut off halfway are missed, and an agent gets its own notes back. Replace it with "onesetup handoff auto on --force"; a backup is kept.`);
    }
    try {
      const { plan } = planScope('global', { home, platform, env, workspace, clientsArg: '', check: true, adopt: false, command: 'check' });
      if (plan.messages.some((m) => /hooks/i.test(m))) problems.push('Your agents do not have the current hooks yet. Run "onesetup sync --scope global".');
    } catch (err) {
      problems.push(`Could not check whether your agents have the hook: ${errorMessage(err)}`);
    }
  }

  if (!quiet) {
    console.log(`Automatic capture is ${enabled ? 'on' : 'off'}.`);
    for (const c of changes) console.log(`  - ${c}`);
    for (const p of problems) console.log(`NOTE: ${p}`);
    if (enabled && enable) {
      console.log('After each answer, Claude Code and Codex refresh .agents/memory/local/HANDOFF.md in the repository they work in. Git ignores the note, and a note written by hand is never replaced.');
      console.log('Codex skips new hooks until you approve them: run /hooks in Codex once after syncing.');
    }
    if (!enabled && changes.length > 0) console.log('Run "onesetup sync --scope global" to remove the hook from your agents. It already does nothing.');
  }
  return { enabled, changes, problems };
}
