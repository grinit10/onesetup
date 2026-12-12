import { useEffect, useState } from 'react';
import { AutoCapturePanel } from '../components/AutoCapturePanel';
import { SwitchPanel } from '../components/SwitchPanel';
import { More, PageHeader, primaryButton, secondaryButton } from '../components/ui';
import type { CaptureSource } from '../types/ipc';

const NOTES = [
  ['handoff', 'Handoff note', 'Where the current task stands. The next agent reads this first.'],
  ['decisions', 'Team decisions', 'Choices that everyone on this project should respect. Saved in the project.'],
  ['global-memory', 'About me', 'What agents should remember about how you work, in every project.'],
  ['global-active', 'Work outside projects', 'Where a task stands that does not belong to a project folder.'],
] as const;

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
  onArchiveHandoff: () => Promise<boolean>;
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
    if (!mayDiscard('Write a new note')) return;
    setCapturing(true);
    try {
      if (await onCaptureHandoff(source)) setTab('handoff');
    } finally {
      setCapturing(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader title="Continue work" about="Move a task you started in one agent to another, without explaining it again." />
      <SwitchPanel
        workspace={workspace}
        notify={notify}
        confirmDiscard={() => !dirty || window.confirm('Continue without your unsaved edits? Save them first if the next agent needs them.')}
        onEditedChange={setNoteEdited}
        onChanged={onChanged}
      />
      <AutoCapturePanel workspace={workspace} notify={notify} onChanged={onChanged} />

      <More title="Read or edit the notes yourself" hint="Optional. These are the notes your agents share with each other.">
        <div className="flex flex-wrap gap-1.5">
          {NOTES.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              onClick={() => {
                if (key !== tab && mayDiscard('Open another note')) setTab(key);
              }}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${tab === key ? 'border-primary bg-primary/15 text-foreground' : 'border-border text-muted-foreground hover:text-foreground'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="my-3 text-xs text-muted-foreground">{NOTES.find(([key]) => key === tab)?.[2]}</p>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          spellCheck={false}
          aria-label="Note"
          placeholder="This note is empty."
          className="mono h-80 w-full resize-y rounded-lg border border-border bg-background p-3 text-xs leading-relaxed text-foreground focus:border-primary focus:outline-none"
        />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" disabled={!dirty} onClick={() => void onSaveMemory(tab, draft)} className={primaryButton}>
            Save note
          </button>
          {tab === 'handoff' && (
            <>
              <button
                type="button"
                onClick={() => {
                  if (mayDiscard('Start a new note')) void onInitHandoff();
                }}
                className={secondaryButton}
              >
                Start a new note
              </button>
              <button
                type="button"
                onClick={() => {
                  if (mayDiscard('Put the saved note away')) void onArchiveHandoff();
                }}
                className={secondaryButton}
              >
                Put it away
              </button>
              <div className="ml-auto flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <label className="flex items-center gap-2">
                  Write it from
                  <select
                    value={source}
                    onChange={(e) => setSource(e.target.value as CaptureSource)}
                    className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground focus:border-primary focus:outline-none"
                  >
                    <option value="auto">my latest session</option>
                    <option value="claude-code">my latest Claude Code session</option>
                    <option value="codex">my latest Codex session</option>
                    <option value="copilot">my latest Copilot session</option>
                    <option value="gemini-cli">my latest Gemini CLI session</option>
                    <option value="cursor">my latest Cursor session</option>
                    <option value="hermes">my latest Hermes session</option>
                  </select>
                </label>
                <button type="button" disabled={capturing} onClick={() => void handleCapture()} className={secondaryButton}>
                  {capturing ? 'Writing...' : 'Write note'}
                </button>
              </div>
            </>
          )}
        </div>

        {data.archives.length > 0 && (
          <div className="mt-4 border-t border-border/30 pt-3">
            <h3 className="text-xs font-semibold text-foreground">Older handoff notes</h3>
            <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">
              {data.archives.map((a) => (
                <li key={a.fullPath}>
                  <button
                    type="button"
                    title="Show in folder"
                    onClick={() => void window.onesetupApi.openPathInExplorer(a.fullPath)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg bg-background px-3 py-2 text-left text-xs hover:text-link"
                  >
                    <span className="break-all font-mono text-[11px]">{a.name}</span>
                    <span className="shrink-0 text-muted-foreground">{new Date(a.mtime).toLocaleDateString()}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </More>
    </div>
  );
}
