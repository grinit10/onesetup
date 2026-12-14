/**
 * PostHog log export for the Electron main process.
 *
 * A dedicated OpenTelemetry `LoggerProvider` sends only the lines emitted through `log` below to
 * PostHog Logs (OTLP over HTTP). The app's existing `console.*` output is NOT exported.
 *
 * Export runs only while the user has turned on detailed desktop usage (opt-in): `adoption.ts` calls
 * {@link initMainLogs} with the project settings when it is on and {@link stopMainLogs} when it is off.
 * Until then `log` is a no-op. Delivery is batched in the background; nothing here waits on the
 * network except {@link flushLogs} at quit.
 */
import { app } from 'electron';
import { SeverityNumber, type Logger } from '@opentelemetry/api-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs';

type Attributes = Record<string, string | number | boolean>;

let provider: LoggerProvider | null = null;
let logger: Logger | null = null;
/** Lines logged before the user's decision is known, sent only if they opt in. Capped so it cannot grow. */
let early: Array<[string, SeverityNumber, string, Attributes | undefined]> | null = [];

/** Starts the exporter once for an opted-in user. Safe to call again. */
export function initMainLogs(project: { token: string; host: string; id: string }): void {
  if (provider) return;
  try {
    provider = new LoggerProvider({
      resource: resourceFromAttributes({
        'service.name': 'onesetup-desktop-main',
        'service.version': app.getVersion(),
        // The same random reporting ID the desktop's PostHog events use, so logs and events line up.
        'posthog.distinct_id': project.id,
      }),
      processors: [
        new BatchLogRecordProcessor({
          exporter: new OTLPLogExporter({
            url: `${project.host}/i/v1/logs`,
            headers: { Authorization: `Bearer ${project.token}` },
          }),
        }),
      ],
    });
    logger = provider.getLogger('onesetup-desktop-main');
    for (const line of early ?? []) emit(...line);
    early = null;
  } catch (err) {
    // Log export must never stop the app from starting.
    console.error('PostHog log export could not start:', err);
    provider = null;
    logger = null;
  }
}

function emit(severityText: string, severityNumber: SeverityNumber, body: string, attributes?: Attributes): void {
  if (!logger) {
    if (early && early.length < 20) early.push([severityText, severityNumber, body, attributes]);
    return;
  }
  try {
    logger.emit({ severityText, severityNumber, body, attributes });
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

/** Sends any buffered lines, waiting at most `timeoutMs`, and stops exporting. */
export async function flushLogs(timeoutMs = 2000): Promise<void> {
  const p = provider;
  provider = null;
  logger = null;
  if (!p) return;
  try {
    await Promise.race([p.shutdown(), new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
  } catch {
    // Delivery is best effort.
  }
}

/** Stops exporting after an opt-out (or when no project is configured) and forgets any early lines. */
export async function stopMainLogs(): Promise<void> {
  early = null;
  await flushLogs();
}
