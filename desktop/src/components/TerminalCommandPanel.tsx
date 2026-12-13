/**
 * Optional card allowing users of the packaged desktop app to install or remove the `onesetup`
 * terminal command on their user `PATH` without administrator rights.
 *
 * In development builds, `getTerminalCommand()` returns `null`, so this panel renders nothing. If
 * an external `onesetup` installation already exists (e.g., via `npm install -g`), it leaves that
 * copy untouched and informs the user where it lives.
 */
import { useEffect, useState } from 'react';
import posthog from 'posthog-js';
import type { TerminalCommandStatus } from '../types/ipc';
import { card, secondaryButton } from './ui';

/**
 * Displays install/remove controls for the bundled `onesetup` CLI shim when running in a packaged
 * desktop build.
 *
 * @param props.notify - Callback to show a success or error toast banner.
 *
 * @example
 * ```tsx
 * <TerminalCommandPanel notify={notify} />
 * ```
 */
export function TerminalCommandPanel({ notify }: { notify: (kind: 'success' | 'error', message: string) => void }) {
  const [status, setStatus] = useState<TerminalCommandStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void window.onesetupApi
      .getTerminalCommand()
      .then(setStatus)
      .catch((err: unknown) => notify('error', err instanceof Error ? err.message : String(err)));
  }, [notify]);

  // Development builds return `null`, so hide the panel completely.
  if (!status) return null;
  const { installed, other } = status;

  /** Executes an install/remove IPC call and updates the displayed status. */
  const run = async (work: () => Promise<TerminalCommandStatus>, done: string) => {
    setBusy(true);
    try {
      setStatus(await work());
      posthog.capture('terminal_command_toggled', { installed: !installed });
      notify('success', done);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-foreground">Use Onesetup in a terminal (optional)</h2>
          <p className="mt-1 break-words text-xs leading-relaxed text-muted-foreground">
            {other ? (
              <>
                The <code className="text-foreground">onesetup</code> command is already installed at <code className="text-foreground">{other}</code>. This app leaves that copy alone.
              </>
            ) : installed ? (
              <>
                The <code className="text-foreground">onesetup</code> command, version {installed}, is ready in new terminals. It is updated together with this app.
              </>
            ) : (
              <>
                Adds the <code className="text-foreground">onesetup</code> command. You do not need administrator rights. It puts one entry in{' '}
                <code className="text-foreground">{status.pathSetting}</code>, which you can remove here. Hooks, and opening agents from the terminal, need Node.js 20 or later.
              </>
            )}
          </p>
        </div>
        {installed && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => window.onesetupApi.removeTerminalCommand(), 'Removed the onesetup command.')}
            className={secondaryButton}
          >
            Remove command
          </button>
        )}
        {!installed && !other && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => window.onesetupApi.installTerminalCommand(), 'Installed. Open a new terminal and run "onesetup --help".')}
            className={secondaryButton}
          >
            Install command
          </button>
        )}
      </div>
    </section>
  );
}
