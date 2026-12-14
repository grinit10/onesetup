import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getPackagedPostHogConfig } from '../../src/cli.js';
import {
  ADOPTION_EVENT, adoptionDisabledByEnv, adoptionRequest, disableAdoption, enableAdoption, ensureDefaultAdoption,
  readAdoptionConsent, readAdoptionState, reportAdoption, resolvePostHogConfig,
} from '../../src/core/adoption.js';

const TOKEN = 'phc_test1234567890';

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'onesetup-adoption-'));
}

test('resolvePostHogConfig prefers Onesetup env, then the desktop env names, then the package', () => {
  const packaged = { token: 'phc_packaged12345', host: 'https://eu.i.posthog.com/' };
  assert.deepEqual(resolvePostHogConfig({}, packaged), { token: 'phc_packaged12345', host: 'https://eu.i.posthog.com' });
  assert.deepEqual(resolvePostHogConfig({ VITE_PUBLIC_POSTHOG_PROJECT_TOKEN: TOKEN }, {}), { token: TOKEN, host: 'https://us.i.posthog.com' });
  assert.deepEqual(
    resolvePostHogConfig({ ONESETUP_POSTHOG_TOKEN: TOKEN, ONESETUP_POSTHOG_HOST: 'https://ph.example.com/ingest', VITE_PUBLIC_POSTHOG_PROJECT_TOKEN: 'phc_other1234567' }, packaged),
    { token: TOKEN, host: 'https://ph.example.com/ingest' },
  );
});

test('resolvePostHogConfig turns reporting off without a valid token or a safe host', () => {
  assert.equal(resolvePostHogConfig({}, {}), undefined);
  assert.equal(resolvePostHogConfig({}, { token: '' }), undefined);
  assert.equal(resolvePostHogConfig({ ONESETUP_POSTHOG_TOKEN: 'phx_personal_api_key' }), undefined);
  assert.equal(resolvePostHogConfig({ ONESETUP_POSTHOG_TOKEN: TOKEN, ONESETUP_POSTHOG_HOST: 'http://ph.example.com' }), undefined);
  assert.equal(resolvePostHogConfig({ ONESETUP_POSTHOG_TOKEN: TOKEN, ONESETUP_POSTHOG_HOST: 'https://u:p@ph.example.com' }), undefined);
  assert.deepEqual(resolvePostHogConfig({ ONESETUP_POSTHOG_TOKEN: TOKEN, ONESETUP_POSTHOG_HOST: 'http://127.0.0.1:9' }), { token: TOKEN, host: 'http://127.0.0.1:9' });
});

test('getPackagedPostHogConfig reads the posthog field and ignores empty values', () => {
  const dir = tempDir();
  try {
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ posthog: { token: '', host: 'https://eu.i.posthog.com' } }));
    assert.deepEqual(getPackagedPostHogConfig(dir), { host: 'https://eu.i.posthog.com' });
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ posthog: { token: TOKEN } }));
    assert.deepEqual(getPackagedPostHogConfig(dir), { token: TOKEN });
    writeFileSync(path.join(dir, 'package.json'), '{ not json');
    assert.deepEqual(getPackagedPostHogConfig(dir), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('usage counts are on by default: the first call creates one ID, and only that call is told to show the notice', () => {
  const dir = tempDir();
  const file = path.join(dir, '.onesetup', 'adoption.json');
  try {
    assert.equal(readAdoptionState(file), 'unset');
    const first = ensureDefaultAdoption(file);
    assert.ok(first?.created);
    assert.match(first.consent.id, /^[0-9a-f]{8}-/);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { id: first.consent.id, destination: 'posthog' });
    assert.deepEqual(ensureDefaultAdoption(file), { consent: { id: first.consent.id, detailed: false }, created: false });
    assert.equal(readAdoptionState(file), 'on');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('turning counts off is remembered, and the default never turns them back on', () => {
  const dir = tempDir();
  const file = path.join(dir, 'adoption.json');
  try {
    const { id } = enableAdoption(file);
    disableAdoption(file);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { declined: true });
    assert.equal(readAdoptionState(file), 'off');
    assert.equal(readAdoptionConsent(file), undefined);
    assert.equal(ensureDefaultAdoption(file), undefined);
    assert.notEqual(enableAdoption(file).id, id);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('detailed usage is a separate opt-in that keeps the installation ID', () => {
  const dir = tempDir();
  const file = path.join(dir, 'adoption-desktop.json');
  try {
    const counts = ensureDefaultAdoption(file)?.consent;
    assert.equal(counts?.detailed, false);
    const detailed = enableAdoption(file, { detailed: true });
    assert.deepEqual(detailed, { id: counts?.id, detailed: true });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { id: counts?.id, destination: 'posthog', detailed: true });
    // Turning counts on again without saying otherwise keeps the detailed choice.
    assert.deepEqual(enableAdoption(file), detailed);
    assert.deepEqual(enableAdoption(file, { detailed: false }), { id: counts?.id, detailed: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a record from the earlier custom collector is replaced by the default', () => {
  const dir = tempDir();
  const file = path.join(dir, 'adoption.json');
  try {
    writeFileSync(file, JSON.stringify({ id: '0f8fad5b-d9cb-469f-a165-70867728950e', endpoint: 'https://metrics.example.com/events', country: true }));
    assert.equal(readAdoptionConsent(file), undefined);
    assert.equal(readAdoptionState(file), 'unset');
    const created = ensureDefaultAdoption(file);
    assert.ok(created?.created);
    assert.notEqual(created.consent.id, '0f8fad5b-d9cb-469f-a165-70867728950e');
    assert.equal((JSON.parse(readFileSync(file, 'utf8')) as { endpoint?: string }).endpoint, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CI, DO_NOT_TRACK, and ONESETUP_ADOPTION_DISABLED turn reporting off', () => {
  assert.equal(adoptionDisabledByEnv({}), false);
  assert.equal(adoptionDisabledByEnv({ CI: 'true' }), true);
  assert.equal(adoptionDisabledByEnv({ ONESETUP_ADOPTION_DISABLED: '1' }), true);
  assert.equal(adoptionDisabledByEnv({ DO_NOT_TRACK: '1' }), true);
  assert.equal(adoptionDisabledByEnv({ DO_NOT_TRACK: 'true' }), true);
  assert.equal(adoptionDisabledByEnv({ DO_NOT_TRACK: '0' }), false);
  assert.equal(adoptionDisabledByEnv({ DO_NOT_TRACK: '' }), false);
});

test('adoptionRequest builds an anonymous PostHog capture with only allowlisted properties', () => {
  const consent = { id: '0f8fad5b-d9cb-469f-a165-70867728950e' };
  const config = { token: TOKEN, host: 'https://us.i.posthog.com' };
  const request = adoptionRequest(consent, config, 'sync', '0.2.0', 'cli', 'freebsd');
  assert.ok(request);
  assert.equal(request.url, 'https://us.i.posthog.com/i/v0/e/');
  assert.deepEqual(JSON.parse(request.body), {
    api_key: TOKEN,
    event: ADOPTION_EVENT,
    distinct_id: consent.id,
    properties: { feature: 'sync', surface: 'cli', version: '0.2.0', os: 'other', $process_person_profile: false, $lib: 'onesetup' },
  });
  assert.equal(adoptionRequest(consent, config, 'rules-preview', '0.2.0', 'cli'), undefined);
  assert.equal(adoptionRequest(consent, config, 'sync', 'unknown', 'desktop'), undefined);
  assert.equal(adoptionRequest({ id: 'not-a-uuid' }, config, 'sync', '0.2.0', 'cli'), undefined);
});

test('reportAdoption posts to PostHog, and sends nothing without a project or when disabled', async () => {
  const received: Array<{ url?: string; body: string }> = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      received.push({ url: req.url, body });
      res.writeHead(200).end('{"status":1}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const config = { token: TOKEN, host: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  const consent = { id: '0f8fad5b-d9cb-469f-a165-70867728950e' };
  const names = ['ONESETUP_ADOPTION_DISABLED', 'CI', 'DO_NOT_TRACK'] as const;
  const saved = names.map((name) => process.env[name]);
  try {
    for (const name of names) delete process.env[name];
    assert.equal(await reportAdoption(consent, config, 'launch', '0.2.0', 'desktop'), true);
    assert.equal(received.length, 1);
    assert.equal(received[0]?.url, '/i/v0/e/');
    assert.equal((JSON.parse(received[0]?.body ?? '{}') as { properties: { surface: string } }).properties.surface, 'desktop');

    assert.equal(await reportAdoption(consent, undefined, 'launch', '0.2.0'), false);
    process.env.ONESETUP_ADOPTION_DISABLED = '1';
    assert.equal(await reportAdoption(consent, config, 'launch', '0.2.0'), false);
    delete process.env.ONESETUP_ADOPTION_DISABLED;
    process.env.DO_NOT_TRACK = '1';
    assert.equal(await reportAdoption(consent, config, 'launch', '0.2.0'), false);
    assert.equal(received.length, 1);
  } finally {
    names.forEach((name, i) => {
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    });
    server.close();
  }
});
