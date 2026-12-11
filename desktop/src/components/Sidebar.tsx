import {
  Activity,
  BookOpen,
  Cpu,
  FileText,
  GitBranch,
  History,
  Layers,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { version } from '../../package.json';
import type { NavTab, SetupCounts } from '../types/ipc';
import { countLabel } from './SetupMap';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  driftCount: number;
  /** Undefined while loading. */
  counts: SetupCounts | undefined;
  inherited: SetupCounts | null | undefined;
}

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  icon: typeof Activity;
  badgeKey?: 'drift' | 'mcp' | 'skills' | 'hooks';
}> = [
  { id: 'handoff', label: 'Continue Work', icon: GitBranch },
  { id: 'overview', label: 'Overview', icon: Activity, badgeKey: 'drift' },
  { id: 'mcp', label: 'MCP Servers', icon: Cpu, badgeKey: 'mcp' },
  { id: 'rules', label: 'Rules (AGENTS.md)', icon: FileText },
  { id: 'skills', label: 'Skills', icon: BookOpen, badgeKey: 'skills' },
  { id: 'hooks', label: 'Hooks & Subagents', icon: ShieldCheck, badgeKey: 'hooks' },
  { id: 'security', label: 'Security Check', icon: ShieldAlert },
  { id: 'backups', label: 'Diff & Backups', icon: History },
];

export function Sidebar({ activeTab, onSelectTab, driftCount, counts, inherited }: SidebarProps) {
  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-[#242C38] bg-[#11151C]">
      <div className="flex items-center gap-2.5 border-b border-[#242C38] px-4 py-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#4F8BFF]/15 text-[#4F8BFF]">
          <Layers className="h-4.5 w-4.5" />
        </div>
        <div>
          <div className="text-sm font-bold tracking-tight text-[#E6ECF4]">Onesetup</div>
          <div className="text-[11px] text-[#8B97A8]">Continue in any agent</div>
        </div>
      </div>

      <nav className="flex-1 space-y-1 p-3" aria-label="Primary navigation">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          let badge: string | null = null;
          let badgeTone = 'bg-[#242C38] text-[#8B97A8]';

          if (item.badgeKey === 'drift' && driftCount > 0) {
            badge = `${driftCount}`;
            badgeTone = 'bg-[#E5A93C]/20 text-[#E5A93C]';
          } else if (!counts) {
            badge = null;
          } else if (item.badgeKey === 'mcp') {
            badge = countLabel(counts.mcpServers, inherited?.mcpServers);
          } else if (item.badgeKey === 'skills') {
            badge = countLabel(counts.skills, inherited?.skills);
          } else if (item.badgeKey === 'hooks') {
            badge = countLabel(counts.hooks + counts.subagents, inherited ? inherited.hooks + inherited.subagents : 0);
          }

          return (
            <button
              key={item.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => onSelectTab(item.id)}
              className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs font-medium transition ${
                active
                  ? 'bg-[#4F8BFF]/15 text-[#E6ECF4] ring-1 ring-[#4F8BFF]/40'
                  : 'text-[#8B97A8] hover:bg-[#151A22] hover:text-[#E6ECF4]'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Icon className={`h-4 w-4 ${active ? 'text-[#4F8BFF]' : 'text-[#8B97A8]'}`} />
                {item.label}
              </span>
              {badge !== null && (
                <span
                  title={inherited && item.badgeKey !== 'drift' ? 'This repository + your global setup' : undefined}
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${badgeTone}`}
                >
                  {badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="border-t border-[#242C38] px-4 py-3 text-[11px] text-[#8B97A8]">
        <div>onesetup v{version}</div>
        <div className="mt-0.5 text-[10px] text-[#8B97A8]">10 client adapters • local-first</div>
      </div>
    </aside>
  );
}
