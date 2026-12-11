import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCliArgs } from '../../src/cli.js';
import { unifiedDiff } from '../../src/core/diff.js';
import { redactSecrets } from '../../src/core/redact.js';
import { parseFrontmatter, renderFrontmatter } from '../../src/core/frontmatter.js';
import { editJsonSection, parseJsonc } from '../../src/core/jsonc.js';
import { isInside, isSafeFileName } from '../../src/core/names.js';

test('frontmatter values survive a render and parse', () => {
  const values = ['Reviews regex: use for patterns', 'say "hi" # now', 'true', '  padded ', 'a\nb', "it's", 'C:\\x', '- dash', '[x]', 'plain text'];
  for (const description of values) {
    const parsed = parseFrontmatter(renderFrontmatter({ description, readonly: false }, 'Body'));
    assert.deepEqual(parsed, { meta: { description, readonly: false }, body: 'Body' });
  }
});

test('literal blocks keep their line structure', () => {
  const { meta } = parseFrontmatter('---\nd: |\n  one\n    two\n\n  three\nname: x\n---\n');
  assert.deepEqual(meta, { d: 'one\n  two\n\nthree', name: 'x' });
});

test('editJsonSection touches only the requested keys', () => {
  const source = '{\n  // keep\n  "a": 1,\n  "s": {\n    "old": 1, // gone\n    "mine": 2\n  }\n}\n';
  const out = editJsonSection(source, 'x.json', { section: ['s'], set: { next: { b: true } }, remove: ['old', 'absent'] });
  assert.match(out, /\/\/ keep/);
  assert.deepEqual(parseJsonc(out, 'x.json'), { a: 1, s: { mine: 2, next: { b: true } } });
  assert.throws(() => editJsonSection('{"s": []}', 'x.json', { section: ['s'], set: { a: 1 }, remove: [] }), /not an object/);
});

test('editJsonSection produces valid output for every object layout', () => {
  const layouts = [
    '{}',
    '{"s":{}}',
    '{ "s": { "a": 1 } }',
    '{\n  "s": {\n    "a": 1 // note\n  }\n}\n',
    '{\n  "s": {\n    "a": 1, // note\n  },\n}\n',
    '{\n  "s": {\n    // only a comment\n  }\n}\n',
    '{\n  "s": { /* x */ }\n}\n',
    '{\n  "s": {\n    "a": 1\n    /* block\n comment */\n  }\n}\n',
    '{\n  "s": {\n    "a": 1\n    , "b": 2 }\n}\n',
  ];
  for (const source of layouts) {
    const before = (parseJsonc(source, 'x') as { s?: object }).s ?? {};
    const out = editJsonSection(source, 'x', { section: ['s'], set: { n1: { x: [1] }, n2: 'v' }, remove: [] });
    assert.deepEqual(parseJsonc(out, 'x'), { s: { ...before, n1: { x: [1] }, n2: 'v' } }, source);
    const comments = source.match(/\/\/.*|\/\*[\s\S]*?\*\//g) ?? [];
    for (const c of comments) assert.ok(out.includes(c), source);
    const undone = editJsonSection(out, 'x', { section: ['s'], set: {}, remove: ['n1', 'n2'] });
    assert.deepEqual(parseJsonc(undone, 'x'), { s: before }, source);
  }
});

test('JSON errors name the file and line', () => {
  assert.throws(() => parseJsonc('{\n  "a": \n}', 'settings.json'), /settings\.json.*line 3/);
});

test('unified diffs have correct hunk headers', () => {
  const lines = Array.from({ length: 20 }, (_, i) => `l${i + 1}`);
  const before = lines.join('\n') + '\n';
  const after = lines.map((l) => (l === 'l10' ? 'changed' : l)).join('\n') + '\n';
  const diff = unifiedDiff('f', before, after);
  assert.match(diff, /@@ -7,7 \+7,7 @@\n l7\n l8\n l9\n-l10\n\+changed\n l11/);
  assert.match(unifiedDiff('f', null, 'x\n'), /--- \/dev\/null\n\+\+\+ f\n@@ -0,0 \+1,1 @@\n\+x/);
});

test('diffs hide every line of a private key', () => {
  const key = '-----BEGIN PRIVATE KEY-----\nMIIEfirst\nMIIEsecond\n-----END PRIVATE KEY-----';
  const added = unifiedDiff('f', 'a\n', `a\n${key}\nb\n`);
  assert.doesNotMatch(added, /MIIE/);
  assert.match(added, /\+b$/);
  assert.doesNotMatch(unifiedDiff('f', `${key}\r\nold\r\n`, `${key}\nnew\n`), /MIIE/);
});

test('credentials are redacted in JSON, TOML, and URLs', () => {
  assert.equal(redactSecrets('  "API_KEY": "abc",'), '  "API_KEY": <redacted>');
  assert.equal(redactSecrets('GITHUB_TOKEN = "abc"'), 'GITHUB_TOKEN = <redacted>');
  assert.equal(redactSecrets('"url": "https://x/mcp?api_key=abc&b=1"'), '"url": "https://x/mcp?api_key=<redacted>&b=1"');
  assert.equal(redactSecrets('"command": "npx"'), '"command": "npx"');
});

test('path helpers reject escapes and sibling prefixes', () => {
  for (const bad of ['', '.', '..', '.hidden', 'a/b', 'a\\b', 'c:x', 'a\u0000', 'x.']) assert.equal(isSafeFileName(bad), false, bad);
  assert.equal(isSafeFileName('Code Reviewer'), true);
  assert.equal(isInside('/a/skills-private/x', '/a/skills'), false);
  assert.equal(isInside('/a/skills/x', '/a/skills'), true);
});

test('CLI options that need a value say so', () => {
  assert.throws(() => parseCliArgs(['sync', '--clients']), /--clients needs a value/);
  assert.throws(() => parseCliArgs(['sync', '--clients', '--check']), /--clients needs a value/);
  assert.equal(parseCliArgs(['check']).check, true);
  assert.equal(parseCliArgs(['init']).scope, 'global');
});
