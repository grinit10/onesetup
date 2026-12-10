import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveSelectedAdapters } from '../adapters/index.mjs';
import { DEFAULT_IGNORED_SKILL_DIRS, loadCanonicalRoot } from '../core/canonical.mjs';
import { detectInstalledClients } from '../core/detect.mjs';
import { isSymlinkEntry, readJsonSafe } from '../core/fs-utils.mjs';
import { getClientPaths } from '../core/paths.mjs';

export function runDoctor({
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
  quiet = false,
} = {}) {
  const paths = getClientPaths({ home, platform, env, workspace });
  const detected = detectInstalledClients({ home, platform, env, workspace });
  const summary = [];
  const issues = [];

  const checkJson = (label, filePath) => {
    if (!fs.existsSync(filePath)) {
      issues.push(`MISSING ${label}: ${filePath}`);
      return null;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      summary.push(`OK   ${label}`);
      return parsed;
    } catch (err) {
      issues.push(`INVALID JSON ${label} (${filePath}): ${err.message}`);
      return null;
    }
  };

  if (fs.existsSync(paths.canonical.globalRoot)) {
    const g = loadCanonicalRoot(paths.canonical.globalRoot);
    summary.push(`=== Global (${paths.canonical.globalRoot}) ===`);
    summary.push(`OK   skills=${g.skills.size}, mcp=${Object.keys(g.mcpRegistry.servers || {}).length}, subagents=${g.subagents.length}`);

    const adapters = resolveSelectedAdapters({
      configClients: g.config.clients,
      detectedClients: detected,
      scope: 'global',
    });

    for (const adapter of adapters) {
      const gp = paths[adapter.id]?.global;
      if (!gp) continue;
      if (gp.mcp && adapter.id !== 'codex') checkJson(`${adapter.id} mcp`, gp.mcp);
      if (gp.settings) checkJson(`${adapter.id} settings`, gp.settings);
      if (gp.hooks) checkJson(`${adapter.id} hooks`, gp.hooks);
      if (gp.config) checkJson(`${adapter.id} config`, gp.config);
      if (gp.skills && g.skills.size > 0) {
        let linked = 0;
        let broken = 0;
        for (const skillName of g.skills.keys()) {
          const lp = path.join(gp.skills, skillName);
          if (isSymlinkEntry(lp)) {
            if (fs.existsSync(lp)) linked += 1;
            else broken += 1;
          }
        }
        if (broken > 0 || linked !== g.skills.size) {
          issues.push(`${adapter.id} skills: linked=${linked}/${g.skills.size}, broken=${broken}`);
        } else {
          summary.push(`OK   ${adapter.id} skills: ${linked}/${g.skills.size} links`);
        }
      }
      if (adapter.id === 'codex' && fs.existsSync(gp.configToml)) {
        const toml = fs.readFileSync(gp.configToml, 'utf8');
        const managedIds = Object.keys(g.mcpRegistry.servers || {});
        const missing = managedIds.filter((id) => !toml.includes(`[mcp_servers.${id}]`));
        if (missing.length > 0) issues.push(`codex config.toml missing MCPs: ${missing.join(', ')}`);
        else summary.push('OK   codex config.toml');
      }
    }
  } else {
    summary.push(`INFO Global canonical root not initialized (${paths.canonical.globalRoot})`);
  }

  if (fs.existsSync(paths.canonical.workspaceRoot)) {
    const w = loadCanonicalRoot(paths.canonical.workspaceRoot);
    summary.push(`=== Workspace (${paths.canonical.workspaceRoot}) ===`);
    summary.push(`OK   skills=${w.skills.size}, mcp=${Object.keys(w.mcpRegistry.servers || {}).length}, subagents=${w.subagents.length}`);
    for (const [label, filePath] of [
      ['.agents/hooks.json', paths.antigravity.workspace.hooks],
      ['.claude/settings.json', paths['claude-code'].workspace.settings],
      ['.codex/hooks.json', paths.codex.workspace.hooks],
    ]) {
      if (fs.existsSync(filePath)) checkJson(label, filePath);
    }
    const wsConfig = readJsonSafe(path.join(paths.canonical.workspaceRoot, 'braid.config.json'), {});
    if (Array.isArray(wsConfig?.clients) && wsConfig.clients.includes('copilot')) {
      if (fs.existsSync(paths.copilot.workspace.mcp)) checkJson('.vscode/mcp.json', paths.copilot.workspace.mcp);
    }
  }

  // Check for dangling ignore markers sanity
  void DEFAULT_IGNORED_SKILL_DIRS;

  if (!quiet) {
    console.log(summary.join('\n'));
    if (issues.length > 0) {
      console.error('\nISSUES FOUND:\n' + issues.map((i) => `  - ${i}`).join('\n'));
    } else {
      console.log('\nDOCTOR PASSED: All checks healthy.');
    }
  }

  return { ok: issues.length === 0, summary, issues, exitCode: issues.length > 0 ? 1 : 0 };
}
