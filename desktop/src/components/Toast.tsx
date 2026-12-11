import { AlertCircle, CheckCircle2, X } from 'lucide-react';

export interface ToastState {
  id: number;
  kind: 'success' | 'error';
  message: string;
}

export function Toast({ toast, onDismiss }: { toast: ToastState | null; onDismiss: () => void }) {
  if (!toast) return null;
  const isErr = toast.kind === 'error';
  return (
    <div
      role={isErr ? 'alert' : 'status'}
      className={`fixed bottom-4 right-4 z-50 flex max-w-md items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs shadow-xl ${
        isErr
          ? 'border-[#E55D5D]/50 bg-[#231418] text-[#F8B4B4]'
          : 'border-[#2EC486]/40 bg-[#13221C] text-[#A7F3D0]'
      }`}
    >
      {isErr ? <AlertCircle className="h-4 w-4 shrink-0 text-[#E55D5D]" /> : <CheckCircle2 className="h-4 w-4 shrink-0 text-[#2EC486]" />}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{toast.message}</span>
      <button type="button" onClick={onDismiss} className="shrink-0 opacity-70 hover:opacity-100" aria-label="Dismiss">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
