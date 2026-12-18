/** Tests finding, verifying and installing the pinned RTK OSS program, with the download replaced by local bytes. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { findExecutable } from '../../src/core/exec.js';
import { installedRtk, installRtk, rtkPaths, RTK_DIGEST_HEADER, RTK_VERSION } from '../../src/core/context-rtk.js';
import { sha256 } from '../../src/core/fs-utils.js';
import { createSandbox, type Sandbox } from '../helpers.js';

const platform = process.platform;
const arch = process.arch;
const key = `${platform}-${arch}`;
// On Windows, `tar` can also be a Unix build (from Git for Windows) that reads "C:" as a machine name, so use the system one.
const systemTar = platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : null;
const tarEnv: NodeJS.ProcessEnv = systemTar
  ? { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^path$/iu.test(name))), PATH: path.dirname(systemTar) }
  : process.env;
const tar = systemTar ? (fs.existsSync(systemTar) ? systemTar : null) : findExecutable('tar');
const root = (s: Sandbox) => path.join(s.home, '.agents');

function place(s: Sandbox, { digest = sha256('program bytes'), header = RTK_DIGEST_HEADER, bytes = 'program bytes' } = {}) {
  const files = rtkPaths(root(s), platform, arch);
  fs.mkdirSync(files.dir, { recursive: true });
  fs.writeFileSync(files.executable, bytes, { mode: 0o755 });
  fs.writeFileSync(files.digest, `${header}\n${digest}\n`);
  fs.writeFileSync(files.license, 'license text');
  return files;
}

/** Builds a real archive that this machine's `tar` can read, holding the program and a license. */
function archiveWith(s: Sandbox, entries: Record<string, string>): { bytes: Buffer; name: string } {
  const staging = path.join(s.home, 'archive-source');
  fs.mkdirSync(staging, { recursive: true });
  for (const [name, content] of Object.entries(entries)) fs.writeFileSync(path.join(staging, name), content);
  const name = platform === 'win32' ? 'rtk.zip' : 'rtk.tar.gz';
  const out = path.join(s.home, name);
  const result = spawnSync(tar!, ['-a', '-cf', out, '-C', staging, ...Object.keys(entries)], { encoding: 'utf8', env: tarEnv });
  assert.equal(result.status, 0, result.stderr);
  return { bytes: fs.readFileSync(out), name };
}

const bytesOf = (bytes: Buffer): Response => new Response(new Uint8Array(bytes));
const program = platform === 'win32' ? 'rtk.exe' : 'rtk';
const respond = (t: test.TestContext, make: () => Response) => t.mock.method(globalThis, 'fetch', () => Promise.resolve(make()));
const assetFor = (bytes: Buffer, name: string, digest = sha256(bytes)) => ({ [key]: [name, digest, bytes.length] as const });
const install = (s: Sandbox, assets?: ReturnType<typeof assetFor>, env: NodeJS.ProcessEnv = tarEnv) =>
  installRtk(root(s), platform, arch, env, s.home, 5_000, assets);

test('the backend is found only when every file is a plain file with a valid digest header', (t) => {
  const s = createSandbox(t);
  assert.equal(installedRtk(root(s), platform, arch), null, 'nothing installed');
  const files = place(s);
  assert.equal(installedRtk(root(s), platform, arch), files.executable);
  assert.equal(installedRtk(root(s), platform, arch, true), files.executable);
  assert.ok(files.dir.includes(RTK_VERSION));

  fs.writeFileSync(files.executable, 'changed after install');
  assert.equal(installedRtk(root(s), platform, arch), files.executable, 'a quick check does not read the program');
  assert.equal(installedRtk(root(s), platform, arch, true), null, 'a full check notices the change');

  place(s, { header: 'Some other header' });
  assert.equal(installedRtk(root(s), platform, arch), null);
  place(s, { digest: 'not-hex' });
  assert.equal(installedRtk(root(s), platform, arch), null);
  place(s);
  fs.writeFileSync(files.digest, `${RTK_DIGEST_HEADER}\n`);
  assert.equal(installedRtk(root(s), platform, arch), null, 'a digest file with no digest in it');
  place(s);
  fs.rmSync(files.license);
  assert.equal(installedRtk(root(s), platform, arch), null, 'a missing license');
  fs.writeFileSync(files.license, 'x');
  fs.rmSync(files.digest);
  fs.mkdirSync(files.digest);
  assert.equal(installedRtk(root(s), platform, arch), null, 'a folder where the digest belongs');
});

test('a program the system will not run is not used', (t) => {
  const s = createSandbox(t);
  place(s);
  t.mock.method(fs, 'accessSync', () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); });
  assert.equal(installedRtk(root(s), platform, arch), null);
});

test('installing does nothing when a verified program is already there', async (t) => {
  const s = createSandbox(t);
  place(s);
  const never = t.mock.method(globalThis, 'fetch', () => Promise.reject(new Error('must not download')));
  assert.equal(await installRtk(root(s), platform, arch, process.env, s.home), true);
  assert.equal(never.mock.callCount(), 0);
});

test('a platform with no pinned build gets a plain "no", so native trimming can still run', async (t) => {
  const s = createSandbox(t);
  assert.equal(await installRtk(root(s), 'freebsd', 'x64', process.env, s.home), false);
  assert.equal(await installRtk(root(s), platform, 'mips', process.env, s.home), false);
  assert.equal(await installRtk(root(s), platform, 'constructor', process.env, s.home), false, 'inherited object keys are not builds');
});

test('files in the install folder that Onesetup does not own stop the install', async (t) => {
  const s = createSandbox(t);
  const bytes = Buffer.from('anything');
  const files = rtkPaths(root(s), platform, arch);
  fs.mkdirSync(files.executable, { recursive: true });
  await assert.rejects(install(s, assetFor(bytes, 'x.zip')), /contains files Onesetup does not own/);
  fs.rmSync(files.executable, { recursive: true });
  fs.writeFileSync(files.executable, 'someone else\'s program');
  await assert.rejects(install(s, assetFor(bytes, 'x.zip')), /contains files Onesetup does not own/, 'a program with no Onesetup digest');
  fs.writeFileSync(files.digest, 'Another tool\nabc\n');
  await assert.rejects(install(s, assetFor(bytes, 'x.zip')), /contains files Onesetup does not own/, 'a digest from another tool');
  assert.equal(fs.readFileSync(files.executable, 'utf8'), 'someone else\'s program');
});

test('installing needs tar, and refuses downloads that are the wrong size or the wrong bytes', async (t) => {
  const s = createSandbox(t);
  const expected = Buffer.from('0123456789');
  const assets = assetFor(expected, 'x.zip');
  respond(t, () => { throw new Error('no download may happen before tar is found'); });
  t.mock.method(fs, 'statSync', () => { throw new Error('nothing is found'); });
  await assert.rejects(install(s, assets, { PATH: '' }), /A tar executable is required/);
  t.mock.restoreAll();
  if (!tar) return t.skip('this computer has no tar program');

  respond(t, () => new Response('nope', { status: 500 }));
  await assert.rejects(install(s, assets), /download failed \(HTTP 500\)/);
  respond(t, () => new Response(null, { status: 200 }));
  await assert.rejects(install(s, assets), /download failed \(HTTP 200\)/);
  respond(t, () => bytesOf(Buffer.alloc(expected.length + 5)));
  await assert.rejects(install(s, assets), /exceeded its pinned size/);
  respond(t, () => bytesOf(Buffer.alloc(expected.length - 3)));
  await assert.rejects(install(s, assets), /did not match its pinned size/);
  respond(t, () => bytesOf(Buffer.alloc(expected.length)));
  await assert.rejects(install(s, assets), /did not match its pinned SHA-256/);
  assert.equal(fs.existsSync(rtkPaths(root(s), platform, arch).dir), false, 'nothing is installed from a bad download');
});

test('a verified archive is unpacked into private files, and a damaged one installs nothing', { skip: !tar && 'this computer has no tar program' }, async (t) => {
  const s = createSandbox(t);
  const good = archiveWith(s, { [program]: 'real program bytes', LICENSE: 'Apache-2.0 text' });
  respond(t, () => bytesOf(good.bytes));
  assert.equal(await install(s, assetFor(good.bytes, good.name)), true);
  const files = rtkPaths(root(s), platform, arch);
  assert.equal(fs.readFileSync(files.executable, 'utf8'), 'real program bytes');
  assert.equal(fs.readFileSync(files.license, 'utf8'), 'Apache-2.0 text');
  assert.equal(fs.readFileSync(files.digest, 'utf8'), `${RTK_DIGEST_HEADER}\n${sha256('real program bytes')}\n`);
  assert.equal(installedRtk(root(s), platform, arch, true), files.executable);

  const s2 = createSandbox(t);
  const noLicense = archiveWith(s2, { [program]: 'real program bytes' });
  respond(t, () => bytesOf(noLicense.bytes));
  await assert.rejects(install(s2, assetFor(noLicense.bytes, noLicense.name)), /Could not extract LICENSE/);
  assert.equal(fs.existsSync(rtkPaths(root(s2), platform, arch).dir), false);

  const s3 = createSandbox(t);
  const noProgram = archiveWith(s3, { LICENSE: 'text' });
  respond(t, () => bytesOf(noProgram.bytes));
  await assert.rejects(install(s3, assetFor(noProgram.bytes, noProgram.name)), new RegExp(`Could not extract ${program.replace('.', '\\.')}`));
});

test('an install that another run finished while this one was downloading is left alone', { skip: !tar && 'this computer has no tar program' }, async (t) => {
  const s = createSandbox(t);
  const archive = archiveWith(s, { [program]: 'program from this run', LICENSE: 'text' });
  t.mock.method(globalThis, 'fetch', () => {
    place(s, { bytes: 'program from the other run', digest: sha256('program from the other run') });
    return Promise.resolve(bytesOf(archive.bytes));
  });
  assert.equal(await install(s, assetFor(archive.bytes, archive.name)), true);
  assert.equal(fs.readFileSync(rtkPaths(root(s), platform, arch).executable, 'utf8'), 'program from the other run');
});
