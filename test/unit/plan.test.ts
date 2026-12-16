import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { applyPlans, directoryFingerprint, nodeKind, Plan } from '../../src/core/plan.js';
import { createSandbox } from '../helpers.js';

test('Plan previews text writes, preserves CRLF, and leaves the disk alone until applied', (t) => {
  const s = createSandbox(t);
  const file = path.join(s.repo, 'rules.md');
  const plan = new Plan({ command: 'test', backupsDir: path.join(s.repo, '.backups'), boundary: s.repo });
  s.write('code/repo/rules.md', 'before\r\n');
  assert.equal(plan.writeText(file, 'before\n', 'rules'), false);
  assert.equal(plan.writeText(file, 'after\n', 'rules'), true);
  assert.equal(plan.read(file), 'after\r\n');
  assert.deepEqual(plan.messages, [`UPDATE rules (${file})`]);
  assert.match(plan.diff(), /-before\n\+after/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'before\r\n');
  const applied = plan.apply();
  assert.equal(fs.readFileSync(file, 'utf8'), 'after\r\n');
  applied.undo();
  assert.equal(fs.readFileSync(file, 'utf8'), 'before\r\n');
});

test('Plan detects concurrent changes between distinct byte sequences with identical UTF-8 decoding', (t) => {
  const s = createSandbox(t);
  const file = path.join(s.repo, 'asset.bin');
  const plan = new Plan({ command: 'test', backupsDir: path.join(s.repo, '.backups'), boundary: s.repo });
  fs.writeFileSync(file, Buffer.from([0xff]));
  plan.replace(file, { kind: 'file', bytes: Buffer.from([0x00]) }, 'Replace asset');
  assert.equal(plan.diff(), 'Replace asset');
  fs.writeFileSync(file, Buffer.from([0xfe]));
  assert.throws(() => plan.apply(), /changed by another program/);
  assert.deepEqual(fs.readFileSync(file), Buffer.from([0xfe]));
});

test('applyPlans rolls back the exact bytes from an earlier plan when a later plan fails', (t) => {
  const s = createSandbox(t);
  const file = path.join(s.repo, 'asset.bin');
  const target = path.join(s.repo, 'config.txt');
  const options = { command: 'test', backupsDir: path.join(s.repo, '.backups'), boundary: s.repo };
  const first = new Plan(options);
  const second = new Plan(options);
  const bytes = Buffer.from([0xff, 0, 0xfe]);
  fs.writeFileSync(file, bytes);
  first.replace(file, { kind: 'file', text: 'placeholder' }, 'Replace asset');
  second.writeText(target, 'planned', 'config');
  fs.writeFileSync(target, 'external edit');
  assert.throws(() => applyPlans([first, second]), /changed by another program/);
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.equal(fs.readFileSync(target, 'utf8'), 'external edit');
});

test('Plan enforces its write boundary and ignores empty changes', (t) => {
  const s = createSandbox(t);
  const plan = new Plan({ command: 'test', backupsDir: path.join(s.repo, '.backups'), boundary: s.repo });
  assert.throws(() => plan.writeText(path.join(s.home, 'outside.txt'), 'outside', 'outside'), /resolves outside/);
  assert.equal(plan.deleteFile(path.join(s.repo, 'absent.txt'), 'absent'), false);
  const applied = plan.apply();
  assert.equal(applied.backupDir, null);
  assert.doesNotThrow(() => applied.undo());
});

test('Plan can install and undo a directory copy and a directory link', (t) => {
  const s = createSandbox(t);
  const backupsDir = path.join(s.repo, '.backups');
  const source = path.join(s.repo, 'source');
  const copied = path.join(s.repo, 'copied');
  const linked = path.join(s.repo, 'linked');
  s.write('code/repo/source/nested/item.txt', 'fixture data');
  s.write('code/repo/copied/previous.txt', 'old contents');
  const original = directoryFingerprint(copied);
  const plan = new Plan({ command: 'test', backupsDir, boundary: s.repo, linkType: process.platform === 'win32' ? 'junction' : 'dir' });
  plan.replace(copied, { kind: 'dir', from: source, preserveLinks: true }, 'Copy directory');
  plan.replace(linked, { kind: 'link', target: source }, 'Link directory');
  assert.equal(plan.read(copied), null);
  const applied = plan.apply();
  assert.equal(nodeKind(linked), 'link');
  assert.equal(fs.readFileSync(path.join(linked, 'nested', 'item.txt'), 'utf8'), 'fixture data');
  assert.equal(directoryFingerprint(copied), directoryFingerprint(source));
  applied.undo();
  assert.equal(nodeKind(linked), 'none');
  assert.equal(directoryFingerprint(copied), original);
});

test('Plan deletes a file with a text diff and omits silent changes from previews', (t) => {
  const s = createSandbox(t);
  const removed = path.join(s.repo, 'removed.txt');
  const silent = path.join(s.repo, 'silent.txt');
  s.write('code/repo/removed.txt', 'delete this line\n');
  const plan = new Plan({ command: 'test', backupsDir: path.join(s.repo, '.backups'), boundary: s.repo });
  assert.equal(plan.deleteFile(removed, 'obsolete'), true);
  assert.equal(plan.read(removed), null);
  assert.equal(plan.writeText(silent, 'hidden from preview\n', 'internal', { silent: true }), true);
  assert.equal(plan.read(silent), 'hidden from preview\n');
  assert.equal(plan.messages.length, 1);
  assert.match(plan.diff(), /-delete this line/);
  assert.doesNotMatch(plan.diff(), /hidden from preview/);
  const applied = plan.apply();
  assert.equal(fs.existsSync(removed), false);
  assert.equal(fs.readFileSync(silent, 'utf8'), 'hidden from preview\n');
  applied.undo();
  assert.equal(fs.readFileSync(removed, 'utf8'), 'delete this line\n');
  assert.equal(fs.existsSync(silent), false);
});

test('applyPlans returns snapshot paths for applied plans, excluding empty plans', (t) => {
  const s = createSandbox(t);
  const backupsDir = path.join(s.repo, '.backups');
  const options = { command: 'test', backupsDir, boundary: s.repo };
  const plan = new Plan(options);
  plan.writeText(path.join(s.repo, 'new.txt'), 'new', 'new file');
  const [snapshot, ...extra] = applyPlans([new Plan(options), plan]);
  assert.ok(snapshot);
  assert.equal(path.dirname(snapshot), backupsDir);
  assert.deepEqual(extra, []);
  assert.ok(fs.existsSync(path.join(snapshot, 'manifest.json')));
});

test('a rollback failure reports both errors and continues undoing other file writes', (t) => {
  const s = createSandbox(t);
  const options = { command: 'test', backupsDir: path.join(s.repo, '.backups'), boundary: s.repo };
  const first = new Plan(options);
  const second = new Plan(options);
  const firstFile = path.join(s.repo, 'first.txt');
  const deniedFile = path.join(s.repo, 'denied.txt');
  const changedFile = path.join(s.repo, 'changed.txt');
  s.write('code/repo/first.txt', 'original first');
  s.write('code/repo/denied.txt', 'original denied');
  first.writeText(firstFile, 'new first', 'first');
  first.writeText(deniedFile, 'new denied', 'denied');
  second.writeText(changedFile, 'planned', 'changed');
  fs.writeFileSync(changedFile, 'external edit');
  const realRename = fs.renameSync;
  let writesToDenied = 0;
  const rename = t.mock.method(fs, 'renameSync', (source: fs.PathLike, target: fs.PathLike) => {
    if (String(target) === deniedFile && ++writesToDenied === 2) throw new Error('restore denied by fixture');
    realRename(source, target);
  });
  try {
    assert.throws(() => applyPlans([first, second]), (error: unknown) =>
      error instanceof AggregateError && /changed by another program/.test(error.message) && /restore denied by fixture/.test(error.message)
    );
  } finally {
    rename.mock.restore();
  }
  assert.equal(fs.readFileSync(firstFile, 'utf8'), 'original first');
  assert.equal(fs.readFileSync(deniedFile, 'utf8'), 'new denied');
  assert.equal(fs.readFileSync(changedFile, 'utf8'), 'external edit');
});

test('undoing a file that became a link to a folder restores the file and leaves the folder alone', (t) => {
  const s = createSandbox(t);
  const file = path.join(s.repo, 'linked');
  const folder = path.join(s.repo, 'folder');
  s.write('code/repo/linked', 'mine');
  s.write('code/repo/folder/keep.txt', 'keep');
  const plan = new Plan({ command: 'test', backupsDir: path.join(s.repo, '.backups'), boundary: s.repo, linkType: process.platform === 'win32' ? 'junction' : 'dir' });
  plan.replace(file, { kind: 'link', target: folder }, 'Link');
  plan.apply().undo();
  assert.equal(nodeKind(file), 'file');
  assert.equal(fs.readFileSync(file, 'utf8'), 'mine');
  assert.deepEqual(fs.readdirSync(folder), ['keep.txt']);
});

test('a plan can still put files where it first removes a file or folder that is in the way', (t) => {
  const s = createSandbox(t);
  const parent = path.join(s.repo, 'parent');
  s.write('code/repo/parent', 'old');
  const plan = new Plan({ command: 'test', backupsDir: path.join(s.repo, '.backups'), boundary: s.repo });
  plan.replace(parent, { kind: 'none' }, 'Remove');
  plan.writeText(path.join(parent, 'child.md'), 'new\n', 'child');
  plan.apply();
  assert.equal(s.read('code/repo/parent/child.md'), 'new\n');
});
