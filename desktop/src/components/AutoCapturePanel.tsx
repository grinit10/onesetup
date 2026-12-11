import { useEffect, useState } from 'react';
import type { AutoCaptureState } from '../types/ipc';

interface AutoCapturePanelProps {
  workspace: string;
  notify: (kind: 'success' | 'error', message: string) => void;
  onChanged: () => Promise<void>;
}

export function AutoCapturePanel({ workspace, notify, onChanged }: AutoCapturePanelProps) {
  const [state, setState] = useState<AutoCaptureState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void window.onesetupApi
      .getAutoCapture({ workspace })
      .then(setState)
      .catch((err: unknown) => notify('error', err instanceof Error ? err.message : String(err)));
  }, [workspace, notify]);

  const update = async (enable: boolean, force = false) => {
    setBusy(true);
    try {
      const next = await window.onesetupApi.setAutoCapture({ workspace, enable, force });
      setState(next);
      notify('success', enable ? 'Automatic capture is on. In Codex, run /hooks once to approve the new hook.' : 'Automatic capture is off.');
      await onChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const enabled = state?.enabled ?? false;
  return (
    <section className="rounded-xl border border-[#242C38] bg-[#151A22] p-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-[#E6ECF4]">Automatic capture</h3>
          <p className="mt-1 text-xs text-[#8B97A8]">
            Keeps the note up to date after every answer in Claude Code and Codex, in all your repositories, so it is ready when a limit hits. It never replaces a note
            you wrote or edited. Turning it on or off also syncs your global setup.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Automatic capture"
          disabled={busy || state === null}
          onClick={() => void update(!enabled)}
          className={`shrink-0 rounded-lg border px-3 py-1.5 text-xs font-medium transition disabled:opacity-40 ${
            enabled ? 'border-[#2EC486]/40 bg-[#2EC486]/15 text-[#2EC486]' : 'border-[#242C38] bg-[#0E1116] text-[#8B97A8] hover:text-[#E6ECF4]'
          }`}
        >
          {busy ? 'Saving...' : enabled ? 'On' : 'Off'}
        </button>
      </div>
      {state?.problems.map((p) => (
        <div key={p} className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[#E5A93C]">
          <span className="min-w-0 flex-1 break-words">{p}</span>
          {p.includes('--force') && (
            <button type="button" disabled={busy} onClick={() => void update(true, true)} className="rounded-md bg-[#E5A93C]/20 px-2.5 py-1 font-semibold hover:bg-[#E5A93C]/30">
              Replace it
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
