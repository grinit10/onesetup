/**
 * Floating bottom-right notification banner for action results (`success`) and failures (`error`).
 *
 * Uses `role="alert"` for errors (so screen readers announce failures immediately) and `role="status"`
 * for success messages. Remains visible until the user clicks Dismiss or another notification
 * replaces it.
 */
import { AlertCircle, CheckCircle2, X } from 'lucide-react';

/** Payload describing the currently visible toast message. */
export interface ToastState {
  /** Timestamp-based identifier distinguishing successive notifications. */
  id: number;
  /** Visual style and ARIA live-region role (`'error'` uses `alert`, `'success'` uses `status`). */
  kind: 'success' | 'error';
  /** Plain-language message text shown inside the toast. */
  message: string;
}

/**
 * Renders a dismissible status/error toast in the bottom-right corner, or `null` when cleared.
 *
 * @param props.toast - Current toast state, or `null` when hidden.
 * @param props.onDismiss - Called when the user clicks the close button.
 *
 * @example
 * ```tsx
 * <Toast toast={{ id: 1, kind: 'success', message: 'Saved.' }} onDismiss={() => setToast(null)} />
 * ```
 */
export function Toast({ toast, onDismiss }: { toast: ToastState | null; onDismiss: () => void }) {
  if (!toast) return null;
  const isErr = toast.kind === 'error';
  return (
    <div
      role={isErr ? 'alert' : 'status'}
      className={`fixed bottom-4 right-4 z-50 flex max-w-md items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs shadow-lg ${
        isErr
          ? 'border-destructive/50 bg-card text-destructive'
          : 'border-success/40 bg-card text-success'
      }`}
    >
      {isErr ? <AlertCircle className="h-4 w-4 shrink-0 text-destructive" /> : <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{toast.message}</span>
      <button type="button" onClick={onDismiss} className="shrink-0 opacity-70 hover:opacity-100" aria-label="Dismiss">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
