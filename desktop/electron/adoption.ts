/** Keeps desktop consent and outbound reporting in Electron's main process. */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { app, dialog, type BrowserWindow } from 'electron';
import {
  ADOPTION_DECLARATION, adoptionEndpoint, disableAdoption, enableAdoption,
  getAdoptionConsentPath, getPackagedAdoptionEndpoint, readAdoptionConsent, reportAdoption,
  type AdoptionFeature,
} from 'onesetup';

let dialogOpen = false;

function reportingAvailable(): boolean {
  return !process.env.CI && process.env.ONESETUP_ADOPTION_DISABLED !== '1'
    && !process.argv.includes('--smoke-test') && (app.isPackaged || Boolean(process.env.ONESETUP_ADOPTION_ENDPOINT));
}

function configuredEndpoint(): string | undefined {
  const configured = process.env.ONESETUP_ADOPTION_ENDPOINT || getPackagedAdoptionEndpoint();
  try {
    if (configured) return adoptionEndpoint(configured);
  } catch {
    return undefined;
  }
}

/** Offers opt-in at first launch and lets users review or revoke it from Home. */
export async function showDesktopAdoption(window: BrowserWindow, onboarding = false): Promise<void> {
  const file = getAdoptionConsentPath(homedir(), 'desktop');
  const consent = readAdoptionConsent(file);
  const needsUpdate = Boolean(consent && !consent.country);
  if (dialogOpen || (onboarding && (!reportingAvailable() || (existsSync(file) && !needsUpdate)))) return;
  const endpoint = consent?.endpoint ?? (reportingAvailable() ? configuredEndpoint() : undefined);
  if (onboarding && !endpoint) return;

  dialogOpen = true;
  try {
    const status = needsUpdate ? `Continue sharing desktop usage with ${endpoint}?`
      : consent ? `Desktop reporting is enabled for ${consent.endpoint}.`
      : endpoint ? `Share desktop usage with ${endpoint}?` : 'Desktop reporting is off. No collector is available in this run.';
    const buttons = needsUpdate ? ['Turn off', 'Continue sharing']
      : consent ? ['Keep enabled', 'Turn off'] : endpoint ? ['Keep off', 'Share usage'] : ['Close'];
    const { response } = await dialog.showMessageBox(window, {
      type: 'info',
      title: 'Onesetup usage reporting',
      message: status,
      detail: `${ADOPTION_DECLARATION}\n\nDesktop and CLI consent are separate. Change desktop consent any time from Home. Turning it off stops future reports. The collector retains events it already received.`,
      buttons,
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (needsUpdate && endpoint) {
      if (response === 1) enableAdoption(file, endpoint);
      else disableAdoption(file);
    } else if (consent && response === 1) disableAdoption(file);
    else if (!consent && endpoint && response === 1) {
      const enabled = enableAdoption(file, endpoint, !onboarding);
      await reportAdoption(enabled, 'first-run', app.getVersion(), 'desktop');
    } else if (onboarding) {
      disableAdoption(file, false);
    }
  } finally {
    dialogOpen = false;
  }
}

/** Re-reads consent before each report so opt-out applies to subsequent actions. */
export function reportDesktopAdoption(feature: AdoptionFeature): void {
  if (!reportingAvailable()) return;
  const consent = readAdoptionConsent(getAdoptionConsentPath(homedir(), 'desktop'));
  if (consent) void reportAdoption(consent, feature, app.getVersion(), 'desktop');
}
