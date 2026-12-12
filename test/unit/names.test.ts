import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { assertSafeFileName, isInside, isSafeFileName, normalizeHookScript } from '../../src/core/names.js';

test('portable file names reject path punctuation, hidden names, trailing dots and invalid lengths', () => {
  for (const invalid of [null, '', 'x'.repeat(129), 'a/b', 'a\\b', '.hidden', 'ends.', 'ends ']) {
    assert.equal(isSafeFileName(invalid), false);
  }
  assert.equal(isSafeFileName('x'.repeat(128)), true);
  assert.doesNotThrow(() => assertSafeFileName('review-agent.md', 'agent'));
  assert.throws(() => assertSafeFileName('../agent.md', 'agent'), /Unsafe agent name/);
});

test('hook script paths accept safe spaces and reject escaping or ambiguous segments', () => {
  assert.equal(normalizeHookScript('./hooks/my task.mjs'), 'hooks/my task.mjs');
  for (const invalid of ['/root.mjs', 'hooks/../run.mjs', 'hooks//run.mjs', 'hooks/a&b.mjs']) {
    assert.throws(() => normalizeHookScript(invalid), /Unsafe hook script path/);
  }
});

test('path containment requires a segment boundary', () => {
  const root = path.resolve('workspace');
  assert.equal(isInside(root, root), true);
  assert.equal(isInside(path.join(root, 'child'), root), true);
  assert.equal(isInside(`${root}-extra`, root), false);
  assert.equal(isInside(path.join(root, '..', 'outside'), root), false);
  assert.equal(isInside(root, path.parse(root).root), true);
});
