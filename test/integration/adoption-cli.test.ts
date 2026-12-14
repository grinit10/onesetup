import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const run = promisify(execFile);
const CLI = path.resolve('dist/bin/onesetup.js');

/** Runs the built CLI against a local stand-in for PostHog, with the home folder isolated. */
test('the CLI counts usage by default with a one-time notice, and stops after `adoption off`', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'onesetup-adoption-cli-'));
  const events: Array<{ path?: string; body: { api_key: string; event: string; distinct_id: string; properties: Record<string, unknown> } }> = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      events.push({ path: req.url, body: JSON.parse(body) as (typeof events)[number]['body'] });
      res.writeHead(200).end('{"status":1}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    ONESETUP_POSTHOG_TOKEN: 'phc_test1234567890',
    ONESETUP_POSTHOG_HOST: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
  for (const name of ['ONESETUP_ADOPTION_DISABLED', 'CI', 'DO_NOT_TRACK']) delete env[name];
  const onesetup = (...args: string[]) => run(process.execPath, [CLI, ...args], { env, cwd: home, encoding: 'utf8' });
  const consentFile = path.join(home, '.onesetup', 'adoption.json');

  const summary = () => events
    .map((e) => [e.path, e.body.event, e.body.distinct_id, e.body.properties.feature, e.body.properties.surface] as const)
    .sort((x, y) => String(x[3]).localeCompare(String(y[3])));

  try {
    assert.match((await onesetup('adoption', 'status')).stdout, /on \(the default\)\. They go to PostHog at http:\/\/127\.0\.0\.1/);
    assert.equal(existsSync(consentFile), false);

    // The first counted command creates the installation ID, says so once on stderr, and reports.
    const first = await onesetup('detect');
    assert.match(first.stderr, /Onesetup sends anonymous usage counts[\s\S]*onesetup adoption off[\s\S]*DO_NOT_TRACK=1/);
    const { id } = JSON.parse(readFileSync(consentFile, 'utf8')) as { id: string };
    assert.deepEqual(summary(), [
      ['/i/v0/e/', 'onesetup_adoption', id, 'detect', 'cli'],
      ['/i/v0/e/', 'onesetup_adoption', id, 'first-run', 'cli'],
    ]);
    assert.equal(events[0]?.body.api_key, 'phc_test1234567890');

    const second = await onesetup('detect');
    assert.doesNotMatch(second.stderr, /usage counts/);
    assert.equal(events.length, 3);

    // Previews and help are not counted.
    await onesetup('detect', '--dry-run');
    await onesetup('--help');
    assert.equal(events.length, 3);

    // DO_NOT_TRACK stops reports without changing the saved choice.
    await run(process.execPath, [CLI, 'detect'], { env: { ...env, DO_NOT_TRACK: '1' }, cwd: home, encoding: 'utf8' });
    assert.equal(events.length, 3);

    await onesetup('adoption', 'off');
    await onesetup('detect');
    assert.equal(events.length, 3);
    assert.deepEqual(JSON.parse(readFileSync(consentFile, 'utf8')), { declined: true });
    assert.equal((await onesetup('adoption', 'status')).stdout.trim(), 'Usage counts are off.');

    await onesetup('adoption', 'on');
    await onesetup('detect');
    assert.equal(events.length, 4);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});
