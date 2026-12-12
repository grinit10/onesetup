import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ALL_ADAPTERS, ADAPTER_MAP } from '../../src/adapters/index.js';
import { loadCanonicalRoot } from '../../src/core/canonical.js';
import { getClientPaths } from '../../src/core/paths.js';
import { Plan } from '../../src/core/plan.js';
import { findImportableSkills, syncSkillsDirectory } from '../../src/core/skills.js';
import { EMPTY_CLIENT_STATE } from '../../src/core/state.js';
import type { ActiveScope, ClientState, SyncContext } from '../../src/types.js';
import { createSandbox, type Sandbox } from '../helpers.js';

function fixture(s: Sandbox, scope: ActiveScope) {
  const paths = getClientPaths(s.opts);
  const root = scope === 'global' ? paths.canonical.globalRoot : paths.canonical.workspaceRoot;
  const relativeRoot = path.relative(s.home, root);
  s.write(path.relative(s.home, scope === 'global' ? path.join(root, 'AGENTS.md') : paths.canonical.workspaceAgentsMd), '# Fixture rules\n\nUse readable names.\n');
  s.write(path.join(relativeRoot, 'mcp.json'), { version: 1, servers: {
    probe: { transport: 'stdio', command: 'fixture-server', args: ['--probe'] },
  } });
  s.write(path.join(relativeRoot, 'skills', 'probe', 'SKILL.md'), '---\nname: probe\n---\nFixture skill.\n');
  s.write(path.join(relativeRoot, 'hooks.manifest.json'), { version: 1, hooks: [
    { id: 'fixture', event: 'PreToolUse', toolCategory: 'shell', script: 'hooks/review probe.mjs' },
  ] });
  s.write(path.join(relativeRoot, 'subagents', 'reviewer.md'), '---\nname: reviewer\ndescription: Fixture reviewer\nreadonly: true\n---\nReview the fixture.\n');
  if (scope === 'global') {
    s.write(path.join(relativeRoot, 'SOUL.md'), '# Soul\n\nKeep reviews concise.\n');
    s.write(path.relative(s.home, paths.hermes.global.config), '# Keep this comment\n');
    s.write(path.relative(s.home, paths.openclaw.global.config), { models: {} });
  }
  const owned: ClientState = structuredClone(EMPTY_CLIENT_STATE);
  const recorded: Partial<ClientState> = {};
  const io = new Plan({
    command: 'adapter fixture', backupsDir: path.join(root, '.backups'),
    boundary: s.home, linkType: process.platform === 'win32' ? 'junction' : 'dir',
  });
  const ctx: SyncContext = {
    scope, paths, platform: process.platform, canonical: loadCanonicalRoot(root, scope),
    adopt: false, check: false, io, owned: () => owned, record: (_id, patch) => Object.assign(recorded, patch),
    conflicts: [], warnings: [], notes: [], memory: { gemini: null },
  };
  return { ctx, recorded };
}

for (const adapter of ALL_ADAPTERS) {
  test(`${adapter.id} plans its own global sync and imports its supported native data`, (t) => {
    const s = createSandbox(t);
    const { ctx, recorded } = fixture(s, 'global');
    adapter.syncGlobal(ctx);
    assert.deepEqual(ctx.conflicts, []);
    assert.ok(ctx.io.messages.length > 0);
    assert.ok(ctx.io.apply().backupDir);
    const imported = adapter.importExisting?.({ paths: ctx.paths, ignoredDirs: new Set() });
    assert.ok(imported);
    if (adapter.id === 'copilot') {
      assert.deepEqual(imported.mcpServers, {});
      assert.equal(recorded.mcp, undefined);
    } else {
      assert.deepEqual(recorded.mcp, ['probe']);
      const server = imported.mcpServers.probe;
      assert.ok(server && server.transport === 'stdio');
      assert.equal(server.command, 'fixture-server');
      assert.deepEqual(server.args, ['--probe']);
    }
    for (const file of Object.values(adapter.profileFiles?.(ctx.paths) ?? {})) {
      assert.ok(path.relative(s.home, file) && !path.relative(s.home, file).startsWith('..'));
    }
    for (const file of adapter.rulesFiles?.(ctx.paths, 'global') ?? []) {
      assert.match(ctx.io.read(file) ?? '', /Use readable names/);
    }
  });

  test(`${adapter.id} respects its workspace support and imports repo MCP when available`, (t) => {
    const s = createSandbox(t);
    const { ctx, recorded } = fixture(s, 'workspace');
    adapter.syncWorkspace(ctx);
    assert.deepEqual(ctx.conflicts, []);
    const inheritedRulesOnly = ['hermes'].includes(adapter.id);
    assert.equal(ctx.io.messages.length > 0, adapter.capabilities.workspace && !inheritedRulesOnly);
    ctx.io.apply();
    const mcp = adapter.importWorkspaceMcp?.(ctx.paths);
    if (mcp) {
      assert.deepEqual(recorded.mcp, ['probe']);
      const server = mcp.servers().probe;
      assert.ok(server && server.transport === 'stdio');
      assert.equal(server.command, 'fixture-server');
    }
    for (const file of adapter.rulesFiles?.(ctx.paths, 'workspace') ?? []) {
      assert.match(ctx.io.read(file) ?? '', /Use readable names|@AGENTS\.md/);
    }
  });
}

test('personal agents handle absent or malformed native configuration without losing data', (t) => {
  const s = createSandbox(t);
  const { ctx } = fixture(s, 'global');
  const claw = ADAPTER_MAP.get('openclaw');
  const hermes = ADAPTER_MAP.get('hermes');
  assert.ok(claw && hermes);
  const clawConfig = path.relative(s.home, ctx.paths.openclaw.global.config);
  const hermesConfig = path.relative(s.home, ctx.paths.hermes.global.config);
  s.write(clawConfig, '{ agent: "OpenClaw JSON5" }');
  s.write(hermesConfig, '[malformed');
  claw.syncGlobal(ctx);
  hermes.syncGlobal(ctx);
  assert.deepEqual(claw.importExisting?.({ paths: ctx.paths, ignoredDirs: new Set() })?.mcpServers, {});
  assert.deepEqual(hermes.importExisting?.({ paths: ctx.paths, ignoredDirs: new Set() })?.mcpServers, {});
  assert.ok(ctx.warnings.some((warning) => warning.includes('OpenClaw')));
  assert.ok(ctx.warnings.some((warning) => warning.includes('Hermes')));
  assert.equal(ctx.io.read(ctx.paths.openclaw.global.config), s.read(clawConfig));
  assert.equal(ctx.io.read(ctx.paths.hermes.global.config), s.read(hermesConfig));
});

test('personal agents report when native configuration has never been created', (t) => {
  const s = createSandbox(t);
  const { ctx } = fixture(s, 'global');
  const claw = ADAPTER_MAP.get('openclaw');
  const hermes = ADAPTER_MAP.get('hermes');
  assert.ok(claw && hermes);
  fs.unlinkSync(ctx.paths.openclaw.global.config);
  fs.unlinkSync(ctx.paths.hermes.global.config);
  claw.syncGlobal(ctx);
  assert.deepEqual(ctx.io.messages, []);
  hermes.syncGlobal(ctx);
  assert.match(ctx.notes.join('\n'), /OpenClaw is not set up yet/);
  assert.match(ctx.notes.join('\n'), /Hermes has no .*config\.yaml/);
});

test('skill planning checks a missing workspace link, protects custom content, and adopts on request', (t) => {
  const s = createSandbox(t);
  const { ctx } = fixture(s, 'workspace');
  const target = ctx.paths['claude-code'].workspace.skills;
  ctx.check = true;
  syncSkillsDirectory(ctx, 'claude-code', target);
  assert.deepEqual(ctx.io.messages, []);
  assert.match(ctx.notes.join('\n'), /probe is not linked/);

  const local = path.relative(s.home, path.join(target, 'probe', 'SKILL.md'));
  s.write(local, '# Custom local content');
  ctx.check = false;
  syncSkillsDirectory(ctx, 'claude-code', target);
  assert.equal(ctx.conflicts.length, 1);
  assert.equal(ctx.io.messages.length, 0);
  ctx.adopt = true;
  syncSkillsDirectory(ctx, 'claude-code', target);
  assert.match(ctx.io.messages.join('\n'), /LINK_SKILL.*probe/);
  ctx.io.apply();
  assert.match(s.read(local), /Fixture skill/);
  assert.deepEqual(findImportableSkills(target, ctx.canonical.skillsDir, new Set()), []);
});

test('skill discovery imports independent copies and prunes stale managed links only', (t) => {
  const s = createSandbox(t);
  const { ctx } = fixture(s, 'global');
  const target = ctx.paths.codex.global.skills;
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  s.write(path.relative(s.home, path.join(target, 'manual', 'SKILL.md')), '# Manual');
  s.write(path.relative(s.home, path.join(target, 'ignore', 'SKILL.md')), '# Ignore');
  s.write(path.relative(s.home, path.join(target, 'incomplete', 'README.md')), 'Missing SKILL.md');
  const stale = path.join(target, 'stale');
  fs.symlinkSync(path.join(ctx.canonical.skillsDir, 'vanished'), stale, linkType);
  const shared = path.join(target, 'probe');
  fs.symlinkSync(path.join(ctx.canonical.skillsDir, 'probe'), shared, linkType);
  assert.deepEqual(findImportableSkills(target, ctx.canonical.skillsDir, new Set(['ignore'])), [{ name: 'manual', sourceDir: path.join(target, 'manual') }]);
  assert.deepEqual(findImportableSkills(ctx.canonical.skillsDir, ctx.canonical.skillsDir, new Set()), []);
  syncSkillsDirectory(ctx, 'codex', target);
  assert.equal(ctx.io.messages.length, 1);
  assert.match(ctx.io.messages[0] ?? '', /PRUNE_SKILL_LINK.*stale/);
  ctx.io.apply();
  assert.equal(fs.lstatSync(stale, { throwIfNoEntry: false }), undefined);
  assert.equal(fs.lstatSync(shared).isSymbolicLink(), true);
  assert.equal(fs.existsSync(path.join(target, 'manual', 'SKILL.md')), true);
});
