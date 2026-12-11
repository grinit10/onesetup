import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_WORKSPACE_CLIENTS, resolveSelectedAdapters } from '../adapters/index.js';
import { isInitialized, loadCanonicalRoot } from '../core/canonical.js';
import { detectInstalledClients } from '../core/detect.js';
import { parseJsonObject } from '../core/jsonc.js';
import { getClientPaths } from '../core/paths.js';
import { getStatePath, loadManagedState } from '../core/state.js';
import { parseToml } from '../core/toml.js';
import type { ActiveScope, DoctorOptions, DoctorResult } from '../types.js';
import { planScope } from './sync.js';

const JSON_FILES = ['mcp', 'settings', 'hooks', 'config'] as const;

/** Check every file Onesetup reads or writes. Problems are always reported as issues, never thrown. */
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

  const attempt = <T>(label: string, fn: () => T): T | null => {
    try {
      const value = fn();
      summary.push(`OK   ${label}`);
      return value;
    } catch (err) {
      issues.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };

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
      for (const key of JSON_FILES) {
        const filePath = files[key];
        if (filePath && fs.existsSync(filePath)) {
          attempt(`${id} ${path.basename(filePath)}`, () => parseJsonObject(fs.readFileSync(filePath, 'utf8'), filePath));
        }
      }
      const toml = files.configToml;
      if (toml && fs.existsSync(toml)) attempt(`${id} config.toml`, () => parseToml(fs.readFileSync(toml, 'utf8'), toml));
    }

    if (issues.length > issuesBefore) return;
    const planned = attempt('sync plan', () =>
      planScope(scope, { home, platform, env, workspace, clientsArg: '', check: true, adopt: false, command: 'doctor' })
    );
    if (!planned) return;
    issues.push(...planned.conflicts.map((c) => `conflict: ${c}`));
    const pending = planned.plan.messages;
    if (pending.length > 0) {
      issues.push(`${scope} is out of sync (${pending.length} pending changes, for example: ${pending[0] ?? ''}). Run "onesetup sync --scope ${scope}".`);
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
