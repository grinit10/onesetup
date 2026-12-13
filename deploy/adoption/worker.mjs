/* global Response, TextDecoder, URL */
import { isAdoptionEvent } from '../../src/core/adoption-event.ts';

/** Reads at most 1 KiB, even when a request omits Content-Length. */
async function readEvent(request) {
  const reader = request.body?.getReader();
  if (!reader) return { status: 400 };
  const bytes = new Uint8Array(1024);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > bytes.length) {
        await reader.cancel();
        return { status: 413 };
      }
      bytes.set(value, size);
      size += value.length;
    }
    const event = JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)));
    return isAdoptionEvent(event) ? { event } : { status: 400 };
  } catch {
    return { status: 400 };
  } finally {
    reader.releaseLock();
  }
}

export default {
  async fetch(request, env) {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/events') {
      return new Response(null, { status: 404 });
    }
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
      return new Response(null, { status: 415 });
    }
    const { event, status } = await readEvent(request);
    if (!event) return new Response(null, { status });

    // Cloudflare supplies this metadata. Country headers from the client are ignored.
    const code = request.cf?.country;
    const country = event.countryConsent && typeof code === 'string'
      && /^[A-Z]{2}$/.test(code) && code !== 'XX' && code !== 'ZZ' ? code : null;
    try {
      await env.ADOPTION_DB.prepare(
        'INSERT INTO adoption_events (received_at, reporting_id, surface, feature, version, platform, country) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(new Date().toISOString(), event.id, event.surface ?? 'cli', event.feature, event.version, event.platform, country).run();
    } catch {
      return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 204 });
  },
};
