import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import type { ActiveScope } from '../types/ipc';

interface RulesPageProps {
  scope: ActiveScope;
  filePath: string;
  /** The repository also gets the rules of the global setup. */
  hasGlobalRules: boolean;
  initialContent: string;
  previews: { claude: string; cursor: string; copilot: string; windsurf: string };
  onSaveAndSync: (content: string) => Promise<boolean>;
  onDirtyChange: (dirty: boolean) => void;
}

export function RulesPage({ scope, filePath, hasGlobalRules, initialContent, previews, onSaveAndSync, onDirtyChange }: RulesPageProps) {
  const [draft, setDraft] = useState(initialContent);
  const [previewTab, setPreviewTab] = useState<'claude' | 'cursor' | 'copilot' | 'windsurf'>('claude');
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

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#E6ECF4]">Canonical Rules ({scope})</h2>
          <p className="font-mono text-[11px] text-[#8B97A8]">{filePath}</p>
          {hasGlobalRules && (
            <p className="mt-1 text-xs text-[#8B97A8]">
              Your global rules also apply in this repository, in Antigravity, Claude Code, Codex, Devin, and Gemini CLI.
            </p>
          )}
        </div>
        <button
          type="button"
          disabled={!dirty || saving}
          onClick={() => void handleSave()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-40"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? 'Saving...' : dirty ? 'Save & Sync Rules' : 'Saved'}
        </button>
      </div>

      <div className="grid min-h-[480px] flex-1 grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="flex flex-col rounded-xl border border-[#242C38] bg-[#151A22] p-3">
          <div className="mb-2 flex items-center justify-between text-xs text-[#8B97A8]">
            <span>Source: AGENTS.md</span>
            <span>{draft.length} chars</span>
          </div>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            spellCheck={false}
            aria-label="AGENTS.md"
            className="mono flex-1 resize-none rounded-lg border border-[#242C38] bg-[#0E1116] p-3 text-xs leading-relaxed text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
          />
        </div>

        <div className="flex flex-col rounded-xl border border-[#242C38] bg-[#151A22] p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-[#8B97A8]">Compiled Target Preview</span>
            <div className="flex gap-1">
              {(['claude', 'cursor', 'copilot', 'windsurf'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  aria-pressed={previewTab === tab}
                  onClick={() => setPreviewTab(tab)}
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                    previewTab === tab
                      ? 'bg-[#4F8BFF]/20 text-[#4F8BFF]'
                      : 'text-[#8B97A8] hover:text-[#E6ECF4]'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>
          <pre className="mono flex-1 overflow-auto rounded-lg border border-[#242C38] bg-[#0E1116] p-3 text-xs leading-relaxed text-[#8B97A8] whitespace-pre-wrap">
            {previews[previewTab]}
          </pre>
        </div>
      </div>
    </div>
  );
}
