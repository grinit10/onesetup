/**
 * PostHog log export for the Electron main process.
 *
 * A dedicated OpenTelemetry `LoggerProvider` sends only the lines emitted through `log` below to
 * PostHog Logs (OTLP over HTTP). The app's existing `console.*` output is NOT exported.
 *
 * Config is read optionally from the same env names the renderer uses. Unpackaged runs also load
 * `desktop/.env`. A missing token never breaks the app: it warns (outside production) and no-ops.
 * Delivery is batched in the background; nothing here waits on the network except `flushLogs()` at quit.
 */
import { app } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SeverityNumber, type Logger } from '@opentelemetry/api-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs';

type Attributes = Record<string, string | number | boolean>;

let provider: LoggerProvider | null = null;
let logger: Logger | null = null;

/** Starts the exporter once. Safe to call when PostHog is not configured. */
export function initMainLogs(): void {
  if (provider) return;
  try {
    if (!app.isPackaged) {
      try {
        process.loadEnvFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.env'));
      } catch {
        // No .env file: fall through to whatever is already in the environment.
      }
    }
    const token = process.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN;
    const host = process.env.VITE_PUBLIC_POSTHOG_HOST;
    const missing = [
      !token && 'VITE_PUBLIC_POSTHOG_PROJECT_TOKEN',
      !host && 'VITE_PUBLIC_POSTHOG_HOST',
    ].filter(Boolean) as string[];
    if (missing.length > 0 || !token || !host) {
      if (!app.isPackaged) {
        for (const name of missing) {
          console.warn(
            `${name} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${name} is configured`
          );
        }
      }
      return;
    }

    provider = new LoggerProvider({
      resource: resourceFromAttributes({
        'service.name': 'onesetup-desktop-main',
        'service.version': app.getVersion(),
      }),
      processors: [
        new BatchLogRecordProcessor({
          exporter: new OTLPLogExporter({
            url: `${host.replace(/\/+$/, '')}/i/v1/logs`,
            headers: { Authorization: `Bearer ${token}` },
          }),
        }),
      ],
    });
    logger = provider.getLogger('onesetup-desktop-main');
  } catch (err) {
    // Log export must never stop the app from starting.
    console.error('PostHog log export could not start:', err);
    provider = null;
    logger = null;
  }
}

function emit(severityText: string, severityNumber: SeverityNumber, body: string, attributes?: Attributes): void {
  try {
    logger?.emit({ severityText, severityNumber, body, attributes });
  } catch {
    // Never let logging affect app behaviour.
  }
}

/** Purpose-written log lines for the desktop app. Do not pass secrets, file paths, or user content. */
export const log = {
  info: (body: string, attributes?: Attributes) => emit('info', SeverityNumber.INFO, body, attributes),
  warn: (body: string, attributes?: Attributes) => emit('warn', SeverityNumber.WARN, body, attributes),
  error: (body: string, attributes?: Attributes) => emit('error', SeverityNumber.ERROR, body, attributes),
};

/** Sends any buffered lines, waiting at most `timeoutMs`. Call only at shutdown. */
export async function flushLogs(timeoutMs = 2000): Promise<void> {
  const p = provider;
  if (!p) return;
  provider = null;
  logger = null;
  try {
    await Promise.race([p.shutdown(), new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
  } catch {
    // Delivery is best effort.
  }
}
