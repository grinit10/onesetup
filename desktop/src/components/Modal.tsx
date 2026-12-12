/**
 * Accessible modal dialog built on top of the native HTML `<dialog>` element.
 *
 * Uses `showModal()` on mount so the browser automatically traps keyboard focus inside the dialog,
 * dims the background via `::backdrop`, and restores focus to the trigger button when closed.
 */
import { useEffect, useId, useRef, type ReactNode } from 'react';

/**
 * A modal dialog. The browser's own element keeps focus inside, closes on Escape, and returns focus afterwards.
 *
 * @param props.title - Heading displayed at the top of the dialog and wired to `aria-labelledby`.
 * @param props.onClose - Called when the user presses Escape so React state unmounts or hides the modal.
 * @param props.children - Form fields, message, and action buttons rendered inside the dialog.
 *
 * @example
 * ```tsx
 * {open && (
 *   <Modal title="Add MCP server" onClose={() => setOpen(false)}>
 *     <ServerForm />
 *   </Modal>
 * )}
 * ```
 */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    // Guard against React StrictMode double-mounting calling showModal() on an already-open dialog.
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        // Let React control unmounting via `onClose` instead of the browser closing the element directly.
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
