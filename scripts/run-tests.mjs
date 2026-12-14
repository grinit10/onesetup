// Run every compiled *.test.js under a directory. Node 20 does not expand globs and cmd.exe does not either.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = process.argv[2] ?? '.test-build/test';
const files = fs
  .readdirSync(root, { recursive: true })
  .map((f) => path.join(root, String(f)))
  .filter((f) => f.endsWith('.test.js') && !f.includes('node_modules'))
  .sort();
if (files.length === 0) {
  console.error(`No test files found in ${root}`);
  process.exit(1);
}

// The tests run on a real computer with real agents installed. Each test points Onesetup at its own sandbox, and the
// whole run also gets a throwaway home, so a test that forgets to pass one still never reaches this user's files.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'onesetup-tests-home-')));
const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  APPDATA: path.join(home, 'AppData', 'Roaming'),
  LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
  XDG_CONFIG_HOME: path.join(home, '.config'),
  XDG_DATA_HOME: path.join(home, '.local', 'share'),
  // Usage counts are on by default; tests that run the CLI must never send real ones. The adoption tests turn it back on
  // against a local stand-in for PostHog.
  ONESETUP_ADOPTION_DISABLED: '1',
};
for (const name of Object.keys(env)) {
  if (/^(?:HERMES_HOME|OPENCLAW_\w+|CLAUDE_CONFIG_DIR|CODEX_HOME|COPILOT_HOME|GEMINI_CLI_HOME)$/i.test(name)) delete env[name];
}

const run = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env });
const status = run.status ?? 1;
fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
// Say how the test process ended, so a run that is killed (and so prints no summary) is not mistaken for a passing one.
if (status !== 0) console.error(`Test process ended with status ${run.status ?? 'none'}${run.signal ? ` and signal ${run.signal}` : ''}.`);
process.exit(status);
