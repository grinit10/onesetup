/**
 * @fileoverview "Continue work" (Handoff) page for the Onesetup desktop app.
 *
 * Helps users move an in-progress task from one coding agent to another
 * (for example, from Claude Code to Codex after hitting a usage limit).
 * It combines:
 * 1. {@link SwitchPanel} — guided one-click handoff between agents.
 * 2. {@link AutoCapturePanel} — background hook settings that keep notes updated.
 * 3. A manual note editor ("Read or edit the notes yourself") for inspecting or
 *    editing the four shared markdown notes and browsing archived handoff notes.
 *
 * Safety rule: switching tabs, capturing a new note, or navigating away prompts
 * before discarding unsaved edits (`onDirtyChange` notifies the app shell).
 */
import { useEffect, useState } from 'react';
import { AutoCapturePanel } from '../components/AutoCapturePanel';
import { SwitchPanel } from '../components/SwitchPanel';
import { More, PageHeader, primaryButton, secondaryButton } from '../components/ui';
import type { CaptureSource } from '../types/ipc';

/**
 * Metadata for the four editable markdown note tabs shown in the manual editor.
 * Each tuple is `[tabKey, tabLabel, plainEnglishDescription]`.
 *
 * @example
 * // 'handoff' maps to the project's HANDOFF.md note, whereas 'global-memory'
 * // maps to the user-wide MEMORY.md preferences note.
 */
const NOTES = [
  ['handoff', 'Handoff note', 'Where the current task stands. The next agent reads this first.'],
  ['decisions', 'Team decisions', 'Choices that everyone on this project should respect. Saved in the project.'],
  ['global-memory', 'About me', 'What agents should remember about how you work, in every project.'],
  ['global-active', 'Work outside projects', 'Where a task stands that does not belong to a project folder.'],
] as const;

/** Props passed to {@link HandoffPage}. */
interface HandoffPageProps {
  /** Absolute path to the active project folder. */
  workspace: string;
  /** Current contents of all shared notes plus previously archived handoff files. */
  data: {
    /** Current project handoff note (for example `.agents/memory/local/HANDOFF.md`). */
    handoff: string;
    /** Shared project decisions note (`.agents/memory/DECISIONS.md`). */
    decisions: string;
    /** Machine-wide personal preferences (`~/.agents/memory/MEMORY.md`). */
    globalMemory: string;
    /** Machine-wide active task note used when working outside a project folder. */
    globalActive: string;
    /** Latest captured session log text. */
    sessionLog: string;
    /** Archived handoff notes saved in the archive folder, with modification times. */
    archives: Array<{ name: string; fullPath: string; mtime: string }>;
  };
  /** Persists edits to one of the four notes; resolves to false when saving failed. */
  onSaveMemory: (kind: 'handoff' | 'decisions' | 'global-memory' | 'global-active', content: string) => Promise<boolean>;
  /** Creates a fresh starter handoff note template; resolves to false when it failed. */
  onInitHandoff: () => Promise<boolean>;
  /** Generates a handoff note from a recent agent session; resolves to false when nothing was captured or on failure. */
  onCaptureHandoff: (from: CaptureSource) => Promise<boolean>;
  /** Moves the current handoff note into the archive list; resolves to false when it failed. */
  onArchiveHandoff: () => Promise<boolean>;
  /** Shows a toast banner in the desktop app. */
  notify: (kind: 'success' | 'error', message: string) => void;
  /** Loads the notes again after another panel (such as SwitchPanel) wrote to disk. */
  onChanged: () => Promise<void>;
  /** Tells the parent navigation shell whether there are unsaved edits on this page. */
  onDirtyChange: (dirty: boolean) => void;
}

/**
 * Renders the "Continue work" page for switching agents and editing shared
 * handoff and memory notes.
 *
 * @param props - Component props; see {@link HandoffPageProps}.
 * @returns The handoff page view.
 */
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
  /** Which of the four shared note tabs is currently open in the manual editor. */
  const [tab, setTab] = useState<'handoff' | 'decisions' | 'global-memory' | 'global-active'>('handoff');
  /** Current text inside the manual note textarea. */
  const [draft, setDraft] = useState(data.handoff);
  /** Whether the inline note editor inside {@link SwitchPanel} has unsaved changes. */
  const [noteEdited, setNoteEdited] = useState(false);
  /** Which agent's latest session to read when clicking "Write note". */
  const [source, setSource] = useState<CaptureSource>('auto');
  /** True while generating a handoff note from an agent session log. */
  const [capturing, setCapturing] = useState(false);

  /** Saved disk content corresponding to the active `tab`. */
  const saved = {
    handoff: data.handoff,
    decisions: data.decisions,
    'global-memory': data.globalMemory,
    'global-active': data.globalActive,
  }[tab];

  // Reset the textarea draft whenever the user switches tabs or new saved data arrives from disk.
  useEffect(() => setDraft(saved), [tab, saved]);

  const dirty = draft !== saved;
  // Report dirty state if either this manual editor or SwitchPanel's inline editor has unsaved edits.
  const anyEdits = dirty || noteEdited;
  useEffect(() => {
    onDirtyChange(anyEdits);
    // Clear the parent dirty flag when leaving this page so navigation prompts don't stick.
    return () => onDirtyChange(false);
  }, [anyEdits, onDirtyChange]);

  /**
   * Guards destructive actions (switching tabs, overwriting, archiving) when
   * the manual textarea has unsaved edits.
   *
   * @param action - Short verb phrase describing what is about to happen (e.g. `"Open another note"`).
   * @returns True if there are no unsaved edits or the user confirms discarding them.
   */
  const mayDiscard = (action: string) => !dirty || window.confirm(`${action} and discard your unsaved edits?`);

  /**
   * Captures a new handoff note from the chosen agent session and switches to
   * the `'handoff'` tab if capture succeeded.
   */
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
                    <option value="antigravity">my latest Antigravity session</option>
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
