import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseCliArgs } from '../../src/cli.js';
import { runInit } from '../../src/commands/init.js';
import { runSkills } from '../../src/commands/skills.js';
import { runSync } from '../../src/commands/sync.js';
import { discoverSkills, parseSkillSource, type FetchRepo, type SkillSource } from '../../src/core/skill-source.js';
import { createSandbox, type Sandbox } from '../helpers.js';

/** A fetcher that serves files from the sandbox instead of the network, and records what it was asked for. */
function fakeFetch(sb: Sandbox, files: Record<string, string>, commit = 'a'.repeat(40)): { fetch: FetchRepo; asked: SkillSource[]; cleaned: () => number } {
  const asked: SkillSource[] = [];
  let cleaned = 0;
  const fetch: FetchRepo = (source) => {
    asked.push(source);
    const dir = fs.mkdtempSync(path.join(sb.home, 'fetched-'));
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    }
    return { dir, commit, cleanup: () => { cleaned += 1; fs.rmSync(dir, { recursive: true, force: true }); } };
  };
  return { fetch, asked, cleaned: () => cleaned };
}

const REPO = {
  'skills/review/SKILL.md': '---\nname: review\ndescription: Review code\n---\nReview v1.\n',
  'skills/review/checklist.md': 'one\n',
  'skills/deploy/SKILL.md': '---\nname: deploy\ndescription: Deploy\n---\nDeploy v1.\n',
  'README.md': 'not a skill\n',
};

test('skills add copies the chosen skills, records where they came from, and sync carries them to clients', (t) => {
  const sb = createSandbox(t);
  runInit({ ...sb.opts, scope: 'global', clientsArg: 'claude-code,cursor' });
  const net = fakeFetch(sb, REPO);
  const result = runSkills({ ...sb.opts, subcommand: 'add', args: ['acme/skills@v2', 'review'], fetch: net.fetch });
  assert.deepEqual(result.changed, ['review']);
  assert.deepEqual(net.asked, [{ url: 'https://github.com/acme/skills.git', ref: 'v2' }]);
  assert.equal(net.cleaned(), 1, 'the download is deleted afterwards');
  assert.match(sb.read('.agents/skills/review/checklist.md'), /one/);
  assert.equal(sb.exists('.agents/skills/deploy'), false);
  const lock = sb.readJson('.agents/skills-lock.json') as { skills: Record<string, { source: string; ref: string; commit: string; path: string }> };
  assert.deepEqual(Object.keys(lock.skills), ['review']);
  assert.equal(lock.skills.review!.source, 'https://github.com/acme/skills.git');
  assert.equal(lock.skills.review!.ref, 'v2');
  assert.equal(lock.skills.review!.path, 'skills/review');

  runSkills({ ...sb.opts, subcommand: 'add', args: ['acme/skills'], fetch: net.fetch });
  assert.deepEqual(Object.keys((sb.readJson('.agents/skills-lock.json') as { skills: object }).skills), ['deploy', 'review']);
  assert.deepEqual(runSync({ ...sb.opts, scope: 'global' }).conflicts, []);
  assert.match(sb.read('.claude/skills/review/SKILL.md'), /Review v1\./);
  assert.match(sb.read('.cursor/skills/deploy/SKILL.md'), /Deploy v1\./);
});

test('adding again changes nothing, and a skill with the same name that you wrote is kept', (t) => {
  const sb = createSandbox(t);
  runInit({ ...sb.opts, scope: 'global', clientsArg: 'claude-code' });
  sb.write('.agents/skills/deploy/SKILL.md', 'My own deploy skill.\n');
  const net = fakeFetch(sb, REPO);
  const first = runSkills({ ...sb.opts, subcommand: 'add', args: ['acme/skills'], fetch: net.fetch });
  assert.deepEqual(first.changed, ['review']);
  assert.match(first.kept[0]!, /^deploy \(a skill with this name is already in \.agents\/skills/);
  assert.equal(sb.read('.agents/skills/deploy/SKILL.md'), 'My own deploy skill.\n');
  assert.equal(runSkills({ ...sb.opts, subcommand: 'add', args: ['acme/skills', 'review'], fetch: net.fetch }).changes.length, 0);
  assert.deepEqual(runSkills({ ...sb.opts, subcommand: 'add', args: ['acme/skills', 'deploy'], force: true, fetch: net.fetch }).changed, ['deploy']);
  assert.match(sb.read('.agents/skills/deploy/SKILL.md'), /Deploy v1\./);
});

test('update brings in newer versions but never overwrites a skill you edited', (t) => {
  const sb = createSandbox(t);
  runInit({ ...sb.opts, scope: 'global', clientsArg: 'claude-code' });
  runSkills({ ...sb.opts, subcommand: 'add', args: ['acme/skills'], fetch: fakeFetch(sb, REPO).fetch });

  const v2 = { ...REPO, 'skills/review/SKILL.md': '---\nname: review\ndescription: Review code\n---\nReview v2.\n', 'skills/deploy/SKILL.md': 'Deploy v2.\n' };
  sb.write('.agents/skills/deploy/SKILL.md', 'I changed deploy.\n');
  const net = fakeFetch(sb, v2, 'b'.repeat(40));
  const result = runSkills({ ...sb.opts, subcommand: 'update', fetch: net.fetch });
  assert.deepEqual(result.changed, ['review']);
  assert.equal(net.asked.length, 1, 'one download for both skills');
  assert.match(result.kept[0]!, /^deploy \(you edited it/);
  assert.match(sb.read('.agents/skills/review/SKILL.md'), /Review v2\./);
  assert.equal(sb.read('.agents/skills/deploy/SKILL.md'), 'I changed deploy.\n');
  assert.equal((sb.readJson('.agents/skills-lock.json') as { skills: Record<string, { commit: string }> }).skills.review!.commit, 'b'.repeat(40));

  runSkills({ ...sb.opts, subcommand: 'update', args: ['deploy'], force: true, fetch: net.fetch });
  assert.equal(sb.read('.agents/skills/deploy/SKILL.md'), 'Deploy v2.\n');
  assert.throws(() => runSkills({ ...sb.opts, subcommand: 'update', args: ['nope'], fetch: net.fetch }), /"nope" was not added/);
});

test('--dry-run writes nothing, and bad requests are refused with a clear message', (t) => {
  const sb = createSandbox(t);
  const net = fakeFetch(sb, REPO);
  assert.throws(() => runSkills({ ...sb.opts, subcommand: 'add', args: ['acme/skills'], fetch: net.fetch }), /is not set up yet/);
  runInit({ ...sb.opts, scope: 'global', clientsArg: 'claude-code' });
  const preview = runSkills({ ...sb.opts, subcommand: 'add', args: ['acme/skills'], dryRun: true, fetch: net.fetch });
  assert.ok(preview.changes.length > 0);
  assert.equal(sb.exists('.agents/skills/review'), false);
  assert.equal(sb.exists('.agents/skills-lock.json'), false);
  assert.throws(() => runSkills({ ...sb.opts, subcommand: 'add', args: [], fetch: net.fetch }), /Say where the skills are/);
  assert.throws(() => runSkills({ ...sb.opts, subcommand: 'add', args: ['acme/skills', 'missing'], fetch: net.fetch }), /has no skill called "missing". It has: deploy, review/);
  assert.throws(() => runSkills({ ...sb.opts, subcommand: 'add', args: ['acme/empty'], fetch: fakeFetch(sb, { 'README.md': 'x' }).fetch }), /has no skills/);
  assert.throws(() => runSkills({ ...sb.opts, subcommand: 'remove' }), /Unknown skills command "remove"/);
  assert.equal(net.cleaned(), 2, 'every download is deleted, even when the request fails');
});

test('a source is only ever owner/repo or https, and a ref cannot be read as a git option', () => {
  assert.deepEqual(parseSkillSource('acme/skills'), { url: 'https://github.com/acme/skills.git', ref: '' });
  assert.deepEqual(parseSkillSource('acme/skills.git@feature/x'), { url: 'https://github.com/acme/skills.git', ref: 'feature/x' });
  assert.deepEqual(parseSkillSource('https://git.example.com/team/skills.git#v1.2'), { url: 'https://git.example.com/team/skills.git', ref: 'v1.2' });
  for (const bad of ['git@github.com:acme/skills.git', 'ssh://host/x', 'file:///etc', 'ext::sh -c id', '/local/path', 'http://example.com/x', 'acme', 'acme/skills@--upload-pack=x', 'acme/skills@a..b', 'https://host/x y']) {
    assert.throws(() => parseSkillSource(bad), /not a source|not a usable/, bad);
  }
});

test('discovery looks in the usual folders, ignores links and unsafe names, and handles a repository that is one skill', (t) => {
  const sb = createSandbox(t);
  const repo = path.join(sb.home, 'repo');
  const write = (file: string, text = 'x'): void => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  write('skills/a/SKILL.md');
  write('.claude/skills/b/SKILL.md');
  write('.claude/skills/a/SKILL.md', 'duplicate name, first place wins');
  write('skills/.hidden/SKILL.md');
  write('skills/no-skill-file/readme.md');
  assert.deepEqual(discoverSkills(repo, 'repo').map((s) => [s.name, s.repoPath]), [['a', 'skills/a'], ['b', '.claude/skills/b']]);

  const single = path.join(sb.home, 'single');
  fs.mkdirSync(single);
  fs.writeFileSync(path.join(single, 'SKILL.md'), 'x');
  assert.deepEqual(discoverSkills(single, 'my-skill').map((s) => [s.name, s.repoPath]), [['my-skill', '.']]);
  assert.deepEqual(discoverSkills(single, '..'), []);

  const linked = path.join(sb.home, 'linked');
  fs.mkdirSync(path.join(linked, 'skills'), { recursive: true });
  fs.mkdirSync(path.join(sb.home, 'outside', 'x'), { recursive: true });
  fs.writeFileSync(path.join(sb.home, 'outside', 'x', 'SKILL.md'), 'x');
  fs.mkdirSync(path.join(sb.home, 'outside', 'skills'), { recursive: true });
  fs.renameSync(path.join(sb.home, 'outside', 'x'), path.join(sb.home, 'outside', 'skills', 'x'));
  try {
    fs.symlinkSync(path.join(sb.home, 'outside'), path.join(linked, '.claude'), 'junction');
  } catch {
    return;
  }
  assert.deepEqual(discoverSkills(linked, 'linked'), [], 'a folder reached through a link is not read');
});

test('the command line reads "skills add <source> <names> --scope workspace --force"', () => {
  const opts = parseCliArgs(['skills', 'add', 'acme/skills@v2', 'review', 'deploy', '--scope', 'workspace', '--force']);
  assert.equal(opts.command, 'skills');
  assert.equal(opts.subcommand, 'add');
  assert.equal(opts.value, 'acme/skills@v2\nreview\ndeploy');
  assert.equal(opts.scope, 'workspace');
  assert.equal(opts.force, true);
});
