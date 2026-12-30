/**
 * @fileoverview "Memory & soul" page for the Onesetup desktop app.
 *
 * Manages Onesetup's central identity and memory documents (`SOUL.md`,
 * `IDENTITY.md`, `USER.md`, `TOOLS.md`, `MEMORY.md`) plus two-way memory sync
 * across desktop and coding agents (such as Hermes, OpenClaw, Gemini, and
 * Claude Code).
 *
 * The page is organized into four sections:
 * 1. {@link WatcherCard} — controls the background file watcher and login auto-start.
 * 2. {@link ProfileEditor} — edits the central markdown documents and pushes changes.
 * 3. {@link SettingsCard} — chooses which docs go into agent instructions and which agents share memory.
 * 4. {@link Inventory} — lists every memory file found across agents and its sync state.
 */
import { useCallback, useEffect, useState } from 'react';
import { useLiveRevision } from '../live';
import { Check, CircleAlert, Cloud, FolderOpen, Lock, RefreshCw } from 'lucide-react';
import { EmptyState, More, PageHeader, Switch, card, primaryButton, secondaryButton } from '../components/ui';
import type { InstructionPart, MemoryLocation, MemoryPageData, MemorySettings, MemorySyncResult, MemoryTargetId, ProfileDocKind, SyncResult, WatchStatus } from '../types/ipc';
import { folderName, plural } from '../words';

/** Props passed to {@link MemoryPage}. */
interface MemoryPageProps {
  /** Absolute path to the active project folder. */
  workspace: string;
  /** Shows a toast banner in the desktop app. */
  notify: (kind: 'success' | 'error', message: string) => void;
  /** Tells the parent navigation shell whether the central document editor has unsaved text. */
  onDirtyChange: (dirty: boolean) => void;
  /** Reloads the rest of the app after a sync or save changed files on disk. */
  onChanged: () => Promise<void>;
  /** Opens Home for the affected project, or the global setup when null. */
  onReviewConflicts: (workspace: string | null) => void;
}

/** Extracts a readable string from an unknown thrown value. */
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Short plain-English explanation shown under each central document tab in {@link ProfileEditor}. */
const DOC_HINTS: Record<string, string> = {
  soul: 'Who your agents are: personality, tone, and values. Hermes reads it as its SOUL.md; OpenClaw gets its own copy; foreign identity sentences are automatically stripped for other coding tools.',
  identity: 'The name, role, and style your agents present. Foreign identity sentences are automatically stripped for other coding tools so each agent keeps its own identity.',
  user: 'Who you are and how you like to work. Hermes and OpenClaw also add to it themselves, and Onesetup merges what they learn.',
  tools: 'Notes about your tools, machines, and accounts. Never put passwords or keys here.',
  memory: 'What agents have learned. Onesetup merges it with the memory of Hermes, OpenClaw, Gemini, and Claude Code, both ways.',
};
const DEFAULT_CUSTOM_DOC_HINT = 'Custom instruction document in ~/.agents/. Synced to every agent with foreign identity lines automatically stripped for coding tools.';

/** Maps internal memory location sync modes to everyday labels in {@link Inventory}. */
const MODE_LABELS: Record<MemoryLocation['mode'], string> = {
  canonical: 'You edit this',
  synced: 'Kept in step',
  off: 'Turned off',
  'agent-only': 'Only the agent writes it',
  'per-repository': 'Per project',
  cloud: 'Online, not on this computer',
};

/**
 * Formats a {@link SyncResult} into a single toast banner message.
 *
 * @param res - Result returned by saving profile docs or memory settings.
 * @param done - Prefix sentence such as `"Saved."`.
 * @returns Toast severity (`'success'` or `'error'`) and message text.
 *
 * @example
 * syncOutcome({ changes: ['CLAUDE.md'], conflicts: [] }, 'Saved.');
 * // => { kind: 'success', text: 'Saved. 1 change passed on to your agents.' }
 */
function syncOutcome(res: SyncResult, done: string): { kind: 'success' | 'error'; text: string } {
  if (res.conflicts.length > 0) return { kind: 'error', text: `${done} ${plural(res.conflicts.length, 'conflict')} found. Review All projects on Home.` };
  if (res.warnings.length > 0) return { kind: 'error', text: `${done} Review the sync warnings under All projects on Home.` };
  return { kind: 'success', text: `${done} ${res.changes.length > 0 ? `${plural(res.changes.length, 'change')} passed on to your agents.` : 'Your agents already had it.'}` };
}

/**
 * Card controlling the background memory watcher daemon (auto-start at login,
 * manual start/stop, per-project watching, and recent log lines).
 */
function WatcherCard({ watcher, workspace, workspaceWatched, busy, run }: {
  watcher: WatchStatus;
  workspace: string;
  workspaceWatched: boolean;
  busy: boolean;
  run: (action: () => Promise<WatchStatus>, done: string | ((status: WatchStatus) => { kind: 'success' | 'error'; text: string })) => Promise<void>;
}) {
  const api = window.onesetupApi;
  const last = watcher.lastSync;
  // Build user-facing messages that explain both current running state and login-startup state.
  const startOutcome = (status: WatchStatus) => {
    if (status.running) return { kind: 'success' as const, text: status.atLogin ? 'Running now and starts at every login.' : 'Started.' };
    return { kind: 'error' as const, text: status.atLogin ? 'Set to start at login, but the watcher did not start now.' : 'The watcher did not start.' };
  };
  const stopOutcome = (status: WatchStatus) =>
    status.running
      ? { kind: 'error' as const, text: 'The watcher is still running.' }
      : { kind: 'success' as const, text: status.atLogin ? 'Stopped until the next login.' : 'Stopped.' };
  return (
    <section className={card}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-foreground">Sync memory automatically</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            A small background program notices when any agent saves a memory, or when you edit these documents, and passes the change on to every other agent within
            seconds. When enabled, it starts when you log in and keeps running after this window closes.
          </p>
        </div>
        <Switch
          label="Sync memory automatically"
          checked={watcher.enabled || watcher.atLogin}
          disabled={busy}
          onChange={(on) => void run(() => api.setWatcher({ workspace, action: on ? 'enable' : 'disable' }), on ? startOutcome : stopOutcome)}
        />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <span className={`inline-flex items-center gap-1.5 ${watcher.running ? 'text-success' : 'text-muted-foreground'}`}>
          <span aria-hidden="true" className={`h-2 w-2 rounded-full ${watcher.running ? 'bg-success' : 'bg-muted-foreground'}`} />
          {watcher.running ? `Running (process ${watcher.pid ?? '?'}${watcher.version ? `, v${watcher.version}` : ''})` : 'Not running'}
        </span>
        {last && (
          <span className={last.error || last.conflicts.length > 0 ? 'text-warning' : 'text-muted-foreground'}>
            Last sync {new Date(last.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}:{' '}
            {last.error ?? (last.conflicts.length > 0 ? plural(last.conflicts.length, 'conflict') : last.changes.length > 0 ? plural(last.changes.length, 'change') : 'nothing to change')}
          </span>
        )}
        <span className="ml-auto flex flex-wrap gap-2">
          {watcher.running ? (
            <button type="button" disabled={busy} onClick={() => void run(() => api.setWatcher({ workspace, action: 'stop' }), stopOutcome)} className={secondaryButton}>
              Stop for now
            </button>
          ) : (
            <button type="button" disabled={busy} onClick={() => void run(() => api.setWatcher({ workspace, action: 'start' }), startOutcome)} className={secondaryButton}>
              Start now
            </button>
          )}
        </span>
      </div>
      <div className="mt-3 flex items-start justify-between gap-4 border-t border-border/30 pt-3">
        <div>
          <h3 className="text-xs font-semibold text-foreground">Also this project: {folderName(workspace)}</h3>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            Keep the project&rsquo;s memory in step with what Claude Code remembers about it, and its setup with your agents. {plural(watcher.workspaces.length, 'project')} in total.
          </p>
        </div>
        <Switch
          label={`Also sync ${folderName(workspace)}`}
          checked={workspaceWatched}
          disabled={busy}
          onChange={(on) => void run(() => api.setWorkspaceWatched({ workspace, watched: on }), on ? 'This project is synced too.' : 'This project is no longer synced.')}
        />
      </div>
      {watcher.logTail.length > 0 && (
        <details className="mt-3 text-xs">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">What it did lately</summary>
          <pre className="mono mt-2 max-h-56 overflow-auto rounded-lg border border-border bg-background p-2 text-[11px] leading-relaxed text-foreground">{watcher.logTail.join('\n')}</pre>
        </details>
      )}
    </section>
  );
}

/**
 * Tabbed editor for the central profile documents (`SOUL.md`, `IDENTITY.md`,
 * `USER.md`, `TOOLS.md`, `MEMORY.md`). Prompts before discarding unsaved edits
 * when switching tabs and syncs changes to agents on save.
 */
function ProfileEditor({ data, busy, onSave, onDirtyChange }: {
  data: MemoryPageData;
  busy: boolean;
  onSave: (id: ProfileDocKind, content: string) => Promise<boolean>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [tab, setTab] = useState<ProfileDocKind>('soul');
  const doc = data.docs.find((d) => d.id === tab) ?? data.docs[0];
  const saved = doc?.content ?? '';
  const [draft, setDraft] = useState(saved);
  // Reset the textarea when switching documents or after a save updates `saved`.
  useEffect(() => setDraft(saved), [tab, saved]);
  const dirty = draft !== saved;
  useEffect(() => {
    onDirtyChange(dirty);
    // Clear dirty state if the user navigates away from the Memory page.
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  if (!doc) return null;

  return (
    <section className={card}>
      <h2 className="text-sm font-semibold text-foreground">Your central documents</h2>
      <p className="mt-1 text-xs text-muted-foreground">One copy of each, in your “All projects” setup. Saving passes it on to every agent right away.</p>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {data.docs.map((d) => (
          <button
            key={d.id}
            type="button"
            aria-pressed={tab === d.id}
            onClick={() => {
              if (d.id !== tab && (!dirty || window.confirm('Open another document and discard your unsaved edits?'))) setTab(d.id);
            }}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${tab === d.id ? 'border-primary bg-primary/15 text-foreground' : 'border-border text-muted-foreground hover:text-foreground'}`}
          >
            {d.label}
          </button>
        ))}
      </div>
      <p className="my-3 text-xs text-muted-foreground">{DOC_HINTS[doc.id] ?? DEFAULT_CUSTOM_DOC_HINT}</p>
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        spellCheck={false}
        aria-label={doc.label}
        placeholder="This document is empty."
        className="mono h-72 w-full resize-y rounded-lg border border-border bg-background p-3 text-xs leading-relaxed text-foreground focus:border-primary focus:outline-none"
      />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" disabled={!dirty || busy} onClick={() => void onSave(doc.id, draft)} className={primaryButton}>
          Save and pass on
        </button>
        <button type="button" disabled={!dirty} onClick={() => setDraft(saved)} className={secondaryButton}>
          Undo my edits
        </button>
        <button
          type="button"
          title="Show in folder"
          aria-label={`Show ${doc.label} in folder: ${doc.path}`}
          onClick={() => void window.onesetupApi.openPathInExplorer(doc.path)}
          className="ml-auto inline-flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground hover:text-link"
        >
          <FolderOpen className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate font-mono">{doc.path}</span>
        </button>
      </div>
    </section>
  );
}

/**
 * Two-column settings card controlling (left) which central documents are
 * appended to generated agent instruction files, and (right) which agents
 * participate in two-way memory merging.
 */
function SettingsCard({ data, busy, onSave }: { data: MemoryPageData; busy: boolean; onSave: (settings: Partial<Omit<MemorySettings, 'watch'>>) => Promise<boolean> }) {
  const { settings, partLabels, targetLabels } = data;
  const parts = Object.keys(partLabels) as InstructionPart[];
  const targets = Object.keys(targetLabels) as MemoryTargetId[];
  // Filter `parts` rather than appending so the saved order always matches `partLabels`.
  const togglePart = (part: InstructionPart, on: boolean) =>
    void onSave({ instructions: on ? parts.filter((p) => p === part || settings.instructions.includes(p)) : settings.instructions.filter((p) => p !== part) });

  return (
    <section className={`${card} grid grid-cols-1 gap-4 lg:grid-cols-2`}>
      <div>
        <h2 className="text-sm font-semibold text-foreground">What every agent is told</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          The documents to add to the instructions of agents that cannot read them on their own, such as Claude Code, Codex, and Cursor.
        </p>
        <ul className="mt-3 space-y-1.5">
          {parts.map((part) => (
            <li key={part}>
              <label className="flex items-center gap-2 text-xs text-foreground">
                <input type="checkbox" disabled={busy} checked={settings.instructions.includes(part)} onChange={(e) => togglePart(part, e.target.checked)} />
                {partLabels[part]}
                {part === 'memory' && <span className="text-muted-foreground">(otherwise agents get it when a session starts)</span>}
              </label>
            </li>
          ))}
        </ul>
        <label className="mt-3 flex items-start gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            className="mt-0.5"
            disabled={busy}
            checked={settings.sanitizePersona !== false}
            aria-describedby="sanitize-persona-hint"
            onChange={(e) => void onSave({ sanitizePersona: e.target.checked })}
          />
          <span>
            Keep each agent's own identity
            <span id="sanitize-persona-hint" className="block text-[11px] text-muted-foreground">
              Removes lines like “You are Hermes” before passing your documents to coding tools, so Claude Code stays Claude Code.
            </span>
          </span>
        </label>
      </div>
      <div>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-foreground">Share memory with</h2>
            <p className="mt-1 text-xs text-muted-foreground">What one of these agents remembers, the others learn too. An entry removed in one is removed everywhere.</p>
          </div>
          <Switch label="Share memory" checked={settings.sync} disabled={busy} onChange={(on) => void onSave({ sync: on })} />
        </div>
        <ul className="mt-3 space-y-1.5">
          {targets.map((target) => (
            <li key={target}>
              <label className={`flex items-center gap-2 text-xs ${settings.sync ? 'text-foreground' : 'text-muted-foreground'}`}>
                <input
                  type="checkbox"
                  disabled={busy || !settings.sync}
                  checked={settings.targets[target]}
                  onChange={(e) => void onSave({ targets: { ...settings.targets, [target]: e.target.checked } })}
                />
                {targetLabels[target]}
              </label>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** Picks a status icon matching a memory location's mode and sync state. */
function ModeIcon({ location }: { location: MemoryLocation }) {
  if (location.mode === 'cloud') return <Cloud className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />;
  if (location.mode === 'agent-only') return <Lock className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />;
  if (location.inSync === false) return <CircleAlert className="h-3.5 w-3.5 text-warning" aria-hidden="true" />;
  return <Check className={`h-3.5 w-3.5 ${location.exists ? 'text-success' : 'text-muted-foreground'}`} aria-hidden="true" />;
}

/**
 * Lists every discovered memory file or cloud store across installed agents,
 * showing its entry count, sync status, and a button to reveal local files.
 */
function Inventory({ locations }: { locations: MemoryLocation[] }) {
  return (
    <ul className="divide-y divide-border/40">
      {locations.map((l) => (
        <li key={`${l.agent} ${l.label} ${l.path}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-xs">
          <ModeIcon location={l} />
          <span className="w-32 shrink-0 font-medium text-foreground">{l.agent}</span>
          <span className="min-w-0 flex-1 text-foreground">
            {l.label}
            {l.note && <span className="block text-[11px] text-muted-foreground">{l.note}</span>}
          </span>
          <span className="text-[11px] text-muted-foreground">
            {MODE_LABELS[l.mode]}
            {l.entries !== null ? `, ${l.entries} ${l.entries === 1 ? 'entry' : 'entries'}` : ''}
            {l.inSync === false ? ', changes waiting' : ''}
            {!l.exists && l.mode !== 'cloud' ? ', not there yet' : ''}
          </span>
          {l.path && l.mode !== 'cloud' && (
            <button
              type="button"
              title={l.path}
              aria-label={`Show ${l.label} in folder`}
              onClick={() => void window.onesetupApi.openPathInExplorer(l.path)}
              className="rounded-md p-1 text-muted-foreground hover:text-link"
            >
              <FolderOpen className="h-3.5 w-3.5" />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Renders the "Memory & soul" page, loading its own data via IPC and keeping
 * the rest of the desktop app in sync whenever documents, settings, or watcher
 * state change.
 *
 * @param props - Component props; see {@link MemoryPageProps}.
 * @returns The memory & soul page view.
 */
export function MemoryPage({ workspace, notify, onDirtyChange, onChanged, onReviewConflicts }: MemoryPageProps) {
  /** Snapshot of profile docs, settings, watcher status, and memory inventory. */
  const [data, setData] = useState<MemoryPageData | null>(null);
  /** Disables buttons and switches while an IPC write or sync is in flight. */
  const [busy, setBusy] = useState(false);
  const [conflictGroups, setConflictGroups] = useState<MemorySyncResult['conflictGroups']>([]);
  const api = window.onesetupApi;

  /** Fetches the latest Memory page data from the main process. */
  const load = useCallback(async () => {
    try {
      setData(await api.getMemoryPage({ workspace }));
    } catch (err) {
      notify('error', message(err));
    }
  }, [api, workspace, notify]);

  // Re-read quietly when files change on disk (for example after the background watcher syncs).
  const revision = useLiveRevision();
  useEffect(() => {
    void load();
  }, [load, revision]);

  /**
   * Runs one async IPC action with the busy lock, displays a toast outcome,
   * and refreshes both this page and the parent app dashboard afterward.
   *
   * @param action - Async IPC call to execute.
   * @param done - Static success message or callback turning the result into a toast.
   * @returns True if the action resolved without throwing; false when it failed.
   */
  const run = async (action: () => Promise<unknown>, done: string | ((result: never) => { kind: 'success' | 'error'; text: string })): Promise<boolean> => {
    setBusy(true);
    try {
      const result = await action();
      const outcome = typeof done === 'string' ? { kind: 'success' as const, text: done } : done(result as never);
      notify(outcome.kind, outcome.text);
      return true;
    } catch (err) {
      notify('error', message(err));
      return false;
    } finally {
      await load();
      await onChanged();
      setBusy(false);
    }
  };

  /** Runs an immediate two-way memory sync across all enabled agents. */
  const syncNow = () =>
    run(
      () => api.syncMemoryNow({ workspace }),
      (res: MemorySyncResult) => {
        setConflictGroups(res.conflictGroups);
        return res.error
          ? { kind: 'error', text: res.error }
          : res.conflicts.length > 0
            ? { kind: 'error', text: 'Memory sync found conflicts. Review the affected setups below.' }
            : { kind: 'success', text: res.changes.length > 0 ? `Synced. ${plural(res.changes.length, 'change')} made.` : 'Everything was already in step.' };
      }
    );

  return (
    <div className="space-y-4">
      <PageHeader
        title="Memory & soul"
        about="One SOUL.md, one profile, and one memory for all your agents, including desktop agents like Hermes and OpenClaw. Edit them here, and Onesetup keeps every agent in step."
      >
        <button type="button" disabled={busy || !data?.initialized} onClick={() => void syncNow()} className={primaryButton}>
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} /> Sync memory now
        </button>
      </PageHeader>
      {conflictGroups.length > 0 && (
        <section aria-label="Memory sync conflicts" className={card}>
          <h2 className="text-sm font-semibold text-warning">Memory sync conflicts</h2>
          <p className="text-xs text-muted-foreground">Open each affected setup on Home to review and resolve its conflicts.</p>
          {conflictGroups.map(({ workspace: affectedWorkspace, messages }) => (
            <div key={affectedWorkspace ?? 'global'} className="mt-2 text-xs [overflow-wrap:anywhere]">
              <h3 className="font-semibold">{affectedWorkspace ?? 'All projects'}</h3>
              <ul className="list-disc space-y-1 pl-5">
                {messages.map((detail, index) => <li key={index}>{detail}</li>)}
              </ul>
              <button type="button" className={`${secondaryButton} mt-2`} onClick={() => onReviewConflicts(affectedWorkspace)}>
                Review on Home
              </button>
            </div>
          ))}
        </section>
      )}

      {!data ? (
        <EmptyState>Loading...</EmptyState>
      ) : !data.initialized ? (
        <EmptyState>Set up “All projects” on Home first. Your central documents and memory are kept there.</EmptyState>
      ) : (
        <>
          <WatcherCard watcher={data.watcher} workspace={workspace} workspaceWatched={data.workspaceWatched} busy={busy} run={(action, done) => run(action, done).then(() => undefined)} />
          <ProfileEditor
            data={data}
            busy={busy}
            onDirtyChange={onDirtyChange}
            onSave={(id, content) => run(() => api.saveProfileDoc({ workspace, id, content }), (res: SyncResult) => syncOutcome(res, 'Saved.'))}
          />
          <SettingsCard data={data} busy={busy} onSave={(settings) => run(() => api.saveMemorySettings({ workspace, settings }), (res: SyncResult) => syncOutcome(res, 'Saved.'))} />
          {data.inventory.problem && <p className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs text-warning">{data.inventory.problem}</p>}
          <More title="Every memory on this computer" hint={`${plural(data.inventory.locations.length, 'place')} where agents keep what they remember, and how each is kept in step.`}>
            <Inventory locations={data.inventory.locations} />
          </More>
        </>
      )}
    </div>
  );
}
