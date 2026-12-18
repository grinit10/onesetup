import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runInit } from '../../src/commands/init.js';
import { runPlugins } from '../../src/commands/plugins.js';
import { runSync } from '../../src/commands/sync.js';
import { parseCliArgs } from '../../src/cli.js';
import { createSandbox, type Sandbox } from '../helpers.js';

const PLUGIN_DIR = '.claude/plugins/cache/market/tools/1.0.0';

/** Installs a fake plugin the way Claude Code records one, with a skill, a command, two subagents, and MCP servers. */
function installPlugin(sb: Sandbox, installPath = path.join(sb.home, PLUGIN_DIR)): void {
  sb.write('.claude/plugins/installed_plugins.json', {
    version: 2,
    plugins: { 'tools@market': [{ scope: 'user', installPath, version: '1.0.0', lastUpdated: '2026-01-01T00:00:00Z' }] },
  });
  sb.write(`${PLUGIN_DIR}/.claude-plugin/plugin.json`, { name: 'tools', version: '1.0.0' });
  sb.write(`${PLUGIN_DIR}/skills/db-tools/SKILL.md`, '---\nname: db-tools\ndescription: Database helpers\n---\nUse the database.\n');
  sb.write(`${PLUGIN_DIR}/commands/deploy.md`, '---\ndescription: Deploy it\nargument-hint: "[env]"\nallowed-tools: Bash(git:*)\nmodel: opus\n---\nDeploy to $ARGUMENTS.\n');
  sb.write(`${PLUGIN_DIR}/agents/reviewer.md`, '---\nname: reviewer\ndescription: Reviews code\ntools: Read, Grep\nmodel: sonnet\n---\nReview carefully.\n');
  sb.write(`${PLUGIN_DIR}/agents/fixer.md`, '---\ndescription: Fixes code\ntools: Read, Edit\n---\nFix it.\n');
  sb.write(`${PLUGIN_DIR}/.mcp.json`, {
    mcpServers: {
      docs: { type: 'http', url: 'https://docs.example.com/mcp' },
      local: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.js'] },
    },
  });
  sb.write(`${PLUGIN_DIR}/hooks/hooks.json`, { hooks: {} });
}

test('plugins list shows what each installed plugin offers', (t) => {
  const sb = createSandbox(t);
  installPlugin(sb);
  const result = runPlugins({ ...sb.opts, subcommand: 'list' });
  assert.equal(result.plugins.length, 1);
  const [plugin] = result.plugins;
  assert.equal(plugin!.id, 'tools@market');
  assert.deepEqual(plugin!.skills.map((s) => s.name), ['db-tools']);
  assert.deepEqual(plugin!.commands.map((c) => c.name), ['deploy']);
  assert.deepEqual(plugin!.agents.map((a) => a.name), ['fixer', 'reviewer']);
  assert.deepEqual(Object.keys(plugin!.mcpServers), ['docs']);
  assert.equal(plugin!.hasHooks, true);
  assert.equal(sb.exists('.agents'), false, 'listing never writes');
});

test('plugins import takes the plugin apart into .agents/ and sync carries it to every client', (t) => {
  const sb = createSandbox(t);
  runInit({ ...sb.opts, scope: 'global', clientsArg: 'claude-code,cursor' });
  installPlugin(sb);
  const result = runPlugins({ ...sb.opts, subcommand: 'import' });
  assert.deepEqual(result.imported.sort(), ['command:deploy', 'mcp:docs', 'skill:db-tools', 'subagent:fixer', 'subagent:reviewer']);
  assert.ok(result.warnings.some((w) => /MCP server "local" runs a file inside the plugin folder/.test(w)));
  assert.ok(result.warnings.some((w) => /hooks were not imported/.test(w)));

  assert.match(sb.read('.agents/skills/db-tools/SKILL.md'), /Use the database\./);
  // Only the fields the shared format knows are kept; plugin-only ones such as allowed-tools and model are dropped.
  const command = sb.read('.agents/commands/deploy.md');
  assert.match(command, /description: "Deploy it"/);
  assert.match(command, /argument-hint: "\[env\]"/);
  assert.doesNotMatch(command, /allowed-tools|model/);
  assert.match(sb.read('.agents/subagents/reviewer.md'), /readonly: true/);
  assert.match(sb.read('.agents/subagents/fixer.md'), /readonly: false/);
  assert.deepEqual(Object.keys((sb.readJson('.agents/mcp.json') as { servers: object }).servers), ['docs']);

  assert.deepEqual(runSync({ ...sb.opts, scope: 'global' }).conflicts, []);
  assert.match(sb.read('.claude/commands/deploy.md'), /Deploy to \$ARGUMENTS\./);
  assert.match(sb.read('.claude/agents/reviewer.md'), /Review carefully\./);
  assert.match(sb.read('.cursor/agents/fixer.md'), /Fix it\./);
  assert.ok((sb.readJson('.cursor/mcp.json') as { mcpServers: Record<string, unknown> }).mcpServers.docs);
  assert.match(sb.read('.cursor/skills/db-tools/SKILL.md'), /Database helpers/);
});

test('importing again changes nothing, keeps edits, and --force replaces them', (t) => {
  const sb = createSandbox(t);
  runInit({ ...sb.opts, scope: 'global', clientsArg: 'claude-code' });
  installPlugin(sb);
  runPlugins({ ...sb.opts, subcommand: 'import' });
  assert.equal(runPlugins({ ...sb.opts, subcommand: 'import' }).changes.length, 0);

  sb.write('.agents/commands/deploy.md', 'My own deploy prompt.\n');
  const kept = runPlugins({ ...sb.opts, subcommand: 'import' });
  assert.deepEqual(kept.kept, ['command:deploy']);
  assert.equal(sb.read('.agents/commands/deploy.md'), 'My own deploy prompt.\n');

  runPlugins({ ...sb.opts, subcommand: 'import', force: true });
  assert.match(sb.read('.agents/commands/deploy.md'), /Deploy it/);
});

test('--dry-run writes nothing, and an unknown plugin name or a repository that is not set up is refused', (t) => {
  const sb = createSandbox(t);
  runInit({ ...sb.opts, scope: 'global', clientsArg: 'claude-code' });
  installPlugin(sb);
  const preview = runPlugins({ ...sb.opts, subcommand: 'import', dryRun: true });
  assert.ok(preview.changes.length > 0);
  assert.equal(sb.exists('.agents/commands/deploy.md'), false);
  assert.throws(() => runPlugins({ ...sb.opts, subcommand: 'import', names: ['nope'] }), /No installed plugin called "nope"/);
  assert.throws(() => runPlugins({ ...sb.opts, subcommand: 'import', scope: 'workspace' }), /is not set up yet/);
  assert.throws(() => runPlugins({ ...sb.opts, subcommand: 'remove' }), /Unknown plugins command "remove"/);
  assert.equal(runPlugins({ ...sb.opts, subcommand: 'import', names: ['tools'], dryRun: true }).changes.length, preview.changes.length);
});

test('a plugin can only be read from inside Claude Code\'s plugin folder, and names cannot leave .agents/', (t) => {
  const sb = createSandbox(t);
  runInit({ ...sb.opts, scope: 'global', clientsArg: 'claude-code' });
  installPlugin(sb, path.join(sb.home, 'code', 'elsewhere'));
  const outside = runPlugins({ ...sb.opts, subcommand: 'list' });
  assert.deepEqual(outside.plugins, []);
  assert.match(outside.warnings.join('\n'), /tools@market: its folder is outside/);

  installPlugin(sb);
  sb.write(`${PLUGIN_DIR}/skills/..sneaky/SKILL.md`, 'x');
  sb.write(`${PLUGIN_DIR}/commands/.hidden.md`, 'x');
  sb.write(`${PLUGIN_DIR}/agents/bad name .md`, 'x');
  const [plugin] = runPlugins({ ...sb.opts, subcommand: 'list' }).plugins;
  assert.deepEqual(plugin!.skills.map((s) => s.name), ['db-tools']);
  assert.deepEqual(plugin!.commands.map((c) => c.name), ['deploy']);
  assert.ok(plugin!.agents.every((a) => !a.name.includes(' ')));
});

test('a plugin skill that is a link is not followed', (t) => {
  const sb = createSandbox(t);
  installPlugin(sb);
  const secret = path.join(sb.home, 'secret');
  fs.mkdirSync(secret);
  fs.writeFileSync(path.join(secret, 'SKILL.md'), 'private');
  try {
    fs.symlinkSync(secret, path.join(sb.home, PLUGIN_DIR, 'skills', 'linked'), 'junction');
  } catch {
    t.skip('links are not allowed on this computer');
    return;
  }
  const [plugin] = runPlugins({ ...sb.opts, subcommand: 'list' }).plugins;
  assert.deepEqual(plugin!.skills.map((s) => s.name), ['db-tools']);
});

test('the command line reads "plugins import <names> --scope workspace --force"', () => {
  const opts = parseCliArgs(['plugins', 'import', 'tools', 'sales@market', '--scope', 'workspace', '--force']);
  assert.equal(opts.command, 'plugins');
  assert.equal(opts.subcommand, 'import');
  assert.equal(opts.value, 'tools,sales@market');
  assert.equal(opts.scope, 'workspace');
  assert.equal(opts.force, true);
});
