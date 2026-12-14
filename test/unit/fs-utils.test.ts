import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { atomicWriteFile, deepEqual, dirsEqual, isSameLocation, isSymlinkEntry, nowStamp, realLocation, toPosix, uniquePath } from '../../src/core/fs-utils.js';
import { createSandbox } from '../helpers.js';

test('filesystem helpers normalize paths and compare nested values', () => {
  assert.equal(toPosix('one\\two\\three'), 'one/two/three');
  assert.match(nowStamp(), /^\d{8}-\d{6}$/);
  assert.equal(deepEqual(NaN, NaN), true);
  assert.equal(deepEqual(null, {}), false);
  assert.equal(deepEqual('a', {}), false);
  assert.equal(deepEqual({}, 'a'), false);
  assert.equal(deepEqual(new Date(0), new Date(0)), true);
  assert.equal(deepEqual(new Date(0), new Date(1)), false);
  assert.equal(deepEqual(new Date(0), {}), false);
  assert.equal(deepEqual({}, new Date(0)), false);
  assert.equal(deepEqual([], {}), false);
  assert.equal(deepEqual([1], [1, 2]), false);
  assert.equal(deepEqual({ value: [1, 2] }, { value: [1, 2] }), true);
  assert.equal(deepEqual({ one: 1 }, {}), false);
  assert.equal(deepEqual({ one: 1 }, { two: 1 }), false);
});

test('directory comparison checks nested byte contents and entry shape', (t) => {
  const s = createSandbox(t);
  const left = path.join(s.home, 'left');
  const right = path.join(s.home, 'right');
  s.write('left/nested/value', 'abc');
  s.write('right/nested/value', 'abc');
  assert.equal(dirsEqual(left, right), true);
  s.write('right/nested/value', 'xyz');
  assert.equal(dirsEqual(left, right), false);
  s.write('right/nested/value', 'longer');
  assert.equal(dirsEqual(left, right), false);
  s.write('right/extra', '');
  assert.equal(dirsEqual(left, right), false);
  assert.equal(isSameLocation(left, left), true);
  assert.equal(isSameLocation(left, right), false);
  assert.equal(isSameLocation(left, path.join(right, 'missing')), false);
  // Windows may return a different letter case or short name from the JavaScript realpath, so check the folder name.
  assert.equal(path.basename(realLocation(left)).toLowerCase(), 'left');
  assert.equal(isSymlinkEntry(left), false);
  assert.equal(isSymlinkEntry(path.join(left, 'missing')), false);
});

test('atomic writes retry temporary rename failures and clear their temporary file', (t) => {
  const s = createSandbox(t);
  const file = path.join(s.repo, 'config.json');
  atomicWriteFile(file, 'initial');
  const realRename = fs.renameSync;
  let attempts = 0;
  const rename = t.mock.method(fs, 'renameSync', (source: fs.PathLike, target: fs.PathLike) => {
    attempts += 1;
    if (attempts === 1) throw Object.assign(new Error('temporarily busy'), { code: 'EBUSY' });
    realRename(source, target);
  });
  atomicWriteFile(file, 'new');
  assert.equal(rename.mock.callCount(), 2);
  rename.mock.restore();
  assert.deepEqual(fs.readdirSync(s.repo), ['config.json']);
  assert.equal(fs.readFileSync(file, 'utf8'), 'new');
  assert.equal(uniquePath(s.repo, 'config', '.json'), path.join(s.repo, 'config-2.json'));
  assert.equal(uniquePath(s.repo, 'unused'), path.join(s.repo, 'unused'));
});

test('atomic writes preserve the destination when rename fails permanently', (t) => {
  const s = createSandbox(t);
  const file = path.join(s.repo, 'config.json');
  atomicWriteFile(file, 'initial');
  const rename = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('disk failure'), { code: 'EIO' }); });
  assert.throws(() => atomicWriteFile(file, 'new'), /disk failure/);
  rename.mock.restore();
  assert.deepEqual(fs.readdirSync(s.repo), ['config.json']);
  assert.equal(fs.readFileSync(file, 'utf8'), 'initial');
});
