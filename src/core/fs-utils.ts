import fs from 'node:fs';
import path from 'node:path';
import type { BackupManager, SyncContext, TextWriter } from '../types.js';

export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

export function nowStamp(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const ka = Object.keys(recA);
  const kb = Object.keys(recB);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(recB, k) && deepEqual(recA[k], recB[k]));
}

export function readJsonSafe<T = Record<string, unknown>>(filePath: string, fallback: T | null = null): T | null {
  if (!fs.existsSync(filePath)) return fallback;
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return fallback;
  return JSON.parse(raw) as T;
}

export function ensureDir(dirPath: string, dryRun = false): void {
  if (!dryRun && !fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

export function isSymlinkEntry(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

export function isLinkTargetEqual(linkPath: string, expectedTarget: string): boolean {
  try {
    const st = fs.lstatSync(linkPath);
    if (!st.isSymbolicLink()) return false;
    const real = fs.realpathSync(linkPath);
    return path.resolve(real).toLowerCase() === path.resolve(expectedTarget).toLowerCase();
  } catch {
    return false;
  }
}

export function createBackupManager(backupBaseDir: string, disabled = false): BackupManager {
  let created = false;
  const backedUp = new Set<string>();

  return {
    backupFile(targetPath: string): void {
      if (disabled || !fs.existsSync(targetPath)) return;
      const resolved = path.resolve(targetPath);
      if (backedUp.has(resolved)) return;
      backedUp.add(resolved);
      if (!created) {
        fs.mkdirSync(backupBaseDir, { recursive: true });
        created = true;
      }
      const rel = resolved.replace(/^[A-Za-z]:\\?/, '').replace(/[\\/:]/g, '_');
      fs.copyFileSync(targetPath, path.join(backupBaseDir, rel));
    },
    backupDir(targetPath: string, label: string): void {
      if (disabled || !fs.existsSync(targetPath)) return;
      const resolved = path.resolve(targetPath);
      if (backedUp.has(resolved)) return;
      backedUp.add(resolved);
      if (!created) {
        fs.mkdirSync(backupBaseDir, { recursive: true });
        created = true;
      }
      const dest = path.join(backupBaseDir, label);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.cpSync(targetPath, dest, { recursive: true, force: true });
    },
  };
}

export function createTextWriter(ctx: Pick<SyncContext, 'check' | 'dryRun' | 'changes' | 'backups'>): TextWriter {
  return {
    writeText(targetPath: string, nextContent: string, label: string, { backup = true } = {}): boolean {
      const exists = fs.existsSync(targetPath);
      const prevContent = exists ? fs.readFileSync(targetPath, 'utf8') : null;
      const normPrev = prevContent === null ? null : prevContent.replace(/\r\n/g, '\n');
      const normNext = nextContent.replace(/\r\n/g, '\n');
      if (normPrev === normNext) {
        return false;
      }
      ctx.changes.push(`${exists ? 'UPDATE' : 'CREATE'} ${label} (${targetPath})`);
      if (ctx.check || ctx.dryRun) {
        return true;
      }
      if (backup && exists) {
        ctx.backups.backupFile(targetPath);
      }
      ensureDir(path.dirname(targetPath), false);
      fs.writeFileSync(targetPath, normNext, 'utf8');
      return true;
    },
    writeJsonSection(
      targetPath: string,
      existingObj: Record<string, unknown> | null,
      sectionKey: string,
      nextSectionVal: unknown,
      label: string,
      { backup = true } = {}
    ): boolean {
      const prevSectionVal = existingObj?.[sectionKey];
      if (fs.existsSync(targetPath) && deepEqual(prevSectionVal, nextSectionVal)) {
        return false;
      }
      const nextObj = { ...(existingObj || {}), [sectionKey]: nextSectionVal };
      return this.writeText(targetPath, JSON.stringify(nextObj, null, 2) + '\n', label, { backup });
    },
    deleteFile(targetPath: string, label: string): boolean {
      if (!fs.existsSync(targetPath)) return false;
      ctx.changes.push(`DELETE ${label} (${targetPath})`);
      if (ctx.check || ctx.dryRun) return true;
      ctx.backups.backupFile(targetPath);
      fs.unlinkSync(targetPath);
      return true;
    },
  };
}

export function syncSkillsDirectory(args: {
  ctx: SyncContext;
  clientName: string;
  canonicalSkillsDir: string;
  canonicalSkills: Map<string, string>;
  targetDir: string;
  ignoredDirs: Set<string>;
}): void {
  const { ctx, clientName, canonicalSkillsDir, canonicalSkills, targetDir, ignoredDirs } = args;
  const linkType = ctx.platform === 'win32' ? 'junction' : 'dir';
  if (canonicalSkills.size > 0) {
    ensureDir(targetDir, ctx.check || ctx.dryRun);
  }

  for (const [skillName, srcDir] of canonicalSkills.entries()) {
    const linkPath = path.join(targetDir, skillName);
    if (fs.existsSync(linkPath) || isSymlinkEntry(linkPath)) {
      const lstat = fs.lstatSync(linkPath);
      if (lstat.isSymbolicLink() && isLinkTargetEqual(linkPath, srcDir)) {
        continue;
      }
      ctx.changes.push(`LINK_SKILL ${clientName}/${skillName} -> ${srcDir}`);
      if (!ctx.check && !ctx.dryRun) {
        if (lstat.isSymbolicLink()) {
          fs.unlinkSync(linkPath);
        } else {
          ctx.backups.backupDir(linkPath, path.join(`${clientName}-skills`, skillName));
          fs.rmSync(linkPath, { recursive: true, force: true });
        }
        fs.symlinkSync(srcDir, linkPath, linkType);
      }
    } else {
      ctx.changes.push(`LINK_SKILL ${clientName}/${skillName} -> ${srcDir}`);
      if (!ctx.check && !ctx.dryRun) {
        ensureDir(targetDir, false);
        fs.symlinkSync(srcDir, linkPath, linkType);
      }
    }
  }

  if (fs.existsSync(targetDir)) {
    for (const entry of fs.readdirSync(targetDir)) {
      if (ignoredDirs.has(entry)) continue;
      const entryPath = path.join(targetDir, entry);
      let lstat: fs.Stats;
      try {
        lstat = fs.lstatSync(entryPath);
      } catch {
        continue;
      }
      if (!lstat.isSymbolicLink()) continue;
      let rawTarget = '';
      try {
        rawTarget = fs.readlinkSync(entryPath);
      } catch {
        rawTarget = '';
      }
      const resolvedTarget = path.resolve(path.dirname(entryPath), rawTarget).toLowerCase();
      const canonicalPrefix = path.resolve(canonicalSkillsDir).toLowerCase();
      if (resolvedTarget.startsWith(canonicalPrefix) && !canonicalSkills.has(entry)) {
        ctx.changes.push(`PRUNE_SKILL_LINK ${clientName}/${entry}`);
        if (!ctx.check && !ctx.dryRun) {
          fs.unlinkSync(entryPath);
        }
      }
    }
  }
}
