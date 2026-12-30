/** Identifies an npm global CLI shim so local invocations and npx stay read-only at startup. */
import fs from 'node:fs';
import path from 'node:path';

export function isGlobalNpmCli(entry: string | undefined, platform = process.platform): boolean {
  if (!entry) return false;
  try {
    const absolute = path.resolve(entry);
    const resolved = fs.realpathSync(absolute);
    const candidates = new Set([absolute, resolved]);
    if (platform !== 'win32' && fs.lstatSync(absolute).isSymbolicLink()) {
      candidates.add(path.resolve(path.dirname(absolute), fs.readlinkSync(absolute)));
    }
    for (const file of candidates) {
      const root = path.resolve(file, '../../..');
      const modules = path.dirname(root);
      if (path.basename(root) !== 'onesetup' || path.basename(modules) !== 'node_modules') continue;
      if (platform === 'win32') {
        const shim = path.join(path.dirname(modules), 'onesetup.cmd');
        if (fs.existsSync(shim) && /[\\/]node_modules[\\/]onesetup[\\/]dist[\\/]bin[\\/]onesetup\.js/iu.test(fs.readFileSync(shim, 'utf8'))) return true;
      } else {
        const lib = path.dirname(modules);
        if (path.basename(lib) !== 'lib') continue;
        const shim = path.join(path.dirname(lib), 'bin', 'onesetup');
        if (fs.existsSync(shim) && fs.realpathSync(shim) === resolved) return true;
      }
    }
  } catch {
    // An unfamiliar layout is treated as a local invocation.
  }
  return false;
}

/** Returns `true` when `entry` belongs to the standalone CLI installed by the Onesetup desktop app. */
export function isDesktopInstalledCli(entry: string | undefined): boolean {
  if (!entry) return false;
  try {
    const absolute = path.resolve(entry);
    const resolved = fs.realpathSync(absolute);
    for (const file of [absolute, resolved]) {
      const root = path.resolve(file, '../../..');
      if (path.basename(root) === 'onesetup-cli' && fs.existsSync(path.join(root, 'install.json'))) return true;
    }
  } catch {
    // Missing or unreadable paths are not a desktop-installed CLI.
  }
  return false;
}

/** Returns `true` for either a global npm install or a desktop-installed `onesetup-cli`. */
export function isInstalledCli(entry: string | undefined, platform = process.platform): boolean {
  return isGlobalNpmCli(entry, platform) || isDesktopInstalledCli(entry);
}
