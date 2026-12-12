import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  claudeMemoryStore,
  claudeProjectDirs,
  dailyNoteNames,
  entryKey,
  fileStore,
  GEMINI_MEMORY_HEADING,
  hashKey,
  listCodec,
  markdownCodec,
  mergeMemory,
  parseMarkdown,
  parseMemoryState,
  planMemory,
  project,
  renderMarkdown,
  readMarkdownSection,
  sectionCodec,
  type MemoryEntry,
} from '../../src/core/memory.js';
import { Plan } from '../../src/core/plan.js';
import { createSandbox } from '../helpers.js';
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

test('memory planning retains titles, tracks projected entries and leaves unselected documents alone', (t) => {
  const s = createSandbox(t);
  const io = new Plan({ command: 'memory fixture', backupsDir: path.join(s.home, 'backups') });
  s.write('canonical.md', '# Existing Title\n\n- Short\n- A longer entry that does not fit\n');
  s.write('state.json', { version: 2, documents: { unrelated: { canonical: ['prior-hash'] } } });
  const state = path.join(s.home, 'state.json');
  const canonical = fileStore(io, { id: 'canonical', label: 'Canonical', path: path.join(s.home, 'canonical.md'), canCreate: true });
  const limited = fileStore(io, { id: 'target', label: 'Target', path: path.join(s.home, 'limited.md'), canCreate: true, codec: sectionCodec, limit: 8 });
  const absent = fileStore(io, { id: 'absent', label: 'Absent', path: path.join(s.home, 'absent.md'), canCreate: false });
  const result = planMemory(io, state, [{ id: 'memory', label: 'memory', stores: [canonical, limited, absent] }]);
  assert.match(result.notes.join('\n'), /Target holds 8 characters, so 1 entry/);
  assert.equal(io.read(path.join(s.home, 'limited.md')), 'Short');
  assert.equal(io.read(path.join(s.home, 'absent.md')), null);
  assert.match(io.read(path.join(s.home, 'canonical.md')) ?? '', /^# Existing Title/);
  assert.deepEqual(parseMemoryState(io.read(state)).documents.unrelated, { canonical: ['prior-hash'] });
  assert.equal(parseMemoryState(io.read(state)).documents.memory?.target?.length, 1);
  assert.deepEqual(parseMemoryState('broken'), { version: 2, documents: {} });
  assert.deepEqual(parseMemoryState(null), { version: 2, documents: {} });
});

test('Claude memory store builds its index, retains unrelated text and removes the dropped file', (t) => {
  const s = createSandbox(t);
  const io = new Plan({ command: 'Claude memory fixture', backupsDir: path.join(s.home, 'backups') });
  const dir = path.join(s.home, 'memories');
  s.write('memories/MEMORY.md', '# Index\n\nKeep this paragraph.\n- [old](old.md)\n');
  s.write('memories/old.md', '---\nname: Old\ndescription: Prior note\n---\nOld content.');
  s.write('memories/keep.md', '---\nonesetup: true\n---\nKeep this entry.');
  s.write('memories/empty.md', '---\nonesetup: true\n---\n');
  const store = claudeMemoryStore(io, { id: 'claude', label: 'Claude', dir });
  assert.deepEqual(store.entries?.map((entry) => entry.text), ['Keep this entry.', '**Old**: Prior note\n\nOld content.']);
  store.write?.([{ kind: 'para', text: 'Keep this entry.' }, { kind: 'para', text: 'New entry.' }]);
  assert.equal(io.read(path.join(dir, 'old.md')), null);
  assert.match(io.read(path.join(dir, 'new-entry.md')) ?? '', /onesetup: true[\s\S]*New entry\./);
  const index = io.read(path.join(dir, 'MEMORY.md')) ?? '';
  assert.match(index, /Keep this paragraph/);
  assert.match(index, /\[new-entry\]\(new-entry\.md\)/);
  assert.doesNotMatch(index, /\(old\.md\)/);
  assert.equal(claudeMemoryStore(io, { id: 'missing', label: 'Missing', dir: path.join(s.home, 'missing') }).entries, null);
});

test('memory discovery matches the project key and collects unique daily notes', (t) => {
  const s = createSandbox(t);
  const slug = s.repo.replace(/[^a-zA-Z0-9]/g, '-').toUpperCase();
  assert.deepEqual(claudeProjectDirs(s.home, s.repo), []);
  s.write(`projects/${slug}/memory/MEMORY.md`, '# Index');
  s.write('projects/other/memory/MEMORY.md', '# Other');
  assert.deepEqual(claudeProjectDirs(s.home, s.repo), [path.join(s.home, 'projects', slug, 'memory')]);
  s.write('first/2026-12-12.md', 'shared');
  s.write('second/2026-12-12.md', 'shared');
  s.write('second/2026-12-11_review.md', 'older');
  s.write('second/MEMORY.md', 'not daily');
  assert.deepEqual(dailyNoteNames(...['first', 'second', 'unused'].map((dir) => path.join(s.home, dir))), ['2026-12-11_review.md', '2026-12-12.md']);
  assert.equal(readMarkdownSection(null, GEMINI_MEMORY_HEADING), null);
  assert.equal(readMarkdownSection('# No memory', GEMINI_MEMORY_HEADING), null);
  assert.equal(readMarkdownSection(`# Rules\r\n${GEMINI_MEMORY_HEADING}\r\n- Keep\r\n### Subheading\r\n## Other\r\n- Ignore`, GEMINI_MEMORY_HEADING), '- Keep\n### Subheading');
});
