/**
 * Automated deterministic PR reviewer for Onesetup.
 *
 * Designed to run safely on untrusted fork pull requests with read-only permissions
 * (`GITHUB_TOKEN` `contents: read`, no secrets). Inspects the git diff against Onesetup's
 * core safety invariants, runs `onesetup check --scope workspace` and `audit --scope workspace`,
 * and outputs a structured Markdown report (plus optional `meta.json` for a separate `workflow_run`
 * commenter workflow).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const MARKER = '<!-- onesetup-pr-review -->';
const FS_WRITE_RE = /\bfs\s*\.\s*(?:promises\s*\.\s*)?(?:writeFileSync|writeFile|appendFileSync|appendFile|rmSync|rm|unlinkSync|unlink|mkdirSync|mkdir|symlinkSync|symlink|renameSync|rename|cpSync|cp|copyFileSync|copyFile)\b/;
const ENV_HOME_RE = /\b(?:os\s*\.\s*homedir\s*\(|process\s*\.\s*env\b)/;

/** Runs a child command synchronously and returns `{ status, stdout, stderr }`. */
function run(cmd, args) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

/** Checks whether a git ref resolves cleanly in the current repository. */
function hasRef(ref) {
  return Boolean(ref) && run('git', ['rev-parse', '--verify', ref]).status === 0;
}

/** Returns true if a diff `+` line is purely a comment/JSDoc line (to avoid false positives in docs). */
function isCommentLine(line) {
  const trimmed = line.trimStart();
  return trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*');
}

/** Parses `git diff -U0` into per-file `{ added: string[], addedCount: number }` records. */
function parseAddedLines(diffText) {
  const files = new Map();
  let currentFile = null;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith('+++ b/')) {
      currentFile = line.slice('+++ b/'.length);
      if (!files.has(currentFile)) files.set(currentFile, []);
      continue;
    }
    if (line.startsWith('+++ ')) {
      currentFile = null;
      continue;
    }
    if (currentFile && line.startsWith('+') && !line.startsWith('+++')) {
      files.get(currentFile).push(line.slice(1));
    }
  }
  return files;
}

/** Safely reads and parses a JSON file, returning `null` if missing or invalid. */
function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/** Parses JSON from a specific git revision, returning `null` if unavailable. */
function readJsonAtRef(ref, repoPath) {
  const res = run('git', ['show', `${ref}:${repoPath}`]);
  if (res.status !== 0) return null;
  try {
    return JSON.parse(res.stdout);
  } catch {
    return null;
  }
}

const headSha = hasRef(process.env.HEAD_SHA) ? process.env.HEAD_SHA : 'HEAD';
let baseSha = hasRef(process.env.BASE_SHA) ? process.env.BASE_SHA : '';
if (!baseSha) {
  baseSha = hasRef(`${headSha}~1`) ? `${headSha}~1` : headSha;
}

const nameStatusRes = run('git', ['diff', '--name-status', baseSha, headSha]);
const changedFiles = [];
for (const line of nameStatusRes.stdout.split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed) continue;
  const parts = trimmed.split(/\t+/);
  const file = parts[parts.length - 1];
  if (file) changedFiles.push(file);
}

const diffRes = run('git', ['diff', '-U0', baseSha, headSha]);
const addedByFile = parseAddedLines(diffRes.stdout);

const failures = [];
const warnings = [];
const passed = [];

// 1. Hard fail: direct fs write calls added inside src/adapters/
const adapterWriteViolations = [];
for (const [file, lines] of addedByFile.entries()) {
  if (!file.startsWith('src/adapters/') || !file.endsWith('.ts')) continue;
  for (const line of lines) {
    if (isCommentLine(line)) continue;
    if (FS_WRITE_RE.test(line)) adapterWriteViolations.push(`${file}: \`${line.trim()}\``);
  }
}
if (adapterWriteViolations.length > 0) {
  failures.push(`Adapters must write only through \`Plan\` (\`ctx.io\` / \`_helpers.ts\`), never direct \`fs\` writes:\n  - ${adapterWriteViolations.join('\n  - ')}`);
} else {
  passed.push('No direct `fs` write calls added in `src/adapters/`');
}

// 2. Hard fail: src/bin/onesetup.ts must keep #!/usr/bin/env node on line 1
const binFirstLine = fs.readFileSync('src/bin/onesetup.ts', 'utf8').split(/\r?\n/, 1)[0];
if (binFirstLine !== '#!/usr/bin/env node') {
  failures.push(`\`src/bin/onesetup.ts\` line 1 must be \`#!/usr/bin/env node\` (found \`${binFirstLine}\`).`);
} else {
  passed.push('`src/bin/onesetup.ts` preserves `#!/usr/bin/env node` on line 1');
}

// 3. Hard fail: workspace Onesetup sync drift check
const checkRes = run(process.execPath, ['dist/bin/onesetup.js', 'check', '--scope', 'workspace']);
if (checkRes.status !== 0) {
  const details = (checkRes.stdout + checkRes.stderr).trim().split(/\r?\n/).slice(0, 12).join('\n');
  failures.push(`Workspace Onesetup config has drift (\`node dist/bin/onesetup.js check --scope workspace\` exited ${checkRes.status}). Run \`node dist/bin/onesetup.js sync --scope workspace\`.\n\`\`\`\n${details}\n\`\`\``);
} else {
  passed.push('Workspace Onesetup config has zero drift (`onesetup check --scope workspace`)');
}

// 4. Hard fail: workspace security audit
const auditRes = run(process.execPath, ['dist/bin/onesetup.js', 'audit', '--scope', 'workspace']);
if (auditRes.status !== 0) {
  const details = (auditRes.stdout + auditRes.stderr).trim().split(/\r?\n/).slice(0, 12).join('\n');
  failures.push(`Workspace security audit failed (\`node dist/bin/onesetup.js audit --scope workspace\` exited ${auditRes.status}):\n\`\`\`\n${details}\n\`\`\``);
} else {
  passed.push('Workspace security audit passed (`onesetup audit --scope workspace`)');
}

// 5. Hard fail: package.json vs desktop/package.json version mismatch if either changed
const rootPkg = readJsonSafe('package.json');
const desktopPkg = readJsonSafe('desktop/package.json');
if ((changedFiles.includes('package.json') || changedFiles.includes('desktop/package.json')) && rootPkg && desktopPkg && rootPkg.version !== desktopPkg.version) {
  failures.push(`Version mismatch: \`package.json\` is \`${rootPkg.version}\` while \`desktop/package.json\` is \`${desktopPkg.version}\`. Keep release versions aligned.`);
} else {
  passed.push('Package versions are aligned (`package.json` and `desktop/package.json`)');
}

// Advisory 1: os.homedir() / process.env added in src/adapters/
const adapterPathViolations = [];
for (const [file, lines] of addedByFile.entries()) {
  if (!file.startsWith('src/adapters/') || !file.endsWith('.ts')) continue;
  for (const line of lines) {
    if (isCommentLine(line)) continue;
    if (ENV_HOME_RE.test(line)) adapterPathViolations.push(`${file}: \`${line.trim()}\``);
  }
}
if (adapterPathViolations.length > 0) {
  warnings.push(`Path/env resolution belongs in \`src/core/paths.ts\` (avoid calling \`os.homedir()\` or reading \`process.env\` directly in adapters):\n  - ${adapterPathViolations.join('\n  - ')}`);
}

// Advisory 2: Source changes in src/ or desktop/electron/ without tests
const touchedSource = changedFiles.some((f) => f.startsWith('src/') || f.startsWith('desktop/electron/'));
const touchedTests = changedFiles.some((f) => f.startsWith('test/') || f.startsWith('desktop/test/'));
if (touchedSource && !touchedTests) {
  warnings.push('Source files in `src/` or `desktop/electron/` changed without updates under `test/` or `desktop/test/`. Reminder: bug fixes and new behavior need a test.');
}

// Advisory 3: New runtime dependencies in package.json or desktop/package.json
for (const pkgPath of ['package.json', 'desktop/package.json']) {
  if (!changedFiles.includes(pkgPath)) continue;
  const oldPkg = readJsonAtRef(baseSha, pkgPath);
  const curPkg = readJsonSafe(pkgPath);
  if (oldPkg && curPkg) {
    const oldDeps = new Set(Object.keys(oldPkg.dependencies ?? {}));
    const addedDeps = Object.keys(curPkg.dependencies ?? {}).filter((d) => !oldDeps.has(d));
    if (addedDeps.length > 0) {
      warnings.push(`New runtime dependency added to \`${pkgPath}\`: ${addedDeps.map((d) => `\`${d}\``).join(', ')}. Make sure the PR explains why a new runtime dependency is needed.`);
    }
  }
}

// Advisory 4: Adapter or paths changes without lossless tests or client docs
const touchedAdaptersOrPaths = changedFiles.some((f) => f.startsWith('src/adapters/') || f === 'src/core/paths.ts');
if (touchedAdaptersOrPaths) {
  const touchedLossless = changedFiles.includes('test/integration/lossless.test.ts');
  const touchedClientDocs = changedFiles.includes('docs/clients.md') || changedFiles.includes('README.md');
  if (!touchedLossless || !touchedClientDocs) {
    const missing = [
      !touchedLossless ? '`test/integration/lossless.test.ts`' : '',
      !touchedClientDocs ? '`docs/clients.md` / `README.md`' : '',
    ].filter(Boolean);
    warnings.push(`Adapter/path changes detected without updating ${missing.join(' and ')}. If adding or changing a client format, please link official docs and update round-trip tests.`);
  }
}

// Advisory 5: Non-docs/non-test changes without CHANGELOG.md
const substantiveChange = changedFiles.some(
  (f) => !f.startsWith('docs/') && !f.startsWith('test/') && !f.startsWith('desktop/test/') && !f.startsWith('.github/') && f !== 'CHANGELOG.md'
);
if (substantiveChange && !changedFiles.includes('CHANGELOG.md')) {
  warnings.push('No `CHANGELOG.md` update detected. Update `CHANGELOG.md` if user-facing behavior changed.');
}

// Advisory 6: Large PR size check (> 500 added lines excluding lockfiles)
let nonLockAdded = 0;
for (const [file, lines] of addedByFile.entries()) {
  if (file.endsWith('package-lock.json') || file.endsWith('pnpm-lock.yaml')) continue;
  nonLockAdded += lines.length;
}
if (nonLockAdded > 500) {
  warnings.push(`Large PR (${nonLockAdded} added lines outside lockfiles). Consider splitting unrelated changes so reviews stay focused.`);
}

const ok = failures.length === 0;
const statusBadge = ok ? 'Passed' : 'Action Required';
const lines = [
  MARKER,
  `## Onesetup PR Auto-Review — ${statusBadge}`,
  '',
  `Checked ${changedFiles.length} changed file(s) (\`${baseSha.slice(0, 8)}..${headSha.slice(0, 8)}\`).`,
  '',
  '### Checks',
  ...passed.map((p) => `- ✅ ${p}`),
  ...failures.map((f) => `- ❌ ${f}`),
];

if (warnings.length > 0) {
  lines.push('', '### Reviewer Reminders', ...warnings.map((w) => `- ⚠️ ${w}`));
}

lines.push('', '<sub>Deterministic checks run safely with read-only permissions. Maintainers can comment `/ai-review` to run an optional LLM diff review.</sub>', '');

const report = lines.join('\n');

if (process.env.REPORT_OUT) {
  fs.mkdirSync(path.dirname(process.env.REPORT_OUT), { recursive: true });
  fs.writeFileSync(process.env.REPORT_OUT, report);
} else {
  console.log(report);
}

if (process.env.META_OUT) {
  const rawPr = Number.parseInt(process.env.PR_NUMBER ?? '', 10);
  const prNumber = Number.isInteger(rawPr) && rawPr > 0 ? rawPr : null;
  fs.mkdirSync(path.dirname(process.env.META_OUT), { recursive: true });
  fs.writeFileSync(process.env.META_OUT, JSON.stringify({ prNumber, ok }, null, 2) + '\n');
}

if (!ok) {
  process.exit(1);
}
