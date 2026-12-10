import { useEffect, useState } from 'react';
import { Archive, GitBranch, Save, Sparkles } from 'lucide-react';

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
  onSaveMemory: (kind: 'handoff' | 'decisions' | 'global-memory' | 'global-active', content: string) => Promise<void>;
  onInitHandoff: () => Promise<void>;
  onArchiveHandoff: (slug: string) => Promise<void>;
}

export function HandoffPage({
  workspace,
  data,
  onSaveMemory,
  onInitHandoff,
  onArchiveHandoff,
}: HandoffPageProps) {
  const [tab, setTab] = useState<'handoff' | 'decisions' | 'global-memory' | 'global-active'>('handoff');
  const [draft, setDraft] = useState('');
  const [slug, setSlug] = useState('session');

  const sourceMap = {
    handoff: data.handoff,
    decisions: data.decisions,
    'global-memory': data.globalMemory,
    'global-active': data.globalActive,
  };

  useEffect(() => {
    setDraft(sourceMap[tab]);
  }, [tab, data.handoff, data.decisions, data.globalMemory, data.globalActive]);

  const dirty = draft !== sourceMap[tab];

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#E6ECF4]">Cross-Agent Handoff &amp; Memory Center</h2>
          <p className="font-mono text-[11px] text-[#8B97A8]">Workspace: {workspace}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void onInitHandoff()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#242C38] bg-[#151A22] px-3 py-1.5 text-xs font-medium text-[#E6ECF4] hover:border-[#4F8BFF]"
          >
            <Sparkles className="h-3.5 w-3.5 text-[#4F8BFF]" />
            Init from Git
          </button>

          <div className="inline-flex items-center overflow-hidden rounded-lg border border-[#242C38] bg-[#151A22]">
            <input
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="slug"
              aria-label="Archive slug"
              className="mono w-24 bg-transparent px-2.5 py-1.5 text-xs text-[#E6ECF4] focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void onArchiveHandoff(slug)}
              className="inline-flex items-center gap-1 border-l border-[#242C38] px-2.5 py-1.5 text-xs font-medium text-[#E5A93C] hover:bg-[#E5A93C]/10"
            >
              <Archive className="h-3.5 w-3.5" />
              Archive
            </button>
          </div>

          <button
            type="button"
            disabled={!dirty}
            onClick={() => void onSaveMemory(tab, draft)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#4F8BFF] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#3E7BFA] disabled:opacity-40"
          >
            <Save className="h-3.5 w-3.5" />
            Save
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {(
          [
            ['handoff', 'Active HANDOFF.md'],
            ['decisions', 'Team DECISIONS.md'],
            ['global-memory', 'Global MEMORY.md'],
            ['global-active', 'Global active-context.md'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              tab === key
                ? 'border-[#4F8BFF] bg-[#4F8BFF]/15 text-[#E6ECF4]'
                : 'border-[#242C38] bg-[#151A22] text-[#8B97A8] hover:text-[#E6ECF4]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="grid min-h-[430px] flex-1 grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="flex flex-col rounded-xl border border-[#242C38] bg-[#151A22] p-3 lg:col-span-2">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            spellCheck={false}
            placeholder="No content yet..."
            className="mono flex-1 resize-none rounded-lg border border-[#242C38] bg-[#0E1116] p-3 text-xs leading-relaxed text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
          />
        </div>

        <div className="flex flex-col gap-3 rounded-xl border border-[#242C38] bg-[#151A22] p-4">
          <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#8B97A8]">
            <GitBranch className="h-3.5 w-3.5 text-[#4F8BFF]" />
            Archived Handoffs ({data.archives.length})
          </h3>
          {data.archives.length === 0 ? (
            <p className="text-xs text-[#8B97A8]">No archived handoffs yet.</p>
          ) : (
            <ul className="flex-1 space-y-1.5 overflow-y-auto text-xs">
              {data.archives.map((a) => (
                <li
                  key={a.fullPath}
                  onClick={() => void window.braidApi.openPathInExplorer(a.fullPath)}
                  className="cursor-pointer rounded-lg border border-[#242C38] bg-[#0E1116] px-2.5 py-2 hover:border-[#4F8BFF]/50"
                >
                  <div className="font-mono text-[11px] text-[#E6ECF4]">{a.name}</div>
                  <div className="mt-0.5 text-[10px] text-[#8B97A8]">{a.mtime.slice(0, 10)}</div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
