/**
 * Shared Tailwind class presets and small UI building blocks (`PageHeader`, `EmptyState`, `Switch`,
 * `More`) used across all desktop pages so spacing, buttons, and accessible controls look and behave
 * consistently.
 */
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

/** Shared base layout and disabled styling for action buttons. */
const BUTTON = 'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition disabled:opacity-40';

/** Tailwind class string for high-emphasis primary action buttons (for example "Save" or "Update agents"). */
export const primaryButton = `${BUTTON} bg-primary text-primary-foreground shadow-sm hover:bg-primary-hover`;

/** Tailwind class string for bordered secondary buttons (for example "Refresh" or "Edit in All projects"). */
export const secondaryButton = `${BUTTON} border border-border bg-card text-foreground shadow-sm hover:bg-accent`;

/** Tailwind class string for standard bordered content cards. */
export const card = 'rounded-xl border border-border bg-card p-4';

/**
 * What a page is for, in plain words, with its main action on the right.
 *
 * @param props.title - Page heading.
 * @param props.about - Short plain-English explanation (can include inline JSX like `<code>`).
 * @param props.children - Optional primary/secondary action buttons aligned to the right.
 *
 * @example
 * ```tsx
 * <PageHeader title="MCP servers" about="Connect external tools to your agents.">
 *   <button type="button" className={primaryButton}>Add server</button>
 * </PageHeader>
 * ```
 */
export function PageHeader({ title, about, children }: { title: string; about: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0 max-w-3xl flex-1 basis-96">
        <h1 className="text-lg font-semibold text-foreground">{title}</h1>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{about}</p>
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/**
 * Dashed placeholder box shown when a list (such as skills, hooks, or backups) has no items yet.
 *
 * @param props.children - Friendly explanation and optional next step.
 */
export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-border bg-card p-6 text-center text-sm text-muted-foreground">{children}</p>;
}

/** Props accepted by {@link Switch}. */
interface SwitchProps {
  /** Whether the toggle is currently on. */
  checked: boolean;
  /** Accessible name announced by screen readers (`aria-label`). */
  label: string;
  /** Disables interaction and dims the control while an update is in progress. */
  disabled?: boolean;
  /** Called with the negated boolean when the user clicks the switch. */
  onChange: (checked: boolean) => void;
}

/**
 * Accessible on/off toggle button using `role="switch"` and `aria-checked`.
 *
 * @example
 * ```tsx
 * <Switch label="Enable server" checked={enabled} onChange={(next) => toggle(next)} />
 * ```
 */
export function Switch({ checked, label, disabled = false, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex shrink-0 items-center gap-2 rounded-lg p-1 text-xs font-medium text-foreground disabled:opacity-40"
    >
      <span aria-hidden="true">{checked ? 'On' : 'Off'}</span>
      <span aria-hidden="true" className={`flex h-5 w-9 items-center rounded-full p-0.5 ${checked ? 'justify-end bg-success' : 'justify-start bg-muted-foreground'}`}>
        <span className="h-4 w-4 rounded-full bg-background" />
      </span>
    </button>
  );
}

/**
 * Something most people do not need, closed until they ask for it.
 * Wraps a native `<details>` disclosure section with a rotating chevron indicator.
 *
 * @param props.title - Summary title shown while collapsed.
 * @param props.hint - Short subtitle explaining what is inside.
 * @param props.children - Advanced options or diagnostic details revealed when expanded.
 *
 * @example
 * ```tsx
 * <More title="Advanced details" hint="Watcher log and file paths">
 *   <pre>{logText}</pre>
 * </More>
 * ```
 */
export function More({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <details className="group rounded-xl border border-border bg-card">
      <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-xl p-4 hover:bg-accent">
        <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground transition group-open:rotate-90" />
        <span>
          <span className="block text-sm font-semibold text-foreground">{title}</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>
        </span>
      </summary>
      <div className="border-t border-border/30 p-4">{children}</div>
    </details>
  );
}
