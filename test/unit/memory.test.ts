import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  entryKey,
  hashKey,
  listCodec,
  markdownCodec,
  mergeMemory,
  parseMarkdown,
  project,
  renderMarkdown,
  sectionCodec,
  type MemoryEntry,
} from '../../src/core/memory.js';
import { envDir } from '../../src/core/paths.js';
import { composeInstructions, meaningfulText, PROFILE_TEMPLATES } from '../../src/core/profile.js';

const texts = (entries: readonly MemoryEntry[]): string[] => entries.map((e) => e.text);
const keys = (entries: readonly MemoryEntry[]): Set<string> => new Set(entries.map((e) => hashKey(entryKey(e))));

test('Markdown memory reads as entries and writes back the same', () => {
  const text = '## Tools\n\n- Use pnpm\n- Tests run with\n  node --test\n\nA paragraph\nover two lines.\n\n```sh\nnpm test\n```\n\n---\n\n<!-- a note -->';
  const entries = parseMarkdown(text);
  assert.deepEqual(
    entries.map((e) => e.kind),
    ['heading', 'item', 'item', 'para', 'code', 'heading', 'comment']
  );
  assert.equal(renderMarkdown(entries), `${text}\n`);
  // The same entry with another list marker or spacing is the same entry.
  assert.equal(entryKey({ kind: 'item', text: '*  Use   pnpm' }), entryKey({ kind: 'item', text: '- Use pnpm' }));
});

test('Hermes memory is split on its section sign, and each store takes only what it can hold', () => {
  const entries = sectionCodec.parse('Prefers tabs\r\n§\r\nWorks in UTC');
  assert.deepEqual(texts(entries), ['Prefers tabs', 'Works in UTC']);
  assert.equal(sectionCodec.render(entries), 'Prefers tabs\n§\nWorks in UTC');
  // Comments and empty template fields are not memories.
  assert.equal(sectionCodec.accepts({ kind: 'comment', text: '<!-- x -->' }), false);
  assert.equal(sectionCodec.accepts({ kind: 'para', text: '**Name:**' }), false);
  // A character limit keeps the first entries and reports the rest.
  const { kept, left } = project({ codec: sectionCodec, limit: 20 }, entries);
  assert.deepEqual([texts(kept), left], [['Prefers tabs'], 1]);
});

test('merging adds what any store learned, in the canonical order', () => {
  const canonical = parseMarkdown('- a\n- b');
  const hermes = sectionCodec.parse('a\n§\nc');
  const gemini = listCodec.parse('- b\n- d');
  const merged = mergeMemory([
    { entries: canonical, codec: markdownCodec },
    { entries: hermes, codec: sectionCodec },
    { entries: gemini, codec: listCodec },
  ]);
  assert.deepEqual(texts(merged), ['- a', '- c', '- b', '- d']);
});

test('an entry removed from one store is removed everywhere, but only once it was synced there', () => {
  const synced = parseMarkdown('- a\n- b');
  const last = keys(synced);
  // Hermes dropped "a" after the last sync: it goes.
  const removed = mergeMemory([
    { entries: synced, codec: markdownCodec, last },
    { entries: sectionCodec.parse('b'), codec: sectionCodec, last },
  ]);
  assert.deepEqual(texts(removed), ['- b']);
  // A store that was never synced, or was turned off for a while, only adds: it never removes what it did not see.
  // Its first entry follows nothing there, so it goes first.
  const added = mergeMemory([
    { entries: synced, codec: markdownCodec, last },
    { entries: sectionCodec.parse('c'), codec: sectionCodec },
  ]);
  assert.deepEqual(texts(added), ['- c', '- a', '- b']);
  // A store whose file does not exist yet removes nothing either.
  assert.deepEqual(texts(mergeMemory([{ entries: synced, codec: markdownCodec, last }, { entries: null, codec: sectionCodec, last }])), ['- a', '- b']);
});

test('profile templates count as empty, and only filled-in documents join the instructions', () => {
  assert.equal(meaningfulText(PROFILE_TEMPLATES.soul), '');
  const read = (part: string): string => (part === 'soul' ? 'Be calm.' : '');
  const composed = composeInstructions('# Rules\n\nUse tabs.', ['soul', 'identity'], read);
  assert.match(composed, /^# Rules\n\nUse tabs\.\n\n---\n\n# Profile\n/);
  assert.match(composed, /## Soul\n\n<!-- From ~\/\.agents\/SOUL\.md -->\n\nBe calm\./);
  assert.doesNotMatch(composed, /## Identity/);
  assert.equal(composeInstructions('# Rules', ['soul'], () => ''), '# Rules');
});

test("a folder from this user's environment is not used for another home", () => {
  const real = os.homedir();
  const other = path.join(os.tmpdir(), 'not-a-real-home-xyz');
  const realAppData = path.join(real, 'AppData', 'Roaming');
  assert.equal(envDir(realAppData, real), realAppData);
  assert.equal(envDir(realAppData, other), undefined);
  assert.equal(envDir(path.join(other, 'AppData'), other), path.join(other, 'AppData'));
  // A folder outside every home, such as a redirected AppData, is used as it is.
  const elsewhere = path.resolve(path.parse(real).root, 'shared-profile-xyz', 'AppData');
  assert.equal(envDir(elsewhere, other), elsewhere);
  assert.equal(envDir(undefined, real), undefined);
});
