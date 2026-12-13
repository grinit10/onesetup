import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ALL_ADAPTERS } from '../../src/adapters/index.js';
import { loadCanonicalRoot } from '../../src/core/canonical.js';
import { displayCommand, findExecutable, openTerminal, runHere, terminalCommand } from '../../src/core/exec.js';
import { assertLinksAreLinks, git, isGitIgnored } from '../../src/core/git.js';
import { memoryStatePath, planGlobalMemory, projectMemoryPaths } from '../../src/core/memory-sync.js';
import { getClientPaths } from '../../src/core/paths.js';
import { Plan } from '../../src/core/plan.js';
import { openReadOnly, withDb } from '../../src/core/sqlite.js';
import { EMPTY_CLIENT_STATE } from '../../src/core/state.js';
import { findWorkspaceConfig, isOwnFile } from '../../src/core/workspace-import.js';
import type { SyncContext } from '../../src/types.js';
import { createSandbox, loadDatabaseSync, writeExecutable } from '../helpers.js';

const LINK_TYPE: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';

function withPlatform<T>(platform: NodeJS.Platform, fn: () => T): T {
  const orig = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try {
    return fn();
  } finally {
    if (orig) Object.defineProperty(process, 'platform', orig);
  }
}

test('git helpers handle missing git binary, real git repos, gitignore, and broken Windows symlinks', (t) => {
  const s = createSandbox(t);
  const origPath = process.env.PATH;
  const origPathWin = process.env.Path;
  delete process.env.PATH;
  delete process.env.Path;
  try {
    assert.equal(git(s.repo, 'status'), '');
  } finally {
    if (origPath !== undefined) process.env.PATH = origPath;
    if (origPathWin !== undefined) process.env.Path = origPathWin;
  }

  // Outside a git repo returns empty string
  assert.equal(git(s.home, 'rev-parse', '--show-toplevel'), '');

  const gitBin = findExecutable('git');
  assert.ok(gitBin);
  execFileSync(gitBin, ['init', '-q'], { cwd: s.repo });
  assert.equal(git(s.repo, 'rev-parse', '--is-inside-work-tree'), 'true');
  assertLinksAreLinks(s.repo);

  s.write('code/repo/.gitignore', 'secret.mcp.json\n');
  s.write('code/repo/secret.mcp.json', '{}');
  s.write('code/repo/public.txt', 'ok');
  assert.equal(isGitIgnored(s.repo, 'secret.mcp.json'), true);
  assert.equal(isGitIgnored(s.repo, 'public.txt'), false);

  // Stage a git symlink (mode 120000) while leaving a plain one-line text file on disk.
  s.write('code/repo/CLAUDE.md', 'AGENTS.md');
  const hash = execFileSync(gitBin, ['hash-object', '-w', '--stdin'], { cwd: s.repo, input: 'AGENTS.md', encoding: 'utf8' }).trim();
  execFileSync(gitBin, ['update-index', '--add', '--cacheinfo', `120000,${hash},CLAUDE.md`], { cwd: s.repo });
  withPlatform('win32', () => {
    assert.throws(() => assertLinksAreLinks(s.repo), /Turn on Developer Mode/);
  });
  withPlatform('linux', () => {
    assert.throws(() => assertLinksAreLinks(s.repo), /Run "git config core\.symlinks true"/);
  });
});

test('exec helpers find executables, validate arguments, format display commands, run processes, and build terminal commands', (t) => {
  const s = createSandbox(t);
  const binDir = path.join(s.home, 'bin');
  // Windows finds `demo.cmd`; macOS and Linux find a plain `demo` file. Write each script the way its OS looks it up.
  const isWin = process.platform === 'win32';
  const ext = isWin ? '.cmd' : '';
  const writeScript = (name: string, exitCode: number): void => {
    fs.mkdirSync(binDir, { recursive: true });
    if (isWin) fs.writeFileSync(path.join(binDir, `${name}.cmd`), `@echo off\r\nexit /b ${exitCode}\r\n`);
    else fs.writeFileSync(path.join(binDir, name), `#!/bin/sh\nexit ${exitCode}\n`, { mode: 0o755 });
  };
  fs.mkdirSync(path.join(binDir, `tool${ext}`), { recursive: true }); // directory named like a binary is skipped
  writeScript('demo', 0);
  writeScript('fail', 3);

  assert.equal(findExecutable('tool', { Path: binDir }, s.home), null);
  assert.equal(findExecutable('demo', { Path: `"${binDir}"${path.delimiter}relative/dir` }, s.home), path.join(binDir, `demo${ext}`));
  assert.equal(findExecutable('demo', { Path: undefined }, s.home), null);
  assert.equal(findExecutable('missing-binary', {}, s.home), null);

  withPlatform('linux', () => {
    writeExecutable(s, '.local/bin/mytool');
    const found = findExecutable('mytool', {}, s.home);
    assert.equal(found, path.join(s.home, '.local', 'bin', 'mytool'));
  });

  assert.equal(displayCommand({ file: 'C:\\tools\\codex.cmd', args: ['--flag', 'two words'], cwd: s.repo }), 'codex --flag "two words"');

  // assertPlain checks
  assert.throws(() => runHere({ file: process.execPath, args: ['bad;arg'], cwd: s.repo }, process.env), /Cannot pass/);
  if (isWin) {
    // Only Windows looks for a planted node.* file in the working folder.
    s.write('code/repo/node.cmd', '@echo off\r\n');
    assert.throws(() => runHere({ file: process.execPath, args: ['-v'], cwd: s.repo }, process.env), /Refusing to start an agent/);
    fs.unlinkSync(path.join(s.repo, 'node.cmd'));
  }

  // Run batch and direct executables, including signal termination (status: null -> 1) and SIGINT handler
  assert.equal(runHere({ file: path.join(binDir, `demo${ext}`), args: [], cwd: s.repo }, process.env), 0);
  assert.equal(runHere({ file: path.join(binDir, `fail${ext}`), args: [], cwd: s.repo }, process.env), 3);
  assert.equal(runHere({ file: process.execPath, args: ['-v'], cwd: s.repo }, process.env), 0);
  const origOn = process.on.bind(process);
  const onMock = t.mock.method(process, 'on', (event: string, listener: (...a: unknown[]) => void) => {
    if (event === 'SIGINT') listener();
    return origOn(event as NodeJS.Signals, listener);
  });
  const spawnSyncMock = t.mock.method(childProcess, 'spawnSync', () => ({ status: null } as ReturnType<typeof childProcess.spawnSync>));
  try {
    assert.equal(runHere({ file: process.execPath, args: ['-v'], cwd: s.repo }, process.env), 1);
  } finally {
    spawnSyncMock.mock.restore();
    onMock.mock.restore();
  }
  assert.throws(() => runHere({ file: path.join(binDir, 'does-not-exist.exe'), args: [], cwd: s.repo }, process.env));

  // Non-win32 assertPlain skips planted check
  withPlatform('linux', () => {
    s.write('code/repo/node.cmd', 'ignored on linux');
    assert.equal(runHere({ file: process.execPath, args: ['-v'], cwd: s.repo }, process.env), 0);
    fs.unlinkSync(path.join(s.repo, 'node.cmd'));
  });

  // terminalCommand across platforms
  const winDefault = terminalCommand({ file: 'C:\\bin\\codex.cmd', args: ['hi'], cwd: s.repo }, {}, 'win32');
  assert.equal(winDefault.file, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(winDefault.verbatim, true);
  const winCustom = terminalCommand({ file: 'C:\\bin\\codex.cmd', args: [], cwd: s.repo }, { SystemRoot: 'D:\\Win' }, 'win32');
  assert.equal(winCustom.file, 'D:\\Win\\System32\\cmd.exe');

  const mac = terminalCommand({ file: '/usr/local/bin/codex', args: ["it's"], cwd: '/tmp/work' }, {}, 'darwin');
  assert.equal(mac.file, '/usr/bin/osascript');
  assert.equal(mac.verbatim, false);

  withPlatform('linux', () => {
    const linuxBin = path.join(s.home, 'linux-bin');
    writeExecutable(s, 'linux-bin/xterm');
    const linuxTerm = terminalCommand({ file: '/usr/bin/codex', args: [], cwd: '/tmp' }, { PATH: linuxBin }, 'linux');
    assert.equal(linuxTerm.file, path.join(linuxBin, 'xterm'));
    assert.throws(() => terminalCommand({ file: '/usr/bin/codex', args: [], cwd: '/tmp' }, { PATH: '' }, 'linux'), /No terminal program/);
  });

  // openTerminal with non-existent SystemRoot exercises spawn + error listener + unref without launching a real window
  // Opening a real terminal window only makes sense on Windows, where this path is checked without launching anything.
  if (isWin) openTerminal({ file: process.execPath, args: ['-v'], cwd: s.repo }, { SystemRoot: path.join(s.home, 'no-windows') });
});

test('sqlite helpers read a real database and fall back cleanly on missing files or query errors', { skip: loadDatabaseSync() ? false : 'node:sqlite needs Node.js 22.5 or later' }, (t) => {
  const s = createSandbox(t);
  const dbPath = path.join(s.home, 'state.db');
  const DatabaseSync = loadDatabaseSync()!;
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE items (name TEXT); INSERT INTO items VALUES ('alpha');");
  db.close();

  assert.equal(openReadOnly(path.join(s.home, 'missing.db')), null);
  assert.equal(withDb(path.join(s.home, 'missing.db'), 'fallback', () => 'unused'), 'fallback');
  assert.deepEqual(
    withDb(dbPath, [], (ro) => ro.prepare('SELECT name FROM items').all().map((row) => ({ ...(row as object) }))),
    [{ name: 'alpha' }]
  );
  assert.equal(
    withDb(dbPath, 'caught', (ro) => {
      ro.prepare('SELECT * FROM nonexistent_table').all();
      return 'unreachable';
    }),
    'caught'
  );
});

test('workspace-import inspects extra rules, cursor rules, MCP servers, symlinks, gitignore, and skill/agent directories', (t) => {
  const s = createSandbox(t);
  const gitBin = findExecutable('git')!;
  execFileSync(gitBin, ['init', '-q'], { cwd: s.repo });

  // isOwnFile edge cases
  assert.equal(isOwnFile(s.repo, path.join(s.repo, 'absent.md')), false);
  fs.symlinkSync(path.join(s.repo, 'gone'), path.join(s.repo, 'broken-link'), LINK_TYPE);
  assert.equal(isOwnFile(s.repo, path.join(s.repo, 'broken-link')), false);
  s.write('code/repo/sub/file.txt', 'ok');
  assert.equal(isOwnFile(s.repo, path.join(s.repo, 'sub')), false);
  assert.equal(isOwnFile(s.repo, path.join(s.repo, 'sub', 'file.txt')), true);

  // Empty workspace (no .cursor/rules dir) returns empty findings
  assert.deepEqual(findWorkspaceConfig({ workspace: s.repo, paths: getClientPaths(s.opts), adapters: ALL_ADAPTERS }), {
    extraRules: [],
    mcpServers: [],
    notes: [],
  });

  s.write('code/repo/.claude/CLAUDE.md', '# Claude extra\n');
  s.write('code/repo/.cursorrules', 'Cursor legacy');
  s.write('code/repo/.windsurfrules', 'Windsurf legacy');
  s.write('code/repo/.cursor/rules/agents.mdc', '---\nalwaysApply: true\n---\nGenerated');
  s.write('code/repo/.cursor/rules/nested/always.mdc', '---\nalwaysApply: true\n---\nAlways');
  s.write('code/repo/.cursor/rules/nested/scoped.mdc', '---\nglobs: "*.ts"\n---\nScoped');
  s.write('code/repo/.cursor/rules/nested/readme.txt', 'ignored');

  // Outside symlink for workspace MCP (Cursor) using a directory junction so lstat sees it, isOwnFile rejects it
  s.write('outside/secret.json', '{}');
  fs.mkdirSync(path.join(s.repo, '.cursor'), { recursive: true });
  fs.symlinkSync(path.join(s.home, 'outside'), path.join(s.repo, '.cursor', 'mcp.json'), LINK_TYPE);

  // Gitignored MCP (Claude Code .mcp.json)
  s.write('code/repo/.gitignore', '.mcp.json\n');
  s.write('code/repo/.mcp.json', { mcpServers: { secret: { command: 'secret' } } });

  // Valid workspace MCP with variable syntax and plain server (Copilot .vscode/mcp.json)
  s.write('code/repo/.vscode/mcp.json', {
    servers: {
      vars: { command: 'node', env: { TOKEN: '${input:tok}' } },
      plain: { command: 'npx', args: ['srv'] },
    },
  });

  // Existing skill & agent directories: empty, symlink-only, and real entries
  fs.mkdirSync(path.join(s.repo, '.cursor', 'skills'), { recursive: true });
  s.write('code/repo/.claude/skills/local/SKILL.md', '# Local');
  s.write('code/repo/.claude/agents/helper.md', '# Helper');
  fs.mkdirSync(path.join(s.repo, '.github', 'skills'), { recursive: true });
  fs.symlinkSync(path.join(s.repo, '.claude', 'skills', 'local'), path.join(s.repo, '.github', 'skills', 'linked'), LINK_TYPE);

  const findings = findWorkspaceConfig({ workspace: s.repo, paths: getClientPaths(s.opts), adapters: ALL_ADAPTERS });
  assert.equal(findings.extraRules.length, 4);
  assert.ok(findings.notes.some((n) => n.includes('scoped.mdc')));
  assert.ok(findings.notes.some((n) => n.includes('points outside the repository')));
  assert.ok(findings.notes.some((n) => n.includes('ignored by git')));
  assert.ok(findings.notes.some((n) => n.includes('variable syntax')));
  assert.ok(findings.notes.some((n) => n.includes('.claude/skills was left as it is')));
  assert.ok(findings.notes.some((n) => n.includes('.claude/agents was left as it is')));
  assert.equal(findings.mcpServers.find((m) => m.id === 'vars')?.def.targets?.[0], 'copilot');
  assert.equal(findings.mcpServers.find((m) => m.id === 'plain')?.def.targets, undefined);
});

test('memory-sync plans global Hermes profiles, OpenClaw daily notes, Gemini split stores, and Claude project memory', (t) => {
  const s = createSandbox(t);
  const paths = getClientPaths(s.opts);
  assert.match(memoryStatePath(paths.canonical.globalRoot), /memory-sync\.json$/);
  assert.match(projectMemoryPaths(paths.canonical.workspaceRoot).memory, /MEMORY\.md$/);

  const makeCtx = (opts: {
    env?: Record<string, string | undefined>;
    adopt?: boolean;
    sync?: boolean;
    rules?: string;
    wsInit?: boolean;
  } = {}) => {
    const p = getClientPaths({ ...s.opts, env: opts.env ?? {} });
    const root = p.canonical.globalRoot;
    s.write('.agents/onesetup.config.json', { memory: { sync: opts.sync ?? true } });
    if (opts.rules !== undefined) s.write('.agents/AGENTS.md', opts.rules);
    if (opts.wsInit) s.write('code/repo/.agents/onesetup.config.json', {});
    const io = new Plan({ command: 'mem-sync', backupsDir: path.join(root, '.backups'), boundary: s.home, linkType: LINK_TYPE });
    const ctx: SyncContext = {
      scope: 'global',
      paths: p,
      platform: process.platform,
      canonical: loadCanonicalRoot(root, 'global'),
      adopt: opts.adopt ?? false,
      check: false,
      io,
      owned: () => structuredClone(EMPTY_CLIENT_STATE),
      record: () => undefined,
      conflicts: [],
      warnings: [],
      notes: [],
      memory: { gemini: null },
    };
    return ctx;
  };

  // Disabled sync
  assert.deepEqual(planGlobalMemory(makeCtx({ sync: false }), ['hermes'], { root: s.repo, isHome: false }), []);

  // Empty rulesContent -> geminiStore returns null; hand-written GEMINI.md without adopt -> null; uninitialized workspace -> []
  s.write('.gemini/GEMINI.md', 'Hand-written\n');
  assert.deepEqual(planGlobalMemory(makeCtx({ rules: '' }), ['antigravity', 'claude-code'], { root: s.repo, isHome: false }), []);
  assert.deepEqual(planGlobalMemory(makeCtx({ rules: '# Global\n' }), ['antigravity', 'claude-code'], { root: s.repo, isHome: false }), []);

  // Split Antigravity and Gemini CLI files via GEMINI_CLI_HOME + Hermes profiles + OpenClaw + Claude Code project memory
  const geminiHome = path.join(s.home, 'alt-gemini');
  s.write('.gemini/GEMINI.md', '<!-- GENERATED BY Onesetup -->\n# Global\n\n## Gemini Added Memories\n- From AG\n');
  s.write('alt-gemini/.gemini/GEMINI.md', '<!-- GENERATED BY Onesetup -->\n# Global\n');

  const hermesDefault = paths.hermes.global.home;
  s.write(path.relative(s.home, path.join(hermesDefault, 'memories', 'MEMORY.md')), 'Hermes fact');
  s.write(path.relative(s.home, path.join(hermesDefault, 'config.yaml')), 'memory:\n  memory_char_limit: 500\n');
  s.write(path.relative(s.home, path.join(hermesDefault, 'profiles', 'work', 'memories', 'MEMORY.md')), 'Work profile fact');
  s.write(path.relative(s.home, path.join(hermesDefault, 'profiles', 'not-a-dir.txt')), 'skip');
  fs.mkdirSync(path.join(hermesDefault, 'profiles', 'no-memories'), { recursive: true });

  s.write('.openclaw/workspace/MEMORY.md', '- OpenClaw fact\n');
  s.write('.openclaw/workspace/memory/2026-12-12.md', '- Daily note\n');

  // Claude Code project dir with existing memory
  const slug = path.resolve(s.repo).replace(/[^a-zA-Z0-9]/g, '-');
  s.write(`.claude/projects/${slug}/memory/note.md`, '---\nname: Repo\ndescription: Note\n---\nProject fact\n');

  const fullCtx = makeCtx({ env: { GEMINI_CLI_HOME: geminiHome }, rules: '# Global\n', wsInit: true });
  planGlobalMemory(fullCtx, ['hermes', 'openclaw', 'antigravity', 'gemini-cli', 'claude-code'], { root: s.repo, isHome: false });
  assert.ok(fullCtx.memory.gemini && fullCtx.memory.gemini.length > 0);
  fullCtx.io.apply();
  assert.match(s.read('code/repo/.agents/memory/local/MEMORY.md'), /Project fact/);
  assert.equal(s.read('code/repo/.agents/memory/local/.gitignore'), '*\n');

  // Second run with existing .gitignore and isHome=true + single-store gemini (absent GEMINI.md -> entries null -> fallback [])
  const sSingle = createSandbox(t);
  sSingle.write('.agents/AGENTS.md', '# Global\n');
  const pSingle = getClientPaths(sSingle.opts);
  const ioSingle = new Plan({ command: 'single', backupsDir: path.join(pSingle.canonical.globalRoot, '.backups'), boundary: sSingle.home });
  const singleCtx: SyncContext = {
    scope: 'global',
    paths: pSingle,
    platform: process.platform,
    canonical: loadCanonicalRoot(pSingle.canonical.globalRoot, 'global'),
    adopt: false,
    check: false,
    io: ioSingle,
    owned: () => structuredClone(EMPTY_CLIENT_STATE),
    record: () => undefined,
    conflicts: [],
    warnings: [],
    notes: [],
    memory: { gemini: null },
  };
  planGlobalMemory(singleCtx, ['antigravity', 'claude-code'], { root: sSingle.home, isHome: true });
  assert.ok(Array.isArray(singleCtx.memory.gemini));

  // Initialized workspace with no Claude project dir -> returns []
  sSingle.write('code/repo/.agents/onesetup.config.json', {});
  planGlobalMemory(singleCtx, ['claude-code'], { root: sSingle.repo, isHome: false });

  // Initialized workspace with empty Claude project memory (merged empty -> skips writing .gitignore)
  const emptySlug = path.resolve(sSingle.repo).replace(/[^a-zA-Z0-9]/g, '-');
  fs.mkdirSync(path.join(sSingle.home, '.claude', 'projects', emptySlug, 'memory'), { recursive: true });
  planGlobalMemory(singleCtx, ['claude-code'], { root: sSingle.repo, isHome: false });
  assert.equal(singleCtx.io.read(projectMemoryPaths(pSingle.canonical.workspaceRoot).ignore), null);
});
