import assert from 'node:assert/strict';
import test from 'node:test';
import { getClientPaths } from '../../src/core/paths.js';

test('getClientPaths resolves macOS, Linux, and Windows paths cleanly', () => {
  const mac = getClientPaths({ home: '/Users/dev', platform: 'darwin', env: {}, workspace: '/Users/dev/repo' });
  assert.equal(mac['claude-desktop'].global.mcp, '/Users/dev/Library/Application Support/Claude/claude_desktop_config.json');
  assert.equal(mac.opencode.global.config, '/Users/dev/.config/opencode/opencode.json');
  assert.equal(mac.cursor.workspace.rules, '/Users/dev/repo/.cursor/rules/agents.mdc');

  const linux = getClientPaths({
    home: '/home/dev',
    platform: 'linux',
    env: { XDG_CONFIG_HOME: '/home/dev/.xdg' },
    workspace: '/home/dev/repo',
  });
  assert.equal(linux['claude-desktop'].global.mcp, '/home/dev/.xdg/Claude/claude_desktop_config.json');
  assert.equal(linux.opencode.global.config, '/home/dev/.xdg/opencode/opencode.json');

  const win = getClientPaths({
    home: 'C:\\Users\\dev',
    platform: 'win32',
    env: { APPDATA: 'C:\\Users\\dev\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
    workspace: 'C:\\repo',
  });
  assert.equal(win['claude-desktop'].global.mcp, 'C:\\Users\\dev\\AppData\\Roaming\\Claude\\claude_desktop_config.json');
  assert.equal(win.copilot.workspace.mcp, 'C:\\repo\\.vscode\\mcp.json');
});
