import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { foldPath } from './names.js';

export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

export function nowStamp(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.toISOString() === b.toISOString();
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const ka = Object.keys(recA);
  if (ka.length !== Object.keys(recB).length) return false;
  return ka.every((k) => Object.hasOwn(recB, k) && deepEqual(recA[k], recB[k]));
}

export function normalizeEol(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

export function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

export function ensureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function lstatOrNull(p: string): fs.Stats | null {
  return fs.lstatSync(p, { throwIfNoEntry: false }) ?? null;
}

export function isSymlinkEntry(p: string): boolean {
  return lstatOrNull(p)?.isSymbolicLink() ?? false;
}

/** Where a path really is, with links followed and Windows short names such as RUNNER~1 written out, as git reports it. */
export function realLocation(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    // Some Windows drives do not support the native call.
    return fs.realpathSync(p);
  }
}

/** True when both paths exist and resolve to the same location. */
export function isSameLocation(a: string, b: string): boolean {
  try {
    return foldPath(realLocation(a)) === foldPath(realLocation(b));
  } catch {
    return false;
  }
}

/** Byte-for-byte comparison of two directory trees. */
export function dirsEqual(a: string, b: string): boolean {
  const ea = fs.readdirSync(a).sort();
  const eb = fs.readdirSync(b).sort();
  if (!deepEqual(ea, eb)) return false;
  return ea.every((name) => {
    const pa = path.join(a, name);
    const pb = path.join(b, name);
    const sa = fs.statSync(pa, { throwIfNoEntry: false });
    const sb = fs.statSync(pb, { throwIfNoEntry: false });
    if (!sa || !sb || sa.isDirectory() !== sb.isDirectory()) return false;
    if (sa.isDirectory()) return dirsEqual(pa, pb);
    return sa.size === sb.size && fs.readFileSync(pa).equals(fs.readFileSync(pb));
  });
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Replace a file by writing a sibling temp file and renaming it, so readers never see a half-written
 * config. Existing permissions are kept, and a symlinked file is updated at its real location.
 */
export function atomicWriteFile(filePath: string, content: string | Uint8Array, newFileMode = 0o644): void {
  ensureDir(path.dirname(filePath));
  const real = fs.existsSync(filePath) ? fs.realpathSync(filePath) : filePath;
  const mode = fs.statSync(real, { throwIfNoEntry: false })?.mode ?? newFileMode;
  const tmp = `${real}.onesetup-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'wx', mode & 0o777);
    try {
      fs.writeFileSync(fd, content, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        fs.renameSync(tmp, real);
        return;
      } catch (err) {
        // Windows refuses the rename while another process briefly holds the target open.
        const code = (err as NodeJS.ErrnoException).code ?? '';
        if (attempt >= 10 || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw err;
        sleep(50);
      }
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Return `<dir>/<base><ext>`, adding `-2`, `-3`, ... until the name is free. */
export function uniquePath(dir: string, base: string, ext = ''): string {
  for (let i = 1; ; i += 1) {
    const candidate = path.join(dir, `${base}${i === 1 ? '' : `-${i}`}${ext}`);
    if (!lstatOrNull(candidate)) return candidate;
  }
}
