/**
 * `onesetup doctor` — runs a read-only health check across both the global (`~/.agents/`) and
 * workspace (`<repo>/.agents/`) Onesetup setups and all configured client files.
 *
 * What it checks:
 * 1. That canonical config, MCP registry, hooks manifest, skills, and subagents load cleanly.
 * 2. That managed state bookkeeping files can be parsed.
 * 3. That every configured client's JSON/JSONC/YAML/TOML files (such as `config.toml`,
 *    `config.yaml`, `settings.json`, or `mcp.json`) are valid syntax.
 * 4. Whether a dry-run sync (`check: true`) finds any pending changes or conflicts (meaning a client
 *    drifted out of sync).
 *
 * Safety rules:
 * - Read-only: never writes files.
 * - Never throws on broken config files; instead, problems are collected in `issues` and reflected
 *   in `exitCode: 1` so users see every broken file in one run.
 *
 * @example
 * ```ts
 * const report = runDoctor({ workspace: '/path/to/repo' });
 * if (!report.ok) console.error(report.issues);
 * ```
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_WORKSPACE_CLIENTS, resolveSelectedAdapters } from '../adapters/index.js';
import { isInitialized, loadCanonicalRoot } from '../core/canonical.js';
import { detectInstalledClients } from '../core/detect.js';
import { errorMessage } from '../core/fs-utils.js';
import { parseJsonObject } from '../core/jsonc.js';
import { getClientPaths } from '../core/paths.js';
import { getStatePath, loadManagedState } from '../core/state.js';
import { parseToml } from '../core/toml.js';
import { parseYamlObject } from '../core/yaml.js';
import type { ActiveScope, DoctorOptions, DoctorResult } from '../types.js';
import { planScope } from './sync.js';

/** Client path keys whose target files contain JSON/JSONC or YAML (`config.yaml`) that `doctor` syntax-checks. */
const CONFIG_FILES = ['mcp', 'settings', 'hooks', 'config'] as const;

/**
 * Check every file Onesetup reads or writes across global and workspace scopes.
 * Problems are always collected as issue strings and never thrown as uncaught errors.
 *
 * @param options - Optional path overrides (`home`, `platform`, `env`, `workspace`) and `quiet` flag.
 * @returns Summary lines, list of problems found, overall `ok` flag, and process exit code (`0` when healthy, `1` when issues exist).
 *
 * @example
 * ```ts
 * const { ok, issues, exitCode } = runDoctor({ quiet: true });
 * ```
 */
export function runDoctor({
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
  quiet = false,
}: DoctorOptions = {}): DoctorResult {
  const paths = getClientPaths({ home, platform, env, workspace });
  const detected = detectInstalledClients({ home, platform, env, workspace });
  const summary: string[] = [];
  const issues: string[] = [];

  /** Run a check step, recording `OK` in the summary or appending the error to `issues` without aborting. */
  const attempt = <T>(label: string, fn: () => T): T | null => {
    try {
      const value = fn();
      summary.push(`OK   ${label}`);
      return value;
    } catch (err) {
      issues.push(`${label}: ${errorMessage(err)}`);
      return null;
    }
  };

  /** Validate canonical files, client config syntax, and sync drift for one scope (`global` or `workspace`). */
  const checkScope = (scope: ActiveScope, root: string): void => {
    const issuesBefore = issues.length;
    const canonical = attempt('canonical files', () =>
      loadCanonicalRoot(root, scope, { defaultClients: scope === 'workspace' ? [...DEFAULT_WORKSPACE_CLIENTS] : null })
    );
    attempt('managed state', () => loadManagedState(getStatePath(root, scope)));
    if (!canonical) return;
    summary.push(
      `INFO skills=${canonical.skills.size}, mcp=${Object.keys(canonical.mcpRegistry.servers).length}, ` +
        `hooks=${canonical.hooksManifest.hooks.length}, subagents=${canonical.subagents.length}`
    );

    const adapters = attempt('configured clients', () =>
      resolveSelectedAdapters({ configClients: canonical.config.clients, detectedClients: detected, scope })
    );
    for (const { id } of adapters ?? []) {
      const files: Record<string, string> = { ...paths[id][scope] };
      for (const key of CONFIG_FILES) {
        const filePath = files[key];
        if (filePath && fs.existsSync(filePath)) {
          attempt(`${id} ${path.basename(filePath)}`, () => {
            const raw = fs.readFileSync(filePath, 'utf8');
            return /\.ya?ml$/i.test(filePath) ? parseYamlObject(raw, filePath) : parseJsonObject(raw, filePath);
          });
        }
      }
      const toml = files.configToml;
      if (toml && fs.existsSync(toml)) attempt(`${id} config.toml`, () => parseToml(fs.readFileSync(toml, 'utf8'), toml));
    }

    // Skip the drift check if canonical or client files already failed to parse, since planning would fail on the same error.
    if (issues.length > issuesBefore) return;
    const planned = attempt('sync plan', () =>
      planScope(scope, { home, platform, env, workspace, clientsArg: '', check: true, adopt: false, command: 'doctor' })
    );
    if (!planned) return;
    issues.push(...planned.conflicts.map((c) => `conflict: ${c}`));
    const pending = planned.plan.messages;
    if (pending.length > 0) {
      issues.push(`${scope} is out of sync (${pending.length} pending changes, for example: ${pending[0]!}). Run "onesetup sync --scope ${scope}".`);
    }
    summary.push(...planned.warnings.map((w) => `WARN ${w}`), ...planned.notes.map((n) => `INFO ${n}`));
  };

  const { globalRoot, workspaceRoot } = paths.canonical;
  if (isInitialized(globalRoot)) {
    summary.push(`=== Global (${globalRoot}) ===`);
    checkScope('global', globalRoot);
  } else {
    summary.push(`INFO Global canonical root not initialized (${globalRoot})`);
  }
  if (isInitialized(workspaceRoot) && path.resolve(workspaceRoot) !== path.resolve(globalRoot)) {
    summary.push(`=== Workspace (${workspaceRoot}) ===`);
    checkScope('workspace', workspaceRoot);
  }

  if (!quiet) {
    console.log(summary.join('\n'));
    if (issues.length > 0) console.error('\nISSUES FOUND:\n' + issues.map((i) => `  - ${i}`).join('\n'));
    else console.log('\nDOCTOR PASSED: All checks healthy.');
  }
  return { ok: issues.length === 0, summary, issues, exitCode: issues.length > 0 ? 1 : 0 };
}
