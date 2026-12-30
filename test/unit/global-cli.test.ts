/** Tests how the CLI tells an npm global install from a local or `npx` copy, on each style of folder layout. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { isDesktopInstalledCli, isGlobalNpmCli, isInstalledCli } from '../../src/core/global-cli.js';
import { createSandbox } from '../helpers.js';

const ENTRY = path.join('onesetup', 'dist', 'bin', 'onesetup.js');
const entryIn = (modules: string): string => {
  const file = path.join(modules, ENTRY);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  return file;
};

test('no entry, a missing file, or a folder layout nobody uses is a local run', (t) => {
  const s = createSandbox(t);
  assert.equal(isGlobalNpmCli(undefined), false);
  assert.equal(isGlobalNpmCli(''), false);
  assert.equal(isGlobalNpmCli(path.join(s.home, 'missing.js')), false);
  const stray = path.join(s.home, 'a', 'b', 'c', 'd.js');
  fs.mkdirSync(path.dirname(stray), { recursive: true });
  fs.writeFileSync(stray, '');
  assert.equal(isGlobalNpmCli(stray), false);
  assert.equal(isGlobalNpmCli(entryIn(path.join(s.home, 'project', 'node_modules'))), false, 'a project install has no shim next to it');
  const renamed = path.join(s.home, 'x', 'node_modules', 'other', 'dist', 'bin', 'onesetup.js');
  fs.mkdirSync(path.dirname(renamed), { recursive: true });
  fs.writeFileSync(renamed, '');
  assert.equal(isGlobalNpmCli(renamed), false, 'the package folder must be named onesetup');
  const notModules = path.join(s.home, 'y', 'packages', ENTRY);
  fs.mkdirSync(path.dirname(notModules), { recursive: true });
  fs.writeFileSync(notModules, '');
  assert.equal(isGlobalNpmCli(notModules), false, 'the package must sit in node_modules');
});

test('a Windows-style global install has a onesetup.cmd shim beside node_modules', (t) => {
  const s = createSandbox(t);
  const prefix = path.join(s.home, 'prefix');
  const entry = entryIn(path.join(prefix, 'node_modules'));
  assert.equal(isGlobalNpmCli(entry, 'win32'), false, 'no shim yet');
  fs.writeFileSync(path.join(prefix, 'onesetup.cmd'), 'node something-else.js');
  assert.equal(isGlobalNpmCli(entry, 'win32'), false, 'a shim for another program');
  fs.writeFileSync(path.join(prefix, 'onesetup.cmd'), '"%dp0%\\node_modules\\onesetup\\dist\\bin\\onesetup.js" %*');
  assert.equal(isGlobalNpmCli(entry, 'win32'), true);
});

test('a Unix-style global install has a bin/onesetup link next to lib/node_modules', (t) => {
  const s = createSandbox(t);
  const prefix = path.join(s.home, 'prefix');
  const entry = entryIn(path.join(prefix, 'lib', 'node_modules'));
  const bin = path.join(prefix, 'bin');
  fs.mkdirSync(bin);
  assert.equal(isGlobalNpmCli(entry, 'linux'), false, 'no link yet');
  // Creating links needs special rights on Windows, so the shim is a plain copy that reports itself as a link.
  const shim = path.join(bin, 'onesetup');
  fs.copyFileSync(entry, shim);
  const realLstat = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', ((file: string, ...rest: unknown[]) => {
    const stat = (realLstat as (...args: unknown[]) => fs.Stats)(file, ...rest);
    return path.resolve(String(file)) === shim ? Object.assign(Object.create(stat) as fs.Stats, { isSymbolicLink: () => true }) : stat;
  }) as never);
  t.mock.method(fs, 'readlinkSync', (() => path.relative(bin, entry)) as never);
  const realPath = fs.realpathSync;
  t.mock.method(fs, 'realpathSync', ((file: string, ...rest: unknown[]) =>
    (realPath as (...args: unknown[]) => string)(path.resolve(String(file)) === shim ? entry : file, ...rest)) as never);
  assert.equal(isGlobalNpmCli(entry, 'linux'), true);
  assert.equal(isGlobalNpmCli(path.join(bin, 'onesetup'), 'linux'), true, 'starting from the link itself also works');

  const other = path.join(s.home, 'other');
  const otherEntry = entryIn(path.join(other, 'lib', 'node_modules'));
  fs.mkdirSync(path.join(other, 'bin'));
  fs.writeFileSync(path.join(other, 'bin', 'onesetup'), '');
  assert.equal(isGlobalNpmCli(otherEntry, 'linux'), false, 'a bin/onesetup that is a different file');

  const noLib = path.join(s.home, 'nolib');
  assert.equal(isGlobalNpmCli(entryIn(path.join(noLib, 'packages', 'node_modules')), 'linux'), false, 'node_modules must be inside lib');
});

test('a copy of the entry file is not the installed entry', (t) => {
  const s = createSandbox(t);
  const prefix = path.join(s.home, 'prefix');
  const entry = entryIn(path.join(prefix, 'lib', 'node_modules'));
  fs.mkdirSync(path.join(prefix, 'bin'));
  fs.copyFileSync(entry, path.join(prefix, 'bin', 'onesetup'));
  assert.equal(isGlobalNpmCli(entry, 'linux'), false, 'a copy is not the same file as the entry');
});

test('desktop-installed onesetup-cli is recognized by isDesktopInstalledCli and isInstalledCli', (t) => {
  const s = createSandbox(t);
  const cliRoot = path.join(s.home, 'onesetup-cli');
  const entry = path.join(cliRoot, 'dist', 'bin', 'onesetup.js');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, '');
  assert.equal(isDesktopInstalledCli(undefined), false);
  assert.equal(isDesktopInstalledCli(entry), false, 'install.json is required');
  fs.writeFileSync(path.join(cliRoot, 'install.json'), '{"version":"0.3.3"}');
  assert.equal(isDesktopInstalledCli(entry), true);
  assert.equal(isInstalledCli(entry), true);
});
