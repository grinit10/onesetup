#!/usr/bin/env node
/**
 * @module bin/onesetup
 *
 * Terminal entry point for the `onesetup` command-line tool.
 *
 * What this file does:
 * - Passes the user's terminal arguments (`process.argv.slice(2)`) to {@link runCli} in `src/cli.ts`.
 * - Sends best-effort usage counts for eligible successful commands (on by default, see docs/adoption.md),
 *   printing a one-time notice when it creates the installation ID.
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
import { homedir } from 'node:os';
import { KEEP_RUNNING, getPackagedPostHogConfig, getVersion, parseCliArgs, runCli } from '../cli.js';
import {
  ADOPTION_DECLARATION, ADOPTION_NOTICE, adoptionDisabledByEnv, disableAdoption, enableAdoption, ensureDefaultAdoption,
  readAdoptionState, reportAdoption, resolvePostHogConfig,
} from '../core/adoption.js';
import { errorMessage } from '../core/fs-utils.js';
import { isGlobalNpmCli, isInstalledCli } from '../core/global-cli.js';
import { getAdoptionConsentPath } from '../core/paths.js';
import { enableDefaultContext, runContext } from '../commands/context.js';
import { upgradeWatcher } from '../commands/watch.js';

/** Commands that are counted: real work, not previews, help, long-running watchers, or hook-driven captures. */
function isCounted(opts: ReturnType<typeof parseCliArgs>): boolean {
  return !opts.dryRun && !opts.diff && !opts.auto && !opts.background && !['help', 'version', 'watch'].includes(opts.command);
}

async function main(argv: string[]): Promise<void> {
  const file = getAdoptionConsentPath(homedir());
  const config = resolvePostHogConfig(process.env, getPackagedPostHogConfig());
  if (argv[0] === 'adoption') {
    const action = argv[1] ?? 'status';
    if (action === 'on' && argv.length === 2) {
      enableAdoption(file);
      console.log(`Usage counts are on. ${ADOPTION_DECLARATION}`);
      return;
    }
    if (action === 'off' && argv.length === 2) {
      disableAdoption(file);
      console.log('Usage counts are off. Onesetup will not send any more.');
      return;
    }
    if (action === 'status' && argv.length <= 2) {
      const state = readAdoptionState(file);
      console.log(state === 'off' ? 'Usage counts are off.'
        : !config ? 'Usage counts are off: this build has no PostHog project configured.'
        : adoptionDisabledByEnv(process.env) ? 'Usage counts are off in this environment (CI, DO_NOT_TRACK, or ONESETUP_ADOPTION_DISABLED).'
        : `Usage counts are on${state === 'unset' ? ' (the default)' : ''}. They go to PostHog at ${config.host}. Turn them off with \`onesetup adoption off\`.`);
      return;
    }
    throw new Error('Usage: onesetup adoption on | off | status');
  }

  const opts = parseCliArgs(argv);
  const setupEligible = opts.command !== 'context' || (!opts.clientsArg && ['', 'status'].includes(opts.subcommand));
  if (setupEligible && opts.scope !== 'workspace' && !opts.check && !opts.list && isCounted(opts)) {
    if (isGlobalNpmCli(process.argv[1])) {
      try {
        for (const warning of await enableDefaultContext({ firstRunOnly: true })) console.error(`onesetup context: ${warning}`);
      } catch (error) {
        console.error(`onesetup context: ${errorMessage(error)}`);
      }
    }
    if (isInstalledCli(process.argv[1])) {
      try {
        await upgradeWatcher();
      } catch {
        // Watcher upgrade is best-effort and must never break CLI commands.
      }
    }
  }
  if (opts.command === 'context') {
    process.exitCode = await runContext(opts, opts.workspace === undefined ? {} : { workspace: opts.workspace });
    return;
  }
  // Decide before the command runs, so the one-time notice comes before the command's own output.
  const reporting = config && isCounted(opts) && !adoptionDisabledByEnv(process.env) ? ensureDefaultAdoption(file) : undefined;
  if (reporting?.created) console.error(`${ADOPTION_NOTICE}\n`);
  const code = runCli(argv);
  if (reporting && code === 0) {
    await Promise.all([
      reporting.created ? reportAdoption(reporting.consent, config, 'first-run', getVersion()) : Promise.resolve(false),
      reportAdoption(reporting.consent, config, opts.command, getVersion()),
    ]);
  }
  // Foreground `onesetup watch` returns KEEP_RUNNING (-1) so Node stays open for file watchers
  // and timers instead of quitting right after startup. Every other command exits here.
  if (code !== KEEP_RUNNING) process.exit(code || 0);
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(`onesetup error: ${errorMessage(err)}`);
  process.exit(1);
});
