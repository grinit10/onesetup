/**
 * @fileoverview "Hooks & Subagents" page for the Onesetup desktop app.
 *
 * Manages two related automation features for the active scope (global or project):
 * 1. **Hooks** — small scripts that run automatically at lifecycle moments (for
 *    example, blocking `git push --force` before a shell command runs). Users can
 *    turn individual hooks on or off.
 * 2. **Subagents** — specialized helper personas (such as `security-auditor`)
 *    with their own instructions and optional read-only restriction. Users can
 *    create, edit, or delete subagents and sync them to supported agents.
 *
 * When viewing a project (`scope === 'workspace'`), any global hooks or subagents
 * inherited from "All projects" are shown below each section via {@link InheritedList}.
 */
import { useEffect, useState } from 'react';
import { Bot, Plus, Trash2 } from 'lucide-react';
import { InheritedList, type Inherited } from '../components/InheritedList';
import { EmptyState, PageHeader, primaryButton, secondaryButton, Switch } from '../components/ui';
import type { ActiveScope, HookManifestEntry, SubagentItem } from '../types/ipc';
import { globalReaders } from '../words';

/** Props passed to {@link HooksAgentsPage}. */
interface HooksAgentsPageProps {
  /** Whether the user is editing global ("All projects") or project-level hooks/subagents. */
  scope: ActiveScope;
  /** Hooks configured in the active scope. */
  hooks: HookManifestEntry[];
  /** Subagents configured in the active scope. */
  subagents: SubagentItem[];
  /** Global hooks and subagents inherited when viewing a project, or `null` in global scope. */
  inherited: Inherited<{ hooks: HookManifestEntry[]; subagents: SubagentItem[] }> | null;
  /** Enables or disables a hook by ID and syncs agents; resolves to false when it failed. */
  onToggleHook: (id: string, enabled: boolean) => Promise<boolean>;
  /** Saves a new or updated subagent and syncs agents; resolves to false when it failed. */
  onSaveSubagent: (args: { name: string; description: string; readonly: boolean; body: string }) => Promise<boolean>;
  /** Deletes a subagent by name (after keeping a backup); resolves to false when it failed. */
  onDeleteSubagent: (name: string) => Promise<boolean>;
  /** Tells the app whether the subagent form has unsaved edits, so reloads and navigation wait for them. */
  onDirtyChange?: (dirty: boolean) => void;
}

/** Starter text for a new subagent. */
const NEW_DESCRIPTION = 'Specializes in ...';
const NEW_BODY = 'When invoked:\n1. Inspect relevant files.\n2. Return concise findings.';

/** Friendly titles and plain-English descriptions for built-in Onesetup hook scripts, keyed by filename. */
const KNOWN_HOOKS: Record<string, { title: string; what: string }> = {
  'guard-dangerous-git.mjs': { title: 'Git safety check', what: 'Stops an agent before it runs a git command that can destroy work, such as a forced push.' },
  'session-memory-inject.mjs': { title: 'Remember the last task', what: 'Gives an agent the handoff note when it starts, so it knows where the work stands.' },
  'auto-capture.mjs': { title: 'Always keep a note ready', what: 'Saves where the task stands.' },
};

/** Maps internal hook lifecycle event names to plain-English phrases describing when they run. */
const EVENTS: Record<string, string> = {
  PreToolUse: 'before an agent uses a tool',
  PostToolUse: 'after an agent used a tool',
  SessionStart: 'when an agent starts',
  SessionEnd: 'when an agent closes',
  Stop: 'after every answer',
  UserPromptSubmit: 'when you send a message',
};

/**
 * Turns a raw {@link HookManifestEntry} into a user-friendly title and
 * explanation sentence for display in the UI.
 *
 * @param h - The hook entry from the hooks manifest.
 * @returns A plain-English `{ title, what }` pair.
 *
 * @example
 * explainHook({
 *   id: 'guard-dangerous-git',
 *   event: 'PreToolUse',
 *   toolCategory: 'shell',
 *   script: 'hooks/guard-dangerous-git.mjs',
 * });
 * // => {
 * //   title: 'Git safety check',
 * //   what: 'Stops an agent before it runs a git command that can destroy work, such as a forced push. Runs before an agent runs a command.'
 * // }
 */
function explainHook(h: HookManifestEntry): { title: string; what: string } {
  // Split on both `/` and `\` so built-in script names match on Windows and macOS/Linux alike.
  const known = KNOWN_HOOKS[h.script.split(/[\\/]/).pop() ?? ''];
  const when = h.event === 'PreToolUse' && h.toolCategory === 'shell' ? 'before an agent runs a command' : (EVENTS[h.event] ?? `on ${h.event}`);
  return { title: known?.title ?? h.id, what: `${known ? `${known.what} ` : ''}Runs ${when}.` };
}

/**
 * Renders the "Hooks" and "Subagents" management sections.
 *
 * @param props - Component props; see {@link HooksAgentsPageProps}.
 * @returns The hooks and subagents page view.
 */
export function HooksAgentsPage({
  scope,
  hooks,
  subagents,
  inherited,
  onToggleHook,
  onSaveSubagent,
  onDeleteSubagent,
  onDirtyChange,
}: HooksAgentsPageProps) {
  /** Selected subagent name, or `null` while the form holds an unsaved new subagent. */
  const [selectedName, setSelectedName] = useState<string | null>(subagents[0]?.name ?? null);
  /** Subagent name input in the right-hand editor form. */
  const [name, setName] = useState('');
  /** Short "What is it good at?" description used by parent agents to decide when to delegate. */
  const [description, setDescription] = useState('');
  /** When true, the subagent is configured as read-only (cannot edit files). */
  const [readonly, setReadonly] = useState(true);
  /** Markdown instructions body for the subagent. */
  const [body, setBody] = useState('');

  /** The saved subagent whose text the form was filled with, or `null` for a new one. */
  const [shown, setShown] = useState<SubagentItem | null>(null);
  /** True when the form holds exactly what `s` has on disk. */
  const formIs = (s: SubagentItem | null | undefined): boolean =>
    Boolean(s) && name === s!.name && description === s!.description && readonly === s!.readonly && body === s!.body;
  const dirty =
    selectedName === null
      ? name.trim() !== '' || description !== NEW_DESCRIPTION || body !== NEW_BODY
      : shown !== null && !formIs(shown);

  // Fill the form from the selected subagent when the selection changes, or when the list reloads
  // with newer text. A reload never overwrites edits that are not saved yet.
  // Skip when `selectedName === null` so clicking "New subagent" does not get overwritten.
  useEffect(() => {
    if (selectedName === null) return;
    const found = subagents.find((s) => s.name === selectedName) || subagents[0];
    if (!found) return;
    const switching = shown?.name !== found.name;
    const untouched = formIs(shown) || formIs(found);
    if (!switching && !untouched) return;
    setShown(found);
    setSelectedName(found.name);
    setName(found.name);
    setDescription(found.description);
    setReadonly(found.readonly);
    setBody(found.body);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- formIs reads the form fields listed here
  }, [subagents, selectedName, shown, name, description, readonly, body]);

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  /** Asks before throwing away unsaved edits. */
  const mayDiscard = (): boolean => !dirty || window.confirm('Open another subagent and discard your unsaved edits?');

  /** Resets the form with starter text to author a brand-new subagent. */
  const startNew = () => {
    if (!mayDiscard()) return;
    setSelectedName(null);
    setShown(null);
    setName('');
    setDescription(NEW_DESCRIPTION);
    setReadonly(true);
    setBody(NEW_BODY);
  };

  /**
   * Validates and saves the subagent form, then selects the saved subagent
   * (computing its slugified name if it was newly created).
   *
   * @param e - Form submit event.
   */
  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (!(await onSaveSubagent({ name, description, readonly, body }))) return;
    // A new subagent is saved under a simplified lowercase kebab-case filename.
    const known = subagents.some((s) => s.name === name.trim());
    setSelectedName(known ? name.trim() : name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, ''));
  };

  return (
    <div className="space-y-8">
      {/* Hooks Manifest */}
      <section className="space-y-3">
        <PageHeader
          title="Hooks"
          about="Small scripts that run by themselves at certain moments, for example to stop a dangerous command. Turn off the ones you do not want."
        />
        {hooks.length === 0 && (
          <EmptyState>{scope === 'workspace' ? 'This project has no hooks of its own.' : 'You have no hooks yet.'}</EmptyState>
        )}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {hooks.map((h) => {
            const { title, what } = explainHook(h);
            return (
              <div key={h.id} className="flex items-start justify-between gap-3 rounded-xl border border-border bg-card p-4">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-foreground">{title}</h2>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{what}</p>
                  <p className="mt-1.5 break-all font-mono text-[11px] text-muted-foreground">{h.script}</p>
                </div>
                <Switch label={title} checked={h.enabled !== false} onChange={(next) => void onToggleHook(h.id, next)} />
              </div>
            );
          })}
        </div>
        {inherited && (
          <InheritedList
            kind="hooks"
            agents={globalReaders('hooks')}
            items={inherited.items.hooks.map((h) => ({
              name: explainHook(h).title,
              detail: explainHook(h).what,
              disabled: h.enabled === false,
              alsoHere: hooks.some((own) => own.id === h.id),
            }))}
            onOpenGlobal={inherited.onOpenGlobal}
          />
        )}
      </section>

      {/* Subagents */}
      <section className="space-y-3">
        <PageHeader
          title="Subagents"
          about="Helpers with their own instructions for one kind of job. Your agent can hand such a job to one, for example a code review."
        >
          <button type="button" onClick={startNew} className={secondaryButton}>
            <Plus className="h-3.5 w-3.5" />
            New subagent
          </button>
        </PageHeader>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="space-y-1.5 rounded-xl border border-border bg-card p-3">
            {subagents.length === 0 && (
              <p className="p-2 text-xs text-muted-foreground">
                {scope === 'workspace' ? 'This project has no subagents of its own.' : 'No subagents yet.'}
              </p>
            )}
            {subagents.map((sa) => (
              <div
                key={sa.name}
                className={`flex items-center justify-between rounded-lg pr-3 text-xs transition ${
                  selectedName === sa.name
                    ? 'bg-primary/15 text-foreground'
                    : 'text-muted-foreground hover:bg-background hover:text-foreground'
                }`}
              >
                <button
                  type="button"
                  aria-current={selectedName === sa.name}
                  onClick={() => {
                    if (sa.name !== selectedName && mayDiscard()) setSelectedName(sa.name);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left font-medium"
                >
                  <Bot className="h-3.5 w-3.5 shrink-0 text-info" />
                  <span className="truncate">{sa.name}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm(`Delete the subagent "${sa.name}"? A backup is kept.`)) void onDeleteSubagent(sa.name);
                  }}
                  className="text-muted-foreground hover:text-destructive"
                  aria-label={`Delete ${sa.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          <form
            onSubmit={(e) => void handleSave(e)}
            className="space-y-3 rounded-xl border border-border bg-card p-4 lg:col-span-2"
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs text-muted-foreground">Name</span>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="security-auditor"
                  className="mono w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                />
              </label>
              <div className="flex items-end">
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground">
                  <input
                    type="checkbox"
                    checked={readonly}
                    onChange={(e) => setReadonly(e.target.checked)}
                    className="accent-primary"
                  />
                  May only read, not change files
                </label>
              </div>
            </div>

            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">What is it good at?</span>
              <input
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">Its instructions</span>
              <textarea
                rows={7}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                className="mono w-full rounded-lg border border-border bg-background p-3 text-xs text-foreground focus:border-primary focus:outline-none"
              />
            </label>

            <div className="flex justify-end">
              <button
                type="submit"
                className={primaryButton}
              >
                Save and update agents
              </button>
            </div>
          </form>
        </div>
        {inherited && (
          <InheritedList
            kind="subagents"
            agents={globalReaders('subagents')}
            items={inherited.items.subagents.map((s) => ({
              name: s.name,
              detail: s.description,
              alsoHere: subagents.some((own) => own.name === s.name),
            }))}
            onOpenGlobal={inherited.onOpenGlobal}
          />
        )}
      </section>
    </div>
  );
}
