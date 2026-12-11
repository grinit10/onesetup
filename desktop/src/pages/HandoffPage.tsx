import { useEffect, useState } from 'react';
import { Archive, GitBranch, History, Save, Sparkles } from 'lucide-react';
import { AutoCapturePanel } from '../components/AutoCapturePanel';
import { SwitchPanel } from '../components/SwitchPanel';
import type { CaptureSource } from '../types/ipc';

interface HandoffPageProps {
  workspace: string;
  data: {
    handoff: string;
    decisions: string;
    globalMemory: string;
    globalActive: string;
    sessionLog: string;
    archives: Array<{ name: string; fullPath: string; mtime: string }>;
  };
  onSaveMemory: (kind: 'handoff' | 'decisions' | 'global-memory' | 'global-active', content: string) => Promise<boolean>;
  onInitHandoff: () => Promise<boolean>;
  /** Resolves to false when nothing was captured, like the other actions when they fail. */
  onCaptureHandoff: (from: CaptureSource) => Promise<boolean>;
  onArchiveHandoff: (slug: string) => Promise<boolean>;
  notify: (kind: 'success' | 'error', message: string) => void;
  /** Load the note again after something else wrote it. */
  onChanged: () => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
}

export function HandoffPage({
  workspace,
  data,
  onSaveMemory,
  onInitHandoff,
  onCaptureHandoff,
  onArchiveHandoff,
  notify,
  onChanged,
  onDirtyChange,
}: HandoffPageProps) {
  const [tab, setTab] = useState<'handoff' | 'decisions' | 'global-memory' | 'global-active'>('handoff');
  const [draft, setDraft] = useState(data.handoff);
  const [noteEdited, setNoteEdited] = useState(false);
  const [slug, setSlug] = useState('session');
  const [source, setSource] = useState<CaptureSource>('auto');
  const [capturing, setCapturing] = useState(false);

  const saved = {
    handoff: data.handoff,
    decisions: data.decisions,
    'global-memory': data.globalMemory,
    'global-active': data.globalActive,
  }[tab];

  useEffect(() => setDraft(saved), [tab, saved]);

  const dirty = draft !== saved;
  const anyEdits = dirty || noteEdited;
  useEffect(() => {
    onDirtyChange(anyEdits);
    return () => onDirtyChange(false);
  }, [anyEdits, onDirtyChange]);

  const mayDiscard = (action: string) => !dirty || window.confirm(`${action} and discard your unsaved edits?`);

  const handleCapture = async () => {
    if (!mayDiscard('Capture a session')) return;
    setCapturing(true);
    try {
      if (await onCaptureHandoff(source)) setTab('handoff');
    } finally {
      setCapturing(false);
    }
  };

  return (
    <div className="flex min-h-full flex-col gap-4">
      <SwitchPanel
        workspace={workspace}
        notify={notify}
        confirmDiscard={() => !dirty || window.confirm('Continue without your unsaved edits? Save them first if the next agent needs them.')}
        onEditedChange={setNoteEdited}
        onChanged={onChanged}
      />
      <AutoCapturePanel workspace={workspace} notify={notify} onChanged={onChanged} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#E6ECF4]">Handoff Note &amp; Memory</h2>
          <p className="font-mono text-[11px] text-[#8B97A8]">Workspace: {workspace}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center overflow-hidden rounded-lg border border-[#242C38] bg-[#151A22]">
            <select
              value={source}
              onChange={(e) => setSource(e.target.value as CaptureSource)}
              aria-label="Session to capture"
              className="bg-[#151A22] px-2.5 py-1.5 text-xs text-[#E6ECF4] focus:outline-none"
            >
              <option value="auto">Latest session</option>
              <option value="claude-code">Claude Code</option>
              <option value="codex">Codex</option>
              <option value="copilot">Copilot</option>
              <option value="gemini-cli">Gemini CLI</option>
              <option value="cursor">Cursor</option>
            </select>
            <button
              type="button"
              disabled={capturing}
              onClick={() => void handleCapture()}
              title="Write HANDOFF.md from the latest session in this repository"
              className="inline-flex items-center gap-1.5 border-l border-[#242C38] px-2.5 py-1.5 text-xs font-medium text-[#E6ECF4] hover:bg-[#4F8BFF]/15 disabled:opacity-40"
            >
              <History className="h-3.5 w-3.5 text-[#4F8BFF]" />
              {capturing ? 'Capturing...' : 'Capture'}
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              if (mayDiscard('Start a new note')) void onInitHandoff();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#242C38] bg-[#151A22] px-3 py-1.5 text-xs font-medium text-[#E6ECF4] hover:border-[#4F8BFF]"
          >
            <Sparkles className="h-3.5 w-3.5 text-[#4F8BFF]" />
            Init from Git
          </button>

          <div className="inline-flex items-center overflow-hidden rounded-lg border border-[#242C38] bg-[#151A22]">
            <input
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="slug"
              aria-label="Archive slug"
              className="mono w-24 bg-transparent px-2.5 py-1.5 text-xs text-[#E6ECF4] focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                if (mayDiscard('Archive the saved note')) void onArchiveHandoff(slug);
              }}
              className="inline-flex items-center gap-1 border-l border-[#242C38] px-2.5 py-1.5 text-xs font-medium text-[#E5A93C] hover:bg-[#E5A93C]/10"
            >
              <Archive className="h-3.5 w-3.5" />
              Archive
            </button>
          </div>

          <button
            type="button"
            disabled={!dirty}
            onClick={() => void onSaveMemory(tab, draft)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-40"
          >
            <Save className="h-3.5 w-3.5" />
            Save
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {(
          [
            ['handoff', 'Active HANDOFF.md'],
            ['decisions', 'Team DECISIONS.md'],
            ['global-memory', 'Global MEMORY.md'],
            ['global-active', 'Global active-context.md'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={tab === key}
            onClick={() => {
              if (key !== tab && mayDiscard('Open another file')) setTab(key);
            }}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              tab === key
                ? 'border-[#4F8BFF] bg-[#4F8BFF]/15 text-[#E6ECF4]'
                : 'border-[#242C38] bg-[#151A22] text-[#8B97A8] hover:text-[#E6ECF4]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="grid min-h-[430px] flex-1 grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="flex flex-col rounded-xl border border-[#242C38] bg-[#151A22] p-3 lg:col-span-2">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            spellCheck={false}
            aria-label="Note"
            placeholder="No content yet..."
            className="mono flex-1 resize-none rounded-lg border border-[#242C38] bg-[#0E1116] p-3 text-xs leading-relaxed text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
          />
        </div>

        <div className="flex flex-col gap-3 rounded-xl border border-[#242C38] bg-[#151A22] p-4">
          <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#8B97A8]">
            <GitBranch className="h-3.5 w-3.5 text-[#4F8BFF]" />
            Archived Handoffs ({data.archives.length})
          </h3>
          {data.archives.length === 0 ? (
            <p className="text-xs text-[#8B97A8]">No archived handoffs yet.</p>
          ) : (
            <ul className="flex-1 space-y-1.5 overflow-y-auto text-xs">
              {data.archives.map((a) => (
                <li key={a.fullPath}>
                  <button
                    type="button"
                    title="Show in folder"
                    onClick={() => void window.onesetupApi.openPathInExplorer(a.fullPath)}
                    className="w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-2.5 py-2 text-left hover:border-[#4F8BFF]/50"
                  >
                    <span className="block break-all font-mono text-[11px] text-[#E6ECF4]">{a.name}</span>
                    <span className="mt-0.5 block text-[10px] text-[#8B97A8]">{new Date(a.mtime).toLocaleDateString()}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
