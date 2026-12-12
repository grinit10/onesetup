/**
 * `onesetup detect` — checks which supported AI coding clients (such as Claude Code, Codex, Cursor,
 * Antigravity, Copilot, Gemini CLI, Windsurf, and others) appear to be installed on this machine
 * and prints where each client stores its main config or folder.
 *
 * Used directly by the `onesetup detect` CLI command and internally by `init`, `sync`, and `doctor`
 * when choosing which clients to target automatically.
 *
 * @example
 * ```ts
 * const clients = runDetect({ quiet: true });
 * const installed = clients.filter((c) => c.installed).map((c) => c.id);
 * ```
 */
import os from 'node:os';
import { detectInstalledClients } from '../core/detect.js';
import type { DetectedClient, PathResolveOptions } from '../types.js';

/**
 * Scan the machine (and optional workspace) for installed AI coding clients.
 *
 * @param options - Optional home directory, platform, environment variables, workspace path, and `quiet` flag to suppress console output.
 * @returns One entry per supported client showing whether it was found and its primary config path.
 */
export function runDetect({
  home = os.homedir(),
  platform = process.platform,
  env = process.env,
  workspace = process.cwd(),
  quiet = false,
}: PathResolveOptions & { quiet?: boolean } = {}): DetectedClient[] {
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
