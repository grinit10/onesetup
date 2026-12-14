/**
 * Usage reporting for the CLI and the desktop app, sent to PostHog.
 *
 * Two levels:
 * - Usage counts (`onesetup_adoption` events: feature, app, version, OS) are on by default. The first
 *   report creates a random installation ID and the app tells the user once how to turn it off.
 * - Detailed desktop usage (in-app events, error reports, log lines) is opt-in only (`detailed`).
 *
 * Nothing is sent in CI, with `DO_NOT_TRACK` or `ONESETUP_ADOPTION_DISABLED=1`, or after the user
 * turns reporting off. The decision is stored per app (see `getAdoptionConsentPath`), and only the
 * random ID from it is sent. The PostHog project comes from `resolvePostHogConfig`.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { atomicWriteFile } from './fs-utils.js';

import { isAdoptionEvent, type Surface } from './adoption-event.js';
export { isAdoptionEvent, type AdoptionFeature } from './adoption-event.js';

export const ADOPTION_DECLARATION = 'Usage counts go to PostHog, a product analytics service. They include a random installation ID, the CLI or desktop app, a feature category, the Onesetup version, and OS family. PostHog adds receipt time and estimates an approximate country from the connection IP. Reports contain no chat, command arguments, account details, project names, paths, or credentials.';
/** Printed once by the CLI, when it creates the installation ID. */
export const ADOPTION_NOTICE = [
  'Onesetup sends anonymous usage counts to help its maintainers see how it is used.',
  ADOPTION_DECLARATION,
  'Turn it off with `onesetup adoption off`, or set DO_NOT_TRACK=1. Details: https://github.com/grinit10/onesetup/blob/main/docs/adoption.md',
].join('\n');
/** PostHog's US cloud. A distributor can point at the EU cloud or a reverse proxy instead. */
export const DEFAULT_POSTHOG_HOST = 'https://us.i.posthog.com';
/** The PostHog event name every CLI and desktop usage count uses. The `feature` property says what happened. */
export const ADOPTION_EVENT = 'onesetup_adoption';

/** Where reports go. A project token is public by design: it can only send events. */
export type PostHogConfig = { token: string; host: string };
/** Local-only reporting record. Only the random ID is included in events. `detailed` is the desktop opt-in. */
export type AdoptionConsent = { id: string; detailed: boolean };
/** `unset`: nothing recorded yet, so usage counts are on by default. `on`: counts are on. `off`: turned off. */
export type AdoptionState = 'unset' | 'on' | 'off';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** True when the environment says never to report: CI, `DO_NOT_TRACK`, or `ONESETUP_ADOPTION_DISABLED=1`. */
export function adoptionDisabledByEnv(env: Record<string, string | undefined>): boolean {
  const doNotTrack = env.DO_NOT_TRACK?.trim().toLowerCase();
  return Boolean(env.CI) || env.ONESETUP_ADOPTION_DISABLED === '1'
    || (doNotTrack !== undefined && doNotTrack !== '' && doNotTrack !== '0' && doNotTrack !== 'false');
}

/** Canonicalizes a PostHog host and permits cleartext HTTP only for loopback testing. */
export function posthogHost(input: string): string {
  const url = new URL(input);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    || url.username || url.password || url.search || url.hash) {
    throw new Error('Use an HTTPS PostHog host without credentials, query, or fragment. Localhost may use HTTP.');
  }
  return url.href.replace(/\/+$/, '');
}

/**
 * Picks the PostHog project from `ONESETUP_POSTHOG_TOKEN` / `ONESETUP_POSTHOG_HOST`, the desktop's
 * `VITE_PUBLIC_POSTHOG_*` names, or the packaged settings, in that order. Returns undefined when no
 * valid project is configured, which turns reporting off.
 */
export function resolvePostHogConfig(
  env: Record<string, string | undefined>,
  packaged: { token?: string; host?: string } = {},
): PostHogConfig | undefined {
  const token = env.ONESETUP_POSTHOG_TOKEN || env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN || packaged.token;
  const host = env.ONESETUP_POSTHOG_HOST || env.VITE_PUBLIC_POSTHOG_HOST || packaged.host || DEFAULT_POSTHOG_HOST;
  if (!token || !/^phc_[A-Za-z0-9_-]{8,128}$/.test(token)) return undefined;
  try {
    return { token, host: posthogHost(host) };
  } catch {
    return undefined;
  }
}

function readDecision(file: string): { id?: unknown; destination?: unknown; declined?: unknown; detailed?: unknown } | undefined {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The reporting record while reporting is on. Missing, malformed, declined, or older collector records give undefined. */
export function readAdoptionConsent(file: string): AdoptionConsent | undefined {
  const decision = readDecision(file);
  if (decision?.destination !== 'posthog' || typeof decision.id !== 'string' || !UUID.test(decision.id)) return undefined;
  return { id: decision.id, detailed: decision.detailed === true };
}

/**
 * Whether reporting is on, off, or not yet recorded. A record from the earlier custom-collector
 * reporting counts as not recorded, because the recipient has changed.
 */
export function readAdoptionState(file: string): AdoptionState {
  if (readAdoptionConsent(file)) return 'on';
  return readDecision(file)?.declined === true ? 'off' : 'unset';
}

/** Turns reporting on, keeping an existing ID. `detailed` sets the desktop opt-in; omit it to keep the current value. */
export function enableAdoption(file: string, options: { detailed?: boolean } = {}): AdoptionConsent {
  const existing = readAdoptionConsent(file);
  const consent = { id: existing?.id ?? randomUUID(), detailed: options.detailed ?? existing?.detailed ?? false };
  if (!existing || existing.detailed !== consent.detailed) write(file, record(consent), true);
  return consent;
}

/**
 * The default for an app that has recorded nothing yet: creates the installation ID (exclusively,
 * so two processes starting at once cannot both create one). Returns undefined when reporting is
 * off, and `created: true` only to the process that made the ID, which shows the notice.
 */
export function ensureDefaultAdoption(file: string): { consent: AdoptionConsent; created: boolean } | undefined {
  const state = readAdoptionState(file);
  if (state === 'off') return undefined;
  const existing = readAdoptionConsent(file);
  if (existing) return { consent: existing, created: false };
  const consent = { id: randomUUID(), detailed: false };
  try {
    write(file, record(consent), false);
    return { consent, created: true };
  } catch {
    // Another process created it first, or the home folder is not writable: use what is there, if anything.
    const raced = readAdoptionConsent(file);
    return raced ? { consent: raced, created: false } : undefined;
  }
}

/** Records an opt-out without keeping a reporting ID. */
export function disableAdoption(file: string): void {
  write(file, JSON.stringify({ declined: true }), true);
}

function record(consent: AdoptionConsent): string {
  return JSON.stringify({ id: consent.id, destination: 'posthog', ...(consent.detailed ? { detailed: true } : {}) });
}

function write(file: string, content: string, replace: boolean): void {
  mkdirSync(dirname(file), { recursive: true });
  // A record from the older collector reporting is replaced: it is not a decision about PostHog.
  if (replace || (existsSync(file) && readAdoptionState(file) === 'unset')) atomicWriteFile(file, content, 0o600);
  else writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
}

/** The PostHog capture request for one usage count, or undefined if the event is not allowed. */
export function adoptionRequest(
  consent: { id: string }, config: PostHogConfig, feature: string, version: string, surface: Surface, platform: string = process.platform,
): { url: string; body: string } | undefined {
  const os = ['win32', 'darwin', 'linux'].includes(platform) ? platform : 'other';
  const event = { id: consent.id, feature, version, platform: os, surface };
  if (!isAdoptionEvent(event)) return undefined;
  return {
    url: `${config.host}/i/v0/e/`,
    body: JSON.stringify({
      api_key: config.token,
      event: ADOPTION_EVENT,
      distinct_id: event.id,
      properties: {
        feature: event.feature,
        surface: event.surface,
        version: event.version,
        os: event.platform,
        // Count installations without building PostHog person profiles.
        $process_person_profile: false,
        $lib: 'onesetup',
      },
    }),
  };
}

/** Sends one best-effort event with a 1.5 s timeout, without redirects or retries. */
export async function reportAdoption(
  consent: { id: string }, config: PostHogConfig | undefined, feature: string, version: string, surface: Surface = 'cli',
): Promise<boolean> {
  if (!config || adoptionDisabledByEnv(process.env)) return false;
  const request = adoptionRequest(consent, config, feature, version, surface);
  if (!request) return false;
  try {
    const response = await fetch(request.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: request.body,
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
    });
    return response.ok;
  } catch {
    return false;
  }
}
