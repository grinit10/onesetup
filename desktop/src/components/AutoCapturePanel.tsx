/**
 * Settings card for Onesetup's automatic handoff-capture hook on the "Continue work" page.
 *
 * Lets the user toggle whether Claude Code and Codex automatically save a task-status note after
 * every answer (stored globally so it works across projects), and offers a one-click "Replace it"
 * recovery button if an existing user hook blocks installation (`--force`).
 */
import { useEffect, useState } from 'react';
import { useLiveRevision } from '../live';
import { track } from '../posthog';
import type { AutoCaptureState } from '../types/ipc';
import { Switch } from './ui';

/** Props accepted by {@link AutoCapturePanel}. */
interface AutoCapturePanelProps {
  /** Active workspace path passed to the IPC calls so sync/status checks have workspace context. */
  workspace: string;
  /** Callback to show a success or error toast banner. */
  notify: (kind: 'success' | 'error', message: string) => void;
  /** Callback invoked after toggling so the parent page reloads handoff/setup status. */
  onChanged: () => Promise<void>;
}

/**
 * Toggle card that reads and updates the global auto-capture hook state.
 *
 * @example
 * ```tsx
 * <AutoCapturePanel workspace={workspace} notify={notify} onChanged={refresh} />
 * ```
 */
export function AutoCapturePanel({ workspace, notify, onChanged }: AutoCapturePanelProps) {
  const [state, setState] = useState<AutoCaptureState | null>(null);
  const [busy, setBusy] = useState(false);
  const revision = useLiveRevision();

  // Load initial hook state whenever the selected workspace changes.
  useEffect(() => {
    void window.onesetupApi
      .getAutoCapture({ workspace })
      .then(setState)
      .catch((err: unknown) => notify('error', err instanceof Error ? err.message : String(err)));
  }, [workspace, notify, revision]);

  /**
   * Enables or disables the auto-capture hook, optionally overwriting a conflicting hook (`force`).
   */
  const update = async (enable: boolean, force = false) => {
    setBusy(true);
    try {
      const next = await window.onesetupApi.setAutoCapture({ workspace, enable, force });
      setState(next);
      track('auto_capture_toggled', { enabled: enable, forced: force });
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
      {/* Surface hook conflicts; if the backend suggests `--force`, offer a one-click replace button. */}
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
