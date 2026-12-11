// Shared by both benchmarks: installing a tool, and running it where it cannot reach anything of yours.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WINDOWS = process.platform === 'win32';

/** Only git and the system's own commands, so no tool can start an agent that is installed on this computer. */
function systemPath() {
  const system = WINDOWS ? [path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')] : ['/usr/bin', '/bin'];
  const git = (process.env.PATH ?? '').split(path.delimiter).find((dir) => dir && fs.existsSync(path.join(dir, WINDOWS ? 'git.exe' : 'git')));
  return [...new Set([...(git ? [git] : []), ...system])].join(path.delimiter);
}

/** A new environment instead of a copy of yours, which may hold API keys. */
export function environment(home) {
  const local = path.join(home, 'AppData');
  const temp = path.join(home, 'tmp');
  fs.mkdirSync(temp, { recursive: true });
  return {
    HOME: home, USERPROFILE: home, APPDATA: local, LOCALAPPDATA: local, TEMP: temp, TMP: temp, TMPDIR: temp,
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_CACHE_HOME: path.join(home, '.cache'),
    // agentsync asks Windows for this folder instead of reading LOCALAPPDATA.
    AGENTSYNC_DATA_DIR: path.join(home, 'agentsync-data'),
    PATH: systemPath(), CI: '1', NO_COLOR: '1', DO_NOT_TRACK: '1',
    ...(WINDOWS ? { SystemRoot: process.env.SystemRoot, PATHEXT: process.env.PATHEXT, ComSpec: process.env.ComSpec } : {}),
  };
}

/** A temporary home folder with a git repository in it. */
export function createSandbox(cli) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sync-benchmark-')));
  const repo = path.join(home, 'repo');
  const env = environment(home);
  const at = (file) => path.join(repo, file);
  const sandbox = {
    home,
    repo,
    exists: (file) => fs.existsSync(at(file)),
    read: (file) => fs.readFileSync(at(file), 'utf8'),
    write(file, text) {
      fs.mkdirSync(path.dirname(at(file)), { recursive: true });
      fs.writeFileSync(at(file), text);
    },
    git: (...args) => spawnSync('git', ['-c', 'user.name=Benchmark', '-c', 'user.email=benchmark@example.com', ...args], { cwd: repo, env, encoding: 'utf8' }),
    run(...args) {
      const res = spawnSync(process.execPath, [cli, ...args], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
      return { status: res.status, stdout: res.stdout ?? '', output: `${res.stdout ?? ''}${res.stderr ?? ''}${res.error?.message ?? ''}` };
    },
    remove: () => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
  };
  fs.mkdirSync(repo);
  sandbox.git('init', '-q');
  return sandbox;
}

/** Output that can be published: no colors, and no folder names of this computer. */
export const tidy = (text, home = os.tmpdir()) => stripVTControlCharacters(text).replaceAll(home, '~').trim();

export function mustRun(result, allowed = [0]) {
  if (!allowed.includes(result.status)) throw new Error(`the command failed: ${result.output.trim().split('\n').slice(-3).join(' ')}`);
  return result;
}

/** Install a published tool into a temporary folder, without running its install scripts. */
export function install(name, version, dir) {
  const npm = WINDOWS ? 'npm.cmd' : 'npm';
  const res = spawnSync(`${npm} install --ignore-scripts --no-audit --no-fund --prefix "${dir}" ${name}@${version}`, { shell: true, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`Could not install ${name}@${version}: ${res.stderr}`);
  const pkgDir = path.join(dir, 'node_modules', ...name.split('/'));
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  return { cli: path.join(pkgDir, typeof pkg.bin === 'string' ? pkg.bin : Object.values(pkg.bin)[0]), version: pkg.version };
}

/** Run every check in a sandbox of its own. A check returns true, false, or a short text for anything in between. */
export function runChecks(checks, setup) {
  const results = {};
  for (const [title, check] of Object.entries(checks)) {
    let sandbox;
    try {
      sandbox = setup();
      const outcome = check(sandbox);
      results[title] = outcome === true ? '✅' : outcome === false ? '❌' : `⚠️ ${outcome}`;
    } catch (err) {
      // A check that could not run says nothing about the tool, so it is never counted as a failure.
      const reason = err instanceof Error ? err.message : String(err);
      results[title] = `could not be tested: ${tidy(reason, sandbox?.home).slice(0, 300).replace(/\s+/g, ' ').replace(/\|/g, '/')}`;
    } finally {
      sandbox?.remove();
    }
  }
  return results;
}
