/**
 * Opt-in CLI adoption reporting. The event schema is shared with the collector
 * so both ends enforce the same allowlist of fields and feature names.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { atomicWriteFile } from './fs-utils.js';

import { isAdoptionEvent, type Surface } from './adoption-event.js';
export { isAdoptionEvent, type AdoptionFeature } from './adoption-event.js';

export const ADOPTION_DECLARATION = 'Reports include a random installation ID, the CLI or desktop app, a feature category, the Onesetup version, and OS family. The collector adds receipt time and may store an approximate country inferred from the connection IP. The event log does not store the IP. Reports contain no chat, account details, project names, paths, or credentials.';
/** Local-only consent record. Only the random ID is included in events. */
type Consent = { id: string; endpoint: string; country?: true };

/** Canonicalizes collector URLs and permits cleartext HTTP only for loopback testing. */
export function adoptionEndpoint(input: string): string {
  const url = new URL(input);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    || url.username || url.password || url.search || url.hash) {
    throw new Error('Use an HTTPS collector URL without credentials, query, or fragment. Localhost may use HTTP.');
  }
  return url.href;
}

/** Treats missing, unreadable, or malformed consent as disabled. */
export function readAdoptionConsent(file: string): Consent | undefined {
  try {
    const { id, endpoint, country } = JSON.parse(readFileSync(file, 'utf8')) as Consent;
    if (!isAdoptionEvent({ id, feature: 'first-run', version: '0.0.0', platform: 'other' })) return;
    return { id, endpoint: adoptionEndpoint(endpoint), ...(country === true ? { country } : {}) };
  } catch {
    return undefined;
  }
}

/** Keeps the existing ID for the same collector. Onboarding uses an exclusive create. */
export function enableAdoption(file: string, endpoint: string, replaceDecision = true): Consent {
  const existing = readAdoptionConsent(file);
  if (existing) {
    if (existing.endpoint !== endpoint) throw new Error('Turn adoption reporting off before changing collectors.');
    if (existing.country) return existing;
    const renewed = { ...existing, country: true } as const;
    atomicWriteFile(file, JSON.stringify(renewed), 0o600);
    return renewed;
  }
  const consent = { id: randomUUID(), endpoint, country: true } as const;
  mkdirSync(dirname(file), { recursive: true });
  if (replaceDecision && existsSync(file)) atomicWriteFile(file, JSON.stringify(consent), 0o600);
  else writeFileSync(file, JSON.stringify(consent), { flag: 'wx', mode: 0o600 });
  return consent;
}

/** Records an opt-out without keeping a reporting ID or collector URL. */
export function disableAdoption(file: string, replaceDecision = true): void {
  mkdirSync(dirname(file), { recursive: true });
  const decision = JSON.stringify({ declined: true });
  if (replaceDecision) atomicWriteFile(file, decision, 0o600);
  else writeFileSync(file, decision, { flag: 'wx', mode: 0o600 });
}

/** Sends one best-effort event with a 500 ms timeout, without redirects or retries. */
export async function reportAdoption(consent: Consent, feature: string, version: string, surface: Surface = 'cli'): Promise<boolean> {
  const platform = ['win32', 'darwin', 'linux'].includes(process.platform) ? process.platform : 'other';
  const event = { id: consent.id, feature, version, platform, surface, ...(consent.country ? { countryConsent: true } : {}) };
  if (process.env.ONESETUP_ADOPTION_DISABLED === '1' || !isAdoptionEvent(event)) return false;
  try {
    const response = await fetch(consent.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
      redirect: 'error',
      signal: AbortSignal.timeout(500),
    });
    return response.ok;
  } catch {
    return false;
  }
}
