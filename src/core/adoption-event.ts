const features = ['first-run', 'launch', 'init', 'sync', 'check', 'switch', 'handoff', 'restore', 'doctor', 'audit', 'detect', 'memory'] as const;
export type AdoptionFeature = typeof features[number];
export type Surface = 'cli' | 'desktop';
/** The fields an adoption report may carry. Anything else is refused before sending. */
export type AdoptionEvent = { id: string; feature: AdoptionFeature; version: string; platform: string; surface: Surface };

/** Validates exact field names and bounded values before an event is sent. */
export function isAdoptionEvent(value: unknown): value is AdoptionEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { id, feature, version, platform, surface } = value as Partial<AdoptionEvent>;
  return Object.keys(value).length === 5
    && (surface === 'cli' || surface === 'desktop')
    && typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
    && feature !== undefined && features.includes(feature)
    && typeof version === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-[a-z0-9.-]{1,32})?$/i.test(version)
    && typeof platform === 'string' && ['win32', 'darwin', 'linux', 'other'].includes(platform);
}
