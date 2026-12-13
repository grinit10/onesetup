const features = ['first-run', 'launch', 'init', 'sync', 'check', 'switch', 'handoff', 'restore', 'doctor', 'audit', 'detect', 'memory'] as const;
export type AdoptionFeature = typeof features[number];
export type Surface = 'cli' | 'desktop';
/** Wire format. The collector adds a receipt timestamp after validation. */
export type AdoptionEvent = { id: string; feature: AdoptionFeature; version: string; platform: string; surface?: Surface; countryConsent?: true };

/** Validates exact field names and bounded values before sending or storing an event. */
export function isAdoptionEvent(value: unknown): value is AdoptionEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { id, feature, version, platform, surface, countryConsent } = value as Partial<AdoptionEvent>;
  return Object.keys(value).length === 4 + Number(surface !== undefined) + Number(countryConsent !== undefined)
    && (surface === undefined || surface === 'cli' || surface === 'desktop')
    && (countryConsent === undefined || countryConsent === true)
    && typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
    && feature !== undefined && features.includes(feature)
    && typeof version === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[a-z0-9.-]{1,32})?$/i.test(version)
    && typeof platform === 'string' && ['win32', 'darwin', 'linux', 'other'].includes(platform);
}
