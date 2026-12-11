import { Globe } from 'lucide-react';

/** What a workspace page shows about the global setup. */
export interface Inherited<T> {
  items: T;
  onOpenGlobal: () => void;
}

interface InheritedListProps {
  /** For example "skills". */
  kind: string;
  items: Array<{ name: string; detail: string; disabled?: boolean; alsoHere?: boolean }>;
  /** The agents that read this kind of thing from the global setup. */
  agents: string;
  onOpenGlobal: () => void;
}

/** The global items that agents use in this repository too. Read-only, because they belong to the global setup. */
export function InheritedList({ kind, items, agents, onOpenGlobal }: InheritedListProps) {
  if (items.length === 0) return null;
  return (
    <section aria-label={`Global ${kind}`} className="rounded-xl border border-[#242C38] bg-[#151A22] p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-[#E6ECF4]">
            <Globe className="h-4 w-4 text-[#4F8BFF]" />
            From your global setup ({items.length})
          </h3>
          <p className="mt-0.5 text-xs text-[#8B97A8]">
            These {kind} also work in this repository, without a copy here. Agents that can read them: {agents}.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenGlobal}
          className="rounded-lg border border-[#242C38] px-2.5 py-1 text-xs font-medium text-[#E6ECF4] hover:border-[#4F8BFF]"
        >
          Edit in Global
        </button>
      </div>
      <ul tabIndex={0} aria-label={`Global ${kind} list`} className="max-h-96 space-y-1 overflow-y-auto pr-1">
        {items.map((item) => (
          <li key={item.name} className="flex items-center gap-3 rounded-lg bg-[#0E1116] px-3 py-2 text-xs">
            <span className="shrink-0 font-medium text-[#E6ECF4]">{item.name}</span>
            <span className="min-w-0 flex-1 truncate text-[#8B97A8]" title={item.detail}>
              {item.detail}
            </span>
            {item.disabled && <span className="shrink-0 rounded bg-[#242C38] px-2 py-0.5 text-[10px] text-[#8B97A8]">disabled</span>}
            {item.alsoHere && (
              <span className="shrink-0 rounded bg-[#E5A93C]/15 px-2 py-0.5 text-[10px] text-[#E5A93C]">also in this repository</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
