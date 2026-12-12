/**
 * Left-hand navigation sidebar for the Onesetup desktop app.
 *
 * Groups pages into main workflow ("Home", "Continue work"), configuration sections ("Instructions",
 * "Memory & soul", "Skills", "MCP servers", "Hooks & subagents"), and safety tools ("Security
 * check", "Undo & backups"), alongside item count badges, pending-change warnings, the theme
 * switcher, and the app version footer.
 */
import { useState } from 'react';
import { BookOpen, Brain, FileText, GitBranch, History, Home, Layers, Plug, ShieldAlert, Zap } from 'lucide-react';
import { version } from '../../package.json';
import { applyTheme, savedTheme, type Theme } from '../theme';
import type { NavTab, SetupCounts } from '../types/ipc';

/** Props accepted by {@link Sidebar}. */
interface SidebarProps {
  /** Currently selected navigation tab. */
  activeTab: NavTab;
  /** Called when the user clicks a sidebar navigation button. */
  onSelectTab: (tab: NavTab) => void;
  /** Changes and conflicts that wait for an answer on the Home page. */
  waiting: number;
  /** Undefined while loading. */
  counts: SetupCounts | undefined;
  /** Global item counts inherited when viewing a workspace scope, or `null`/`undefined`. */
  inherited: SetupCounts | null | undefined;
}

/** Definition for a single clickable entry in the sidebar navigation menu. */
interface NavItem {
  /** Tab key passed to `onSelectTab`. */
  id: NavTab;
  /** Primary button title. */
  label: string;
  /** One-line plain-English subtitle explaining what the page does. */
  what: string;
  /** Lucide icon component. */
  icon: typeof Home;
  /** Optional selector returning the numeric badge count from {@link SetupCounts}. */
  count?: (counts: SetupCounts) => number;
}

/** Grouped navigation sections rendered in order inside the sidebar. */
const GROUPS: Array<{ title: string | null; items: NavItem[] }> = [
  {
    title: null,
    items: [
      { id: 'overview', label: 'Home', what: 'Is everything working?', icon: Home },
      { id: 'handoff', label: 'Continue work', what: 'Move a task to another agent', icon: GitBranch },
    ],
  },
  {
    title: 'Your setup',
    items: [
      { id: 'rules', label: 'Instructions', what: 'What all agents should know', icon: FileText },
      { id: 'memory', label: 'Memory & soul', what: 'One soul and memory for all', icon: Brain },
      { id: 'skills', label: 'Skills', what: 'How-to guides for tasks', icon: BookOpen, count: (c) => c.skills },
      { id: 'mcp', label: 'MCP servers', what: 'Connections to other tools', icon: Plug, count: (c) => c.mcpServers },
      { id: 'hooks', label: 'Hooks & subagents', what: 'Automatic scripts, helpers', icon: Zap, count: (c) => c.hooks + c.subagents },
    ],
  },
  {
    title: 'Safety',
    items: [
      { id: 'security', label: 'Security check', what: 'Find leaked keys and risks', icon: ShieldAlert },
      { id: 'backups', label: 'Undo & backups', what: 'Go back to an earlier setup', icon: History },
    ],
  },
];

/** Segmented color-theme options: `[themeValue, shortLabel, tooltipHint]`. */
const THEMES: Array<[Theme, string, string]> = [
  ['system', 'Auto', 'Same as your computer'],
  ['light', 'Light', 'Always light'],
  ['dark', 'Dark', 'Always dark'],
];

/** Segmented Auto / Light / Dark selector persisted to `localStorage` and Electron's window frame. */
function ThemeChoice() {
  const [theme, setTheme] = useState(savedTheme);
  return (
    <div role="group" aria-label="Colours" className="flex border border-border bg-background p-0.5">
      {THEMES.map(([value, label, hint]) => (
        <button
          key={value}
          type="button"
          title={hint}
          aria-pressed={theme === value}
          onClick={() => {
            applyTheme(value);
            setTheme(value);
          }}
          className={`flex-1 px-2 py-1 text-xs font-medium ${theme === value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * Persistent left sidebar showing brand header, grouped navigation tabs with live counts,
 * theme selector, and package version.
 *
 * @example
 * ```tsx
 * <Sidebar
 *   activeTab="overview"
 *   onSelectTab={setActiveTab}
 *   waiting={2}
 *   counts={dashboard?.counts}
 *   inherited={dashboard?.inherited}
 * />
 * ```
 */
export function Sidebar({ activeTab, onSelectTab, waiting, counts, inherited }: SidebarProps) {
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-sidebar">
      <div className="flex items-center gap-2.5 border-b border-border px-4 py-3.5">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/15 text-link">
          <Layers className="h-4.5 w-4.5" />
        </div>
        <div>
          <div className="text-sm font-bold tracking-tight text-foreground">Onesetup</div>
          <div className="text-[11px] text-muted-foreground">One setup for all your AI agents</div>
        </div>
      </div>

      <nav className="flex-1 space-y-4 overflow-y-auto p-3" aria-label="Pages">
        {GROUPS.map((group) => (
          <div key={group.title ?? 'main'} className="space-y-0.5">
            {group.title && <h2 className="px-3 pb-1 text-[11px] font-semibold text-muted-foreground">{group.title}</h2>}
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              const needsAnswer = item.id === 'overview' && waiting > 0;
              // Include inherited global items in workspace counts so badges reflect everything active in this project.
              const total = counts && item.count ? item.count(counts) + (inherited ? item.count(inherited) : 0) : null;
              const badge = needsAnswer ? waiting : total;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => onSelectTab(item.id)}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left transition ${
                    active ? 'bg-primary/15 ring-1 ring-primary/40' : 'hover:bg-card'
                  }`}
                >
                  <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-link' : 'text-muted-foreground'}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium text-foreground">{item.label}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">{item.what}</span>
                  </span>
                  {badge !== null && (
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${needsAnswer ? 'bg-warning/20 text-warning' : 'bg-muted text-muted-foreground'}`}>
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="space-y-2 border-t border-border px-4 py-3">
        <ThemeChoice />
        <div className="text-[11px] text-muted-foreground">Version {version}</div>
      </div>
    </aside>
  );
}
