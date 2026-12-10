import { useEffect, useState } from 'react';
import { CheckCircle2, Plus, Search, XCircle } from 'lucide-react';
import type { ActiveScope, SkillEntry } from '../types/ipc';

interface SkillsPageProps {
  scope: ActiveScope;
  skills: SkillEntry[];
  onCreateSkill: (args: { name: string; description: string; body: string }) => Promise<void>;
}

export function SkillsPage({ scope, skills, onCreateSkill }: SkillsPageProps) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<SkillEntry | null>(skills[0] || null);
  const [content, setContent] = useState('');
  const [modalOpen, setModalOpen] = useState(false);

  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newBody, setNewBody] = useState('## Steps\n\n1. Inspect files first.\n2. Run verification checks.');

  const filtered = skills.filter(
    (s) =>
      s.name.toLowerCase().includes(query.toLowerCase()) ||
      s.description.toLowerCase().includes(query.toLowerCase())
  );

  useEffect(() => {
    if (!selected && skills[0]) setSelected(skills[0]);
  }, [skills, selected]);

  useEffect(() => {
    if (!selected) {
      setContent('');
      return;
    }
    void window.braidApi.readSkill({ skillMdPath: selected.skillMdPath }).then(setContent);
  }, [selected]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    await onCreateSkill({ name: newName, description: newDesc, body: newBody });
    setModalOpen(false);
    setNewName('');
    setNewDesc('');
  };

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#E6ECF4]">Canonical Skills ({skills.length})</h2>
          <p className="text-xs text-[#8B97A8]">
            Stored once in <code className="text-[#E6ECF4]">{scope === 'global' ? '~/.agents/skills' : '.agents/skills'}</code> and linked into each client.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#4F8BFF] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#3E7BFA]"
        >
          <Plus className="h-3.5 w-3.5" />
          New Skill
        </button>
      </div>

      <div className="grid min-h-[480px] flex-1 grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="flex flex-col rounded-xl border border-[#242C38] bg-[#151A22] p-3">
          <div className="relative mb-2.5">
            <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-[#8B97A8]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter skills..."
              className="w-full rounded-lg border border-[#242C38] bg-[#0E1116] py-1.5 pl-8 pr-3 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
            />
          </div>
          <div className="flex-1 space-y-1 overflow-y-auto pr-1">
            {filtered.map((s) => {
              const active = selected?.name === s.name;
              const allLinked = s.clientLinks.every((l) => l.linked);
              return (
                <button
                  key={s.name}
                  type="button"
                  onClick={() => setSelected(s)}
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition ${
                    active ? 'bg-[#4F8BFF]/15 text-[#E6ECF4]' : 'text-[#8B97A8] hover:bg-[#0E1116] hover:text-[#E6ECF4]'
                  }`}
                >
                  <span className="truncate font-medium">{s.name}</span>
                  {allLinked ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#2EC486]" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-[#E5A93C]" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col rounded-xl border border-[#242C38] bg-[#151A22] p-4 lg:col-span-2">
          {selected ? (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#242C38] pb-3">
                <div>
                  <div className="text-sm font-semibold text-[#E6ECF4]">{selected.name}</div>
                  <div className="mt-0.5 text-xs text-[#8B97A8]">{selected.description || 'No description'}</div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {selected.clientLinks.map((cl) => (
                    <span
                      key={cl.clientId}
                      className={`rounded-md border px-2 py-0.5 text-[10px] font-medium ${
                        cl.linked
                          ? 'border-[#2EC486]/30 bg-[#2EC486]/10 text-[#2EC486]'
                          : 'border-[#E5A93C]/30 bg-[#E5A93C]/10 text-[#E5A93C]'
                      }`}
                    >
                      {cl.clientId}: {cl.linked ? 'linked' : 'pending sync'}
                    </span>
                  ))}
                </div>
              </div>
              <pre className="mono flex-1 overflow-auto rounded-lg border border-[#242C38] bg-[#0E1116] p-3 text-xs leading-relaxed text-[#E6ECF4] whitespace-pre-wrap">
                {content}
              </pre>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center text-xs text-[#8B97A8]">
              Select a skill to inspect its SKILL.md and link health.
            </div>
          )}
        </div>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={(e) => void handleCreate(e)}
            className="w-full max-w-lg space-y-4 rounded-xl border border-[#242C38] bg-[#151A22] p-5 shadow-2xl"
          >
            <h3 className="text-sm font-semibold text-[#E6ECF4]">Create New Canonical Skill</h3>
            <div>
              <label className="mb-1 block text-xs text-[#8B97A8]">Skill Slug</label>
              <input
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="release-checklist"
                className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#8B97A8]">Description (trigger prompt)</label>
              <input
                required
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="Use this skill when preparing a release PR or npm publish."
                className="w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#8B97A8]">SKILL.md Instructions</label>
              <textarea
                rows={6}
                value={newBody}
                onChange={(e) => setNewBody(e.target.value)}
                className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] p-3 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg border border-[#242C38] px-3 py-1.5 text-xs text-[#8B97A8]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-[#4F8BFF] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#3E7BFA]"
              >
                Create &amp; Link
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
