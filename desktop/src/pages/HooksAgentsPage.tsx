import { useEffect, useState } from 'react';
import { Bot, Plus, Save, ShieldCheck, Trash2 } from 'lucide-react';
import type { ActiveScope, HookManifestEntry, SubagentItem } from '../types/ipc';

interface HooksAgentsPageProps {
  scope: ActiveScope;
  hooks: HookManifestEntry[];
  subagents: SubagentItem[];
  onToggleHook: (id: string, enabled: boolean) => Promise<void>;
  onSaveSubagent: (args: { name: string; description: string; readonly: boolean; body: string }) => Promise<void>;
  onDeleteSubagent: (name: string) => Promise<void>;
}

export function HooksAgentsPage({
  scope,
  hooks,
  subagents,
  onToggleHook,
  onSaveSubagent,
  onDeleteSubagent,
}: HooksAgentsPageProps) {
  const [selectedName, setSelectedName] = useState<string>(subagents[0]?.name || '');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [readonly, setReadonly] = useState(true);
  const [body, setBody] = useState('');

  useEffect(() => {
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
    setSelectedName('__new__');
    setName('');
    setDescription('Specializes in ...');
    setReadonly(true);
    setBody('When invoked:\n1. Inspect relevant files.\n2. Return concise findings.');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    await onSaveSubagent({ name, description, readonly, body });
    setSelectedName(name.trim().toLowerCase());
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
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#4F8BFF] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#3E7BFA]"
          >
            <Plus className="h-3.5 w-3.5" />
            New Subagent
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="space-y-1.5 rounded-xl border border-[#242C38] bg-[#151A22] p-3">
            {subagents.map((sa) => (
              <div
                key={sa.name}
                onClick={() => setSelectedName(sa.name)}
                className={`flex cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-xs transition ${
                  selectedName === sa.name
                    ? 'bg-[#4F8BFF]/15 text-[#E6ECF4]'
                    : 'text-[#8B97A8] hover:bg-[#0E1116] hover:text-[#E6ECF4]'
                }`}
              >
                <span className="flex items-center gap-2 font-medium">
                  <Bot className="h-3.5 w-3.5 text-[#38BDF8]" />
                  {sa.name}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void onDeleteSubagent(sa.name);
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
              <div>
                <label className="mb-1 block text-xs text-[#8B97A8]">Subagent Name</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="security-auditor"
                  className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
                />
              </div>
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

            <div>
              <label className="mb-1 block text-xs text-[#8B97A8]">Description</label>
              <input
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-[#8B97A8]">System Instructions</label>
              <textarea
                rows={7}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] p-3 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#4F8BFF] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#3E7BFA]"
              >
                <Save className="h-3.5 w-3.5" />
                Save &amp; Sync Subagent
              </button>
            </div>
          </form>
        </div>
      </section>
    </div>
  );
}
