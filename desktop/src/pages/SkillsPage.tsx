import { useEffect, useState } from 'react';
import { CheckCircle2, CircleDashed, Plus, Search } from 'lucide-react';
import { InheritedList, type Inherited } from '../components/InheritedList';
import { Modal } from '../components/Modal';
import { EmptyState, PageHeader, primaryButton } from '../components/ui';
import type { ActiveScope, ClientId, SkillEntry } from '../types/ipc';
import { AGENT_NAMES, globalReaders } from '../words';

interface SkillsPageProps {
  scope: ActiveScope;
  skills: SkillEntry[];
  /** The agents this setup is for. Others never get a skill, so they say nothing about its state. */
  agents: ClientId[];
  inherited: Inherited<SkillEntry[]> | null;
  notify: (kind: 'success' | 'error', message: string) => void;
  /** Resolves to false when it failed. */
  onCreateSkill: (args: { name: string; description: string; body: string }) => Promise<boolean>;
}

export function SkillsPage({ scope, skills, agents, inherited, notify, onCreateSkill }: SkillsPageProps) {
  const [query, setQuery] = useState('');
  const [selectedName, setSelectedName] = useState<string | null>(null);
  // Looked up every time, so its link status is the current one.
  const selected = skills.find((s) => s.name === selectedName) ?? skills[0] ?? null;
  const skillMdPath = selected?.skillMdPath;
  const [content, setContent] = useState('');
  const [modalOpen, setModalOpen] = useState(false);

  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newBody, setNewBody] = useState('## Steps\n\n1. Inspect files first.\n2. Run verification checks.');

  const linksOf = (s: SkillEntry) => s.clientLinks.filter((l) => agents.includes(l.clientId));
  const filtered = skills.filter(
    (s) =>
      s.name.toLowerCase().includes(query.toLowerCase()) ||
      s.description.toLowerCase().includes(query.toLowerCase())
  );

  useEffect(() => {
    setContent('');
    if (!skillMdPath) return;
    let stale = false;
    window.onesetupApi
      .readSkill({ skillMdPath })
      .then((text) => {
        if (!stale) setContent(text);
      })
      .catch((err: unknown) => {
        if (!stale) notify('error', err instanceof Error ? err.message : String(err));
      });
    return () => {
      stale = true;
    };
  }, [skillMdPath, notify]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!(await onCreateSkill({ name: newName, description: newDesc, body: newBody }))) return;
    setModalOpen(false);
    setNewName('');
    setNewDesc('');
  };

  return (
    <div className="flex h-full flex-col gap-4">
      <PageHeader
        title="Skills"
        about="How-to guides for certain tasks, such as reviewing code or writing a release note. An agent opens one when your request matches its description."
      >
        <button type="button" onClick={() => setModalOpen(true)} className={primaryButton}>
          <Plus className="h-3.5 w-3.5" />
          New skill
        </button>
      </PageHeader>

      {skills.length === 0 && (
        <EmptyState>
          {scope === 'workspace' ? 'This project has no skills of its own.' : 'You have no skills yet.'} Choose <span className="text-foreground">New skill</span> to write one.
        </EmptyState>
      )}

      <div className={`min-h-[480px] flex-1 grid-cols-1 gap-4 lg:grid-cols-3 lg:grid-rows-[minmax(0,1fr)] ${skills.length === 0 ? 'hidden' : 'grid'}`}>
        <div className="flex max-h-80 min-h-0 flex-col rounded-xl border border-border bg-card p-3 lg:max-h-none">
          <div className="relative mb-2.5">
            <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search skills"
              placeholder={`Search ${skills.length} skills`}
              className="w-full rounded-lg border border-border bg-background py-1.5 pl-8 pr-3 text-xs text-foreground focus:border-primary focus:outline-none"
            />
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
            {filtered.map((s) => {
              const active = selected?.name === s.name;
              const allLinked = linksOf(s).every((l) => l.linked);
              return (
                <button
                  key={s.name}
                  type="button"
                  aria-current={active}
                  onClick={() => setSelectedName(s.name)}
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition ${
                    active ? 'bg-primary/15 text-foreground' : 'text-muted-foreground hover:bg-background hover:text-foreground'
                  }`}
                >
                  <span className="truncate font-medium">{s.name}</span>
                  {allLinked ? (
                    <CheckCircle2 aria-label="Your agents have it" className="h-3.5 w-3.5 shrink-0 text-success" />
                  ) : (
                    <CircleDashed aria-label="Not given to every agent yet" className="h-3.5 w-3.5 shrink-0 text-warning" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex max-h-[70vh] min-h-0 flex-col rounded-xl border border-border bg-card p-4 lg:col-span-2 lg:max-h-none">
          {selected ? (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-border/30 pb-3">
                <div>
                  <div className="text-sm font-semibold text-foreground">{selected.name}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">{selected.description || 'No description'}</div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {linksOf(selected).map((cl) => (
                    <span
                      key={cl.clientId}
                      className={`rounded-md border px-2 py-0.5 text-[10px] font-medium ${
                        cl.linked
                          ? 'border-success/30 bg-success/10 text-success'
                          : 'border-warning/30 bg-warning/10 text-warning'
                      }`}
                    >
                      {AGENT_NAMES[cl.clientId]}{cl.linked ? '' : ': not yet'}
                    </span>
                  ))}
                </div>
              </div>
              <pre
                key={selected.skillMdPath}
                tabIndex={0}
                role="region"
                aria-label="SKILL.md"
                className="mono min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-background p-3 text-xs leading-relaxed text-foreground whitespace-pre-wrap"
              >
                {content}
              </pre>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
              Choose a skill to read it.
            </div>
          )}
        </div>
      </div>

      {inherited && (
        <InheritedList
          kind="skills"
          agents={globalReaders('skills')}
          items={inherited.items.map((s) => ({
            name: s.name,
            detail: s.description,
            alsoHere: skills.some((own) => own.name === s.name),
          }))}
          onOpenGlobal={inherited.onOpenGlobal}
        />
      )}

      {modalOpen && (
        <Modal title="New skill" onClose={() => setModalOpen(false)}>
          <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">Name, in lowercase with dashes</span>
              <input
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="release-checklist"
                className="mono w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">When should an agent use it?</span>
              <input
                required
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="Use this skill when preparing a release PR or npm publish."
                className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-muted-foreground">What should the agent do?</span>
              <textarea
                rows={6}
                value={newBody}
                onChange={(e) => setNewBody(e.target.value)}
                className="mono w-full rounded-lg border border-border bg-background p-3 text-xs text-foreground focus:border-primary focus:outline-none"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-primary shadow-sm px-3.5 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary-hover"
              >
                Create skill
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
