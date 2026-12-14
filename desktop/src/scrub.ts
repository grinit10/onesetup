/**
 * Removes what must not leave the desktop app in an analytics event: URL properties (the app's
 * `file://` URL contains the install path, often with the user's name) and absolute file paths
 * inside any value, such as error messages and stack traces. Kept free of imports so tests can load it.
 */

const ABSOLUTE_PATH = /(?:file:\/\/\/?)?(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|root|tmp|var|private|Volumes|mnt|opt|Applications)\/)[^\s'"`)\]]*/g;
const URL_KEY = /url|pathname|referr|^\$host$/i;

/** Replaces absolute paths in strings and drops URL-like keys, at any depth. */
export function scrub(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(ABSOLUTE_PATH, '<path>');
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !URL_KEY.test(key)).map(([key, v]) => [key, scrub(v)]));
  }
  return value;
}

type EventLike = { properties: Record<string, unknown>; $set?: Record<string, unknown>; $set_once?: Record<string, unknown> };

/** A `before_send` hook: scrubs an event's properties and person properties; passes null through. */
export function scrubEvent<T extends EventLike>(event: T | null): T | null {
  if (!event) return null;
  return {
    ...event,
    properties: scrub(event.properties) as T['properties'],
    ...(event.$set ? { $set: scrub(event.$set) as T['$set'] } : {}),
    ...(event.$set_once ? { $set_once: scrub(event.$set_once) as T['$set_once'] } : {}),
  };
}
