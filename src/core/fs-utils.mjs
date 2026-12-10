import fs from 'node:fs';
import path from 'node:path';

export function toPosix(p) {
  return p.replace(/\\/g, '/');
}

export function nowStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function deepEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
}

export function readJsonSafe(filePath, fallback = null) {
  if (!fs.existsSync(filePath)) return fallback;
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return fallback;
  return JSON.parse(raw);
}

export function ensureDir(dirPath, dryRun = false) {
  if (!dryRun && !fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

export function isSymlinkEntry(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

export function isLinkTargetEqual(linkPath, expectedTarget) {
  try {
    const st = fs.lstatSync(linkPath);
    if (!st.isSymbolicLink()) return false;
    const real = fs.realpathSync(linkPath);
    return path.resolve(real).toLowerCase() === path.resolve(expectedTarget).toLowerCase();
  } catch {
    return false;
  }
}

export function createBackupManager(backupBaseDir, disabled = false) {
  let created = false;
  const backedUp = new Set();

  return {
    backupFile(targetPath) {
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
    backupDir(targetPath, label) {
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

export function createTextWriter(ctx) {
  return {
    writeText(targetPath, nextContent, label, { backup = true } = {}) {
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
    writeJsonSection(targetPath, existingObj, sectionKey, nextSectionVal, label, { backup = true } = {}) {
      const prevSectionVal = existingObj?.[sectionKey];
      if (fs.existsSync(targetPath) && deepEqual(prevSectionVal, nextSectionVal)) {
        return false;
      }
      const nextObj = { ...(existingObj || {}), [sectionKey]: nextSectionVal };
      return this.writeText(targetPath, JSON.stringify(nextObj, null, 2) + '\n', label, { backup });
    },
    deleteFile(targetPath, label) {
      if (!fs.existsSync(targetPath)) return false;
      ctx.changes.push(`DELETE ${label} (${targetPath})`);
      if (ctx.check || ctx.dryRun) return true;
      ctx.backups.backupFile(targetPath);
      fs.unlinkSync(targetPath);
      return true;
    },
  };
}

/**
 * Sync canonical skills map -> target skills dir using NTFS junctions on Windows or dir symlinks on POSIX.
 * Prunes ONLY stale symlinks whose target points inside canonicalSkillsDir.
 */
export function syncSkillsDirectory({
  ctx,
  clientName,
  canonicalSkillsDir,
  canonicalSkills,
  targetDir,
  ignoredDirs,
}) {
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
      let lstat;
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
