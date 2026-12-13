/**
 * Self-hosted adoption collector. Serve mode accepts validated events over a
 * loopback HTTP endpoint and appends them to a private NDJSON file. Report
 * mode reads that file locally and counts unique IDs, feature use, and
 * approximate countries supplied by a trusted proxy for opted-in events.
 *
 * Build Onesetup first to make the shared event validator available in dist/.
 * See docs/adoption.md for hosting and report commands.
 */
import { Buffer } from 'node:buffer';
import { appendFileSync, createReadStream, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { isAdoptionEvent } from '../dist/core/adoption.js';

const [mode, log, port = '8787'] = process.argv.slice(2);
const acceptProxyCountry = process.env.ONESETUP_ADOPTION_PROXY_COUNTRY === '1';
if (!log || !['serve', 'report'].includes(mode)) {
  throw new Error('Usage: node scripts/adoption-collector.mjs serve <log> [port] | report <log>');
}

if (mode === 'report') {
  const installations = new Set();
  const features = new Map();
  const installationsBySurface = { cli: new Set(), desktop: new Set() };
  const countries = new Map();
  const lines = createInterface({ input: createReadStream(log), crlfDelay: Infinity });
  for await (const line of lines) {
    const { event, country } = JSON.parse(line);
    if (!isAdoptionEvent(event)) continue;
    installations.add(event.id);
    installationsBySurface[event.surface ?? 'cli'].add(event.id);
    if (event.countryConsent && typeof country === 'string' && /^[A-Z]{2}$/.test(country)) {
      const totals = countries.get(country) ?? { events: 0, installations: new Set() };
      totals.events += 1;
      totals.installations.add(event.id);
      countries.set(country, totals);
    }
    if (event.feature === 'first-run') continue;
    const feature = features.get(event.feature) ?? { runs: 0, installations: new Set() };
    feature.runs += 1;
    feature.installations.add(event.id);
    features.set(event.feature, feature);
  }
  console.log(JSON.stringify({
    reportingInstallations: installations.size,
    installationsBySurface: {
      cli: installationsBySurface.cli.size,
      desktop: installationsBySurface.desktop.size,
    },
    countries: Object.fromEntries([...countries].sort(([a], [b]) => a.localeCompare(b))
      .map(([code, totals]) => [code, { events: totals.events, installations: totals.installations.size }])),
    features: Object.fromEntries([...features].sort(([a], [b]) => a.localeCompare(b))
      .map(([name, totals]) => [name, { runs: totals.runs, installations: totals.installations.size }])),
  }, null, 2));
} else {
  mkdirSync(dirname(log), { recursive: true });
  const server = createServer({ requestTimeout: 5000, connectionsCheckingInterval: 1000 }, async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/events') return res.writeHead(404).end();
    if (req.headers['content-type'] !== 'application/json') return res.writeHead(415).end();
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > 1024) return res.writeHead(413, { Connection: 'close' }).end();
        chunks.push(chunk);
      }
      let event;
      try {
        event = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return res.writeHead(400).end();
      }
      if (!isAdoptionEvent(event)) return res.writeHead(400).end();
      const country = req.headers['x-onesetup-country'];
      const useCountry = acceptProxyCountry && event.countryConsent && typeof country === 'string'
        && /^[A-Z]{2}$/.test(country) && !['XX', 'ZZ'].includes(country);
      appendFileSync(log, JSON.stringify({
        receivedAt: new Date().toISOString(), event, ...(useCountry ? { country } : {}),
      }) + '\n', { mode: 0o600 });
      return res.writeHead(204).end();
    } catch {
      return res.writeHead(503).end();
    }
  });
  server.listen(Number(port), '127.0.0.1', () => {
    console.log(`Collector listening at http://127.0.0.1:${server.address().port}/events`);
  });
}
