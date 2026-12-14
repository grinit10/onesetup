/**
 * Desktop usage reporting: the notice, the user's choice, PostHog configuration, and the usage
 * counts sent from Electron's main process.
 *
 * Two levels, see docs/adoption.md:
 * - Usage counts (launch, init, sync, switch, restore) are on by default. The first launch shows a
 *   notice that offers detailed usage and lets the user turn counts off.
 * - Detailed usage is opt-in: the renderer's `posthog-js` (which gets its settings from
 *   {@link desktopAnalytics} over IPC) and the main-process log export in `logger.ts`.
 */
import path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { app, dialog, type BrowserWindow } from 'electron';
import {
  ADOPTION_DECLARATION, adoptionDisabledByEnv, disableAdoption, enableAdoption, ensureDefaultAdoption, getAdoptionConsentPath,
  getPackagedPostHogConfig, readAdoptionConsent, readAdoptionState, reportAdoption, resolvePostHogConfig,
  type AdoptionFeature, type PostHogConfig,
} from 'onesetup';
import { initMainLogs, stopMainLogs } from './logger.js';

/** What the renderer needs to start `posthog-js`. Null means "send no detailed usage". */
export type DesktopAnalytics = { id: string; token: string; host: string; version: string } | null;

const DETAILED = 'Detailed usage adds which actions you use in the app, with counts and agent names, errors with file paths removed, and short log lines from the app. It is off unless you turn it on.';
const WHERE = 'Desktop and CLI settings are separate. Change this any time from Home > Usage reporting, or set DO_NOT_TRACK=1. PostHog keeps the events it already received.';

let dialogOpen = false;
let launchReported = false;
let config: PostHogConfig | undefined | null = null;

/** Resolves the PostHog project once. Unpackaged runs also read `desktop/.env`. */
function posthogConfig(): PostHogConfig | undefined {
  if (config !== null) return config;
  if (!app.isPackaged) {
    try {
      process.loadEnvFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.env'));
    } catch {
      // No .env file: fall through to whatever is already in the environment.
    }
  }
  config = resolvePostHogConfig(process.env, getPackagedPostHogConfig());
  return config;
}

function reportingAvailable(): boolean {
  return !adoptionDisabledByEnv(process.env) && !process.argv.includes('--smoke-test') && Boolean(posthogConfig());
}

const consentFile = () => getAdoptionConsentPath(homedir(), 'desktop');

/** The renderer's PostHog settings, present only while the user has opted in to detailed usage. */
export function desktopAnalytics(): DesktopAnalytics {
  const project = posthogConfig();
  const consent = readAdoptionConsent(consentFile());
  if (!reportingAvailable() || !project || !consent?.detailed) return null;
  return { id: consent.id, token: project.token, host: project.host, version: app.getVersion() };
}

/** Starts or stops the main-process log export to match the current choice. */
function applyChoice(): DesktopAnalytics {
  const analytics = desktopAnalytics();
  if (analytics) initMainLogs(analytics);
  else void stopMainLogs();
  return analytics;
}

type Choice = { label: string; apply: () => void };

/** Shows one dialog and applies the chosen button. The first button is the default and what Escape does. */
async function ask(window: BrowserWindow, message: string, choices: Choice[]): Promise<void> {
  const { response } = await dialog.showMessageBox(window, {
    type: 'info',
    title: 'Onesetup usage reporting',
    message,
    detail: `${ADOPTION_DECLARATION}\n\n${DETAILED}\n\n${WHERE}`,
    buttons: choices.map((c) => c.label),
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  choices[response]?.apply();
}

/**
 * Home > Usage reporting: shows the current setting and lets the user change it.
 * Returns the renderer's analytics settings that apply afterwards.
 */
export async function showDesktopAdoption(window: BrowserWindow): Promise<DesktopAnalytics> {
  if (dialogOpen) return applyChoice();
  const file = consentFile();
  const state = readAdoptionState(file);
  const detailed = readAdoptionConsent(file)?.detailed ?? false;
  const countsOn = () => enableAdoption(file, { detailed: false });
  const detailedOn = () => enableAdoption(file, { detailed: true });
  const off = () => disableAdoption(file);
  const keep = () => undefined;

  dialogOpen = true;
  try {
    if (!reportingAvailable()) {
      await ask(window, posthogConfig() ? 'Usage reporting is off in this environment (CI, DO_NOT_TRACK, or ONESETUP_ADOPTION_DISABLED).'
        : 'Usage reporting is off. This build has no PostHog project configured.', [{ label: 'Close', apply: keep }]);
    } else if (state === 'off') {
      await ask(window, 'Usage reporting is off.', [
        { label: 'Keep it off', apply: keep },
        { label: 'Turn on usage counts', apply: countsOn },
        { label: 'Turn on counts and detailed usage', apply: detailedOn },
      ]);
    } else if (detailed) {
      await ask(window, 'Onesetup sends usage counts and detailed usage.', [
        { label: 'Keep it', apply: keep },
        { label: 'Only send usage counts', apply: countsOn },
        { label: 'Turn off', apply: off },
      ]);
    } else {
      await ask(window, `Onesetup sends anonymous usage counts${state === 'unset' ? ' (the default)' : ''}.`, [
        { label: 'Keep it', apply: keep },
        { label: 'Also share detailed usage', apply: detailedOn },
        { label: 'Turn off', apply: off },
      ]);
    }
  } finally {
    dialogOpen = false;
  }
  return applyChoice();
}

/**
 * Called by the renderer once it has loaded. On the first launch it creates the installation ID
 * and shows the notice; it reports one `launch` per app run and returns the renderer's analytics settings.
 */
export async function startDesktopAnalytics(window: BrowserWindow): Promise<DesktopAnalytics> {
  if (reportingAvailable() && !dialogOpen) {
    const created = ensureDefaultAdoption(consentFile());
    if (created?.created) {
      dialogOpen = true;
      try {
        const file = consentFile();
        await ask(window, 'Onesetup sends anonymous usage counts to help its maintainers.', [
          { label: 'OK', apply: () => undefined },
          { label: 'Also share detailed usage', apply: () => enableAdoption(file, { detailed: true }) },
          { label: 'Turn off', apply: () => disableAdoption(file) },
        ]);
      } finally {
        dialogOpen = false;
      }
      // Counted as a new installation unless the user turned counts off in the notice.
      const kept = readAdoptionConsent(consentFile());
      if (kept) void reportAdoption(kept, posthogConfig(), 'first-run', app.getVersion(), 'desktop');
    }
  }
  if (!launchReported) {
    launchReported = true;
    reportDesktopAdoption('launch');
  }
  return applyChoice();
}

/**
 * Sends one usage count while counts are on. The ID is created only by {@link startDesktopAnalytics},
 * together with the notice, so nothing is counted before the user has seen it. Re-reads the choice
 * before each report, so turning off applies to the next action.
 */
export function reportDesktopAdoption(feature: AdoptionFeature): void {
  if (!reportingAvailable()) return;
  const consent = readAdoptionConsent(consentFile());
  if (consent) void reportAdoption(consent, posthogConfig(), feature, app.getVersion(), 'desktop');
}
