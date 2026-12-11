// Runs both benchmarks for the tools you name. See benchmark/README.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HANDOFF_TOOLS, runHandoff } from './handoff.mjs';
import { runSafety, SAFETY_TOOLS } from './safety.mjs';
import { install, ROOT } from './sandbox.mjs';

const PACKAGES = {
  ruler: '@intellectronica/ruler',
  rulesync: 'rulesync',
  'ai-rulez': 'ai-rulez',
  agents: '@agents-dev/cli',
  agentsync: '@dallay/agentsync',
  dotagents: '@sentry/dotagents',
  continues: 'continues',
};
const NAMES = ['onesetup', ...Object.keys(PACKAGES)];

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const requested = args.includes('all') ? NAMES : args.length > 0 ? args : ['onesetup'];
const invalid = requested.filter((r) => !/^[a-z-]+(?:@[\w.-]+)?$/.test(r) || !NAMES.includes(r.split('@')[0]));
if (invalid.length > 0) {
  console.error(`Unknown tool: ${invalid.join(', ')}. Expected all, or ${NAMES.join(', ')}, with an optional @version.`);
  process.exit(2);
}

const safety = [];
const handoff = [];
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-benchmark-tools-'));
try {
  for (const request of requested) {
    const [id, version = 'latest'] = request.split('@');
    console.error(`Running ${request}…`);
    const tool = id === 'onesetup'
      ? { cli: path.join(ROOT, 'dist', 'bin', 'onesetup.js'), version: JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version }
      : install(PACKAGES[id], version, path.join(temp, id));
    const name = `${id} ${tool.version}`;
    if (SAFETY_TOOLS[id]) safety.push({ id, name, note: SAFETY_TOOLS[id].note, results: runSafety(id, tool.cli) });
    if (HANDOFF_TOOLS[id]) handoff.push({ id, name, results: runHandoff(id, tool.cli) });
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

function report(title, columns) {
  if (columns.length === 0) return '';
  const notes = columns.filter((c) => c.note).map((c) => `- **${c.id}**: ${c.note}`);
  return [
    `## ${title}`,
    '',
    `| Scenario | ${columns.map((c) => c.name).join(' | ')} |`,
    `| :--- |${columns.map(() => ' :--- |').join('')}`,
    ...Object.keys(columns[0].results).map((row) => `| ${row} | ${columns.map((c) => c.results[row]).join(' | ')} |`),
    ...(notes.length > 0 ? ['', ...notes] : []),
    '',
  ].join('\n');
}

const output = [report('Keeping your configuration', safety), report('Handing over a session', handoff)].filter(Boolean).join('\n');
console.log(output);
if (process.argv.includes('--write')) {
  const file = path.join(ROOT, 'benchmark', 'RESULTS.md');
  const intro = `# Benchmark results\n\nRun on ${new Date().toISOString().slice(0, 10)} with Node.js ${process.version} on ${os.platform()}. The scenarios were chosen by the Onesetup project. See [how it works and its limits](./README.md).\n\n`;
  fs.writeFileSync(file, intro + output);
  console.error(`Written to ${file}`);
}

// Only Onesetup can fail the run. Its safety results must be perfect, and no scenario may stop working.
const own = (columns) => columns.filter((c) => c.id === 'onesetup').flatMap((c) => Object.values(c.results));
if (own(safety).some((r) => r !== '✅') || own(handoff).some((r) => r.startsWith('could not'))) process.exit(1);
