/**
 * PostHog analytics init for the Electron renderer.
 *
 * `initPostHog()` runs once from `main.tsx`; everywhere else imports the configured singleton with
 * `import posthog from 'posthog-js'`. A missing token never breaks the app: production no-ops and
 * development raises a loud (but non-blocking) error.
 */
import posthog from 'posthog-js';

export function initPostHog(): void {
  const token = import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN as string | undefined;
  const host = import.meta.env.VITE_PUBLIC_POSTHOG_HOST as string | undefined;

  const missing = [
    !token && 'VITE_PUBLIC_POSTHOG_PROJECT_TOKEN',
    !host && 'VITE_PUBLIC_POSTHOG_HOST',
  ].filter(Boolean) as string[];

  if (missing.length > 0 || !token) {
    if (import.meta.env.DEV) {
      // Deferred so the throw surfaces as an uncaught error without blocking the first render.
      for (const name of missing) {
        setTimeout(() => {
          throw new Error(
            `${name} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${name} is configured`
          );
        });
      }
    }
    return;
  }

  posthog.init(token, {
    api_host: host,
    defaults: '2026-08-30',
    // Global error tracking: hooks window.onerror and unhandledrejection, sending $exception events.
    capture_exceptions: true,
  });
}
