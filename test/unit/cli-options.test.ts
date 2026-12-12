import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { parseCliArgs } from '../../src/cli.js';

test('CLI switch options preserve the target, source and review mode', () => {
  const opts = parseCliArgs(['switch', 'codex', '--from', 'claude-code', '--session', 'fixture-session',
    '--workspace', 'sample-project', '--app', '--no-sync', '--no-open', '--diff']);
  assert.equal(opts.value, 'codex');
  assert.equal(opts.from, 'claude-code');
  assert.equal(opts.session, 'fixture-session');
  assert.equal(opts.workspace, path.resolve('sample-project'));
  assert.equal(opts.app, true);
  assert.equal(opts.sync, false);
  assert.equal(opts.open, false);
  assert.equal(opts.diff, true);
  assert.throws(() => parseCliArgs(['switch', '--app']), /Say where to continue/);
});

test('CLI parses watcher, backup and handoff operation variants', () => {
  assert.equal(parseCliArgs(['watch', '--background']).subcommand, 'run');
  assert.equal(parseCliArgs(['watch', '--background']).background, true);
  assert.equal(parseCliArgs(['watch', 'enable']).subcommand, 'enable');
  assert.equal(parseCliArgs(['handoff', 'auto', 'on']).value, 'on');
  assert.equal(parseCliArgs(['handoff', 'archive', '--slug', 'fixture']).slug, 'fixture');
  assert.equal(parseCliArgs(['handoff', 'capture', '--auto']).auto, true);
  const restore = parseCliArgs(['restore', '--scope', 'global', '--id', 'snapshot', '--list', '--force']);
  assert.equal(restore.scope, 'global');
  assert.equal(restore.id, 'snapshot');
  assert.equal(restore.list, true);
  assert.equal(restore.force, true);
});

test('CLI validates flags and applies help, import and sync options', () => {
  assert.equal(parseCliArgs(['switch', '--help']).command, 'help');
  assert.equal(parseCliArgs(['-v']).command, 'version');
  assert.equal(parseCliArgs(['init', '--import']).importExisting, true);
  assert.equal(parseCliArgs(['init', '--no-import', '--no-watch']).importExisting, false);
  assert.equal(parseCliArgs(['init', '--no-import', '--no-watch']).watch, false);
  const sync = parseCliArgs(['sync', '--clients', 'codex,claude-code', '--adopt', '--dry-run', '--check']);
  assert.equal(sync.clientsArg, 'codex,claude-code');
  assert.equal(sync.adopt, true);
  assert.equal(sync.dryRun, true);
  assert.equal(sync.check, true);
  assert.throws(() => parseCliArgs(['sync', '--scope', 'invalid-scope']), /Invalid/);
  assert.throws(() => parseCliArgs(['sync', '--unknown']), /Unknown option/);
});
