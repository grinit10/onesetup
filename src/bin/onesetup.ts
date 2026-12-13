#!/usr/bin/env node
/**
 * @module bin/onesetup
 *
 * Terminal entry point for the `onesetup` command-line tool.
 *
 * What this file does:
 * - Passes the user's terminal arguments (`process.argv.slice(2)`) to {@link runCli} in `src/cli.ts`.
 * - Handles adoption consent and sends best-effort reports for eligible successful CLI commands.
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
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { KEEP_RUNNING, getPackagedAdoptionEndpoint, getVersion, parseCliArgs, runCli } from '../cli.js';
import { ADOPTION_DECLARATION, adoptionEndpoint, disableAdoption, enableAdoption, readAdoptionConsent, reportAdoption } from '../core/adoption.js';
import { errorMessage } from '../core/fs-utils.js';
import { getAdoptionConsentPath } from '../core/paths.js';

/** Only a first interactive run can offer reporting. A saved decision suppresses future prompts. */
async function offerAdoption(file: string, opts: ReturnType<typeof parseCliArgs>): Promise<void> {
  const consent = readAdoptionConsent(file);
  if (!process.stdin.isTTY || !process.stderr.isTTY || process.env.CI
    || process.env.ONESETUP_ADOPTION_DISABLED === '1' || (existsSync(file) && (!consent || consent.country))
    || opts.auto || opts.background || opts.dryRun || opts.diff
    || ['help', 'version', 'watch'].includes(opts.command)) return;
  const configured = consent?.endpoint || process.env.ONESETUP_ADOPTION_ENDPOINT || getPackagedAdoptionEndpoint();
  if (!configured) return;

  try {
    const endpoint = adoptionEndpoint(configured);
    const prompt = createInterface({ input: process.stdin, output: process.stderr });
    const cancelled = new AbortController();
    prompt.once('close', () => cancelled.abort());
    prompt.once('SIGINT', () => process.exit(130));
    let answer: string;
    try {
      answer = await prompt.question(
        `${consent ? 'Continue sharing' : 'Share'} Onesetup CLI usage with ${endpoint}? ${ADOPTION_DECLARATION} [y/N] `,
        { signal: cancelled.signal },
      );
    } finally {
      prompt.close();
    }
    if (/^y(?:es)?$/i.test(answer.trim())) {
      const enabled = enableAdoption(file, endpoint, false);
      if (!consent) await reportAdoption(enabled, 'first-run', getVersion());
    } else {
      disableAdoption(file, Boolean(consent));
    }
  } catch {
    // An unavailable prompt, invalid endpoint, or concurrent decision must not block the CLI.
  }
}

async function main(argv: string[]): Promise<void> {
  const file = getAdoptionConsentPath(homedir());
  if (argv[0] === 'adoption') {
    const [, action = 'status', endpoint] = argv;
    if (action === 'on' && argv.length === 3 && endpoint) {
      console.log(ADOPTION_DECLARATION);
      const consent = enableAdoption(file, adoptionEndpoint(endpoint));
      const sent = await reportAdoption(consent, 'first-run', getVersion());
      console.log(sent ? 'Adoption reporting enabled. First-run event delivered.'
        : 'Adoption reporting enabled. First-run event was not delivered.');
      return;
    }
    if (action === 'off' && argv.length === 2) {
      disableAdoption(file);
      console.log('Adoption reporting disabled.');
      return;
    }
    if (action === 'status' && argv.length <= 2) {
      const consent = readAdoptionConsent(file);
      console.log(consent ? `Adoption reporting enabled for ${consent.endpoint}.` : 'Adoption reporting disabled.');
      return;
    }
    throw new Error('Usage: onesetup adoption on <collector-url> | off | status');
  }

  const opts = parseCliArgs(argv);
  await offerAdoption(file, opts);
  const consent = readAdoptionConsent(file);
  const code = runCli(argv);
  if (consent && code === 0) {
    if (!opts.dryRun && !opts.diff && !opts.auto) await reportAdoption(consent, opts.command, getVersion());
  }
  // Foreground `onesetup watch` returns KEEP_RUNNING (-1) so Node stays open for file watchers
  // and timers instead of quitting right after startup. Every other command exits here.
  if (code !== KEEP_RUNNING) process.exit(code || 0);
}

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(`onesetup error: ${errorMessage(err)}`);
  process.exit(1);
});
