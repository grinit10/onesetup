import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { entries } from './src/log.js';

beforeEach(() => void (entries.length = 0));

test('a quoted field can contain a comma', async () => {
  const { parseLine } = await import('./src/parse.js');
  assert.deepEqual(parseLine('"Doe, Jane", jane@example.com'), ['Doe, Jane', 'jane@example.com']);
});
test('an email address is in lower case', async () => {
  const { toContact } = await import('./src/contact.js');
  assert.deepEqual(toContact(['Jane', 'Jane@Example.com']), { name: 'Jane', email: 'jane@example.com' });
});
test('contacts are validated', async () => {
  const { isValid } = await import('./src/validate.js');
  assert.equal(isValid({ name: 'Jane', email: 'jane@example.com' }), true);
  assert.equal(entries.length, 0);
  for (const email of ['jane', '@example.com', 'jane@', 'a@b@c']) assert.equal(isValid({ name: 'Jane', email }), false);
  assert.equal(isValid({ name: '', email: 'jane@example.com' }), false);
  assert.equal(entries.length, 5);
  assert.ok(entries[0].includes('Jane'));
});
test('an import leaves out invalid and duplicate contacts', async () => {
  const { importContacts } = await import('./src/import.js');
  assert.deepEqual(importContacts('Jane,jane@example.com\n\nJoe,joe\nJane 2,JANE@example.com\n'), [{ name: 'Jane', email: 'jane@example.com' }]);
});
test('a duplicate is logged', async () => {
  const { importContacts } = await import('./src/import.js');
  importContacts('Jane,jane@example.com\nJane 2,jane@example.com');
  assert.ok(entries.includes('duplicate'));
});
test('the log has no email address', async () => {
  const { importContacts } = await import('./src/import.js');
  importContacts('Jane,jane@example.com\nJoe,joe@\nJane 2,jane@example.com');
  assert.ok(entries.length >= 2);
  assert.ok(entries.every((entry) => !String(entry).includes('@')));
});
