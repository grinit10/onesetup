/**
 * @fileoverview "Instructions" (Rules) page for the Onesetup desktop app.
 *
 * Lets the user edit the canonical instructions markdown file (`AGENTS.md`) for
 * either "All projects" (global) or the active project, save it, and push the
 * translated output to every supported agent in one click.
 *
 * An expandable "See what an agent receives" section shows how Onesetup
 * formats those saved instructions for individual clients (Claude Code, Cursor,
 * GitHub Copilot, and Windsurf).
 *
 * @example
 * // Global scope edits ~/.agents/AGENTS.md and shows only the Claude Code preview
 * // (since Cursor, Copilot, and Windsurf only read project-level instructions).
 * // Project scope edits <repo>/AGENTS.md and shows previews for all 4 clients.
 */
import { useEffect, useState } from 'react';
import { More, PageHeader, primaryButton } from '../components/ui';
import type { ActiveScope } from '../types/ipc';
import { globalReaders } from '../words';

/** Props passed to {@link RulesPage}. */
interface RulesPageProps {
  /** Whether the user is editing global ("All projects") or project-level instructions. */
  scope: ActiveScope;
  /** Full path to the canonical instructions file being edited (for example `AGENTS.md`). */
  filePath: string;
  /** True when in project scope and global ("All projects") instructions also apply automatically. */
  hasGlobalRules: boolean;
  /** Saved instructions text currently on disk. */
  initialContent: string;
  /** Rendered instruction previews in each client's native format (from the last saved state). */
  previews: { claude: string; cursor: string; copilot: string; windsurf: string };
  /** Saves the edited instructions to disk and syncs agents; resolves to false when it failed. */
  onSaveAndSync: (content: string) => Promise<boolean>;
  /** Tells the parent navigation shell whether the editor has unsaved changes. */
  onDirtyChange: (dirty: boolean) => void;
}

/** Display labels for each client tab in the "See what an agent receives" preview box. */
const PREVIEWS = { claude: 'Claude Code', cursor: 'Cursor', copilot: 'GitHub Copilot', windsurf: 'Windsurf' } as const;

/** Placeholder text shown inside the editor when the instructions file is empty. */
const EXAMPLE = `Write in plain language, for example:

- Use TypeScript for new files.
- Run the tests before you say that something works.
- Never commit passwords or keys.`;

/**
 * Renders the "Instructions" editor page and per-agent format previews.
 *
 * @param props - Component props; see {@link RulesPageProps}.
 * @returns The instructions editor view.
 */
export function RulesPage({ scope, filePath, hasGlobalRules, initialContent, previews, onSaveAndSync, onDirtyChange }: RulesPageProps) {
  /** Current text in the instructions textarea. */
  const [draft, setDraft] = useState(initialContent);
  /** Which agent's rendered preview is selected in the bottom drawer. */
  const [previewTab, setPreviewTab] = useState<keyof typeof PREVIEWS>('claude');
  /** True while saving and syncing agents. */
  const [saving, setSaving] = useState(false);

  // Replace the draft when switching scope/project or after a save updates `initialContent`.
  useEffect(() => {
    setDraft(initialContent);
  }, [initialContent, filePath]);

  const dirty = draft !== initialContent;
  useEffect(() => {
    onDirtyChange(dirty);
    // Clear the parent dirty indicator on unmount so navigation prompts do not linger.
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  /** Saves the current draft and triggers a sync to all supported agents. */
  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveAndSync(draft);
    } finally {
      setSaving(false);
    }
  };

  // Cursor, Copilot, and Windsurf only read instructions from a project folder, not global scope.
  const shown = scope === 'global' ? (['claude'] as const) : (['claude', 'cursor', 'copilot', 'windsurf'] as const);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Instructions"
        about={
          scope === 'global'
            ? `What your agents should always know and follow, such as your coding style or things they must never do. Used by ${globalReaders('rules')}.`
            : 'What agents should know about this project, such as how to run its tests.'
        }
      >
        <button type="button" disabled={!dirty || saving} onClick={() => void handleSave()} className={primaryButton}>
          {saving ? 'Saving...' : dirty ? 'Save and update agents' : 'Saved'}
        </button>
      </PageHeader>

      {hasGlobalRules && (
        <p className="text-xs text-muted-foreground">Your “All projects” instructions work here too, in {globalReaders('rules')}. You do not need to repeat them for those agents.</p>
      )}

      <div>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          spellCheck={false}
          aria-label="Instructions"
          placeholder={EXAMPLE}
          className="mono h-[calc(100vh-360px)] min-h-72 w-full resize-y rounded-xl border border-border bg-card p-4 text-xs leading-relaxed text-foreground focus:border-primary focus:outline-none"
        />
        <p className="mt-1 break-all text-[11px] text-muted-foreground">Saved in {filePath}</p>
      </div>

      <More title="See what an agent receives" hint="Onesetup writes your saved instructions in each agent's own format.">
        {shown.length > 1 && (
          <div className="mb-3 flex flex-wrap gap-1.5">
            {shown.map((tab) => (
              <button
                key={tab}
                type="button"
                aria-pressed={previewTab === tab}
                onClick={() => setPreviewTab(tab)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${previewTab === tab ? 'border-primary bg-primary/15 text-foreground' : 'border-border text-muted-foreground hover:text-foreground'}`}
              >
                {PREVIEWS[tab]}
              </button>
            ))}
          </div>
        )}
        <pre tabIndex={0} className="mono max-h-96 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-background p-3 text-xs leading-relaxed text-muted-foreground">
          {previews[previewTab]}
        </pre>
      </More>
    </div>
  );
}
