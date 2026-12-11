import { useEffect, useState } from 'react';
import type { TerminalCommandStatus } from '../types/ipc';

const HIDE_OFFER_KEY = 'onesetup.desktop.hideTerminalOffer';

interface TerminalCommandPanelProps {
  /** Show it only while there is something to install, and let it be dismissed. */
  offer?: boolean;
  notify: (kind: 'success' | 'error', message: string) => void;
}

export function TerminalCommandPanel({ offer = false, notify }: TerminalCommandPanelProps) {
  const [status, setStatus] = useState<TerminalCommandStatus | null>(null);
  const [hidden, setHidden] = useState(() => offer && localStorage.getItem(HIDE_OFFER_KEY) !== null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void window.onesetupApi
      .getTerminalCommand()
      .then(setStatus)
      .catch((err: unknown) => notify('error', err instanceof Error ? err.message : String(err)));
  }, [notify]);

  if (!status || hidden) return null;
  const { installed, other } = status;
  if (offer && (installed || other)) return null;

  const run = async (work: () => Promise<TerminalCommandStatus>, done: string) => {
    setBusy(true);
    try {
      setStatus(await work());
      notify('success', done);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={`rounded-xl border border-[#242C38] bg-[#151A22] p-4 ${offer ? 'mb-5' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-[#E6ECF4]">
            The <code>onesetup</code> command
          </h3>
          <p className="mt-1 break-words text-xs text-[#8B97A8]">
            {other ? (
              <>
                Already installed at <code className="text-[#E6ECF4]">{other}</code>. Your terminal uses that copy, and this app leaves it alone.
              </>
            ) : installed ? (
              <>Version {installed} is ready in new terminals, and is updated together with this app.</>
            ) : (
              <>
                Use Onesetup in your terminal too, without administrator rights. This adds one entry to <code className="text-[#E6ECF4]">{status.pathSetting}</code>, which you can remove
                here. Hooks, and opening agents from the terminal, need Node.js 20 or later.
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {offer && (
            <button
              type="button"
              onClick={() => {
                localStorage.setItem(HIDE_OFFER_KEY, '1');
                setHidden(true);
              }}
              className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#8B97A8] hover:text-[#E6ECF4]"
            >
              Not now
            </button>
          )}
          {installed && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(() => window.onesetupApi.removeTerminalCommand(), 'Removed the onesetup command.')}
              className="rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs font-medium text-[#8B97A8] hover:text-[#E6ECF4] disabled:opacity-40"
            >
              Remove command
            </button>
          )}
          {!installed && !other && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(() => window.onesetupApi.installTerminalCommand(), 'Installed. Open a new terminal and run "onesetup --help".')}
              className="rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-40"
            >
              Install command
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
