import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as api from '../../src/index.js';
import { getTemplatePath, readTemplate } from '../../src/templates/index.js';

test('the shared package entry exposes independently usable CLI and desktop operations', () => {
  assert.equal(api.parseCliArgs(['sync', '--scope', 'workspace']).scope, 'workspace');
  assert.equal(typeof api.runSync, 'function');
  assert.equal(typeof api.getRulesPreview, 'function');
  assert.equal(typeof api.restoreBackupFile, 'function');
  assert.equal(typeof api.runSessions, 'function');
  assert.equal(typeof api.setWatchEnabled, 'function');
});

test('packaged template lookup supplies both the original script and its normalized text', () => {
  const filename = 'auto-capture.mjs';
  const file = getTemplatePath(filename);
  assert.equal(path.basename(file), filename);
  const contents = readTemplate(filename);
  assert.ok(contents.length > 0);
  assert.equal(contents, fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
});
