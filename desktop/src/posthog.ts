/**
 * PostHog analytics for the Electron renderer: detailed desktop usage, started only after the user opts in.
 *
 * `main.tsx` calls {@link startAnalytics} once; the main process shows the usage notice on the first launch and
 * answers with the project settings, or null while detailed usage is off. Home > Usage reporting passes
 * its answer to {@link applyAnalytics}. Components send events with {@link track}, which does
 * nothing unless detailed usage is on. (Usage counts, on by default, are sent from the main process.)
 *
 * Privacy: no autocapture, pageviews, or session replay, and nothing is persisted to disk. Every
 * event goes through `scrubEvent` (`scrub.ts`), which drops URLs (the app's `file://` URL contains
 * the install path) and replaces absolute file paths in any value, such as error messages and stacks.
 */
import posthog, { type Properties } from 'posthog-js';
import { scrubEvent } from './scrub';
import type { DesktopAnalytics } from './types/ipc';

let initialized = false;
let currentId: string | null = null;

/** Starts, re-points, or stops `posthog-js` to match the user's current desktop reporting decision. */
export function applyAnalytics(analytics: DesktopAnalytics): void {
  if (!analytics) {
    if (initialized && currentId) posthog.opt_out_capturing();
    currentId = null;
    return;
  }
  if (analytics.id === currentId) return;
  if (!initialized) {
    posthog.init(analytics.token, {
      api_host: analytics.host,
      defaults: '2026-08-30',
      // The same random reporting ID the main process sends adoption events with.
      bootstrap: { distinctID: analytics.id },
      persistence: 'memory',
      person_profiles: 'identified_only',
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      disable_session_recording: true,
      disable_surveys: true,
      // Global error tracking: hooks window.onerror and unhandledrejection, sending $exception events.
      capture_exceptions: true,
      before_send: scrubEvent,
    });
    initialized = true;
  } else {
    // Opted out and back in this run: reporting continues under the new ID.
    posthog.reset({ bootstrap: { distinctID: analytics.id } });
    posthog.opt_in_capturing();
  }
  posthog.register({ surface: 'desktop', version: analytics.version });
  currentId = analytics.id;
}

/** Asks the main process for the reporting decision once the UI has loaded. Never throws. */
export async function startAnalytics(): Promise<void> {
  try {
    applyAnalytics(await window.onesetupApi.startAnalytics());
  } catch {
    // Reporting must never stop the app from working.
  }
}

/** Sends one product event while detailed usage is on; otherwise does nothing. */
export function track(event: string, properties?: Properties): void {
  if (currentId) posthog.capture(event, properties);
}
