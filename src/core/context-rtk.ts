/** Downloads the pinned Apache-2.0 RTK edition for context optimization. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findExecutable } from './exec.js';
import { lstatOrNull, sha256 } from './fs-utils.js';
import { Plan } from './plan.js';

export const RTK_VERSION = '1.3.0';
export const RTK_DIGEST_HEADER = 'Onesetup verified RTK OSS SHA-256';
const ASSETS = {
  'win32-x64': ['x86_64-pc-windows-msvc.zip', 'dafffdafcaf7213a5ce125e5d1ffe17207ce93bbb7b69214199b0bef11dc1341', 5935452],
  'darwin-arm64': ['aarch64-apple-darwin.tar.gz', 'a6c8188d84e0f412418748febb2fe9ae819bf79974d7822384b072a7f9de10fc', 5216981],
  'darwin-x64': ['x86_64-apple-darwin.tar.gz', 'ba587b28643cdb883985b9546a8c919ca115f443c18d423549276f3211ae9fcb', 5653192],
  'linux-arm64': ['aarch64-unknown-linux-musl.tar.gz', '432098dc93120f5645c6e69c7b2b5bbd50f754fd0139fcac4faa35dcdd71b68e', 5568101],
  'linux-x64': ['x86_64-unknown-linux-musl.tar.gz', 'e24a74d05cc66fe7e4eaa31421198314bbb68ad434570141808c58ee2bf4035a', 6200491],
} as const;

export function rtkPaths(root: string, platform: NodeJS.Platform, arch: string) {
  const dir = path.join(root, '.state', 'context', `rtk-oss-${RTK_VERSION}-${platform}-${arch}`);
  return { dir, executable: path.join(dir, platform === 'win32' ? 'rtk.exe' : 'rtk'), digest: path.join(dir, 'sha256'), license: path.join(dir, 'LICENSE') };
}

/** Finds the verified backend at its private absolute path. */
export function installedRtk(root: string, platform: NodeJS.Platform, arch: string, verify = false): string | null {
  const files = rtkPaths(root, platform, arch);
  try {
    if (![files.executable, files.license, files.digest].every((file) => lstatOrNull(file)?.isFile())) return null;
    const [header, digest] = fs.readFileSync(files.digest, 'utf8').trim().split(/\r?\n/u);
    if (header !== RTK_DIGEST_HEADER || !/^[a-f0-9]{64}$/.test(digest ?? '')) return null;
    fs.accessSync(files.executable, fs.constants.X_OK);
    return !verify || digest === sha256(fs.readFileSync(files.executable)) ? files.executable : null;
  } catch {
    return null;
  }
}

async function download(url: string, expectedBytes: number, timeoutMs: number): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok || !response.body) throw new Error(`RTK OSS download failed (HTTP ${response.status}).`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > expectedBytes) throw new Error('RTK OSS download exceeded its pinned size.');
      chunks.push(result.value);
    }
  } finally {
    if (size !== expectedBytes) await reader.cancel().catch(() => {});
  }
  if (size !== expectedBytes) throw new Error('RTK OSS download did not match its pinned size.');
  return Buffer.concat(chunks, size);
}

/** Returns false on unsupported platforms so native result optimization can still run. */
export async function installRtk(
  root: string, platform: NodeJS.Platform, arch: string, env: NodeJS.ProcessEnv, home: string, downloadTimeoutMs = 60_000,
  assets: Readonly<Record<string, readonly [target: string, sha256: string, bytes: number]>> = ASSETS,
): Promise<boolean> {
  if (installedRtk(root, platform, arch, true)) return true;
  const key = `${platform}-${arch}`;
  const asset = Object.hasOwn(assets, key) ? assets[key] : undefined;
  if (!asset) return false;
  const files = rtkPaths(root, platform, arch);
  assertOwnedRtkFiles(files);
  const tar = findExecutable('tar', env, home);
  if (!tar) throw new Error('A tar executable is required to extract the verified RTK OSS archive.');
  const [target, digest, size] = asset;
  const archive = await download(`https://github.com/rtk-ai/rtk/releases/download/v${RTK_VERSION}/rtk-oss-${target}`, size, downloadTimeoutMs);
  if (sha256(archive) !== digest) throw new Error('RTK OSS archive did not match its pinned SHA-256.');

  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-rtk-'));
  const archivePath = path.join(staging, target);
  let binary: Buffer;
  let license: string;
  try {
    // Read only the named entries to stdout. Run inside the staging folder with a bare file name: GNU tar (Git for
    // Windows) reads "C:\..." as a remote host named "C" and fails.
    fs.writeFileSync(archivePath, archive, { flag: 'wx', mode: 0o600 });
    const extract = (name: string): Buffer => {
      const result = spawnSync(tar, ['-xOf', target, name], { cwd: staging, env, timeout: 10_000, maxBuffer: 30_000_000, windowsHide: true });
      if (result.status !== 0 || !result.stdout?.length) throw new Error(`Could not extract ${name} from the verified RTK OSS archive.`);
      return result.stdout;
    };
    binary = extract(path.basename(files.executable));
    license = extract('LICENSE').toString('utf8');
  } finally {
    fs.rmSync(archivePath, { force: true });
    fs.rmdirSync(staging);
  }
  if (installedRtk(root, platform, arch, true)) return true;
  assertOwnedRtkFiles(files);
  const plan = new Plan({ command: 'context install rtk-oss', backupsDir: path.join(root, '.backups'), newFileMode: 0o700, boundary: root });
  // A missing root is valid during the first global setup.
  plan.replace(files.executable, { kind: 'file', bytes: binary }, null);
  plan.writeText(files.license, license, 'RTK OSS license', { silent: true });
  plan.writeText(files.digest, `${RTK_DIGEST_HEADER}\n${sha256(binary)}\n`, 'RTK OSS digest', { silent: true });
  plan.apply();
  return true;
}

function assertOwnedRtkFiles(files: ReturnType<typeof rtkPaths>): void {
  const existing = [files.executable, files.license, files.digest].map(lstatOrNull);
  if (existing.some((entry) => entry && !entry.isFile()) ||
      (existing.some(Boolean) && (!existing[2] || fs.readFileSync(files.digest, 'utf8').split(/\r?\n/u, 1)[0] !== RTK_DIGEST_HEADER))) {
    throw new Error(`Could not install RTK OSS because ${files.dir} contains files Onesetup does not own.`);
  }
}
