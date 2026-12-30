import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFrontmatter, parseYamlFrontmatter } from '../../src/core/frontmatter.js';

test('parseFrontmatter parses scalar fields, quoted strings, booleans, and CRLF', () => {
  const md = '---\r\nname: code-reviewer\r\ndescription: "Reviews diffs cleanly"\r\nreadonly: true\r\n---\r\n\r\nBody line 1.\r\n';
  const res = parseFrontmatter(md);
  assert.equal(res.meta.name, 'code-reviewer');
  assert.equal(res.meta.description, 'Reviews diffs cleanly');
  assert.equal(res.meta.readonly, true);
  assert.equal(res.body, 'Body line 1.');
});

test('parseFrontmatter parses folded >- multiline description', () => {
  const md = `---\nname: agent-handoff\ndescription: >-\n  First line\n  second line\n---\n\n# Heading\n`;
  const res = parseFrontmatter(md);
  assert.equal(res.meta.name, 'agent-handoff');
  assert.equal(res.meta.description, 'First line second line');
  assert.equal(res.body, '# Heading');
});

test('parseFrontmatter returns empty meta when frontmatter is absent', () => {
  const res = parseFrontmatter('# Plain Markdown\n\nHello.');
  assert.deepEqual(res.meta, {});
  assert.equal(res.body, '# Plain Markdown\n\nHello.');
});

test('parseYamlFrontmatter preserves unquoted colons in scalars and parses inline and bullet arrays', () => {
  const md = [
    '---',
    'description: Audits Onesetup security boundaries: untrusted repos, symlink traversal',
    'targets: [claude-code, codex]',
    'excludeTargets: []',
    'globs:',
    '  - "**/*.ts"',
    '  - "src/**/*.tsx"',
    '---',
    '',
    'Body text.',
  ].join('\n');
  const res = parseYamlFrontmatter(md);
  assert.equal(res.meta.description, 'Audits Onesetup security boundaries: untrusted repos, symlink traversal');
  assert.deepEqual(res.meta.targets, ['claude-code', 'codex']);
  assert.deepEqual(res.meta.excludeTargets, []);
  assert.deepEqual(res.meta.globs, ['**/*.ts', 'src/**/*.tsx']);
  assert.equal(res.body, 'Body text.');
});
