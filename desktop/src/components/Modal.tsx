import { useEffect, useId, useRef, type ReactNode } from 'react';

/** A modal dialog. The browser's own element keeps focus inside, closes on Escape, and returns focus afterwards. */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="m-auto w-full max-w-lg overscroll-contain rounded-xl border border-border bg-card p-5 text-foreground shadow-lg backdrop:bg-black/70"
    >
      <h3 id={titleId} className="mb-4 text-sm font-semibold text-foreground">
        {title}
      </h3>
      {children}
    </dialog>
  );
}
