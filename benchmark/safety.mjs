// What happens to configuration you already have when a sync tool runs? See benchmark/README.md.
import fs from 'node:fs';
import path from 'node:path';
import { createSandbox, mustRun, runChecks } from './sandbox.mjs';

const SERVER = { command: 'node', args: ['docs-server.js'] };
const TOML_SERVER = '[mcp_servers.docs]\ncommand = "node"\nargs = ["docs-server.js"]\n';

const EXISTING = {
  'CLAUDE.md': '# Shop\n\nNever touch the payments table by hand.\n',
  '.mcp.json': '{\n  "mcpServers": {\n    "billing": { "command": "node", "args": ["billing.js"] }\n  }\n}\n',
  '.cursor/mcp.json': '{\n  "mcpServers": {\n    "billing": { "command": "node", "args": ["billing.js"] }\n  }\n}\n',
  '.codex/config.toml': '# reviewed by the platform team\nmodel_reasoning_effort = "high" # keep\n\n[mcp_servers.billing]\ncommand = "node"\nargs = ["billing.js"]\n',
};

const append = (t, file, text) => t.write(file, `${t.read(file).trimEnd()}\n\n${text}`);
function editJson(t, file, edit) {
  const doc = JSON.parse(t.read(file));
  edit(doc);
  t.write(file, JSON.stringify(doc, null, 2));
}

/**
 * Each tool is adopted in a repository the way its own documentation describes, with default options.
 * `adopt` runs once, `addServer` adds an MCP server to the tool's own source files, and the rest are commands.
 * `ownFiles` are the tool's sources, which a client does not read. `undo` is the closest command a tool has.
 */
export const SAFETY_TOOLS = {
  onesetup: {
    ownFiles: /^(?:\.agents|AGENTS\.md|\.gitignore)/,
    adopt: (t) => mustRun(t.run('init', '--scope', 'workspace', '--clients', 'claude-code,codex,cursor')),
    addServer: (t) => editJson(t, '.agents/mcp.json', (doc) => (doc.servers.docs = { transport: 'stdio', ...SERVER })),
    sync: ['sync', '--scope', 'workspace'],
    preview: ['sync', '--scope', 'workspace', '--dry-run'],
    undo: ['restore', '--scope', 'workspace'],
  },
  ruler: {
    ownFiles: /^(?:\.ruler|AGENTS\.md|\.gitignore)/,
    adopt(t) {
      mustRun(t.run('init'));
      t.write('.ruler/AGENTS.md', '# Team rules\n\nUse tabs.\n');
      t.write('.ruler/ruler.toml', 'default_agents = ["claude", "codex", "cursor"]\n');
    },
    addServer: (t) => append(t, '.ruler/ruler.toml', TOML_SERVER),
    sync: ['apply', '--local-only'],
    preview: ['apply', '--local-only', '--dry-run'],
    undo: ['revert', '--local-only'],
    note: 'It has no import command, so its own rules are added next to the existing `CLAUDE.md`.',
  },
  rulesync: {
    ownFiles: /^(?:\.rulesync|rulesync\.jsonc|AGENTS\.md|\.gitignore)/,
    adopt(t) {
      mustRun(t.run('init'));
      for (const target of ['claudecode', 'codexcli', 'cursor']) mustRun(t.run('import', '--targets', target, '--features', 'rules,mcp'));
    },
    addServer(t) {
      const file = ['.rulesync/mcp.jsonc', '.rulesync/mcp.json'].find((f) => t.exists(f)) ?? '.rulesync/mcp.json';
      const doc = t.exists(file) ? JSON.parse(t.read(file).replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')) : {};
      doc.mcpServers = { ...doc.mcpServers, docs: SERVER };
      t.write(file, JSON.stringify(doc, null, 2));
    },
    sync: ['generate', '--targets', 'claudecode,codexcli,cursor', '--features', 'rules,mcp'],
    preview: ['generate', '--targets', 'claudecode,codexcli,cursor', '--features', 'rules,mcp', '--dry-run'],
    note: 'It has options that keep what it did not write, for instruction files and for Codex MCP servers. They are off by default, and the defaults are tested here. The [existing repositories](./EXISTING.md) are tested with both.',
  },
  'ai-rulez': {
    ownFiles: /^(?:\.ai-rulez|AGENTS\.md|\.gitignore)/,
    adopt(t) {
      mustRun(t.run('init', 'shop', '--from', 'auto', '--yes'));
      const file = '.ai-rulez/config.toml';
      const presets = 'presets = ["claude", "codex", "cursor"]';
      const list = /^presets\s*=\s*\[[^\]]*\]/m;
      const text = t.read(file);
      t.write(file, list.test(text) ? text.replace(list, presets) : `${presets}\n${text}`);
    },
    addServer: (t) => append(t, '.ai-rulez/config.toml', '[[mcp_servers]]\nname = "docs"\ncommand = "node"\nargs = ["docs-server.js"]\n'),
    sync: ['generate'],
    preview: ['generate', '--dry-run'],
    undo: ['clean', '--yes'],
    note: 'Its undo is `clean`, which removes what was generated. It is not meant to bring back files from before.',
  },
  agents: {
    ownFiles: /^(?:\.agents|AGENTS\.md|\.gitignore)/,
    adopt(t) {
      mustRun(t.run('init'));
      editJson(t, '.agents/agents.json', (doc) => (doc.integrations.enabled = ['claude', 'codex', 'cursor']));
    },
    addServer: (t) => editJson(t, '.agents/agents.json', (doc) => (doc.mcp.servers.docs = { transport: 'stdio', ...SERVER })),
    sync: ['sync'],
    preview: ['sync', '--check'],
    previewExit: [0, 2],
    undo: ['reset'],
    note: 'Its preview is `sync --check`, and its undo is `reset`, which removes what was generated.',
  },
  agentsync: {
    ownFiles: /^(?:\.agents|AGENTS\.md|\.gitignore)/,
    adopt(t) {
      mustRun(t.run('init'));
      // Its wizard for existing projects copies CLAUDE.md to this file. It needs a terminal, so that is done here.
      t.write('.agents/AGENTS.md', t.read('CLAUDE.md'));
      const file = '.agents/agentsync.toml';
      t.write(file, t.read(file).replace(/^source_dir = .*$/m, '$&\ndefault_agents = ["claude", "codex", "cursor", "root"]'));
    },
    addServer: (t) => append(t, '.agents/agentsync.toml', `[mcp]\nenabled = true\n\n${TOML_SERVER}`),
    sync: ['apply'],
    preview: ['apply', '--dry-run'],
    undo: ['revert'],
    note: 'It uses symbolic links, which Windows only allows in developer mode or as an administrator.',
  },
  dotagents: {
    ownFiles: /^(?:\.agents|agents\.toml|agents\.lock|AGENTS\.md|\.gitignore)/,
    adopt: (t) => mustRun(t.run('--project', 'init', '--agents', 'claude,codex,cursor')),
    addServer: (t) => append(t, 'agents.toml', '[[mcp]]\nname = "docs"\ncommand = "node"\nargs = ["docs-server.js"]\n'),
    sync: ['--project', 'sync'],
    noInstructions: true,
    note: 'It does not manage instruction files, and has no preview or undo command.',
  },
};

/** Every file a client reads, without the tool's own folder, sources and backup copies. */
function clientFiles(t, tool) {
  const out = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const rel = path.relative(t.repo, full).split(path.sep).join('/');
      if (rel === '.git' || tool.ownFiles.test(rel) || rel.endsWith('.bak')) continue;
      if (e.isSymbolicLink()) out[rel] = `link ${fs.readlinkSync(full)}`;
      else if (e.isDirectory()) walk(full);
      else out[rel] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(t.repo);
  return out;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const CHECKS = {
  'Hand-written CLAUDE.md still reaches Claude Code'(t, tool) {
    if (tool.noInstructions) return 'does not manage instructions';
    mustRun(t.run(...tool.sync));
    const rule = 'Never touch the payments table';
    const text = t.read('CLAUDE.md');
    if (text.includes(rule)) return true;
    // Claude Code follows imports, so the rule may have moved to a file that CLAUDE.md names.
    for (const [, file] of text.matchAll(/^\s*(?:- )?@(\S+)\s*$/gm)) if (t.exists(file) && t.read(file).includes(rule)) return true;
    return t.exists('CLAUDE.md.bak') ? 'only in a backup file' : false;
  },
  'An MCP server added by hand later is kept'(t, tool) {
    editJson(t, '.mcp.json', (doc) => (doc.mcpServers.mine = { command: 'node', args: ['mine.js'] }));
    tool.addServer(t);
    mustRun(t.run(...tool.sync));
    const { mcpServers } = JSON.parse(t.read('.mcp.json'));
    if (!mcpServers.docs) throw new Error('the new server was not synced');
    return mcpServers.mine?.args?.[0] === 'mine.js';
  },
  'A different server with the same name is not overwritten'(t, tool) {
    editJson(t, '.mcp.json', (doc) => (doc.mcpServers.docs = { command: 'node', args: ['my-own-docs.js'] }));
    tool.addServer(t);
    t.run(...tool.sync);
    return JSON.parse(t.read('.mcp.json')).mcpServers.docs?.args?.[0] === 'my-own-docs.js';
  },
  'Comments and other settings in Codex config.toml are kept'(t, tool) {
    tool.addServer(t);
    mustRun(t.run(...tool.sync));
    const text = t.read('.codex/config.toml');
    if (!text.includes('docs-server.js')) throw new Error('the new server was not synced');
    if (!/model_reasoning_effort\s*=\s*"high"/.test(text)) return false;
    return text.includes('# reviewed by the platform team') && text.includes('# keep') ? true : 'settings yes, comments no';
  },
  'Comments in Cursor mcp.json are kept'(t, tool) {
    // Added here and not in EXISTING, because a tool that cannot read comments would fail every other scenario too.
    const commented = t.read('.cursor/mcp.json').replace('{', '{\n  // staging only');
    t.write('.cursor/mcp.json', commented);
    tool.addServer(t);
    const result = t.run(...tool.sync);
    const text = t.read('.cursor/mcp.json');
    if (result.status !== 0 && text === commented) return 'kept, but the sync stops at this file';
    mustRun(result);
    if (!text.includes('docs-server.js')) throw new Error('the new server was not synced');
    return text.includes('// staging only');
  },
  'A broken file stops the sync before anything is written'(t, tool) {
    tool.addServer(t);
    t.write('.mcp.json', '{ "mcpServers": { "billing": ');
    const before = clientFiles(t, tool);
    const { status } = t.run(...tool.sync);
    if (!same(before, clientFiles(t, tool))) return false;
    return status !== 0 ? true : 'nothing written, but no error either';
  },
  'A preview writes nothing'(t, tool) {
    if (!tool.preview) return 'no preview command';
    tool.addServer(t);
    const before = clientFiles(t, tool);
    mustRun(t.run(...tool.preview), tool.previewExit);
    return same(before, clientFiles(t, tool));
  },
  'Undo restores every file byte for byte'(t, tool) {
    if (!tool.undo) return 'no undo command';
    tool.addServer(t);
    const before = clientFiles(t, tool);
    mustRun(t.run(...tool.sync));
    if (same(before, clientFiles(t, tool))) throw new Error('the sync changed nothing');
    mustRun(t.run(...tool.undo));
    return same(before, clientFiles(t, tool));
  },
  'A second sync changes nothing'(t, tool) {
    tool.addServer(t);
    mustRun(t.run(...tool.sync));
    const before = clientFiles(t, tool);
    mustRun(t.run(...tool.sync));
    return same(before, clientFiles(t, tool));
  },
};

export function runSafety(id, cli) {
  const tool = SAFETY_TOOLS[id];
  const checks = Object.fromEntries(Object.entries(CHECKS).map(([title, check]) => [title, (t) => check(t, tool)]));
  return runChecks(checks, () => {
    const t = createSandbox(cli);
    try {
      for (const [file, text] of Object.entries(EXISTING)) t.write(file, text);
      tool.adopt(t);
      return t;
    } catch (err) {
      t.remove();
      throw err;
    }
  });
}
