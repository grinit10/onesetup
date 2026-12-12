#!/usr/bin/env node
/**
 * @module bin/onesetup
 *
 * Terminal entry point for the `onesetup` command-line tool.
 *
 * What this file does:
 * - Passes the user's terminal arguments (`process.argv.slice(2)`) to {@link runCli} in `src/cli.ts`.
 * - Exits Node with the exit code returned by `runCli` (`0` for success, `1` when drift or a
 *   problem is found), EXCEPT when `runCli` returns {@link KEEP_RUNNING} (`-1`).
 * - Catches any unexpected error, prints a short `onesetup error: <message>` line to `stderr`,
 *   and exits with code `1`.
 *
 * Why line 1 matters:
 * - `#!/usr/bin/env node` tells macOS, Linux, and npm's installed command shims to run this file
 *   with Node.js. It MUST stay on line 1.
 *
 * @example
 * ```sh
 * onesetup sync --dry-run
 * onesetup switch codex
 * onesetup watch
 * ```
 */
import { KEEP_RUNNING, runCli } from '../cli.js';
import { errorMessage } from '../core/fs-utils.js';

try {
  const code = runCli(process.argv.slice(2));
  // Foreground `onesetup watch` returns KEEP_RUNNING (-1) so Node stays open for file watchers
  // and timers instead of quitting right after startup. Every other command exits here.
  if (code !== KEEP_RUNNING) process.exit(code || 0);
} catch (err) {
  console.error(`onesetup error: ${errorMessage(err)}`);
  process.exit(1);
}
