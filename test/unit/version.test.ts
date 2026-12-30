import assert from 'node:assert/strict';
import test from 'node:test';
import { compareSemver, findPackageJson, getVersion, isOlderVersion, parseSemver } from '../../src/core/version.js';

test('version helpers parse, compare, and detect older or legacy versions', () => {
  assert.ok(findPackageJson().endsWith('package.json'));
  assert.match(getVersion(), /^\d+\.\d+\.\d+/);
  assert.equal(getVersion('/nonexistent-dir-onesetup'), 'unknown');

  assert.deepEqual(parseSemver('0.3.3'), [0, 3, 3]);
  assert.deepEqual(parseSemver('v1.2.3-beta.1'), [1, 2, 3]);
  assert.equal(parseSemver('unknown'), null);

  assert.equal(compareSemver('0.3.0', '0.3.3'), -1);
  assert.equal(compareSemver('0.3.3', '0.3.3'), 0);
  assert.equal(compareSemver('1.0.0', '0.9.9'), 1);
  assert.equal(compareSemver('unknown', '0.3.3'), 0);

  assert.equal(isOlderVersion('0.3.0', '0.3.3'), true);
  assert.equal(isOlderVersion('0.3.3', '0.3.3'), false);
  assert.equal(isOlderVersion('0.4.0', '0.3.3'), false);
  assert.equal(isOlderVersion(undefined, '0.3.3'), true);
  assert.equal(isOlderVersion(null, '0.3.3'), true);
  assert.equal(isOlderVersion('invalid', '0.3.3'), true);
  assert.equal(isOlderVersion('0.3.0', 'unknown'), false);
});
