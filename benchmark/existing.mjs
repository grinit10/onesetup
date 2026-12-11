// What does adopting a sync tool do to real repositories that already configure several agents? See benchmark/README.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseJsonc } from 'jsonc-parser';
import { parse as parseToml } from 'smol-toml';
import { SAFETY_TOOLS } from './safety.mjs';
import { createSandbox, install, mustRun, ROOT, tidy } from './sandbox.mjs';

const PACKAGES = { ruler: '@intellectronica/ruler', rulesync: 'rulesync', 'rulesync-keep': 'rulesync' };
/** The files these tools read or write. Nothing else is downloaded, and nothing from a repository is ever run. */
const PATTERNS = ['/CLAUDE.md', '/AGENTS.md', '/.mcp.json', '/.codex/', '/.claude/', '/.cursor/', '/.agents/', '/.gitignore'];
const SETTINGS = ['.mcp.json', '.cursor/mcp.json', '.codex/config.toml', '.claude/settings.json'];
const IDS = { claude: ['claude-code', 'claude', 'claudecode'], codex: ['codex', 'codex', 'codexcli'], cursor: ['cursor', 'cursor', 'cursor'] };

/** How each tool is adopted in a repository with existing files, following its documentation. Every entry is one step for the user. */
const ADOPT = {
  onesetup: (t, clients) => [
    ['run `onesetup init`', () => mustRun(t.run('init', '--scope', 'workspace', '--clients', clients.map((c) => IDS[c][0]).join(',')))],
  ],
  ruler: (t, clients) => [
    ['run `ruler init`', () => mustRun(t.run('init'))],
    // A CLAUDE.md that only points to AGENTS.md has nothing to copy.
    ['copy the instructions to `.ruler/AGENTS.md` by hand', () => t.write('.ruler/AGENTS.md', t.read(/^\s*@AGENTS\.md\s*$/.test(t.read('CLAUDE.md')) ? 'AGENTS.md' : 'CLAUDE.md'))],
    ['choose the agents in `.ruler/ruler.toml`', () => t.write('.ruler/ruler.toml', `default_agents = [${clients.map((c) => `"${IDS[c][1]}"`).join(', ')}]\n`)],
  ],
  // Its import reads one tool, and a second import of MCP servers replaces the first. So servers come from Claude Code.
  rulesync: (t) => [
    ['run `rulesync import --targets claudecode --features rules,mcp`', () => mustRun(t.run('import', '--targets', 'claudecode', '--features', 'rules,mcp'))],
    ...(t.exists('AGENTS.md') ? [['run `rulesync import --targets codexcli --features rules`', () => mustRun(t.run('import', '--targets', 'codexcli', '--features', 'rules'))]] : []),
  ],
  'rulesync-keep': (t, clients) => [
    ...ADOPT.rulesync(t),
    ['turn on `preserveUnownedMcpServers` in `rulesync.jsonc`', () => t.write('rulesync.jsonc', JSON.stringify({ targets: clients.map((c) => IDS[c][2]), features: ['rules', 'mcp'], preserveUnownedMcpServers: true }, null, 2))],
  ],
};
/** Back to how the repository was before. Onesetup undoes one run at a time, so the sync and then the init. */
const UNDO = {
  onesetup(t) {
    const first = fs.readdirSync(path.join(t.repo, '.agents', '.backups')).filter((f) => f !== '.gitignore').sort()[0];
    return [t.run('restore', '--scope', 'workspace'), t.run('restore', '--scope', 'workspace', '--id', first)];
  },
  ruler: (t) => [t.run('revert', '--local-only')],
};
/** A tool's own folder, where new files are expected. */
const OWN = { onesetup: /^\.agents\//, ruler: /^\.ruler\//, rulesync: /^(?:\.rulesync\/|rulesync\.jsonc$)/ };
OWN['rulesync-keep'] = OWN.rulesync;
const SYNC = {
  onesetup: () => ['sync', '--scope', 'workspace'],
  ruler: () => ['apply', '--local-only'],
  'rulesync-keep': () => ['generate'],
  rulesync: (clients) => ['generate', '--targets', clients.map((c) => IDS[c][2]).join(','), '--features', 'rules,mcp'],
};

function checkout(t, { name, commit }) {
  t.git('config', 'core.autocrlf', 'false');
  t.git('config', 'core.longpaths', 'true');
  t.git('sparse-checkout', 'set', '--no-cone', ...PATTERNS);
  for (const args of [['fetch', '-q', '--depth', '1', '--filter=blob:none', `https://github.com/${name}.git`, commit], ['checkout', '-q', '--detach', commit]]) {
    const res = t.git('-c', 'credential.helper=', ...args);
    if (res.status !== 0) throw new Error(`could not download ${name}: ${res.stderr.trim()}`);
  }
}

/** Every file as text, without git's own folder. Links are followed, because an agent reads through them too. */
function snapshot(t) {
  const out = {};
  const walk = (dir, rel) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const file = rel ? `${rel}/${name}` : name;
      if (file === '.git') continue;
      const stat = fs.statSync(full, { throwIfNoEntry: false });
      if (!stat) out[file] = 'a broken link';
      else if (!stat.isDirectory()) out[file] = fs.readFileSync(full, 'latin1');
      // A link that leads to a folder above itself would never end.
      else if (!dir.startsWith(fs.realpathSync(full))) walk(full, file);
    }
  };
  walk(t.repo, '');
  return out;
}

/** How many bytes of the original lines are still there, in the same order. */
export function keptBytes(before, after) {
  const a = before.split(/(?<=\n)/);
  const b = after.split(/(?<=\n)/);
  let row = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const next = [0];
    for (let j = 1; j <= b.length; j++) next[j] = a[i - 1] === b[j - 1] ? row[j - 1] + a[i - 1].length : Math.max(row[j], next[j - 1]);
    row = next;
  }
  return row[b.length];
}

const parse = (file, text) => (file.endsWith('.toml') ? parseToml(text) : parseJsonc(text, [], { allowTrailingComma: true }));

function leaves(value, prefix = '', out = {}) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) out[prefix] = JSON.stringify(value);
  else for (const [key, child] of Object.entries(value)) leaves(child, `${prefix}${prefix && ' > '}${key}`, out);
  return out;
}

/** Settings that were removed or have another value. Leaving out a default is not a change. */
export function changedSettings(file, before, after) {
  const old = leaves(parse(file, before));
  let now = {};
  try { now = after === undefined ? {} : leaves(parse(file, after)); } catch { /* the file is broken: everything in it is lost */ }
  const isDefault = (key, value) => (/(?:^| > )type$/.test(key) && value === '"stdio"') || (/ > enabled$/.test(key) && value === 'true');
  // A hook that was added to a list leaves the others as they were. For a list of plain values, such as arguments, the order matters.
  const onlyAdded = (value, next) => {
    const [a, b] = [value, next].map((v) => (v === undefined ? null : JSON.parse(v)));
    return Array.isArray(a) && Array.isArray(b) && a.length > 0 && a.every((x) => typeof x === 'object' && b.some((y) => JSON.stringify(x) === JSON.stringify(y)));
  };
  return Object.entries(old).filter(([key, value]) => now[key] !== value && !onlyAdded(value, now[key]) && !(now[key] === undefined && isDefault(key, value))).map(([key]) => `${file}: ${key}`);
}

/** The instructions a client loads: its own file, and for Claude Code also what that file imports, and its rules folder. */
function instructions(files, client) {
  if (client === 'codex') return files['AGENTS.override.md'] ?? files['AGENTS.md'] ?? '';
  const seen = new Set();
  const load = (file) => {
    if (seen.has(file) || files[file] === undefined) return '';
    seen.add(file);
    const imports = [...files[file].matchAll(/(?:^|\s)@(\.?[\w./-]+)/gm)].map((m) => path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1])));
    return [files[file], ...imports.map(load)].join('\n');
  };
  return ['CLAUDE.md', '.claude/CLAUDE.md', ...Object.keys(files).filter((f) => /^\.claude\/rules\/.*\.md$/.test(f))].map(load).join('\n');
}

function lostInstructions(before, after, client) {
  const lines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);
  const now = new Set(lines(instructions(after, client)));
  return lines(instructions(before, client)).filter((l) => !now.has(l) && !/^@\S+$/.test(l)).length;
}

function servers(files, client) {
  const file = { claude: '.mcp.json', cursor: '.cursor/mcp.json', codex: '.codex/config.toml' }[client];
  try {
    const doc = parse(file, files[file]);
    return Object.keys(doc.mcpServers ?? doc.mcp_servers ?? {});
  } catch { return []; }
}

/** Adopt the tool, add one MCP server to its sources, sync, look at the result, and undo everything. */
export function adoptIn(repository, id, cli) {
  const t = createSandbox(cli);
  try {
    checkout(t, repository);
    const before = snapshot(t);
    const clients = ['claude', 'codex', ...(before['.cursor/mcp.json'] ? ['cursor'] : [])];
    const steps = ADOPT[id](t, clients);
    const result = { repository: repository.name, steps: steps.map(([title]) => title) };
    try {
      for (const [, step] of steps) step();
      SAFETY_TOOLS[id === 'rulesync-keep' ? 'rulesync' : id].addServer(t);
    } catch (err) {
      const left = snapshot(t);
      return { ...result, failed: `adoption: ${tidy(err.message, t.home)}`, changedFiles: Object.keys(before).filter((f) => left[f] !== before[f]) };
    }
    const sync = t.run(...SYNC[id](clients));
    const after = snapshot(t);
    const files = Object.keys(before).filter((f) => f !== '.gitignore');
    result.output = tidy(sync.output, t.home);
    if (sync.status !== 0) result.failed = `sync: ${result.output.split('\n').slice(-3).join(' ')}`;
    // Only Onesetup lists conflicts. The others decide by themselves which version wins.
    result.conflicts = [...(/^CONFLICTS.*\n((?: {2}- .*\n?)+)/m.exec(sync.output.replace(/\r/g, ''))?.[1] ?? '').matchAll(/^ {2}- /gm)].length;
    result.bytes = files.reduce((n, f) => n + before[f].length, 0);
    result.kept = files.reduce((n, f) => n + (after[f] === before[f] ? before[f].length : keptBytes(before[f], after[f] ?? '')), 0);
    result.changedFiles = files.filter((f) => after[f] !== before[f]);
    result.settings = SETTINGS.filter((f) => before[f] !== undefined).flatMap((f) => changedSettings(f, before[f], after[f]));
    result.lostLines = { claude: lostInstructions(before, after, 'claude'), codex: lostInstructions(before, after, 'codex') };
    result.serverReached = clients.filter((c) => servers(after, c).includes('docs'));
    // Sharing servers is what these tools are for, but a server can also be missing from a client on purpose.
    result.newServers = clients.flatMap((c) => servers(after, c).filter((s) => s !== 'docs' && !servers(before, c).includes(s)).map((s) => `${c}: ${s}`));
    result.clients = clients;
    result.created = Object.keys(after).filter((f) => before[f] === undefined && !OWN[id].test(f));
    if (UNDO[id]) {
      const outputs = UNDO[id](t);
      const restored = snapshot(t);
      result.restore = {
        failed: outputs.filter((o) => o.status !== 0).map((o) => tidy(o.output, t.home)),
        different: files.filter((f) => restored[f] !== before[f]),
        missing: files.filter((f) => restored[f] === undefined),
        left: Object.keys(restored).filter((f) => before[f] === undefined && !OWN[id].test(f)),
      };
    }
    return result;
  } finally {
    t.remove();
  }
}

const percent = (kept, bytes) => `${bytes === 0 ? 100 : Math.floor((kept / bytes) * 1000) / 10}%`;

function restored(r) {
  if (!r.restore) return 'no command';
  const { different, left, missing } = r.restore;
  if (different.length === 0 && left.length === 0) return 'everything';
  return [different.length > 0 ? `not ${different.map((f) => (missing.includes(f) ? `${f} (deleted)` : f)).join(', ')}` : '', left.length > 0 ? `${left.length} new file(s) stay` : ''].filter(Boolean).join('; ');
}

function report(all) {
  const tools = Object.entries(all).map(([id, t]) => ({ ...t, name: `${id.replace('-keep', '')} ${t.version}${id.endsWith('-keep') ? ' with `preserveUnownedMcpServers`' : ''}`, done: t.results.filter((r) => !r.failed) }));
  const row = (title, cell) => `| ${title} | ${tools.map(cell).join(' | ')} |`;
  const sum = (t, pick) => t.done.reduce((n, r) => n + pick(r), 0);
  const total = tools[0].results.length;
  const lines = [
    `| Total for ${total} repositories | ${tools.map((t) => t.name).join(' | ')} |`,
    `| :--- |${tools.map(() => ' ---: |').join('')}`,
    row('Adopted and synced without an error', (t) => `${t.done.length} of ${total}`),
    row('Stopped halfway, with files already changed', (t) => t.results.filter((r) => r.failed && r.changedFiles.length > 0).length),
    row('Steps to adopt', (t) => Math.max(...t.results.map((r) => r.steps.length))),
    row('Original bytes still in place', (t) => percent(sum(t, (r) => r.kept), sum(t, (r) => r.bytes))),
    row('Settings lost or changed', (t) => sum(t, (r) => r.settings.length)),
    row('Lines of instructions an agent no longer gets', (t) => sum(t, (r) => r.lostLines.claude + r.lostLines.codex)),
    row('Existing servers added to another agent', (t) => sum(t, (r) => r.newServers.length)),
    row('Conflicts reported', (t) => sum(t, (r) => r.conflicts)),
    row('New files outside its own folder, also through links', (t) => sum(t, (r) => r.created.length)),
    row('Existing files identical after undo', (t) => (t.done.every((r) => r.restore) ? `${t.done.filter((r) => r.restore.different.length === 0).length} of ${t.done.length}` : 'no command')),
    '',
  ];
  for (const t of tools) {
    lines.push(`## ${t.name}`, '', ...t.results.reduce((a, b) => (b.steps.length > a.steps.length ? b : a)).steps.map((step, i) => `${i + 1}. ${step[0].toUpperCase()}${step.slice(1)}`), '');
    lines.push('| Repository | Bytes in place | Settings lost or changed | Instruction lines lost | Servers added | Conflicts | Undo restores |', '| :--- | ---: | :--- | ---: | :--- | ---: | :--- |');
    for (const r of t.results) {
      if (r.failed) lines.push(`| ${r.repository} | Stopped, ${r.changedFiles.length > 0 ? `after changing ${r.changedFiles.join(', ')}` : 'nothing changed'}. ${r.failed.replace(/\s+/g, ' ').replace(/\|/g, '/').slice(0, 300)} | | | | | |`);
      else lines.push(`| ${[r.repository, percent(r.kept, r.bytes), r.settings.map((x) => `\`${x}\``).join('<br>') || '0', r.lostLines.claude + r.lostLines.codex, r.newServers.join('<br>') || '0', r.conflicts, restored(r)].join(' | ')} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(ROOT, 'benchmark', 'existing.mjs')) {
  const repositories = JSON.parse(fs.readFileSync(path.join(ROOT, 'benchmark', 'repositories.json'), 'utf8'));
  const requested = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-benchmark-tools-'));
  const all = {};
  try {
    for (const request of requested.length > 0 ? requested : ['onesetup']) {
      const [id, version = 'latest'] = request.split('@');
      if (!ADOPT[id]) throw new Error(`Unknown tool: ${id}. Expected ${Object.keys(ADOPT).join(', ')}, with an optional @version.`);
      const tool = id === 'onesetup'
        ? { cli: path.join(ROOT, 'dist', 'bin', 'onesetup.js'), version: '(this checkout)' }
        : install(PACKAGES[id], version, path.join(temp, id));
      all[id] = { version: tool.version, results: [] };
      for (const repository of repositories) {
        console.error(`${id}: ${repository.name}`);
        all[id].results.push(adoptIn(repository, id, tool.cli));
      }
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  if (process.argv.includes('--json')) console.log(JSON.stringify(all, null, 1));
  else console.log(report(all));
  if (process.argv.includes('--write')) {
    const intro = `# Adopting a sync tool in existing repositories\n\nRun on ${new Date().toISOString().slice(0, 10)} with Node.js ${process.version} on ${os.platform()}. The [repositories](./repositories.json) are public, at fixed commits. See [how it works and its limits](./README.md).\n\n`;
    fs.writeFileSync(path.join(ROOT, 'benchmark', 'EXISTING.md'), intro + report(all));
  }
}
