import assert from 'node:assert/strict';
import test from 'node:test';
import { addCaptureMark, dropStaleMark, readCaptureMark } from '../../src/core/capture-mark.js';

const mark = { auto: true, client: 'codex', at: '2026-12-12T08:00:00Z' };

test('capture marks round-trip and withstand line ending conversion', () => {
  const note = addCaptureMark('# Handoff\n\nNext task\n', mark);
  assert.deepEqual(readCaptureMark(note), mark);
  assert.deepEqual(readCaptureMark(note.replace(/\n/g, '\r\n')), mark);
  assert.equal(dropStaleMark(note), note);
  assert.deepEqual(readCaptureMark(addCaptureMark('Manual capture', { ...mark, auto: false })), { ...mark, auto: false });
});

test('edited notes, malformed marks and plain text are treated as manual notes', () => {
  const edited = addCaptureMark('Original', mark).replace('Original', 'Edited');
  assert.equal(readCaptureMark(edited), null);
  assert.equal(dropStaleMark(edited), 'Edited\n');
  assert.equal(readCaptureMark('Plain text'), null);
  assert.equal(dropStaleMark('Plain text\r\n\r\n'), 'Plain text\n');
  assert.equal(readCaptureMark('Note\n<!-- onesetup:capture {bad JSON} -->\n'), null);
  assert.equal(readCaptureMark('Note\n<!-- onesetup:capture {} -->\n'), null);
});
