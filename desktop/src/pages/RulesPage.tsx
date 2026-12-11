import { useEffect, useState } from 'react';
import { More, PageHeader, primaryButton } from '../components/ui';
import type { ActiveScope } from '../types/ipc';
import { globalReaders } from '../words';

interface RulesPageProps {
  scope: ActiveScope;
  filePath: string;
  /** The project also gets the instructions for all projects. */
  hasGlobalRules: boolean;
  initialContent: string;
  previews: { claude: string; cursor: string; copilot: string; windsurf: string };
  onSaveAndSync: (content: string) => Promise<boolean>;
  onDirtyChange: (dirty: boolean) => void;
}

const PREVIEWS = { claude: 'Claude Code', cursor: 'Cursor', copilot: 'GitHub Copilot', windsurf: 'Windsurf' } as const;
const EXAMPLE = `Write in plain language, for example:

- Use TypeScript for new files.
- Run the tests before you say that something works.
- Never commit passwords or keys.`;

export function RulesPage({ scope, filePath, hasGlobalRules, initialContent, previews, onSaveAndSync, onDirtyChange }: RulesPageProps) {
  const [draft, setDraft] = useState(initialContent);
  const [previewTab, setPreviewTab] = useState<keyof typeof PREVIEWS>('claude');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(initialContent);
  }, [initialContent, filePath]);

  const dirty = draft !== initialContent;
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveAndSync(draft);
    } finally {
      setSaving(false);
    }
  };

  // Cursor, Copilot, and Windsurf only get instructions from a project.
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
