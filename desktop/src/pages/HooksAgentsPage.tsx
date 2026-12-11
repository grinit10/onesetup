import { useEffect, useState } from 'react';
import { Bot, Plus, Save, ShieldCheck, Trash2 } from 'lucide-react';
import { InheritedList, type Inherited } from '../components/InheritedList';
import type { ActiveScope, HookManifestEntry, SubagentItem } from '../types/ipc';

interface HooksAgentsPageProps {
  scope: ActiveScope;
  hooks: HookManifestEntry[];
  subagents: SubagentItem[];
  inherited: Inherited<{ hooks: HookManifestEntry[]; subagents: SubagentItem[] }> | null;
  /** Actions resolve to false when they failed. */
  onToggleHook: (id: string, enabled: boolean) => Promise<boolean>;
  onSaveSubagent: (args: { name: string; description: string; readonly: boolean; body: string }) => Promise<boolean>;
  onDeleteSubagent: (name: string) => Promise<boolean>;
}

/** The agents that read global hooks are also the ones that read global subagents. */
const HOOK_AGENTS = 'Antigravity, Claude Code, Codex, and Cursor';

export function HooksAgentsPage({
  scope,
  hooks,
  subagents,
  inherited,
  onToggleHook,
  onSaveSubagent,
  onDeleteSubagent,
}: HooksAgentsPageProps) {
  /** Null while the form holds a new subagent. */
  const [selectedName, setSelectedName] = useState<string | null>(subagents[0]?.name ?? null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [readonly, setReadonly] = useState(true);
  const [body, setBody] = useState('');

  useEffect(() => {
    if (selectedName === null) return;
    const found = subagents.find((s) => s.name === selectedName) || subagents[0];
    if (found) {
      setSelectedName(found.name);
      setName(found.name);
      setDescription(found.description);
      setReadonly(found.readonly);
      setBody(found.body);
    }
  }, [subagents, selectedName]);

  const startNew = () => {
    setSelectedName(null);
    setName('');
    setDescription('Specializes in ...');
    setReadonly(true);
    setBody('When invoked:\n1. Inspect relevant files.\n2. Return concise findings.');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (!(await onSaveSubagent({ name, description, readonly, body }))) return;
    // A new subagent is saved under a simplified name.
    const known = subagents.some((s) => s.name === name.trim());
    setSelectedName(known ? name.trim() : name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, ''));
  };

  return (
    <div className="space-y-6">
      {/* Hooks Manifest */}
      <section className="space-y-3">
        <div>
          <h2 className="text-base font-semibold text-[#E6ECF4]">Lifecycle Hooks ({scope})</h2>
          <p className="text-xs text-[#8B97A8]">
            Managed via <code className="text-[#E6ECF4]">hooks.manifest.json</code> and compiled into Antigravity, Claude Code, and Codex formats.
          </p>
        </div>
        {hooks.length === 0 && (
          <p className="rounded-xl border border-dashed border-[#242C38] bg-[#151A22] p-4 text-xs text-[#8B97A8]">
            {scope === 'workspace' ? 'This repository has no hooks of its own.' : 'No hooks configured yet.'}
          </p>
        )}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {hooks.map((h) => {
            const enabled = h.enabled !== false;
            return (
              <div key={h.id} className="flex items-start justify-between gap-3 rounded-xl border border-[#242C38] bg-[#151A22] p-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-[#E5A93C]" />
                    <span className="text-sm font-semibold text-[#E6ECF4]">{h.id}</span>
                  </div>
                  <div className="text-xs text-[#8B97A8]">
                    Event: <span className="text-[#E6ECF4]">{h.event}</span>
                    {h.toolCategory ? ` (${h.toolCategory} -> run_command / Bash)` : ''}
                  </div>
                  <div className="font-mono text-[11px] text-[#8B97A8]">{h.script}</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  aria-label={`Enable ${h.id}`}
                  onClick={() => void onToggleHook(h.id, !enabled)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                    enabled
                      ? 'border-[#2EC486]/40 bg-[#2EC486]/15 text-[#2EC486]'
                      : 'border-[#242C38] bg-[#0E1116] text-[#8B97A8]'
                  }`}
                >
                  {enabled ? 'Enabled' : 'Disabled'}
                </button>
              </div>
            );
          })}
        </div>
        {inherited && (
          <InheritedList
            kind="hooks"
            agents={HOOK_AGENTS}
            items={inherited.items.hooks.map((h) => ({
              name: h.id,
              detail: h.event,
              disabled: h.enabled === false,
              alsoHere: hooks.some((own) => own.id === h.id),
            }))}
            onOpenGlobal={inherited.onOpenGlobal}
          />
        )}
      </section>

      {/* Subagents */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#E6ECF4]">Canonical Subagents ({subagents.length})</h2>
            <p className="text-xs text-[#8B97A8]">
              Compiled to Antigravity plugins, Claude Code <code className="text-[#E6ECF4]">agents/*.md</code>, and Codex <code className="text-[#E6ECF4]">agents/*.toml</code>.
            </p>
          </div>
          <button
            type="button"
            onClick={startNew}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
          >
            <Plus className="h-3.5 w-3.5" />
            New Subagent
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="space-y-1.5 rounded-xl border border-[#242C38] bg-[#151A22] p-3">
            {subagents.length === 0 && (
              <p className="p-2 text-xs text-[#8B97A8]">
                {scope === 'workspace' ? 'This repository has no subagents of its own.' : 'No subagents yet.'}
              </p>
            )}
            {subagents.map((sa) => (
              <div
                key={sa.name}
                className={`flex items-center justify-between rounded-lg pr-3 text-xs transition ${
                  selectedName === sa.name
                    ? 'bg-[#4F8BFF]/15 text-[#E6ECF4]'
                    : 'text-[#8B97A8] hover:bg-[#0E1116] hover:text-[#E6ECF4]'
                }`}
              >
                <button
                  type="button"
                  aria-current={selectedName === sa.name}
                  onClick={() => setSelectedName(sa.name)}
                  className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left font-medium"
                >
                  <Bot className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
                  <span className="truncate">{sa.name}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm(`Delete the subagent "${sa.name}"? A backup is kept.`)) void onDeleteSubagent(sa.name);
                  }}
                  className="text-[#8B97A8] hover:text-[#E55D5D]"
                  aria-label={`Delete ${sa.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          <form
            onSubmit={(e) => void handleSave(e)}
            className="space-y-3 rounded-xl border border-[#242C38] bg-[#151A22] p-4 lg:col-span-2"
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs text-[#8B97A8]">Subagent Name</span>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="security-auditor"
                  className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
                />
              </label>
              <div className="flex items-end">
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4]">
                  <input
                    type="checkbox"
                    checked={readonly}
                    onChange={(e) => setReadonly(e.target.checked)}
                    className="accent-[#4F8BFF]"
                  />
                  Read-only tool permissions
                </label>
              </div>
            </div>

            <label className="block">
              <span className="mb-1 block text-xs text-[#8B97A8]">Description</span>
              <input
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="mb-1 block text-xs text-[#8B97A8]">System Instructions</span>
              <textarea
                rows={7}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] p-3 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
              />
            </label>

            <div className="flex justify-end">
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
              >
                <Save className="h-3.5 w-3.5" />
                Save &amp; Sync Subagent
              </button>
            </div>
          </form>
        </div>
        {inherited && (
          <InheritedList
            kind="subagents"
            agents={HOOK_AGENTS}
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
