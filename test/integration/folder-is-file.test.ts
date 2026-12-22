import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { listBackupSummaries } from '../../src/commands/restore.js';
import { findLatestSession, SESSION_CLIENTS } from '../../src/core/sessions.js';
import { runAudit, runDoctor, runInit, runMemory, runSync } from '../../src/index.js';
import { createSandbox, HERMES_DIR, snapshot, type Sandbox } from '../helpers.js';

// Where symlinks are turned off, Git checks out a linked folder as a text file holding the link's target (issue #19).
const POINTER = '../.github/skills';

function writeSetup(s: Sandbox): void {
  s.write('code/repo/AGENTS.md', '# Rules\n');
  s.write('code/repo/.agents/onesetup.config.json', { clients: ['claude-code', 'cursor', 'copilot'] });
}

const writeSkill = (s: Sandbox): void => s.write('code/repo/.agents/skills/demo/SKILL.md', '---\nname: demo\ndescription: d\n---\nBody\n');

for (const dir of ['.claude/skills', '.cursor/skills', '.github/skills']) {
  test(`a file at ${dir} is a conflict that sync never replaces, and the other clients still sync`, (t) => {
    const s = createSandbox(t);
    writeSetup(s);
    writeSkill(s);
    s.write(`code/repo/${dir}`, POINTER);

    for (const adopt of [false, true]) {
      const result = runSync({ ...s.opts, scope: 'workspace', adopt });
      assert.equal(result.conflicts.length, 1);
      assert.ok(result.conflicts[0]!.includes(`${path.join(s.repo, dir)} is a file, not a folder`));
      assert.equal(s.read(`code/repo/${dir}`), POINTER);
    }
    const other = dir === '.claude/skills' ? '.cursor/skills' : '.claude/skills';
    assert.ok(s.exists(`code/repo/${other}/demo/SKILL.md`));

    const audit = runAudit({ ...s.opts, scope: 'workspace' });
    assert.ok(audit.unreadable.some((u) => u.includes(path.join(s.repo, dir))));
  });

  test(`a file at ${dir} is left alone when there are no skills to share, and init accepts it`, (t) => {
    const s = createSandbox(t);
    writeSetup(s);
    s.write('code/repo/.gitignore', '');
    s.write(`code/repo/${dir}`, POINTER);
    assert.deepEqual(runSync({ ...s.opts, scope: 'workspace' }).conflicts, []);
    runInit({ ...s.opts, scope: 'workspace', clientsArg: 'claude-code,cursor,copilot', importExisting: true });
    assert.equal(s.read(`code/repo/${dir}`), POINTER);
  });
}

for (const name of ['skills', 'subagents']) {
  test(`sync stops without removing anything when .agents/${name} has become a file`, (t) => {
    const s = createSandbox(t);
    writeSetup(s);
    s.write('code/repo/.agents/subagents/helper.md', '---\nname: helper\ndescription: d\n---\nBody\n');
    writeSkill(s);
    runSync({ ...s.opts, scope: 'workspace' });
    assert.ok(s.exists('code/repo/.claude/agents/helper.md'));

    // Same state as a checkout that swapped the folder for a pointer file.
    const broken = createSandbox(t);
    for (const [file, text] of Object.entries(snapshot(s.repo, new RegExp(`^\\.agents/(?:${name}|\\.backups)(?:/|$)|/skills/demo$`)))) {
      broken.write(`code/repo/${file}`, text);
    }
    broken.write(`code/repo/.agents/${name}`, POINTER);
    const before = snapshot(broken.repo);
    assert.throws(() => runSync({ ...broken.opts, scope: 'workspace' }), /is a file, but Onesetup needs a folder there/);
    assert.deepEqual(snapshot(broken.repo), before);
    assert.ok(runAudit({ ...broken.opts, scope: 'workspace' }).unreadable.some((u) => u.includes(path.join('.agents', name))));
  });
}

test('a .agents/skills text file that leads to a folder is read as that folder, even when git has it as a link', (t) => {
  const s = createSandbox(t);
  writeSetup(s);
  s.write('code/repo/shared-skills/demo/SKILL.md', '---\nname: demo\ndescription: d\n---\nBody\n');
  s.write('code/repo/.agents/skills', '../shared-skills');
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: s.repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('update-index', '--add', '--cacheinfo', `120000,${git('hash-object', '-w', '.agents/skills')},.agents/skills`);
  const result = runSync({ ...s.opts, scope: 'workspace' });
  assert.deepEqual(result.conflicts, []);
  assert.ok(s.exists('code/repo/.claude/skills/demo/SKILL.md'));
  assert.equal(s.read('code/repo/.agents/skills'), '../shared-skills');
});

test('a .agents/skills text file that leads outside the repository is refused', (t) => {
  const s = createSandbox(t);
  writeSetup(s);
  s.write('code/outside/demo/SKILL.md', '---\nname: demo\ndescription: d\n---\nBody\n');
  s.write('code/repo/.agents/skills', '../../outside');
  assert.throws(() => runSync({ ...s.opts, scope: 'workspace' }), /resolves outside/);
});

for (const rel of ['.agents/skills', '.agents/subagents', '.claude/skills']) {
  test(`sync explains how to restore ${rel} when git has it as a link`, (t) => {
    const s = createSandbox(t);
    writeSetup(s);
    s.write(`code/repo/${rel}`, POINTER);
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: s.repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('update-index', '--add', '--cacheinfo', `120000,${git('hash-object', '-w', rel)},${rel}`);
    assert.throws(() => runSync({ ...s.opts, scope: 'workspace' }), (err: Error) => err.message.startsWith(`${rel}: a symbolic link in git, but a text file`));
    assert.equal(s.read(`code/repo/${rel}`), POINTER);
  });
}

const CLIENTS = { workspace: 'claude-code,codex,cursor,copilot,gemini-cli', global: 'claude-code,codex,cursor,hermes,openclaw,gemini-cli,antigravity' };
const BASE = { workspace: 'code/repo/', global: '' };
/** The setup without the state and backups that a failed run may still create. */
const userFiles = (s: Sandbox): Record<string, string> => snapshot(s.home, /(?:^|\/)\.backups(?:\/|$)|(?:^|\/)\.onesetup(?:\/|$)/);

const FILE_PATHS = {
  workspace: ['CLAUDE.md', 'AGENTS.md', '.mcp.json', '.claude/agents/code-reviewer.md', '.agents/mcp.json', '.agents/subagents/code-reviewer.md', '.agents/memory/DECISIONS.md'],
  global: ['.agents/AGENTS.md', '.agents/SOUL.md', '.agents/memory/MEMORY.md', '.claude/CLAUDE.md', '.claude/settings.json', '.codex/AGENTS.md', '.gemini/GEMINI.md', `${HERMES_DIR}/SOUL.md`],
};
for (const scope of ['workspace', 'global'] as const) {
  for (const rel of FILE_PATHS[scope]) {
    test(`a folder at ${scope} ${rel} is never replaced by a file`, (t) => {
      const s = createSandbox(t);
      const options = { ...s.opts, scope };
      runInit({ ...options, clientsArg: CLIENTS[scope] });
      runSync(options);
      const target = path.join(s.home, BASE[scope], rel);
      fs.rmSync(target, { force: true });
      s.write(`${BASE[scope]}${rel}/mine.txt`, 'mine');

      // Each of these may stop, but only with an error that names the path.
      for (const run of [() => runSync(options), () => runSync({ ...options, adopt: true }), () => runInit({ ...options, clientsArg: CLIENTS[scope], importExisting: false })]) {
        const before = userFiles(s);
        try {
          run();
        } catch (err) {
          assert.ok((err as Error).message.startsWith(`${target} is a folder, but Onesetup needs a file there`), (err as Error).message);
          assert.deepEqual(userFiles(s), before);
        }
        assert.equal(s.read(`${BASE[scope]}${rel}/mine.txt`), 'mine');
      }
      runDoctor(options);
    });
  }
}

for (const rel of ['.agents/.backups', '.agents/.state', '.claude', '.claude/agents', '.codex', '.cursor', '.cursor/rules', '.cursor/agents', '.github']) {
  test(`sync names the file at ${rel} that is in the way, and changes nothing`, (t) => {
    const s = createSandbox(t);
    runInit({ ...s.opts, scope: 'workspace', clientsArg: CLIENTS.workspace });
    fs.rmSync(path.join(s.repo, rel), { recursive: true, force: true });
    s.write(`code/repo/${rel}`, POINTER);
    const before = userFiles(s);
    assert.throws(() => runSync({ ...s.opts, scope: 'workspace' }), (err: Error) => err.message.startsWith(`${path.join(s.repo, rel)} is a file, but Onesetup needs a folder there`));
    assert.deepEqual(userFiles(s), before);
    listBackupSummaries('workspace', s.opts);
  });
}

for (const rel of ['skills', 'subagents', 'hooks', 'memory']) {
  test(`init names the file at .agents/${rel} that is in the way, and creates nothing`, (t) => {
    const s = createSandbox(t);
    s.write(`code/repo/.agents/${rel}`, POINTER);
    const before = userFiles(s);
    assert.throws(() => runInit({ ...s.opts, scope: 'workspace', clientsArg: 'claude-code' }), /is a file, but Onesetup needs a folder there/);
    assert.deepEqual(userFiles(s), before);
  });
}

for (const rel of [
  ...['.agents/memory/daily', '.claude/projects', '.codex/sessions', '.cursor/projects', '.gemini/tmp', '.gemini/antigravity/knowledge', '.gemini/antigravity/conversations'],
  ...[`${HERMES_DIR}/profiles`, `${HERMES_DIR}/memories`, '.openclaw/workspace/memory', 'AppData/Local/Claude-Data'],
]) {
  test(`a file at ~/${rel} does not stop memory, sessions, or sync`, (t) => {
    const s = createSandbox(t);
    s.write(`${HERMES_DIR}/config.yaml`, '');
    runInit({ ...s.opts, scope: 'global', clientsArg: CLIENTS.global });
    fs.rmSync(path.join(s.home, rel), { recursive: true, force: true });
    s.write(rel, 'x');
    assert.equal(runMemory(s.opts).problem, null);
    findLatestSession(SESSION_CLIENTS, { root: s.repo, home: s.home, env: s.opts.env });
    runSync({ ...s.opts, scope: 'global' });
    assert.equal(s.read(rel), 'x');
  });
}

for (const swap of ['folder', 'parent file'] as const) {
  test(`memories stay in every agent when shared memory is blocked by a ${swap}`, (t) => {
    const s = createSandbox(t);
    const options = { ...s.opts, scope: 'global' as const };
    s.write(`${HERMES_DIR}/memories/MEMORY.md`, 'Deploys run on Fridays\n');
    runInit({ ...options, clientsArg: 'hermes' });
    runSync(options);
    assert.match(s.read('.agents/memory/MEMORY.md'), /Deploys run on Fridays/);

    fs.rmSync(path.join(s.home, '.agents/memory'), { recursive: true, force: true });
    if (swap === 'folder') s.write('.agents/memory/MEMORY.md/mine.txt', 'mine');
    else s.write('.agents/memory', 'mine');
    assert.throws(() => runSync(options), /but Onesetup needs a/);
    assert.match(s.read(`${HERMES_DIR}/memories/MEMORY.md`), /Deploys run on Fridays/);
  });
}
