import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runAudit } from '../../src/commands/audit.js';
import { runInit } from '../../src/commands/init.js';
import { getRulesPreview } from '../../src/commands/rules-preview.js';
import { runSync } from '../../src/commands/sync.js';
import { resolveHermesHome } from '../../src/core/paths.js';
import { createSandbox } from '../helpers.js';

const HERMES_PERSONA = 'You are Hermes Agent, an intelligent AI assistant created by Nous Research.';

test('foreign persona lines are stripped across coding tools while shared tone and Hermes/OpenClaw stay intact', (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'global', clientsArg: 'antigravity,gemini-cli,claude-code,codex,hermes,openclaw,devin' });
  s.write('.agents/AGENTS.md', '# Global Rules\n\nBe concise.\n');
  s.write('.agents/SOUL.md', `# Soul\n\n${HERMES_PERSONA}\nKeep answers concise and direct.\n`);
  s.write('.agents/USER.md', '# User\n\nPrefers TypeScript.\n');
  s.write(path.relative(s.home, path.join(resolveHermesHome(s.opts), 'config.yaml')), 'model:\n  default: m\n');
  s.write('.openclaw/openclaw.json', '{"agents":{"defaults":{"model":"m"}}}\n');
  s.write('.openclaw/workspace/AGENTS.md', '# OpenClaw\n');

  const first = runSync({ ...s.opts, scope: 'global', quiet: true });
  assert.deepEqual(first.conflicts, []);
  assert.ok(first.notes.some((n) => /Devin also reads ~\/\.claude\/CLAUDE\.md/.test(n)));
  assert.deepEqual(first.warnings.filter((w) => /foreign agent identity/i.test(w)), []);

  for (const rel of ['.gemini/GEMINI.md', '.claude/CLAUDE.md', '.codex/AGENTS.md']) {
    const text = s.read(rel);
    assert.match(text, /Be concise/);
    assert.match(text, /Keep answers concise and direct\./);
    assert.match(text, /Prefers TypeScript/);
    assert.doesNotMatch(text, /Hermes Agent/);
  }

  const hermesSoul = s.read(path.relative(s.home, path.join(resolveHermesHome(s.opts), 'SOUL.md')));
  assert.match(hermesSoul, /Hermes Agent/);
  assert.match(s.read('.openclaw/workspace/SOUL.md'), /Hermes Agent/);
  assert.equal(runSync({ ...s.opts, scope: 'global', check: true, quiet: true }).inSync, true);

  // If the user opts out of sanitization, sync warns and audit flags persona overrides.
  s.write('.agents/onesetup.config.json', {
    clients: ['antigravity', 'claude-code'],
    profile: { sanitizePersona: false },
  });
  const forced = runSync({ ...s.opts, scope: 'global', quiet: true });
  assert.match(s.read('.gemini/GEMINI.md'), /Hermes Agent/);
  assert.ok(forced.warnings.some((w) => /antigravity:.*foreign agent identity/i.test(w)));
  assert.ok(forced.warnings.some((w) => /claude-code:.*foreign agent identity/i.test(w)));

  const auditRes = runAudit({ ...s.opts, scope: 'global', quiet: true });
  assert.ok(auditRes.findings.some((f) => f.rule === 'persona-override' && f.severity === 'medium'));
});

test('custom global and workspace instruction docs like key-job.md sync everywhere with persona sanitization', (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'global', clientsArg: 'antigravity,claude-code,codex,hermes,openclaw' });
  s.write('.agents/AGENTS.md', '# Global Rules\n\nFollow tests.\n');
  s.write(
    '.agents/key-job.md',
    `---\ntitle: Key Job\n---\n${HERMES_PERSONA}\nShip small, verified pull requests.\n`
  );
  s.write(path.relative(s.home, path.join(resolveHermesHome(s.opts), 'config.yaml')), 'model:\n  default: m\n');
  s.write('.openclaw/openclaw.json', '{"agents":{"defaults":{"model":"m"}}}\n');
  s.write('.openclaw/workspace/AGENTS.md', '# OpenClaw\n');

  const globalSync = runSync({ ...s.opts, scope: 'global', quiet: true });
  assert.deepEqual(globalSync.conflicts, []);

  for (const rel of ['.gemini/GEMINI.md', '.claude/CLAUDE.md', '.codex/AGENTS.md']) {
    const text = s.read(rel);
    assert.match(text, /## Key Job/);
    assert.match(text, /Ship small, verified pull requests\./);
    assert.doesNotMatch(text, /Hermes Agent/);
  }
  const hermesSoul = s.read(path.relative(s.home, path.join(resolveHermesHome(s.opts), 'SOUL.md')));
  assert.match(hermesSoul, /## Key Job/);
  assert.match(hermesSoul, /Hermes Agent/);
  assert.match(hermesSoul, /Ship small, verified pull requests\./);

  const openclawAgents = s.read('.openclaw/workspace/AGENTS.md');
  assert.match(openclawAgents, /## Key Job/);
  assert.match(openclawAgents, /Hermes Agent/);

  // Preview matches disk for Claude Code and Antigravity.
  const preview = getRulesPreview({ ...s.opts, scope: 'global' });
  assert.equal(preview.previews.claude, s.read('.claude/CLAUDE.md'));
  assert.match(preview.previews.antigravity, /## Key Job/);
  assert.doesNotMatch(preview.previews.antigravity, /Hermes Agent/);

  // Workspace custom top-level doc `.agents/key-job.md` compiles to multi-file tools AND inlines into gemini-cli.
  runInit({ ...s.opts, scope: 'workspace', clientsArg: 'cursor,copilot,windsurf,claude-code,gemini-cli' });
  s.write('code/repo/.agents/key-job.md', `---\ntitle: Key Job\n---\n${HERMES_PERSONA}\nKeep commits atomic.\n`);
  const wsSync = runSync({ ...s.opts, scope: 'workspace', quiet: true });
  assert.deepEqual(wsSync.conflicts, []);
  for (const rel of [
    'code/repo/.cursor/rules/key-job.mdc',
    'code/repo/.github/instructions/key-job.instructions.md',
    'code/repo/.windsurf/rules/key-job.md',
    'code/repo/.claude/rules/key-job.md',
    'code/repo/GEMINI.md',
  ]) {
    const text = s.read(rel);
    assert.match(text, /Keep commits atomic\./);
    assert.doesNotMatch(text, /Hermes Agent/);
  }
  const wsPreview = getRulesPreview({ ...s.opts, scope: 'workspace' });
  assert.match(wsPreview.previews.geminiCli, /Keep commits atomic\./);
  assert.doesNotMatch(wsPreview.previews.geminiCli, /Hermes Agent/);
});

test('persona-only SOUL.md omits empty Soul and Profile headings on coding tools', (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'global', clientsArg: 'antigravity,claude-code' });
  s.write('.agents/AGENTS.md', '# Global Rules\n\nKeep code clean.\n');
  s.write('.agents/SOUL.md', `# Soul\n\n${HERMES_PERSONA}\n`);
  runSync({ ...s.opts, scope: 'global', quiet: true });
  const gemini = s.read('.gemini/GEMINI.md');
  assert.doesNotMatch(gemini, /## Soul/);
  assert.doesNotMatch(gemini, /# Profile/);
  assert.match(gemini, /Keep code clean\./);
});

test('skill excludeTargets prunes existing links from excluded clients only', (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'global', clientsArg: 'antigravity,claude-code' });
  s.write('.agents/skills/claude-only/SKILL.md', '---\nname: claude-only\ndescription: Helper\n---\n\nBody.\n');
  runSync({ ...s.opts, scope: 'global', quiet: true });

  const agLink = path.join(s.home, '.gemini', 'config', 'skills', 'claude-only');
  const ccLink = path.join(s.home, '.claude', 'skills', 'claude-only');
  assert.ok(fs.lstatSync(agLink).isSymbolicLink());
  assert.ok(fs.lstatSync(ccLink).isSymbolicLink());

  s.write(
    '.agents/skills/claude-only/SKILL.md',
    '---\nname: claude-only\ndescription: Helper\nexcludeTargets: [antigravity]\n---\n\nBody.\n'
  );
  runSync({ ...s.opts, scope: 'global', quiet: true });
  assert.equal(fs.existsSync(agLink), false);
  assert.ok(fs.lstatSync(ccLink).isSymbolicLink());
});

test('scoped rules compile to native formats for Cursor, Copilot, Windsurf, and Claude Code and prune cleanly', (t) => {
  const s = createSandbox(t);
  runInit({ ...s.opts, scope: 'workspace', clientsArg: 'cursor,copilot,windsurf,claude-code' });
  s.write('code/repo/.agents/rules/typescript.md', '---\ndescription: TypeScript rules\nglobs:\n  - "**/*.ts"\n---\n\nUse strict mode.\n');

  const first = runSync({ ...s.opts, scope: 'workspace', quiet: true });
  assert.deepEqual(first.conflicts, []);
  const cursorRule = s.read('code/repo/.cursor/rules/typescript.mdc');
  assert.match(cursorRule, /alwaysApply: false/);
  assert.match(cursorRule, /\*\*\/\*\.ts[\s\S]*Use strict mode/);
  assert.match(s.read('code/repo/.github/instructions/typescript.instructions.md'), /applyTo: "\*\*\/\*\.ts"[\s\S]*Use strict mode/);
  assert.match(s.read('code/repo/.windsurf/rules/typescript.md'), /trigger: glob[\s\S]*Use strict mode/);
  assert.match(s.read('code/repo/.claude/rules/typescript.md'), /paths:[\s\S]*Use strict mode/);

  assert.equal(runSync({ ...s.opts, scope: 'workspace', check: true, quiet: true }).inSync, true);

  fs.unlinkSync(path.join(s.repo, '.agents', 'rules', 'typescript.md'));
  runSync({ ...s.opts, scope: 'workspace', quiet: true });
  assert.equal(s.exists('code/repo/.cursor/rules/typescript.mdc'), false);
  assert.equal(s.exists('code/repo/.github/instructions/typescript.instructions.md'), false);
  assert.equal(s.exists('code/repo/.windsurf/rules/typescript.md'), false);
  assert.equal(s.exists('code/repo/.claude/rules/typescript.md'), false);
});
