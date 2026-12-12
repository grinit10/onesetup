/**
 * Reusable read-only summary card shown on workspace-scoped pages (MCP servers, Skills, Hooks &
 * Subagents) to remind users which items from their global "All projects" setup are already active
 * in the current repository.
 */
import { secondaryButton } from './ui';

/** What a page for one project shows about the setup for all projects. */
export interface Inherited<T> {
  /** Global items inherited by the active workspace. */
  items: T;
  /** Navigates to the `'global'` ("All projects") scope so the user can edit them. */
  onOpenGlobal: () => void;
}

/** Props accepted by {@link InheritedList}. */
interface InheritedListProps {
  /** For example "skills". */
  kind: string;
  /** Inherited items to display, with optional `"Off"` or `"Also in this project"` badges. */
  items: Array<{ name: string; detail: string; disabled?: boolean; alsoHere?: boolean }>;
  /** The agents that read this kind of thing from the setup for all projects. */
  agents: string;
  /** Callback that switches the app to the global scope for editing. */
  onOpenGlobal: () => void;
}

/**
 * The items from the setup for all projects, which agents use in this project too. They can only be changed there.
 * Renders nothing when `items` is empty.
 *
 * @example
 * ```tsx
 * <InheritedList
 *   kind="skills"
 *   items={[{ name: 'code-review', detail: 'Checklist before PRs' }]}
 *   agents="Antigravity, Claude Code, and Codex"
 *   onOpenGlobal={() => selectScope('global')}
 * />
 * ```
 */
export function InheritedList({ kind, items, agents, onOpenGlobal }: InheritedListProps) {
  if (items.length === 0) return null;
  return (
    <section aria-label={`From All projects: ${kind}`} className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-80">
          <h2 className="text-sm font-semibold text-foreground">Also working here: {items.length} from “All projects”</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            You do not need to copy these {kind}. They work in this project with {agents}.
          </p>
        </div>
        <button type="button" onClick={onOpenGlobal} className={secondaryButton}>
          Edit in All projects
        </button>
      </div>
      <ul tabIndex={0} aria-label={`List of ${kind} from All projects`} className="max-h-96 space-y-1 overflow-y-auto pr-1">
        {items.map((item) => (
          <li key={item.name} className="flex items-center gap-3 rounded-lg bg-background px-3 py-2 text-xs">
            <span className="shrink-0 font-medium text-foreground">{item.name}</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground" title={item.detail}>
              {item.detail}
            </span>
            {item.disabled && <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">Off</span>}
            {item.alsoHere && <span className="shrink-0 rounded-md bg-warning/15 px-2 py-0.5 text-[11px] text-warning">Also in this project</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
