import assert from 'node:assert/strict';
import { test } from 'node:test';
import { entries, log } from '../src/log.js';

test('remembers messages', () => {
  log('hello');
  assert.deepEqual(entries, ['hello']);
});
