import os from 'node:os';
import { detectInstalledClients } from '../core/detect.mjs';

export function runDetect({
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
  quiet = false,
} = {}) {
  const results = detectInstalledClients({ home, platform, env, workspace });
  if (!quiet) {
    console.log(`Detected AI coding clients on ${platform} (${home}):\n`);
    for (const r of results) {
      const badge = r.installed ? '[INSTALLED]' : '[not found]';
      console.log(`  ${badge.padEnd(12)} ${r.id.padEnd(16)} (${r.label}) -> ${r.primaryPath}`);
    }
  }
  return results;
}
