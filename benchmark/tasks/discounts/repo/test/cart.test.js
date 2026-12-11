import assert from 'node:assert/strict';
import { test } from 'node:test';
import { total } from '../src/cart.js';

test('adds up the items', () => {
  assert.equal(total({ items: [{ price: 250, quantity: 2 }, { price: 99, quantity: 1 }] }), 599);
});
