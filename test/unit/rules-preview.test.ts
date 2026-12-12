import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { getRulesPreview } from '../../src/commands/rules-preview.js';
import { createSandbox } from '../helpers.js';

test('global rules previews honor the saved list of profile instruction parts', (t) => {
  const s = createSandbox(t);
  s.write('.agents/AGENTS.md', '# Rules\r\n\r\nUse spaces.\r\n');
  s.write('.agents/SOUL.md', '# Soul\n\nKeep suggestions concise.\n');
  s.write('.agents/memory/MEMORY.md', '# Memory\n\nRemember the release schedule.\n');
  s.write('.agents/braid.config.json', { profile: { instructions: ['memory'] } });
  const { content, filePath, previews } = getRulesPreview(s.opts);
  assert.equal(filePath, path.join(s.home, '.agents', 'AGENTS.md'));
  assert.equal(content, '# Rules\n\nUse spaces.\n');
  assert.match(previews.claude, /Use spaces\.[\s\S]*Remember the release schedule\./);
  assert.doesNotMatch(previews.claude, /Keep suggestions concise/);
});

test('workspace rules previews read the Git root rules and render each native format', (t) => {
  const s = createSandbox(t);
  assert.equal(getRulesPreview({ ...s.opts, scope: 'workspace' }).content, '');
  s.write('code/repo/AGENTS.md', '# Project\n\nKeep paths relative.\n');
  const { filePath, previews } = getRulesPreview({ ...s.opts, scope: 'workspace' });
  assert.equal(filePath, path.join(s.repo, 'AGENTS.md'));
  assert.match(previews.claude, /\n@AGENTS\.md\n$/);
  assert.match(previews.cursor, /alwaysApply: true[\s\S]*Keep paths relative/);
  assert.match(previews.copilot, /Keep paths relative/);
  assert.match(previews.windsurf, /trigger: always_on[\s\S]*Keep paths relative/);
});
