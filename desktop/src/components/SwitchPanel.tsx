import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, Minus, RotateCcw, X } from 'lucide-react';
import type { ClientCapabilities, ClientId, SessionInfo, SetupReport, SwitchResult, SwitchTarget } from '../types/ipc';
import { DiffView } from './DiffView';

interface SwitchPanelProps {
  workspace: string;
  notify: (kind: 'success' | 'error', message: string) => void;
  /** Ask about edits elsewhere on the page that are not saved yet. Returns false to stop. */
  confirmDiscard: () => boolean;
  /** Whether the reviewed note has edits that were not handed over yet. */
  onEditedChange: (edited: boolean) => void;
  onChanged: () => Promise<void>;
}

const TARGET_STORAGE_KEY = 'onesetup.desktop.switchTarget';
const SOURCE_LABELS: Partial<Record<ClientId, string>> = { 'claude-code': 'Claude Code', codex: 'Codex', copilot: 'Copilot', 'gemini-cli': 'Gemini CLI', cursor: 'Cursor' };
const PARTS: Array<[keyof ClientCapabilities, string]> = [
  ['rules', 'Instructions'],
  ['skills', 'Skills'],
  ['mcp', 'MCP servers'],
  ['hooks', 'Hooks'],
  ['subagents', 'Subagents'],
];

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A captured note ends with a comment for Onesetup itself, which is not something to review or edit. */
const withoutMark = (note: string): string => note.replace(/\n<!-- onesetup:capture .*-->\s*$/, '').trimEnd();

function describe({ status, changes, conflicts, reason }: SetupReport): string {
  switch (status) {
    case 'applied':
      return `${changes.length} change(s) applied`;
    case 'pending':
      return `${changes.length} change(s) will be applied`;
    case 'matched':
      return 'already matches';
    case 'conflict':
      return `nothing to apply, ${conflicts.length} conflict(s) stay as they are`;
    case 'skipped':
      return `skipped: ${reason ?? ''}`;
    case 'failed':
      return `cannot be applied: ${reason ?? ''}`;
  }
}

export function SwitchPanel({ workspace, notify, confirmDiscard, onEditedChange, onChanged }: SwitchPanelProps) {
  const [targets, setTargets] = useState<SwitchTarget[]>([]);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [to, setTo] = useState<ClientId>('codex');
  const [session, setSession] = useState('');
  const [sync, setSync] = useState(true);
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState<'review' | 'switch' | null>(null);
  const [reviewedPreview, setPreview] = useState<{ key: string; result: SwitchResult } | null>(null);
  const [sessionRefresh, setSessionRefresh] = useState(0);
  const reviewGeneration = useRef(0);
  /** The note as the person changed it, or null while it is untouched. It survives a change of destination. */
  const [edited, setEdited] = useState<string | null>(null);

  useEffect(() => onEditedChange(edited !== null), [edited, onEditedChange]);

  useEffect(() => {
    let current = true;
    void window.onesetupApi
      .getSessions({ workspace })
      .then((list) => { if (current) setSessions(list); })
      .catch((err: unknown) => { if (current) notify('error', message(err)); });
    return () => { current = false; };
  }, [workspace, notify, sessionRefresh]);

  useEffect(() => {
    let current = true;
    void window.onesetupApi
      .getSwitchTargets({ workspace })
      .then((list) => {
        if (!current) return;
        setTargets(list);
        const saved = localStorage.getItem(TARGET_STORAGE_KEY);
        const usable = list.filter((t) => t.available);
        const first = usable.find((t) => t.id === saved) ?? usable.find((t) => t.id === 'codex') ?? usable[0];
        if (first) setTo(first.id);
      })
      .catch((err: unknown) => { if (current) notify('error', message(err)); });
    return () => { current = false; };
  }, [workspace, notify]);

  useEffect(() => {
    setSession('');
    setEdited(null);
    setSessions([]);
  }, [workspace]);

  const selection = { workspace, to, session, sync, open };
  const selectionKey = JSON.stringify(selection);
  const preview = reviewedPreview?.key === selectionKey ? reviewedPreview.result : null;
  useEffect(() => {
    setPreview(null);
    return () => { reviewGeneration.current += 1; };
  }, [selectionKey]);

  const target = targets.find((t) => t.id === to);
  const label = target?.label ?? to;
  const note = edited ?? (preview ? withoutMark(preview.content) : '');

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

  const launch = async () => {
    if (busy !== null || !preview || !confirmDiscard()) return;
    setBusy('switch');
    try {
      const reviewed = { note: edited ?? preview.content, diff: preview.diff ?? '' };
      const res = await window.onesetupApi.switchAgent({ ...selection, reviewed });
      localStorage.setItem(TARGET_STORAGE_KEY, to);
      const failed = res.setup.filter((s) => s.status === 'failed').map((s) => `The ${s.scope} setup ${describe(s)}`);
      const done = res.opened ? `Opened ${label} with the handoff.` : 'The handoff is ready.';
      notify(res.exitCode === 0 ? 'success' : 'error', [done, res.nextStep, ...failed, ...res.warnings].filter(Boolean).join(' '));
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

  const select = 'rounded-lg border border-[#242C38] bg-[#0E1116] px-2.5 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none';
  const card = 'rounded-lg border border-[#242C38] bg-[#0E1116] p-3';
  const heading = 'mb-2 text-xs font-semibold text-[#E6ECF4]';

  return (
    <section className="rounded-xl border border-[#4F8BFF]/40 bg-[#4F8BFF]/10 p-4">
      <h2 className="text-base font-semibold text-[#E6ECF4]">Continue in another agent</h2>
      <p className="mt-1 text-xs text-[#8B97A8]">
        Review what is handed over and what changes in the next agent&apos;s setup, then open it on the same work. Works after a usage limit too.
      </p>

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="flex min-w-0 flex-col gap-1 text-[11px] text-[#8B97A8]">
          Work from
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
            <option value="">Latest work outside {label}</option>
            {sessions.map((s) => (
              <option key={`${s.client} ${s.id}`} value={s.id}>
                {SOURCE_LABELS[s.client] ?? s.client}, {new Date(s.updatedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}: {s.title}
              </option>
            ))}
          </select>
        </label>
        <ArrowRight className="mb-2 h-4 w-4 text-[#4F8BFF]" aria-hidden="true" />
        <label className="flex flex-col gap-1 text-[11px] text-[#8B97A8]">
          Continue in
          <select value={to} onChange={(e) => setTo(e.target.value as ClientId)} className={select}>
            {targets.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
                {t.available ? '' : ' (command not found)'}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-col gap-1 pb-0.5 text-xs text-[#E6ECF4]">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={sync} onChange={(e) => setSync(e.target.checked)} />
            Sync its setup first
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} />
            Open it in a terminal
          </label>
        </div>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void review()}
          className={`ml-auto rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-40 ${
            preview ? 'border border-[#242C38] bg-[#151A22] text-[#E6ECF4] hover:border-[#4F8BFF]' : 'bg-[#2563EB] text-white hover:bg-[#1D4ED8]'
          }`}
        >
          {busy === 'review' ? 'Loading...' : preview ? 'Review again' : 'Review the handoff'}
        </button>
      </div>

      {preview && (
        <div className="mt-4 space-y-3">
          <div className="flex items-center justify-between gap-3 border-t border-[#242C38] pt-3">
            <p className="text-xs text-[#8B97A8]">
              <span className="font-semibold text-[#E6ECF4]">Preview.</span> Nothing has been written or started yet.
            </p>
            <button
              type="button"
              disabled={busy !== null}
              onClick={closePreview}
              aria-label="Close preview"
              title="Close preview"
              className="rounded-md border border-[#242C38] p-1 text-[#8B97A8] hover:border-[#4F8BFF] hover:text-[#E6ECF4] disabled:opacity-40"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div className={`${card} flex flex-col`}>
              <div className="flex items-start justify-between gap-2">
                <label htmlFor="review-note" className={heading}>
                  The note {label} will read
                </label>
                {edited !== null && (
                  <button type="button" onClick={() => setEdited(null)} className="inline-flex items-center gap-1 text-[11px] text-[#8B97A8] hover:text-[#E6ECF4]">
                    <RotateCcw className="h-3 w-3" /> Undo my edits
                  </button>
                )}
              </div>
              <p className="mb-2 text-[11px] text-[#8B97A8]">
                {preview.outcome === 'kept'
                  ? 'This note is already in the repository.'
                  : `From the ${(preview.session && SOURCE_LABELS[preview.session.client]) ?? ''} session last active ${preview.session ? new Date(preview.session.updatedAt).toLocaleString() : 'at an unknown time'}.`}{' '}
                Add what is missing, and remove what its provider should not see.
              </p>
              <textarea
                id="review-note"
                value={note}
                onChange={(e) => setEdited(e.target.value)}
                spellCheck={false}
                className="mono min-h-80 flex-1 resize-y rounded-lg border border-[#242C38] bg-[#151A22] p-3 text-[11px] leading-relaxed text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
              />
            </div>

            <div className="flex min-w-0 flex-col gap-3">
              <div className={card}>
                <h3 className={heading}>What {label} can take over</h3>
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
                  {PARTS.map(([key, name]) => {
                    const supported = target?.capabilities[key] ?? false;
                    return (
                      <li key={key} className={`inline-flex items-center gap-1 ${supported ? 'text-[#E6ECF4]' : 'text-[#8B97A8]'}`}>
                        {supported ? <Check className="h-3 w-3 text-[#3FB68B]" aria-hidden="true" /> : <Minus className="h-3 w-3" aria-hidden="true" />}
                        {name}
                        {supported ? '' : ' (not synced)'}
                      </li>
                    );
                  })}
                </ul>
                <ul className="mt-2 space-y-1 text-[11px] text-[#8B97A8]">
                  <li>{target?.takesPrompt ? 'Starts on the work by itself.' : 'Only opens. You will be told what to ask it.'}</li>
                  <li>{target?.readable ? 'You can hand the work back from it later.' : 'Onesetup cannot read its sessions, so ask it to update the note before you move on.'}</li>
                </ul>
              </div>

              <div className={`${card} min-h-0 flex-1`}>
                <h3 className={heading}>Changes to its setup</h3>
                {preview.setup.map((s) => (
                  <div key={s.scope} className="mb-1 text-[11px]">
                    <span className="text-[#E6ECF4]">{s.scope === 'global' ? 'Global' : 'This repository'}:</span>{' '}
                    <span className={`break-words ${s.status === 'failed' || s.status === 'conflict' ? 'text-[#E5A93C]' : 'text-[#8B97A8]'}`}>{describe(s)}</span>
                    {s.conflicts.map((c) => (
                      <p key={c} className="break-words text-[#E5A93C]">
                        Left untouched: {c}
                      </p>
                    ))}
                  </div>
                ))}
                {preview.warnings.map((w) => (
                  <p key={w} className="text-[11px] text-[#E5A93C]">
                    {w}
                  </p>
                ))}
                {preview.diff && (
                  <div className="mt-2 max-h-72 overflow-auto rounded border border-[#242C38] p-2" role="region" aria-label="Setup changes" tabIndex={0}>
                    <DiffView diff={preview.diff} />
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3">
            {open && target?.available === false && (
              <p className="text-xs text-[#E5A93C]">
                Its command is not on your PATH. Install it, or turn off &ldquo;Open it in a terminal&rdquo; and open it yourself.
              </p>
            )}
            <button
              type="button"
              disabled={busy !== null}
              onClick={closePreview}
              className="rounded-lg border border-[#242C38] bg-[#151A22] px-4 py-2 text-xs font-semibold text-[#E6ECF4] hover:border-[#4F8BFF] disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy !== null || !note.trim() || (open && target?.available === false)}
              onClick={() => void launch()}
              className="rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-40"
            >
              {busy === 'switch' ? 'Switching...' : open ? `Continue in ${label}` : 'Prepare the handoff'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
