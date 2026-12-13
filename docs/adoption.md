# Adoption reporting

Onesetup sends adoption events only after you opt in. The desktop app and CLI ask separately and remember either answer. The default is to keep reporting off.

On desktop, the prompt appears on first launch when a collector is configured. You can change your decision under **Home → Usage reporting**. The desktop app reports opt-ins, app launches, setup creation, sync, agent switches, and snapshot restores. Sync and switch previews are excluded.

The first eligible interactive CLI run shows the collector URL and asks whether to share usage. For example, after installing the CLI:

```powershell
$env:ONESETUP_ADOPTION_ENDPOINT = 'https://metrics.example.com/events'
onesetup detect
```

Distributors can set the top-level `adoptionEndpoint` field in the root `package.json` before packaging the CLI or desktop app. This lets users see the prompt without setting an environment variable. An environment variable overrides the package setting for the prompt. Existing consent stays bound to the collector the user accepted.

The CLI skips the prompt during npm installation, in non-interactive runs, in CI, and for help, version, watch, and preview commands. With no configured collector, users can still opt in manually:

```sh
onesetup adoption on https://metrics.example.com/events
onesetup adoption status
onesetup adoption off
```

The first request is sent when you enable reporting. After that, the CLI sends events for selected commands that exit successfully, such as `init`, `sync`, and `switch`. Dry runs, diffs, and automatic handoff capture are excluded. Both apps give each report up to 500 ms and drop it if delivery fails.

## Data collection declaration

| Field | What we collect |
| --- | --- |
| Reporting ID | A random ID generated when you opt in, separate for desktop and CLI. It lets the collector count repeat use. |
| App | Desktop or CLI. |
| Feature | An opt-in or an allowlisted action category, such as desktop launch, sync, or switch. |
| Version and OS | Onesetup's version and the operating system family. |
| Receipt time | The timestamp added by the collector when it receives the event. |
| Approximate country | An optional two-letter country code estimated from the connection IP by the collector's trusted proxy. VPNs and proxies can affect the estimate. |

Reports contain no chat contents, command arguments, account details, repository names or paths, or credentials. The bundled collector's event log omits IP addresses. A reverse proxy may log connection metadata separately.

Existing opted-in users are asked again before their events can be associated with a country. Events without country consent remain eligible for the original adoption counts.

The consent decision is stored in `~/.onesetup/adoption.json` for the CLI and `~/.onesetup/adoption-desktop.json` for desktop. Turning reporting off replaces the reporting ID and collector URL with a decline marker and stops future reports for that app. Previously received events remain with the collector. Turning reporting on again generates a new ID. Set `ONESETUP_ADOPTION_DISABLED=1` to suppress automatic prompts and requests in either app.

## Run the collector

### Cloudflare Workers and D1

The [Cloudflare collector](../deploy/adoption/) runs on Workers Free and stores events in D1. It uses Cloudflare's country metadata for users who accepted country reporting. The Worker does not read or store raw IP addresses and exposes no public report endpoint.

From the repository root, create a D1 database in your Cloudflare account:

```sh
npx wrangler login
npx wrangler d1 create onesetup-adoption
```

Copy the returned database ID into `deploy/adoption/wrangler.jsonc`, then apply the schema and deploy:

```sh
npx wrangler d1 migrations apply ADOPTION_DB --remote --config deploy/adoption/wrangler.jsonc
npx wrangler deploy --config deploy/adoption/wrangler.jsonc
```

Use the deployed `workers.dev` URL plus `/events` as the collector URL. To view reports, run the bundled SQL against D1 with your Cloudflare account:

```sh
npx wrangler d1 execute ADOPTION_DB --remote --config deploy/adoption/wrangler.jsonc --file deploy/adoption/report.sql
```

### Self-host with Node.js

From a source checkout, run:

```sh
npm install
npm run build
node scripts/adoption-collector.mjs serve ./data/adoption.ndjson 8787
```

The collector binds to loopback. For local testing use `http://127.0.0.1:8787/events`. To accept reports from other machines, serve the endpoint through an HTTPS reverse proxy with a request rate limit and keep the log on a private persistent volume. This endpoint accepts public submissions so the resulting metrics are estimates. The collector exposes no reports over HTTP.

To collect country, configure the trusted reverse proxy to perform the country lookup and overwrite or strip any incoming `X-Onesetup-Country` header before forwarding. Forward the proxy's own two-letter country code in that header, and start the collector with `ONESETUP_ADOPTION_PROXY_COUNTRY=1`. Keep direct access to the collector restricted and omit client IP addresses from proxy access logs if you want country-only storage throughout the deployment. With the setting off, the collector ignores the country header.

Run this on the host to see unique reporting IDs by app, plus event and installation counts by feature and country:

```sh
node scripts/adoption-collector.mjs report ./data/adoption.ndjson
```

Treat unique reporting IDs as **opted-in installations**. Someone who opts in on both desktop and CLI contributes one ID to each. Use GitHub release asset downloads and npm package download counts as separate distribution metrics.
