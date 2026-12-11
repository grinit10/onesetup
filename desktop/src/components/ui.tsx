import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

const BUTTON = 'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition disabled:opacity-40';
export const primaryButton = `${BUTTON} bg-primary text-primary-foreground shadow-sm hover:bg-primary-hover`;
export const secondaryButton = `${BUTTON} border border-border bg-card text-foreground shadow-sm hover:bg-accent`;
export const card = 'rounded-xl border border-border bg-card p-4';

/** What a page is for, in plain words, with its main action on the right. */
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

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-border bg-card p-6 text-center text-sm text-muted-foreground">{children}</p>;
}

interface SwitchProps {
  checked: boolean;
  label: string;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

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

/** Something most people do not need, closed until they ask for it. */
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
