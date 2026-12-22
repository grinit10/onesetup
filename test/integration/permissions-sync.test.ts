import assert from 'node:assert/strict';
import test from 'node:test';
import { runInit } from '../../src/commands/init.js';
import { runSync } from '../../src/commands/sync.js';
import { loadPermissions } from '../../src/core/canonical.js';
import { toCursorPermissions } from '../../src/core/permissions.js';
import { createSandbox } from '../helpers.js';

const RULES = {
  version: 1,
  allow: ['Bash(npm test:*)', 'Bash(git push:*)', 'Read(./src/**)', 'WebFetch(domain:docs.example.com)'],
  ask: ['Edit(./package.json)'],
  deny: ['Read(./.env)', 'Bash(git reset --hard:*)', 'Bash(rm:*)'],
};

test('permissions reach Claude Code as written and Cursor in its own syntax, keeping the user\'s own rules', (t) => {
  const sb = createSandbox(t);
  runInit({ ...sb.opts, scope: 'workspace', clientsArg: 'claude-code,cursor' });
  sb.write('code/repo/.claude/settings.json', { permissions: { allow: ['Bash(ls:*)'], defaultMode: 'acceptEdits' }, model: 'opus' });
  sb.write('code/repo/.cursor/cli.json', { permissions: { allow: ['Shell(ls)'] } });
  sb.write('code/repo/.agents/permissions.json', RULES);
  const result = runSync({ ...sb.opts, scope: 'workspace' });
  assert.deepEqual(result.conflicts, []);

  const claude = sb.readJson('code/repo/.claude/settings.json') as { permissions: Record<string, unknown>; model: string };
  assert.equal(claude.model, 'opus');
  assert.equal(claude.permissions.defaultMode, 'acceptEdits');
  assert.deepEqual(claude.permissions.allow, ['Bash(ls:*)', ...RULES.allow]);
  assert.deepEqual(claude.permissions.ask, RULES.ask);
  assert.deepEqual(claude.permissions.deny, RULES.deny);

  const cursor = sb.readJson('code/repo/.cursor/cli.json') as { permissions: { allow: string[]; deny: string[]; ask?: string[] } };
  assert.deepEqual(cursor.permissions.allow, ['Shell(ls)', 'Read(src/**)', 'WebFetch(docs.example.com)']);
  assert.deepEqual(cursor.permissions.deny, ['Read(.env)', 'Shell(git)', 'Shell(rm)']);
  assert.equal(cursor.permissions.ask, undefined);
  // Cursor can only allow a whole command, so a narrower allow is dropped instead of being widened.
  assert.ok(result.warnings.some((w) => /cursor: Bash\(npm test:\*\) was not written/.test(w)));
  assert.ok(result.warnings.some((w) => /cursor: Bash\(git push:\*\) was not written/.test(w)));
  assert.ok(result.warnings.some((w) => /cursor: Bash\(git reset --hard:\*\) was widened to every git command/.test(w)));
  assert.ok(result.warnings.some((w) => /"ask" rules are not written/.test(w)));
  assert.equal(runSync({ ...sb.opts, scope: 'workspace', check: true }).exitCode, 0);

  // Removing a rule from permissions.json removes only the copy Onesetup wrote.
  sb.write('code/repo/.agents/permissions.json', { version: 1, allow: ['Bash(npm test:*)'], ask: [], deny: [] });
  runSync({ ...sb.opts, scope: 'workspace' });
  const after = sb.readJson('code/repo/.claude/settings.json') as { permissions: Record<string, unknown> };
  assert.deepEqual(after.permissions.allow, ['Bash(ls:*)', 'Bash(npm test:*)']);
  assert.equal('ask' in after.permissions, false);
  assert.equal('deny' in after.permissions, false);
  assert.deepEqual((sb.readJson('code/repo/.cursor/cli.json') as { permissions: { allow: string[] } }).permissions.allow, ['Shell(ls)']);
});

test('a rule the user already had is not taken away when it leaves permissions.json', (t) => {
  const sb = createSandbox(t);
  runInit({ ...sb.opts, scope: 'workspace', clientsArg: 'claude-code' });
  sb.write('code/repo/.claude/settings.json', { permissions: { deny: ['Read(./.env)'] } });
  sb.write('code/repo/.agents/permissions.json', { deny: ['Read(./.env)', 'Read(./secrets/**)'] });
  runSync({ ...sb.opts, scope: 'workspace' });
  sb.write('code/repo/.agents/permissions.json', { deny: [] });
  runSync({ ...sb.opts, scope: 'workspace' });
  assert.deepEqual((sb.readJson('code/repo/.claude/settings.json') as { permissions: { deny: string[] } }).permissions.deny, ['Read(./.env)']);
});

test('a settings file with a malformed permissions section is refused, not overwritten', (t) => {
  const sb = createSandbox(t);
  runInit({ ...sb.opts, scope: 'workspace', clientsArg: 'claude-code' });
  sb.write('code/repo/.claude/settings.json', { permissions: { allow: 'everything' } });
  sb.write('code/repo/.agents/permissions.json', { allow: ['Bash(ls:*)'] });
  assert.throws(() => runSync({ ...sb.opts, scope: 'workspace' }), /"permissions.allow" must be a list/);
  assert.deepEqual(sb.readJson('code/repo/.claude/settings.json'), { permissions: { allow: 'everything' } });
});

test('a setup without permissions.json never touches a settings file it cannot read', (t) => {
  const sb = createSandbox(t);
  runInit({ ...sb.opts, scope: 'workspace', clientsArg: 'claude-code' });
  sb.write('code/repo/.claude/settings.json', { permissions: 'not an object', hooks: {} });
  assert.doesNotThrow(() => runSync({ ...sb.opts, scope: 'workspace' }));
});

test('permissions.json rejects unknown tools, malformed rules, and a rule in two lists', (t) => {
  const sb = createSandbox(t);
  const root = `${sb.repo}/.agents`;
  assert.deepEqual(loadPermissions(root), { version: 1, allow: [], ask: [], deny: [] });
  sb.write('code/repo/.agents/permissions.json', { allow: ['Network(*)'] });
  assert.throws(() => loadPermissions(root), /"Network\(\*\)" is not a rule/);
  sb.write('code/repo/.agents/permissions.json', { allow: 'Bash' });
  assert.throws(() => loadPermissions(root), /"allow" must be a list/);
  sb.write('code/repo/.agents/permissions.json', { allow: ['Bash(ls:*)'], deny: ['Bash(ls:*)'] });
  assert.throws(() => loadPermissions(root), /in both "allow" and "deny"/);
});

test('Cursor translation maps bare tools and never loosens a deny', () => {
  const out = toCursorPermissions({ allow: ['Bash', 'Read', 'Edit', 'WebFetch'], ask: [], deny: ['Bash(sudo rm:*)'] });
  assert.deepEqual(out.allow, ['Shell(*)', 'Read(**)', 'Write(**)', 'WebFetch(*)']);
  assert.deepEqual(out.deny, ['Shell(sudo)']);
});
