import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { unifiedDiff } from '../../src/core/diff.js';
import { parseFrontmatter } from '../../src/core/frontmatter.js';
import { atomicWriteFile, dirsEqual, errorMessage } from '../../src/core/fs-utils.js';
import { editJsonSection, parseJsonc, parseJsonObject, readJsonFile } from '../../src/core/jsonc.js';
import {
  claudeMemoryStore,
  entryKey,
  fileStore,
  fromForeign,
  hasSubstance,
  listCodec,
  parseMarkdown,
  plainText,
  planMemory,
  readMarkdownSection,
  sectionCodec,
} from '../../src/core/memory.js';
import { foldPath } from '../../src/core/names.js';
import { getClientPaths, resolveAgentHomes, resolveClaudeDesktopConfig, resolveHermesHome, resolveOpenClaw } from '../../src/core/paths.js';
import { assertResolvesInside, directoryFingerprint, nodeKind, Plan } from '../../src/core/plan.js';
import { composeGlobalInstructions, meaningfulText } from '../../src/core/profile.js';
import { findKnownSecrets } from '../../src/core/redact.js';
import { findImportableSkills, syncSkillsDirectory } from '../../src/core/skills.js';
import { EMPTY_CLIENT_STATE } from '../../src/core/state.js';
import { fencedServerIds, parseToml, updateCodexConfigToml } from '../../src/core/toml.js';
import { findTemplatesDir } from '../../src/templates/index.js';
import type { SyncContext } from '../../src/types.js';
import { createSandbox, HERMES_DIR } from '../helpers.js';

const LINK_TYPE: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';

test('unifiedDiff handles interior shared lines and falls back cleanly on huge inputs', () => {
  const middle = unifiedDiff('file.txt', 'a\nshared\nb\n', 'c\nshared\nd\n');
  assert.match(middle, / shared/);
  assert.match(middle, /-a/);
  assert.match(middle, /\+c/);

  const bigA = Array.from({ length: 2001 }, (_, i) => `old-${i}`).join('\n') + '\n';
  const bigB = Array.from({ length: 2001 }, (_, i) => `new-${i}`).join('\n') + '\n';
  const huge = unifiedDiff('huge.txt', bigA, bigB);
  assert.match(huge, /-old-0/);
  assert.match(huge, /\+new-2000/);
});

test('parseFrontmatter covers escaped quotes, single quotes, empty keys, collections, and empty bodies', () => {
  assert.deepEqual(parseFrontmatter(''), { meta: {}, body: '' });
  const parsed = parseFrontmatter(
    [
      '---',
      '# comment line',
      'badEscape: "hello\\qworld"',
      "single: 'it''s fine'",
      'emptyKey:',
      'tags:',
      '  - one',
      '  - two',
      '---',
    ].join('\n')
  );
  assert.equal(parsed.meta.badEscape, 'hello\\qworld');
  assert.equal(parsed.meta.single, "it's fine");
  assert.equal(parsed.meta.emptyKey, '');
  assert.equal(parsed.meta.tags, '');
  assert.equal(parsed.body, '');
});

test('errorMessage, atomicWriteFile retry exhaustion, and dirsEqual handle non-Error values and unreadable entries', (t) => {
  assert.equal(errorMessage(new Error('boom')), 'boom');
  assert.equal(errorMessage('plain text'), 'plain text');

  const s = createSandbox(t);
  s.write('a/item.txt', 'hello');
  s.write('b/item.txt', 'hello');
  const origStat = fs.statSync;
  let calls = 0;
  fs.statSync = ((p: fs.PathLike, opts?: fs.StatSyncOptions) => {
    calls += 1;
    if (calls === 1) return undefined;
    return origStat(p, opts as never);
  }) as typeof fs.statSync;
  try {
    assert.equal(dirsEqual(path.join(s.home, 'a'), path.join(s.home, 'b')), false);
  } finally {
    fs.statSync = origStat;
  }

  // Exhaust all 10 EBUSY retries in atomicWriteFile and hit final renameSync.
  const target = path.join(s.home, 'retry.txt');
  const waitMock = t.mock.method(Atomics, 'wait', () => 'ok' as const);
  const renameMock = t.mock.method(fs, 'renameSync', () => {
    throw Object.assign(new Error('still busy'), { code: 'EBUSY' });
  });
  try {
    assert.throws(() => atomicWriteFile(target, 'data'), /still busy/);
    assert.equal(renameMock.mock.callCount(), 11);
  } finally {
    renameMock.mock.restore();
    waitMock.mock.restore();
  }
});

test('jsonc helpers handle blank files, non-objects, BOM/CRLF, and duplicate-key safety refusal', (t) => {
  const s = createSandbox(t);
  assert.equal(parseJsonc('   \n', 'blank.json'), undefined);
  assert.throws(() => parseJsonObject('[1, 2]', 'arr.json'), /expected a JSON object/);
  s.write('blank.json', '\uFEFF   \n');
  assert.deepEqual(readJsonFile(path.join(s.home, 'blank.json'), { fallback: true }), { fallback: true });

  const edited = editJsonSection('\uFEFF{\r\n  "keep": 1\r\n}\r\n', 'bom.json', { section: [], set: { added: 2 }, remove: [] });
  assert.ok(edited.startsWith('\uFEFF'));
  assert.ok(edited.includes('\r\n'));

  assert.throws(
    () => editJsonSection('{"dup": 1, "dup": 2}\n', 'dup.json', { section: [], set: { dup: 3 }, remove: [] }),
    /Refusing to write dup\.json/
  );
});

test('memory helpers cover markdown blocks, codecs, limits, sections, and Claude memory edge cases', (t) => {
  const s = createSandbox(t);
  assert.equal(entryKey({ kind: 'heading', text: '---' }), '#---');
  assert.equal(entryKey({ kind: 'heading', text: '# Heading' }), '#Heading');
  assert.equal(entryKey({ kind: 'code', text: '```\nx\n```' }), 'code:```\nx\n```');
  assert.equal(plainText({ kind: 'item', text: 'no marker' }), 'no marker');
  assert.equal(hasSubstance({ kind: 'para', text: '*italic hint*' }), false);
  assert.equal(listCodec.accepts({ kind: 'para', text: 'Useful fact' }), true);
  assert.equal(listCodec.adapt({ kind: 'para', text: 'Useful fact' }).kind, 'item');
  assert.equal(listCodec.adapt({ kind: 'item', text: '- Already item' }).text, '- Already item');
  assert.equal(listCodec.render([{ kind: 'para', text: 'Turn into item' }]), '- Turn into item\n');
  assert.equal(fromForeign({ kind: 'para', text: 'One\n\nTwo' }).kind, 'para');

  const md = [
    '<!--',
    'multi-line comment',
    '-->',
    '---',
    '- Item start',
    'unindented continuation',
    '',
    '  indented paragraph',
    '',
    '  # indented heading stops item',
    '- Next item',
    '```ts',
    'const x = 1;',
    '```',
  ].join('\n');
  const parsed = parseMarkdown(md);
  assert.ok(parsed.some((e) => e.kind === 'comment'));
  assert.ok(parsed.some((e) => e.kind === 'code'));
  assert.ok(parsed.some((e) => e.kind === 'item' && e.text.includes('unindented continuation')));

  assert.equal(readMarkdownSection('Custom\nline 1\n## Sub\nline 2\n', 'Custom'), 'line 1');

  const plan = new Plan({ command: 'mem', backupsDir: path.join(s.home, '.backups'), boundary: s.home });
  const secFile = path.join(s.home, 'plain.txt');
  const mdNoTitle = path.join(s.home, 'notitle.md');
  s.write('plain.txt', 'Alpha\n§\nBeta\n§\nGamma');
  const secStore = fileStore(plan, { id: 'sec', label: 'Plain', path: secFile, codec: sectionCodec, limit: 5, canCreate: true, title: '# Ignored' });
  const mdStore = fileStore(plan, { id: 'canonical', label: 'NoTitle', path: mdNoTitle, canCreate: true });
  const passiveStore = {
    id: 'passive',
    label: 'Passive',
    path: path.join(s.home, 'passive.md'),
    codec: listCodec,
    entries: null,
    canCreate: false,
  };
  const singularStore = fileStore(plan, { id: 'one', label: 'One', path: path.join(s.home, 'one.txt'), codec: sectionCodec, limit: 12, canCreate: true });
  const statePath = path.join(s.home, 'state.json');
  const res = planMemory(plan, statePath, [
    { id: 'doc', label: 'Doc', stores: [mdStore, secStore, singularStore, passiveStore] },
  ]);
  assert.ok(res.notes.some((n) => n.includes('1 entry')));
  assert.ok(res.notes.some((n) => n.includes('entries')));
  // Second run reuses saved store hashes from statePath; also test direct write on non-markdown store with title
  secStore.write!([{ kind: 'para', text: 'Updated plain' }]);
  planMemory(plan, statePath, [
    { id: 'doc', label: 'Doc', stores: [fileStore(plan, { id: 'canonical', label: 'NoTitle', path: mdNoTitle, canCreate: true })] },
  ]);

  // Claude memory store edge cases: empty/unreadable files, non-onesetup variants, slug fallback, and slug collision.
  const claudeDir = path.join(s.home, 'claude-mem');
  s.write('claude-mem/empty-onesetup.md', '---\nonesetup: true\n---\n   \n');
  s.write('claude-mem/empty-plain.md', '---\n\n---\n   \n');
  s.write('claude-mem/body-only.md', '---\n\n---\nJust a body note\n');
  s.write('claude-mem/deleted.md', '---\nonesetup: true\n---\nWill be deleted\n');
  const cPlan = new Plan({ command: 'claude-mem', backupsDir: path.join(s.home, '.backups'), boundary: s.home });
  cPlan.deleteFile(path.join(claudeDir, 'deleted.md'), 'deleted');
  const store = claudeMemoryStore(cPlan, { id: 'claude', label: 'Claude', dir: claudeDir });
  assert.equal(store.codec.parse('ignored').length, 1);
  // Write with no index changes (already present entry only)
  store.write!(store.entries!);
  assert.equal(cPlan.read(path.join(claudeDir, 'MEMORY.md')), null);
  // Write symbol-only entry (falls back to 'memory.md') and colliding slug ('memory-2.md')
  store.write!([
    ...store.entries!,
    { kind: 'para', text: '!!!' },
    { kind: 'para', text: '???' },
  ]);
  assert.ok(cPlan.read(path.join(claudeDir, 'memory.md')));
  assert.ok(cPlan.read(path.join(claudeDir, 'memory-2.md')));
});

test('foldPath honors Linux case sensitivity', () => {
  const orig = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
  try {
    const p = path.resolve('MixedCase');
    assert.equal(foldPath('MixedCase'), p);
  } finally {
    if (orig) Object.defineProperty(process, 'platform', orig);
  }
});

test('path resolvers cover Windows Claude-Data discovery, legacy plugins, jsonc, Hermes, OpenClaw, and tilde expansion', (t) => {
  const s = createSandbox(t);
  s.write('AppData/Local/Claude-Data/other/ignored.json', {});
  s.write('AppData/Local/Claude-Data/claude_empty/readme.txt', 'none');
  s.write('AppData/Local/Claude-Data/claude_old/claude_desktop_config.json', {});
  s.write('AppData/Local/Claude-Data/claude_new/claude_desktop_config.json', {});
  const oldFile = path.join(s.home, 'AppData', 'Local', 'Claude-Data', 'claude_old', 'claude_desktop_config.json');
  const newFile = path.join(s.home, 'AppData', 'Local', 'Claude-Data', 'claude_new', 'claude_desktop_config.json');
  if (process.platform === 'win32') {
    // Discovery reads the real Windows folder layout, so this check only runs where that layout exists.
    fs.utimesSync(oldFile, new Date(1000), new Date(1000));
    fs.utimesSync(newFile, new Date(9000), new Date(9000));
    assert.equal(resolveClaudeDesktopConfig({ home: s.home, platform: 'win32', env: {} }), newFile);
  }
  assert.equal(resolveClaudeDesktopConfig({ home: '/home/u', platform: 'linux', env: { XDG_CONFIG_HOME: '/custom/cfg' } }), '/custom/cfg/Claude/claude_desktop_config.json');
  assert.equal(resolveClaudeDesktopConfig({ home: '/home/u', platform: 'linux', env: {} }), '/home/u/.config/Claude/claude_desktop_config.json');

  s.write('.gemini/config/plugins/braid-agents/plugin.json', {});
  s.write('.config/opencode/opencode.jsonc', '{}');
  s.write(`${HERMES_DIR}/config.yaml`, 'model: x\n');
  const paths = getClientPaths({ ...s.opts, platform: process.platform, env: {} });
  assert.match(paths.antigravity.global.pluginDir, /braid-agents$/);
  assert.match(paths.opencode.global.config, /opencode\.jsonc$/);
  assert.equal(paths.hermes.global.home, path.join(s.home, HERMES_DIR));

  assert.equal(resolveHermesHome({ home: '/home/u', platform: 'linux', env: { HERMES_HOME: '~/my-hermes' } }), '/home/u/my-hermes');
  assert.equal(resolveAgentHomes({ home: '/home/u', platform: 'linux', env: { CLAUDE_CONFIG_DIR: '~' } }).claudeHome, '/home/u');

  // OpenClaw profiles and config workspace variants
  const clawWork = resolveOpenClaw({ home: s.home, platform: 'linux', env: { OPENCLAW_PROFILE: 'work' } });
  assert.match(clawWork.stateDir, /\.openclaw-work$/);
  const clawDef = resolveOpenClaw({ home: s.home, platform: 'linux', env: { OPENCLAW_PROFILE: 'default' } });
  assert.match(clawDef.stateDir, /\.openclaw$/);

  const cfgPath = path.join(s.home, 'claw.json');
  fs.writeFileSync(cfgPath, '"scalar"');
  assert.match(resolveOpenClaw({ home: s.home, platform: process.platform, env: { OPENCLAW_CONFIG_PATH: cfgPath } }).workspace, /workspace$/);
  fs.writeFileSync(cfgPath, '{ agents: null }');
  assert.match(resolveOpenClaw({ home: s.home, platform: process.platform, env: { OPENCLAW_CONFIG_PATH: cfgPath } }).workspace, /workspace$/);
  fs.writeFileSync(cfgPath, '{ agents: { defaults: null } }');
  assert.match(resolveOpenClaw({ home: s.home, platform: process.platform, env: { OPENCLAW_CONFIG_PATH: cfgPath } }).workspace, /workspace$/);
  fs.writeFileSync(cfgPath, '{ agents: { defaults: { workspace: "  ~/custom-ws  " } } }');
  assert.equal(resolveOpenClaw({ home: s.home, platform: process.platform, env: { OPENCLAW_CONFIG_PATH: cfgPath } }).workspace, path.resolve(s.home, 'custom-ws'));
});

test('Plan covers link fingerprinting, unsupported entries, boundary checks, binary diffs, and apply rollback failures', (t) => {
  const s = createSandbox(t);
  const targetDir = path.join(s.repo, 'target');
  const treeDir = path.join(s.repo, 'tree');
  s.write('code/repo/target/a.txt', 'a');
  s.write('code/repo/tree/file.txt', 'f');
  fs.symlinkSync(targetDir, path.join(treeDir, 'sub-link'), LINK_TYPE);
  assert.ok(directoryFingerprint(treeDir).length === 64);

  // Unsupported filesystem entry in directoryFingerprint
  const origLstat = fs.lstatSync;
  fs.lstatSync = ((p: fs.PathLike, opts?: fs.StatSyncOptions) => {
    if (String(p).endsWith('file.txt')) {
      return { isSymbolicLink: () => false, isDirectory: () => false, isFile: () => false, mode: 0o10000 } as fs.Stats;
    }
    return origLstat(p, opts as never);
  }) as typeof fs.lstatSync;
  try {
    assert.throws(() => directoryFingerprint(treeDir), /unsupported filesystem entry/);
  } finally {
    fs.lstatSync = origLstat;
  }

  // assertResolvesInside: missing boundary, root walk (including non-existent root), broken parent link
  const missingBoundary = path.join(s.repo, 'not-created-yet');
  assert.doesNotThrow(() => assertResolvesInside(path.join(missingBoundary, 'a.txt'), missingBoundary));
  const fsRoot = path.parse(s.repo).root;
  assert.throws(() => assertResolvesInside(path.join(fsRoot, 'nonexistent-onesetup-check', 'x.txt'), s.repo), /resolves outside/);
  const existsMock = t.mock.method(fs, 'existsSync', (p: fs.PathLike) => String(p) === s.repo);
  const rootLstatMock = t.mock.method(fs, 'lstatSync', () => undefined as unknown as fs.Stats);
  try {
    assert.throws(() => assertResolvesInside(path.join(fsRoot, 'no-root', 'x.txt'), s.repo), /resolves outside/);
  } finally {
    rootLstatMock.mock.restore();
    existsMock.mock.restore();
  }
  const brokenParent = path.join(s.repo, 'broken-dir');
  fs.symlinkSync(path.join(s.repo, 'missing-target'), brokenParent, LINK_TYPE);
  assert.throws(() => assertResolvesInside(path.join(brokenParent, 'child.txt'), s.repo), /broken link/);

  // nodeKind for a symlink resolving to a file
  const lstatMock = t.mock.method(fs, 'lstatSync', () => ({ isSymbolicLink: () => true, isDirectory: () => false }) as fs.Stats);
  const statMock = t.mock.method(fs, 'statSync', () => ({ isFile: () => true }) as fs.Stats);
  try {
    assert.equal(nodeKind(path.join(s.repo, 'file-link')), 'file');
  } finally {
    lstatMock.mock.restore();
    statMock.mock.restore();
  }

  // Plan without boundary, default preserveLinks on dir copy, repeated replace keeping earlier message, binary after diff, link/dir diff, link rollback
  const plan = new Plan({ command: 'edge', backupsDir: path.join(s.repo, '.backups'), linkType: LINK_TYPE });
  const binPath = path.join(s.repo, 'bin.dat');
  plan.replace(binPath, { kind: 'file', bytes: Buffer.from([0xff]) }, 'Write bin');
  plan.replace(binPath, { kind: 'file', bytes: Buffer.from([0xfe]) }, null);
  plan.replace(path.join(s.repo, 'copied-default'), { kind: 'dir', from: targetDir }, 'Copy default');
  const linkPath = path.join(s.repo, 'existing-link');
  fs.symlinkSync(targetDir, linkPath, LINK_TYPE);
  plan.replace(linkPath, { kind: 'none' }, 'Remove link');
  assert.match(plan.diff(), /Write bin/);
  assert.match(plan.diff(), /Remove link/);
  const applied = plan.apply();
  assert.equal(fs.lstatSync(linkPath, { throwIfNoEntry: false }), undefined);
  applied.undo();
  assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true);

  // Rollback failure inside Plan.apply() catch block
  const failPlan = new Plan({ command: 'rb-fail', backupsDir: path.join(s.repo, '.backups'), boundary: s.repo });
  const f1 = path.join(s.repo, 'f1.txt');
  const f2 = path.join(s.repo, 'f2.txt');
  s.write('code/repo/f1.txt', 'v1');
  s.write('code/repo/f2.txt', 'v2');
  failPlan.writeText(f1, 'v1-next', 'f1');
  failPlan.writeText(f2, 'v2-next', 'f2');
  fs.writeFileSync(f2, 'concurrent-edit');
  const origRename = fs.renameSync;
  let renameCount = 0;
  fs.renameSync = (src: fs.PathLike, dst: fs.PathLike) => {
    renameCount += 1;
    // Allow f1 manifest + f1 write, fail rollback write of f1
    if (String(dst) === f1 && renameCount > 2) throw new Error('rollback boom');
    return origRename(src, dst);
  };
  try {
    assert.throws(() => failPlan.apply(), /Rollback was incomplete/);
  } finally {
    fs.renameSync = origRename;
  }
});

test('profile, redact, skills, toml, and templates cover remaining edge branches', (t) => {
  const s = createSandbox(t);
  assert.equal(meaningfulText(null), '');
  assert.equal(
    composeGlobalInstructions(path.join(s.home, '.agents'), '# Base', ['soul', 'memory'], (f) => (f.endsWith('MEMORY.md') ? '- Learned fact' : null)),
    '# Base\n\n---\n\n# Profile\n\n## Memory\n\n<!-- From ~/.agents/memory/MEMORY.md -->\n\n- Learned fact'
  );

  // findKnownSecrets
  assert.deepEqual(findKnownSecrets('nothing secret here'), []);
  const realToken = 'ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5';
  const noDigits = 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYzAB';
  const placeholder = 'ghp_your_example_1234567890abcdef';
  assert.deepEqual(findKnownSecrets(`${realToken} ${noDigits} ${placeholder}`), [realToken]);

  // skills: same location early return, broken symlink replaceable, regular file conflict, absent canonicalSkillsDir
  const paths = getClientPaths(s.opts);
  const root = paths.canonical.globalRoot;
  s.write('.agents/skills/demo/SKILL.md', '# Demo');
  const io = new Plan({ command: 'skills', backupsDir: path.join(root, '.backups'), boundary: s.home, linkType: LINK_TYPE });
  const ctx: SyncContext = {
    scope: 'global',
    paths,
    platform: process.platform,
    canonical: {
      root,
      config: { clients: null, ignoreSkillDirs: [], profile: { instructions: [] }, memory: { sync: false, targets: { hermes: false, openclaw: false, gemini: false, 'claude-code': false }, watch: false } },
      ignoredDirs: new Set(),
      rulesPath: path.join(root, 'AGENTS.md'),
      rulesContent: '',
      agentsMdContent: '',
      profile: { soul: '', identity: '', user: '', tools: '' },
      skillsDir: paths.canonical.globalSkills,
      skills: new Map([['demo', path.join(paths.canonical.globalSkills, 'demo')]]),
      mcpRegistry: { version: 1, servers: {} },
      hooksManifest: { version: 1, hooks: [] },
      subagents: [],
      commands: [],
      permissions: { allow: [], ask: [], deny: [] },
    },
    adopt: false,
    check: false,
    io,
    owned: () => structuredClone(EMPTY_CLIENT_STATE),
    record: () => undefined,
    conflicts: [],
    warnings: [],
    notes: [],
    memory: { gemini: null },
  };
  syncSkillsDirectory(ctx, 'same', paths.canonical.globalSkills);
  assert.deepEqual(ctx.io.messages, []);

  const brokenDir = path.join(s.home, 'broken-skills');
  fs.mkdirSync(brokenDir, { recursive: true });
  fs.symlinkSync(path.join(s.home, 'gone-outside'), path.join(brokenDir, 'demo'), LINK_TYPE);
  syncSkillsDirectory(ctx, 'broken', brokenDir);
  assert.equal(ctx.io.messages.length, 1);

  // Valid symlink pointing to a DIFFERENT skill inside skillsDir is replaceable
  s.write('.agents/skills/other/SKILL.md', '# Other');
  const redirectedDir = path.join(s.home, 'redirected-skills');
  fs.mkdirSync(redirectedDir, { recursive: true });
  fs.symlinkSync(path.join(paths.canonical.globalSkills, 'other'), path.join(redirectedDir, 'demo'), LINK_TYPE);
  syncSkillsDirectory(ctx, 'redirected', redirectedDir);
  assert.equal(ctx.io.messages.length, 2);

  const fileConflictDir = path.join(s.home, 'file-skills');
  s.write('file-skills/demo', 'plain file not a dir');
  syncSkillsDirectory(ctx, 'file', fileConflictDir);
  assert.equal(ctx.conflicts.length, 1);

  s.write('client-skills/extra/SKILL.md', '# Extra');
  assert.equal(
    findImportableSkills(path.join(s.home, 'client-skills'), path.join(s.home, 'missing-canonical-skills'), new Set()).length,
    1
  );

  // TOML edge cases: invalid bracket line, [[array]], escaped multiline quotes + extra quotes, escaped single-line quotes, comment before next table, non-object mcp_servers
  assert.throws(() => parseToml('[bad =', 'bad.toml'), /Cannot parse bad\.toml/);
  assert.deepEqual(fencedServerIds('[bad = not-a-header\n'), []);
  const richToml = [
    'arr = [',
    '"[not a header]"',
    ']',
    'multi = """',
    'escaped \\" quote and four quotes',
    '""""',
    'single = "a\\"b"',
    '[[items]]',
    'name = "x"',
    '',
    '# >>> BEGIN ONESETUP MANAGED MCP >>>',
    '[mcp_servers.old]',
    'command = "old"',
    '# comment for next table',
    '[other]',
    'ok = true',
    '# <<< END ONESETUP MANAGED MCP <<<',
  ].join('\n');
  assert.deepEqual(fencedServerIds(richToml), ['old']);
  const updated = updateCodexConfigToml({
    existingToml: richToml,
    filePath: 'config.toml',
    managed: {},
    remove: ['old'],
  });
  assert.match(updated, /# comment for next table\n\[other\]/);

  // Non-object before.mcp_servers and invalid post-edit parse
  const scalarMcp = 'mcp_servers = "bad"\n';
  assert.throws(
    () => updateCodexConfigToml({ existingToml: scalarMcp, filePath: 'scalar.toml', managed: { a: { command: 'x' } }, remove: [] }),
    /Refusing to write scalar\.toml/
  );
  // Test findTemplatesDir hitting root without templates
  assert.throws(() => findTemplatesDir(path.parse(os.tmpdir()).root), /Could not locate Onesetup templates/);
});
