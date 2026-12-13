/**
 * Interactive "Who should continue?" handoff panel shown on the "Continue work" page.
 *
 * Lets the user pick an earlier session (or auto-pick the most recent one), choose which AI agent
 * should take over, optionally sync the latest setup first, and preview both the handoff note and
 * the exact file diff before anything is written or launched.
 *
 * Key safety behaviors:
 * - **Preview before launch:** Clicking "Preview" runs a `dryRun` so nothing touches disk until the
 *   user clicks "Continue in ..." or "Save the note".
 * - **Stale-preview invalidation:** Changing the source session, target agent, sync toggle, or open
 *   target clears the current preview (`selectionKey`) and invalidates in-flight `review()` calls
 *   via `reviewGeneration`, while preserving any manual edits in `edited` across target switches.
 * - **Clipboard fallback:** If the chosen agent opens as a desktop app or its CLI cannot accept an
 *   initial prompt (`!target?.takesPrompt`), the handoff prompt is copied to the clipboard.
 */
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, Minus, RotateCcw, X } from 'lucide-react';
import posthog from 'posthog-js';
import type { ClientCapabilities, ClientId, SessionInfo, SetupReport, SwitchResult, SwitchTarget } from '../types/ipc';
import { AGENT_NAMES, plural } from '../words';
import { DiffView } from './DiffView';

/** Props accepted by {@link SwitchPanel}. */
interface SwitchPanelProps {
  /** Active workspace folder path. */
  workspace: string;
  /** Toast notification callback for success/error feedback. */
  notify: (kind: 'success' | 'error', message: string) => void;
  /** Ask about edits elsewhere on the page that are not saved yet. Returns false to stop. */
  confirmDiscard: () => boolean;
  /** Whether the reviewed note has edits that were not handed over yet. */
  onEditedChange: (edited: boolean) => void;
  /** Reloads parent page data after a switch completes. */
  onChanged: () => Promise<void>;
}

/** Browser storage key remembering the last agent the user switched to. */
const TARGET_STORAGE_KEY = 'onesetup.desktop.switchTarget';

/** Short display labels for agents that can act as a handoff source session. */
const SOURCE_LABELS: Partial<Record<ClientId, string>> = { 'claude-code': 'Claude Code', codex: 'Codex', copilot: 'Copilot', 'gemini-cli': 'Gemini CLI', cursor: 'Cursor', hermes: 'Hermes', antigravity: 'Antigravity' };

/** Where the next agent opens: its terminal command, its desktop app, or nowhere (only the note is saved). */
type OpenIn = 'terminal' | 'app' | 'none';

/** Capability rows displayed in the "Parts of your setup <agent> can use" checklist. */
const PARTS: Array<[keyof ClientCapabilities, string]> = [
  ['rules', 'Instructions'],
  ['skills', 'Skills'],
  ['mcp', 'MCP servers'],
  ['hooks', 'Hooks'],
  ['subagents', 'Subagents'],
];

/** Converts an unknown error value into a plain string message. */
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A captured note ends with a comment for Onesetup itself, which is not something to review or edit. */
const withoutMark = (note: string): string => note.replace(/\n<!-- onesetup:capture .*-->\s*$/, '').trimEnd();

/**
 * Formats a {@link SetupReport} status into a short plain-English phrase shown under "Changes to its files".
 *
 * @param report - Sync report for either the global or workspace scope.
 * @returns Short status sentence such as `"2 changes made"` or `"already up to date"`.
 */
function describe({ status, changes, conflicts, reason }: SetupReport): string {
  switch (status) {
    case 'applied':
      return `${plural(changes.length, 'change')} made`;
    case 'pending':
      return `${plural(changes.length, 'change')} will be made`;
    case 'matched':
      return 'already up to date';
    case 'conflict':
      return `no changes, ${plural(conflicts.length, 'conflict')} left alone`;
    case 'skipped':
      return `skipped: ${reason ?? ''}`;
    case 'failed':
      return `could not be updated: ${reason ?? ''}`;
  }
}

/**
 * Two-step agent-switching panel (select & preview, then edit/review & launch).
 *
 * @example
 * ```tsx
 * <SwitchPanel
 *   workspace={workspace}
 *   notify={notify}
 *   confirmDiscard={() => !dirty || window.confirm('Discard edits?')}
 *   onEditedChange={setPanelDirty}
 *   onChanged={refresh}
 * />
 * ```
 */
export function SwitchPanel({ workspace, notify, confirmDiscard, onEditedChange, onChanged }: SwitchPanelProps) {
  const [targets, setTargets] = useState<SwitchTarget[]>([]);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [to, setTo] = useState<ClientId>('codex');
  const [session, setSession] = useState('');
  const [sync, setSync] = useState(true);
  const [openIn, setOpenIn] = useState<OpenIn>('terminal');
  const [busy, setBusy] = useState<'review' | 'switch' | null>(null);
  const [reviewedPreview, setPreview] = useState<{ key: string; result: SwitchResult } | null>(null);
  // Bumped after a successful switch so the session dropdown re-fetches updated timestamps/entries.
  const [sessionRefresh, setSessionRefresh] = useState(0);
  // Counter used to ignore stale dry-run preview responses if the selection changes mid-request.
  const reviewGeneration = useRef(0);
  /** The note as the person changed it, or null while it is untouched. It survives a change of destination. */
  const [edited, setEdited] = useState<string | null>(null);

  useEffect(() => onEditedChange(edited !== null), [edited, onEditedChange]);

  // Fetch recent sessions for the current workspace (and whenever `sessionRefresh` increments).
  useEffect(() => {
    let current = true;
    void window.onesetupApi
      .getSessions({ workspace })
      .then((list) => { if (current) setSessions(list); })
      .catch((err: unknown) => { if (current) notify('error', message(err)); });
    return () => { current = false; };
  }, [workspace, notify, sessionRefresh]);

  // Load available destination agents and pick the saved default (or Codex / first usable target).
  useEffect(() => {
    let current = true;
    void window.onesetupApi
      .getSwitchTargets({ workspace })
      .then((list) => {
        if (!current) return;
        setTargets(list);
        const saved = localStorage.getItem(TARGET_STORAGE_KEY);
        const usable = list.filter((t) => t.available || t.app !== null);
        const first = usable.find((t) => t.id === saved) ?? usable.find((t) => t.id === 'codex') ?? usable[0];
        if (first) setTo(first.id);
      })
      .catch((err: unknown) => { if (current) notify('error', message(err)); });
    return () => { current = false; };
  }, [workspace, notify]);

  // Reset per-workspace selections when the user switches to a different project folder.
  useEffect(() => {
    setSession('');
    setEdited(null);
    setSessions([]);
  }, [workspace]);

  const target = targets.find((t) => t.id === to);
  // A desktop app is only offered for agents that have one installed.
  const where: OpenIn = openIn === 'app' && !target?.app ? 'terminal' : openIn;
  const open = where !== 'none';
  const selection = { workspace, to, session, sync, open, app: where === 'app' };
  const selectionKey = JSON.stringify(selection);
  // Only show a preview if it matches the exact current selection; discard it as soon as options change.
  const preview = reviewedPreview?.key === selectionKey ? reviewedPreview.result : null;
  useEffect(() => {
    setPreview(null);
    return () => { reviewGeneration.current += 1; };
  }, [selectionKey]);

  const label = AGENT_NAMES[to];
  const note = edited ?? (preview ? withoutMark(preview.content) : '');

  /** Runs a dry-run switch to populate the note editor, capability checklist, and setup diff. */
  const review = async () => {
    const generation = ++reviewGeneration.current;
    setBusy('review');
    try {
      const result = await window.onesetupApi.switchAgent({ ...selection, dryRun: true });
      if (generation === reviewGeneration.current) setPreview({ key: selectionKey, result });
    } catch (err) {
      notify('error', message(err));
    } finally {
      setBusy(null);
    }
  };

  /** Nothing was written for the preview, so closing it only loses the edits to the note. */
  const closePreview = () => {
    if (edited !== null && !window.confirm('Close the preview and discard your edits to the note?')) return;
    setPreview(null);
    setEdited(null);
  };

  /** Writes the reviewed handoff note, syncs setup if checked, and opens the target agent if requested. */
  const launch = async () => {
    if (busy !== null || !preview || !confirmDiscard()) return;
    setBusy('switch');
    try {
      const reviewed = { note: edited ?? preview.content, diff: preview.diff ?? '' };
      const res = await window.onesetupApi.switchAgent({ ...selection, reviewed });
      localStorage.setItem(TARGET_STORAGE_KEY, to);
      posthog.capture('agent_switched', {
        target_agent: to,
        source_agent: sessions.find((s) => s.id === session)?.client ?? 'latest',
        synced_setup_first: sync,
        open_in: where,
        note_edited: edited !== null,
        opened: res.opened,
        succeeded: res.exitCode === 0,
      });
      const failed = res.setup.filter((s) => s.status === 'failed').map((s) => `The setup for ${s.scope === 'global' ? 'all projects' : 'this project'} ${describe(s)}.`);
      // An app, or an agent that cannot be started with a request, has to be asked by hand: put the request on the clipboard.
      const askByHand = selection.app || !target?.takesPrompt;
      const copied = askByHand && res.prompt ? await navigator.clipboard.writeText(res.prompt).then(() => true, () => false) : false;
      const done = res.opened ? `Opened ${selection.app ? (target?.app ?? label) : label}.` : 'The note is ready.';
      const paste = copied ? 'The request is copied: paste it there and send it.' : '';
      notify(res.exitCode === 0 ? 'success' : 'error', [done, paste, res.nextStep, ...failed, ...res.warnings].filter(Boolean).join(' '));
      setPreview(null);
      setEdited(null);
      setSessionRefresh((value) => value + 1);
      await onChanged();
    } catch (err) {
      notify('error', message(err));
    } finally {
      setBusy(null);
    }
  };

  const select = 'rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none';
  const card = 'rounded-lg border border-border bg-background p-3';
  const heading = 'mb-2 text-xs font-semibold text-foreground';

  return (
    <section className="rounded-xl border border-primary/40 bg-primary/10 p-4">
      <h2 className="text-base font-semibold text-foreground">Who should continue?</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Choose the work and the agent. You see everything first, and nothing starts until you say so. It also works after a usage limit.
      </p>

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="flex min-w-0 flex-col gap-1 text-[11px] text-muted-foreground">
          Work to continue
          <select
            value={session}
            onChange={(e) => {
              if (edited === null || window.confirm('Choose another session and discard your edits to the note?')) {
                setEdited(null);
                setSession(e.target.value);
              }
            }}
            className={`${select} w-80 max-w-full`}
          >
            <option value="">My latest work (not from {label})</option>
            {sessions.map((s) => (
              <option key={`${s.client} ${s.id}`} value={s.id}>
                {SOURCE_LABELS[s.client] ?? s.client}, {new Date(s.updatedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}: {s.title}
              </option>
            ))}
          </select>
        </label>
        <ArrowRight className="mb-2 h-4 w-4 text-link" aria-hidden="true" />
        <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
          Agent that takes over
          <select value={to} onChange={(e) => setTo(e.target.value as ClientId)} className={select}>
            {targets.map((t) => (
              <option key={t.id} value={t.id}>
                {AGENT_NAMES[t.id]}
                {t.available ? '' : t.app ? ' (app only)' : ' (not found)'}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-col gap-1 pb-0.5 text-xs text-foreground">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={sync} onChange={(e) => setSync(e.target.checked)} />
            Give it my latest setup first
          </label>
          <label className="flex items-center gap-2">
            Then
            <select value={where} onChange={(e) => setOpenIn(e.target.value as OpenIn)} className={select}>
              <option value="terminal">open it in a terminal</option>
              {target?.app && <option value="app">open the {target.app} app</option>}
              <option value="none">only save the note</option>
            </select>
          </label>
        </div>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void review()}
          className={`ml-auto rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-40 ${
            preview ? 'border border-border bg-card text-foreground hover:border-primary' : 'bg-primary text-primary-foreground shadow-sm hover:bg-primary-hover'
          }`}
        >
          {busy === 'review' ? 'Loading...' : preview ? 'Preview again' : 'Preview'}
        </button>
      </div>

      {preview && (
        <div className="mt-4 space-y-3">
          <div className="flex items-center justify-between gap-3 border-t border-border/30 pt-3">
            <p className="text-xs text-muted-foreground">
              <span className="font-semibold text-foreground">Preview.</span> Nothing has been written or started yet.
            </p>
            <button
              type="button"
              disabled={busy !== null}
              onClick={closePreview}
              aria-label="Close preview"
              title="Close preview"
              className="rounded-md border border-border p-1 text-muted-foreground hover:border-primary hover:text-foreground disabled:opacity-40"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div className={`${card} flex flex-col`}>
              <div className="flex items-start justify-between gap-2">
                <label htmlFor="review-note" className={heading}>
                  What {label} will be told
                </label>
                {edited !== null && (
                  <button type="button" onClick={() => setEdited(null)} className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
                    <RotateCcw className="h-3 w-3" /> Undo my edits
                  </button>
                )}
              </div>
              <p className="mb-2 text-[11px] text-muted-foreground">
                {preview.outcome === 'kept'
                  ? 'You already have this note in the project.'
                  : `From the ${(preview.session && SOURCE_LABELS[preview.session.client]) ?? ''} session last active ${preview.session ? new Date(preview.session.updatedAt).toLocaleString() : 'at an unknown time'}.`}{' '}
                Add what is missing, and remove what its provider should not see.
              </p>
              <textarea
                id="review-note"
                value={note}
                onChange={(e) => setEdited(e.target.value)}
                spellCheck={false}
                className="mono min-h-80 flex-1 resize-y rounded-lg border border-border bg-card p-3 text-[11px] leading-relaxed text-foreground focus:border-primary focus:outline-none"
              />
            </div>

            <div className="flex min-w-0 flex-col gap-3">
              <div className={card}>
                <h3 className={heading}>Parts of your setup {label} can use</h3>
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
                  {PARTS.map(([key, name]) => {
                    const supported = target?.capabilities[key] ?? false;
                    return (
                      <li key={key} className={`inline-flex items-center gap-1 ${supported ? 'text-foreground' : 'text-muted-foreground'}`}>
                        {supported ? <Check className="h-3 w-3 text-success" aria-hidden="true" /> : <Minus className="h-3 w-3" aria-hidden="true" />}
                        {name}
                        {supported ? '' : ' (no)'}
                      </li>
                    );
                  })}
                </ul>
                <ul className="mt-2 space-y-1 text-[11px] text-muted-foreground">
                  <li>
                    {where === 'none'
                      ? 'Onesetup saves the note for you to use when you open the agent.'
                      : where === 'app'
                        ? `The ${target?.app ?? label} app opens. Onesetup copies what to ask it, so you only paste it into a new chat in this project.`
                        : target?.takesPrompt
                          ? 'It starts on the task by itself.'
                          : 'It only opens. Onesetup copies what to ask it, so you only paste it.'}
                  </li>
                  {open && <li>{target?.readable ? 'You can move the task on from it later.' : 'Before you move the task on from it later, ask it to update the handoff note.'}</li>}
                </ul>
              </div>

              <div className={`${card} min-h-0 flex-1`}>
                <h3 className={heading}>Changes to its files</h3>
                {preview.setup.map((s) => (
                  <div key={s.scope} className="mb-1 text-[11px]">
                    <span className="text-foreground">{s.scope === 'global' ? 'All projects' : 'This project'}:</span>{' '}
                    <span className={`break-words ${s.status === 'failed' || s.status === 'conflict' ? 'text-warning' : 'text-muted-foreground'}`}>{describe(s)}</span>
                    {s.conflicts.map((c) => (
                      <p key={c} className="break-words text-warning">
                        Left untouched: {c}
                      </p>
                    ))}
                  </div>
                ))}
                {preview.warnings.map((w) => (
                  <p key={w} className="text-[11px] text-warning">
                    {w}
                  </p>
                ))}
                {preview.diff && (
                  <div className="mt-2 max-h-72 overflow-auto rounded-md border border-border p-2" role="region" aria-label="Setup changes" tabIndex={0}>
                    <DiffView diff={preview.diff} />
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3">
            {where === 'terminal' && target?.available === false && (
              <p className="text-xs text-warning">
                Its command is not on your PATH. Install it{target.app ? `, open the ${target.app} app instead,` : ''} or choose &ldquo;only save the note&rdquo; and open it yourself.
              </p>
            )}
            <button
              type="button"
              disabled={busy !== null}
              onClick={closePreview}
              className="rounded-lg border border-border bg-card px-4 py-2 text-xs font-semibold text-foreground hover:border-primary disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy !== null || !note.trim() || (where === 'terminal' && target?.available === false)}
              onClick={() => void launch()}
              className="rounded-lg bg-primary shadow-sm px-4 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-40"
            >
              {busy === 'switch' ? 'Switching...' : where === 'app' ? `Continue in the ${target?.app ?? label} app` : open ? `Continue in ${label}` : 'Save the note'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
