import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import { detectInstalledClients } from '../../src/core/detect.js';
import { runInit } from '../../src/commands/init.js';
import { runSync } from '../../src/commands/sync.js';
import { createSandbox, snapshot } from '../helpers.js';

const registry = {
  version: 1,
  servers: { 'sync-probe': { transport: 'stdio', command: 'node', args: ['probe.mjs'] } },
};

// On Linux also exercise macOS destinations with real writes using its POSIX path layout.
const platforms = process.platform === 'linux' ? ['linux', 'darwin'] as const : [process.platform];
for (const platform of platforms) {
  test(`all adapters put the shared setup in their native destinations (${platform})`, (t) => {
    const s = createSandbox(t);
    const hermes = platform === 'win32' ? 'AppData/Local/hermes' : '.hermes';
    const devin = platform === 'win32' ? 'AppData/Roaming/devin' : '.config/devin';
    const desktopFolders: Partial<Record<NodeJS.Platform, string>> = {
      win32: 'AppData/Roaming/Claude',
      darwin: 'Library/Application Support/Claude',
    };
    const desktop = desktopFolders[platform] ?? '.config/Claude';
    const repo = 'code/repo';

    s.write(`${hermes}/config.yaml`, 'display:\n  compact: true\n');
    s.write('.openclaw/openclaw.json', { agents: { defaults: { workspace: path.join(s.home, 'claw-workspace') } } });
    s.write('.gemini/config/preferences.json', {});
    const options = { ...s.opts, platform, clientsArg: 'all' };
    for (const scope of ['global', 'workspace'] as const) {
      runInit({ ...options, scope, importExisting: false, watch: false });
    }
    s.write('.agents/mcp.json', registry);
    s.write(`${repo}/.agents/mcp.json`, registry);
    s.write('.agents/SOUL.md', '# Fixture profile\n\nWrite a concise summary.\n');

    const before = snapshot(s.home);
    assert.ok(runSync({ ...options, scope: 'all', dryRun: true }).changes.length > 0);
    assert.deepEqual(snapshot(s.home), before);
    const applied = runSync({ ...options, scope: 'all' });
    assert.deepEqual(applied.conflicts, []);

    const globalMcp = [
      ['.gemini/config/mcp_config.json', 'mcpServers'],
      ['.claude.json', 'mcpServers'],
      [`${desktop}/claude_desktop_config.json`, 'mcpServers'],
      ['.cursor/mcp.json', 'mcpServers'],
      ['.codeium/windsurf/mcp_config.json', 'mcpServers'],
      [`${devin}/mcp_config.json`, 'mcpServers'],
      ['.gemini/settings.json', 'mcpServers'],
      ['.config/opencode/opencode.json', 'mcp'],
    ] as const;
    const workspaceMcp = [
      ['.agents/plugins/onesetup-workspace/mcp_config.json', 'mcpServers'],
      ['.mcp.json', 'mcpServers'],
      ['.cursor/mcp.json', 'mcpServers'],
      ['.devin/mcp_config.json', 'mcpServers'],
      ['.vscode/mcp.json', 'servers'],
      ['opencode.json', 'mcp'],
    ] as const;
    for (const [file, key] of [...globalMcp, ...workspaceMcp.map(([file, key]) => [`${repo}/${file}`, key] as const)]) {
      const entries = s.readJson(file)[key] as Record<string, { command: string | string[] }>;
      assert.deepEqual(entries['sync-probe']?.command, key === 'mcp' ? ['node', 'probe.mjs'] : 'node', file);
    }
    for (const file of ['.codex/config.toml', `${repo}/.codex/config.toml`]) {
      const servers = parseToml(s.read(file)).mcp_servers as Record<string, { command: string; args: string[] }>;
      assert.equal(servers['sync-probe']?.command, 'node', file);
      assert.deepEqual(servers['sync-probe']?.args, ['probe.mjs'], file);
    }
    const yaml = parseYaml(s.read(`${hermes}/config.yaml`)) as {
      mcp_servers: Record<string, { command: string }>;
      display: { compact: boolean };
    };
    assert.equal(yaml.mcp_servers['sync-probe']?.command, 'node');
    assert.equal(yaml.display.compact, true);
    const claw = s.readJson('.openclaw/openclaw.json') as { mcp: { servers: Record<string, { command: string }> } };
    assert.equal(claw.mcp.servers['sync-probe']?.command, 'node');
    assert.match(s.read('claw-workspace/SOUL.md'), /Write a concise summary/);
    assert.match(s.read(`${repo}/.windsurf/rules/agents.md`), /^---\ntrigger: always_on\n---/);

    for (const folder of ['.gemini/config/skills', '.claude/skills', '.codex/skills', '.cursor/skills', '.copilot/skills', '.config/opencode/skills', `${hermes}/skills`, `${repo}/.agents/skills`, `${repo}/.claude/skills`, `${repo}/.cursor/skills`, `${repo}/.github/skills`]) {
      assert.ok(s.exists(`${folder}/agent-handoff/SKILL.md`), folder);
    }
    for (const file of [
      '.gemini/config/hooks.json',
      '.claude/settings.json',
      '.codex/hooks.json',
      '.cursor/hooks.json',
      '.copilot/hooks/onesetup.json',
      '.copilot/copilot-instructions.md',
      '.copilot/mcp-config.json',
      '.gemini/config/plugins/onesetup-agents/agents/code-reviewer.md',
      '.claude/agents/code-reviewer.md',
      '.codex/agents/code-reviewer.toml',
      '.cursor/agents/code-reviewer.md',
      '.copilot/agents/code-reviewer.agent.md',
      `${repo}/.github/hooks/onesetup.json`,
      `${repo}/.github/agents/code-reviewer.agent.md`,
    ]) {
      assert.ok(s.exists(file), file);
    }
    assert.equal(runSync({ ...options, scope: 'all', check: true }).exitCode, 0);
  });
}

test('sync and auto-detection honor Codex, Claude Code and Copilot custom homes', (t) => {
  const s = createSandbox(t);
  const env = {
    ...s.opts.env,
    CODEX_HOME: path.join(s.home, 'custom-codex'),
    CLAUDE_CONFIG_DIR: path.join(s.home, 'custom-claude'),
    COPILOT_HOME: path.join(s.home, 'custom-copilot'),
  };
  const options = { ...s.opts, env, scope: 'global' } as const;
  s.write('custom-codex/config.toml', 'model = "fixture"\n');
  s.write('custom-claude/.claude.json', { numStartups: 1 });
  s.write('custom-copilot/config.json', {});
  assert.deepEqual(detectInstalledClients(options).filter((c) => c.installed).map((c) => c.id), ['claude-code', 'codex', 'copilot']);
  runInit({ ...options, clientsArg: 'auto', importExisting: false, watch: false });
  s.write('.agents/mcp.json', registry);
  assert.deepEqual(runSync(options).conflicts, []);
  for (const file of ['custom-codex/AGENTS.md', 'custom-codex/hooks.json', 'custom-codex/skills/agent-handoff/SKILL.md', 'custom-claude/CLAUDE.md', 'custom-claude/settings.json', 'custom-claude/skills/agent-handoff/SKILL.md', 'custom-copilot/copilot-instructions.md', 'custom-copilot/mcp-config.json', 'custom-copilot/hooks/onesetup.json', 'custom-copilot/skills/agent-handoff/SKILL.md']) {
    assert.ok(s.exists(file), file);
  }
  assert.match(s.read('custom-codex/config.toml'), /sync-probe/);
  assert.equal(s.readJson('custom-claude/.claude.json').numStartups, 1);
  assert.match(s.read('custom-claude/.claude.json'), /sync-probe/);
  for (const file of ['.codex', '.claude', '.claude.json', '.copilot']) assert.equal(s.exists(file), false, file);
  assert.equal(runSync({ ...options, check: true }).exitCode, 0);
});

test('Gemini CLI honors GEMINI_CLI_HOME and shares memory with Antigravity at its separate path', (t) => {
  const s = createSandbox(t);
  const env = { ...s.opts.env, GEMINI_CLI_HOME: path.join(s.home, 'gemini-custom') };
  const options = { ...s.opts, env, scope: 'global' } as const;
  const antigravityRules = '.gemini/GEMINI.md';
  const cliRules = 'gemini-custom/.gemini/GEMINI.md';
  s.write('gemini-custom/.gemini/settings.json', { general: { vimMode: true } });
  assert.ok(detectInstalledClients(options).find((c) => c.id === 'gemini-cli')?.installed);
  runInit({ ...options, clientsArg: 'antigravity,gemini-cli', importExisting: false, watch: false });
  s.write('.agents/mcp.json', registry);
  assert.deepEqual(runSync(options).conflicts, []);
  assert.equal(s.exists('.gemini/settings.json'), false);
  assert.match(s.read('gemini-custom/.gemini/settings.json'), /sync-probe/);
  s.write(cliRules, `${s.read(cliRules)}- A Gemini CLI fixture memory.\n`);
  assert.deepEqual(runSync(options).conflicts, []);
  assert.match(s.read(antigravityRules), /A Gemini CLI fixture memory/);
  assert.match(s.read('.agents/memory/MEMORY.md'), /A Gemini CLI fixture memory/);
  assert.equal(runSync({ ...options, check: true }).exitCode, 0);
});

test('Claude Desktop sync updates an existing MSIX config before the roaming fallback', { skip: process.platform !== 'win32' }, (t) => {
  const s = createSandbox(t);
  const msix = 'AppData/Local/Claude-Data/claude_fixture/claude_desktop_config.json';
  const classic = 'AppData/Roaming/Claude/claude_desktop_config.json';
  const options = { ...s.opts, scope: 'global', clientsArg: 'claude-desktop' } as const;
  s.write(msix, { preferences: { sidebarMode: 'task' } });
  s.write(classic, {});
  runInit({ ...options, importExisting: false, watch: false });
  s.write('.agents/mcp.json', registry);
  assert.deepEqual(runSync(options).conflicts, []);
  assert.match(s.read(msix), /sync-probe/);
  assert.deepEqual(s.readJson(msix).preferences, { sidebarMode: 'task' });
  assert.deepEqual(s.readJson(classic), {});
});

test('OpenClaw profile sync follows the workspace in its JSON5 configuration', (t) => {
  const s = createSandbox(t);
  const config = `{\n  // use a separate workspace\n  agents: { defaults: { workspace: '~/.claw-project' } },\n}\n`;
  const options = { ...s.opts, scope: 'global', clientsArg: 'openclaw' } as const;
  s.write('.openclaw/openclaw.json', config);
  runInit({ ...options, importExisting: false, watch: false });
  s.write('.agents/SOUL.md', '# QA profile\n\nKeep responses concise.\n');
  s.write('.agents/mcp.json', registry);
  const result = runSync(options);
  assert.match(s.read('.claw-project/SOUL.md'), /Keep responses concise/);
  assert.equal(s.exists('.openclaw/workspace'), false);
  assert.equal(s.read('.openclaw/openclaw.json'), config);
  assert.ok(result.warnings.some((warning) => warning.includes('OpenClaw MCP servers were not synced')));
});
