import { useEffect, useState } from 'react';
import type { AutoCaptureState } from '../types/ipc';
import { Switch } from './ui';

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
      notify('success', enable ? 'Turned on. If you use Codex, run /hooks there once to approve it.' : 'Turned off.');
      await onChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const enabled = state?.enabled ?? false;
  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-foreground">Always keep a note ready</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            After every answer in Claude Code or Codex, Onesetup saves where the task stands, so you can switch even after a sudden limit. It works in all your projects and
            never replaces a note you wrote. Turning this on or off also updates your agents with your “All projects” setup.
          </p>
        </div>
        <Switch label="Always keep a note ready" checked={enabled} disabled={busy || state === null} onChange={(next) => void update(next)} />
      </div>
      {state?.problems.map((p) => (
        <div key={p} className="mt-2 flex flex-wrap items-center gap-2 text-xs text-warning">
          <span className="min-w-0 flex-1 break-words">{p}</span>
          {p.includes('--force') && (
            <button type="button" disabled={busy} onClick={() => void update(true, true)} className="rounded-md bg-warning/20 px-2.5 py-1 font-semibold hover:bg-warning/30">
              Replace it
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
