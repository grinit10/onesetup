import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { getConfigPath, isGeneratedByOnesetup, isInitialized, loadCanonicalRoot, loadHooksManifest, loadMcpRegistry, loadScopedRules, loadSubagents } from '../../src/core/canonical.js';
import { detectInstalledClients, detectWorkspaceClients } from '../../src/core/detect.js';
import { createSandbox } from '../helpers.js';

test('canonical root reads legacy settings, excludes ignored skills and normalizes saved rules', (t) => {
  const s = createSandbox(t);
  const root = path.join(s.home, '.agents');
  assert.equal(isInitialized(root), false);
  s.write('.agents/memory/local/HANDOFF.md', '# Handoff\n');
  assert.equal(isInitialized(root), false);
  s.write('.agents/braid.config.json', { clients: ['codex'], ignoreSkillDirs: ['draft'], profile: { instructions: ['soul', 'unknown'] }, memory: { sync: false, targets: { gemini: false } } });
  s.write('.agents/AGENTS.md', ' # Rules\r\n\r\nUse tabs.\r\n');
  s.write('.agents/SOUL.md', '# Soul\n\nKeep it clear.\n');
  s.write('.agents/skills/keep/SKILL.md', '# Keep');
  s.write('.agents/skills/draft/SKILL.md', '# Ignore');
  s.write('.agents/skills/noise.txt', 'not a skill');
  s.write('.agents/skills/incomplete/README.md', 'not a skill');
  const loaded = loadCanonicalRoot(root, 'global');
  assert.equal(isInitialized(root), true);
  assert.equal(getConfigPath(root), path.join(root, 'braid.config.json'));
  assert.equal(loaded.rulesContent, '# Rules\n\nUse tabs.');
  assert.deepEqual(loaded.config.clients, ['codex']);
  assert.deepEqual(loaded.config.profile.instructions, ['soul']);
  assert.equal(loaded.config.memory.sync, false);
  assert.equal(loaded.config.memory.targets.gemini, false);
  assert.equal(loaded.config.memory.targets.hermes, true);
  assert.match(loaded.profile.soul, /Keep it clear/);
  assert.deepEqual([...loaded.skills.keys()], ['keep']);
  assert.equal(isGeneratedByOnesetup('<!-- Synced by braid -->'), true);
  assert.equal(isGeneratedByOnesetup('# Human notes'), false);
});

test('canonical MCP and hooks validate empty, malformed and usable input', (t) => {
  const s = createSandbox(t);
  const root = path.join(s.home, '.agents');
  assert.deepEqual(loadMcpRegistry(root).servers, {});
  assert.deepEqual(loadHooksManifest(root).hooks, []);
  s.write('.agents/mcp.json', { version: 1, servers: { http: { transport: 'http', url: 'https://example.test' }, stdio: { command: 'node' } } });
  assert.deepEqual(Object.keys(loadMcpRegistry(root).servers), ['http', 'stdio']);
  s.write('.agents/mcp.json', { servers: [] });
  assert.throws(() => loadMcpRegistry(root), /"servers" must be an object/);
  s.write('.agents/mcp.json', { servers: { bad: { transport: 'http' } } });
  assert.throws(() => loadMcpRegistry(root), /needs a "url"/);
  s.write('.agents/mcp.json', { servers: { bad: { command: '' } } });
  assert.throws(() => loadMcpRegistry(root), /needs a "command"/);
  s.write('.agents/mcp.json', { version: 1 });
  assert.deepEqual(loadMcpRegistry(root).servers, {});
  s.write('.agents/hooks.manifest.json', { version: 1 });
  assert.deepEqual(loadHooksManifest(root).hooks, []);
  s.write('.agents/hooks.manifest.json', { hooks: {} });
  assert.throws(() => loadHooksManifest(root), /"hooks" must be an array/);
  s.write('.agents/hooks.manifest.json', { hooks: [{ script: './hooks/probe.mjs' }] });
  assert.equal(loadHooksManifest(root).hooks[0]?.script, 'hooks/probe.mjs');
  s.write('.agents/hooks.manifest.json', { hooks: [{ script: '../outside.mjs' }] });
  assert.throws(() => loadHooksManifest(root), /Unsafe hook script path/);
});

test('canonical subagents ignore non-Markdown files and reject duplicate and unsafe names', (t) => {
  const s = createSandbox(t);
  const root = path.join(s.home, '.agents');
  assert.deepEqual(loadSubagents(root), []);
  s.write('.agents/subagents/reviewer.md', '# Review');
  s.write('.agents/subagents/scratch.txt', 'ignored');
  s.write('.agents/subagents/editor.md', '---\nname: author\ndescription: Edits docs\nreadonly: false\n---\n# Edit');
  assert.deepEqual(loadSubagents(root), [
    { name: 'author', description: 'Edits docs', readonly: false, body: '# Edit' },
    { name: 'reviewer', description: 'reviewer subagent', readonly: true, body: '# Review' },
  ]);
  s.write('.agents/subagents/duplicate.md', '---\nname: REVIEWER\n---\n# Duplicate');
  assert.throws(() => loadSubagents(root), /both use the name/);
  s.write('.agents/subagents/duplicate.md', '---\nname: ../outside\n---\n');
  assert.throws(() => loadSubagents(root), /Unsafe subagent/);
});

test('client detection separates a personal installation from workspace-specific markers', (t) => {
  const s = createSandbox(t);
  assert.deepEqual(detectInstalledClients(s.opts).filter((client) => client.installed), []);
  s.write('.codex/config.toml', '# Codex');
  s.write('code/repo/AGENTS.md', '# Shared rules');
  s.write('code/repo/.vscode/mcp.json', {});
  s.write('code/repo/CLAUDE.md', '@AGENTS.md');
  assert.deepEqual(detectWorkspaceClients(s.repo), ['claude-code', 'copilot']);
  const installed = detectInstalledClients(s.opts).filter((client) => client.installed);
  assert.deepEqual(installed.map((client) => client.id), ['codex']);
  assert.equal(installed[0]?.primaryPath, path.join(s.home, '.codex', 'config.toml'));
  assert.deepEqual(installed[0]?.detectedPaths, [path.join(s.home, '.codex')]);
});

test('canonical root loads profile.perClient, scoped rules, and target filters safely', (t) => {
  const s = createSandbox(t);
  const root = path.join(s.home, '.agents');
  s.write('.agents/onesetup.config.json', {
    profile: {
      instructions: ['soul', 'user'],
      perClient: { antigravity: ['user', 'bogus'], unknown: ['user'], codex: 'not-an-array' },
    },
  });
  s.write('.agents/skills/targeted/SKILL.md', '---\ntargets: [claude-code]\nexcludeTargets: [codex]\n---\n\nTargeted.\n');
  s.write('.agents/subagents/sec.md', '---\ntargets: [claude-code, codex]\nexcludeTargets: [codex]\n---\n\nCheck.\n');
  s.write('.agents/commands/ship.md', '---\ntargets: [claude-code]\n---\n\nShip $ARGUMENTS.\n');
  s.write('.agents/rules/ts.md', '---\ndescription: TS rules\nglobs: "**/*.ts"\nalwaysApply: false\ntargets: [cursor]\nexcludeTargets: [windsurf]\n---\n\nUse strict.\n');
  s.write('.agents/rules/list.md', '---\nglobs:\n  - "src/**/*.ts"\n  - " "\n---\n\nKeep small.\n');
  s.write('.agents/rules/empty-glob.md', '---\nglobs: "   "\n---\n\nAlways.\n');
  s.write('.agents/rules/notes.txt', 'ignored');

  const loaded = loadCanonicalRoot(root, 'global');
  assert.deepEqual(loaded.config.profile.perClient, { antigravity: ['user'] });
  assert.deepEqual(loaded.skillTargets?.get('targeted'), { targets: ['claude-code'], excludeTargets: ['codex'] });
  assert.deepEqual(loaded.subagents[0]?.targets, ['claude-code', 'codex']);
  assert.deepEqual(loaded.subagents[0]?.excludeTargets, ['codex']);
  assert.deepEqual(loaded.commands[0]?.targets, ['claude-code']);
  assert.deepEqual(loaded.scopedRules?.map((r) => r.name), ['empty-glob', 'list', 'ts']);
  assert.deepEqual(loaded.scopedRules?.[2]?.globs, ['**/*.ts']);
  assert.deepEqual(loaded.scopedRules?.[1]?.globs, ['src/**/*.ts']);
  assert.equal(loaded.scopedRules?.[0]?.globs, undefined);

  s.write('.agents/rules/agents.md', 'Reserved.\n');
  assert.throws(() => loadScopedRules(root), /cannot be named "agents\.md"/);
  s.write('.agents/rules/agents.md', '');
  s.write('code/repo/.agents/rules/bad.md', '---\nglobs: true\n---\n\nBad.\n');
  assert.throws(() => loadScopedRules(path.join(s.repo, '.agents'), s.repo), /"globs" must be a glob string or list of strings/);
  s.write('code/repo/.agents/rules/bad.md', 'Bad.\n');
  s.write('code/repo/.agents/rules/BAD.md', 'Dup.\n');
  if (loadScopedRules(path.join(s.repo, '.agents'), s.repo).length === 2) {
    assert.throws(() => loadScopedRules(path.join(s.repo, '.agents'), s.repo), /both use the name/);
  }
});
