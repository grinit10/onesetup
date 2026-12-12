import assert from 'node:assert/strict';
import test from 'node:test';
import { editYamlSection, readYamlScalar, readYamlSection } from '../../src/core/yaml.js';

const file = 'config.yaml';
const section = ['mcp_servers'];

test('YAML edits preserve other settings and remove an empty MCP mapping', () => {
  const original = '# user comment\nmodel: local\nmcp_servers:\n  old:\n    command: old\n';
  const opts = { section, set: { next: { command: 'next' } }, remove: ['old', 'missing'] };
  const updated = editYamlSection(original, file, opts);
  assert.match(updated, /# user comment\nmodel: local/);
  assert.deepEqual(readYamlSection(updated, file, section), { next: { command: 'next' } });
  assert.equal(editYamlSection(updated, file, opts), updated);
  const removed = editYamlSection(updated, file, { section, set: {}, remove: ['next'] });
  assert.doesNotMatch(removed, /mcp_servers/);
  assert.equal(readYamlScalar(removed, file, ['model']), 'local');
});

test('YAML handles absent, null, malformed and scalar settings explicitly', () => {
  assert.deepEqual(readYamlSection(null, file, section), {});
  assert.deepEqual(readYamlSection('mcp_servers: null', file, section), {});
  assert.equal(editYamlSection(null, file, { section, set: {}, remove: [] }), '');
  assert.throws(() => readYamlSection('mcp_servers: [', file, section), /Cannot parse config.yaml/);
  assert.throws(() => readYamlSection('- scalar', file, section), /expected a mapping at the top level/);
  assert.throws(() => readYamlSection('mcp_servers: scalar', file, section), /"mcp_servers" must be a mapping/);
  assert.equal(readYamlScalar('mcp_servers: [', file, section), undefined);
  assert.equal(readYamlScalar('mcp_servers: { next: true }', file, section), undefined);
});
