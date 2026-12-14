import assert from 'node:assert/strict';
import test from 'node:test';
import { scrubEvent } from '../src/scrub.js';

test('scrubEvent drops URL properties and replaces absolute paths at any depth', () => {
  const event = {
    event: '$exception',
    properties: {
      $current_url: 'file:///C:/Users/dana/AppData/Local/Programs/Onesetup/resources/app.asar/dist-renderer/index.html',
      $pathname: '/C:/Users/dana/index.html',
      $host: '',
      $initial_referrer: '$direct',
      scope: 'workspace',
      changes_count: 3,
      $exception_list: [{
        value: "ENOENT: no such file or directory, open 'C:\\Users\\dana\\repo\\.agents\\mcp.json'",
        stacktrace: { frames: [{ filename: 'file:///Applications/Onesetup.app/Contents/Resources/app.asar/dist-renderer/assets/index.js', lineno: 4 }] },
      }],
      message: 'cannot read /home/dana/work/AGENTS.md or /Users/dana/x and \\\\server\\share\\y',
    },
    $set_once: { $initial_current_url: 'file:///C:/Users/dana/index.html', $initial_os: 'Windows' },
  };
  assert.deepEqual(scrubEvent(event), {
    event: '$exception',
    properties: {
      scope: 'workspace',
      changes_count: 3,
      $exception_list: [{
        value: "ENOENT: no such file or directory, open '<path>'",
        stacktrace: { frames: [{ filename: '<path>', lineno: 4 }] },
      }],
      message: 'cannot read <path> or <path> and <path>',
    },
    $set_once: { $initial_os: 'Windows' },
  });
  assert.equal(scrubEvent(null), null);
});
