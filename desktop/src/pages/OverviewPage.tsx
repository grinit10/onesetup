import { useState } from 'react';
import { AlertTriangle, ArrowRight, Check, CheckCircle2, GitBranch, Minus } from 'lucide-react';
import { DiffView } from '../components/DiffView';
import { TerminalCommandPanel } from '../components/TerminalCommandPanel';
import { card, More, PageHeader, primaryButton, secondaryButton } from '../components/ui';
import type { ActiveScope, DashboardData, NavTab, SetupCounts, SyncResult } from '../types/ipc';
import { AGENT_NAMES, AGENT_READS, ALL_PARTS, folderName, PART_NAMES, plural, type SetupPart } from '../words';

interface OverviewPageProps {
  scope: ActiveScope;
  dashboard: DashboardData;
  busy: boolean;
  onOpen: (tab: NavTab) => void;
  onInitScope: (importExisting: boolean) => Promise<boolean>;
  onSyncNow: () => Promise<boolean>;
  notify: (kind: 'success' | 'error', message: string) => void;
}

const INTRO_KEY = 'onesetup.desktop.introSeen';

const STEPS = [
  ['Write your setup once', 'Instructions, skills, and connections to other tools live in one place: here.'],
  ['Onesetup gives it to your agents', 'Each agent, such as Claude Code or Codex, gets it in its own format.'],
  ['Switch agents any time', 'Hit a limit? Another agent continues the same task with the same setup.'],
];

const PARTS: Array<{ part: SetupPart; tab: NavTab; what: string; count: (c: SetupCounts) => number }> = [
  { part: 'rules', tab: 'rules', what: 'What every agent should know and follow, such as your coding style.', count: (c) => (c.rulesChars > 0 ? 1 : 0) },
  { part: 'skills', tab: 'skills', what: 'How-to guides an agent opens when a task needs them.', count: (c) => c.skills },
  { part: 'mcp', tab: 'mcp', what: 'Connections that let agents use other tools, such as a browser.', count: (c) => c.mcpServers },
  { part: 'hooks', tab: 'hooks', what: 'Scripts that run by themselves, such as a check before a risky command.', count: (c) => c.hooks },
  { part: 'subagents', tab: 'hooks', what: 'Helpers for one kind of job, such as reviewing code.', count: (c) => c.subagents },
];

/** How much there is of one part, and where it comes from. `shared` is null outside a project. */
function amount(part: SetupPart, own: number, shared: number | null): string {
  if (part === 'rules') return own ? 'Written' : shared ? 'From All projects' : 'Not written yet';
  if (!shared) return String(own);
  return own > 0 ? `${own} here, ${shared} from All projects` : `${shared} from All projects`;
}

export function OverviewPage({ scope, dashboard, busy, onOpen, onInitScope, onSyncNow, notify }: OverviewPageProps) {
  const [introSeen, setIntroSeen] = useState(() => localStorage.getItem(INTRO_KEY) !== null);
  const [preview, setPreview] = useState<SyncResult | null>(null);
  const { check, doctor, counts, inherited, configuredClients } = dashboard;
  const isInit = scope === 'workspace' ? dashboard.workspaceInitialized : dashboard.globalInitialized;
  const root = scope === 'workspace' ? dashboard.workspaceRoot : dashboard.globalRoot;
  const project = folderName(dashboard.workspace);
  const usable = dashboard.clients.filter((c) => c.scopeSupport.includes(scope));
  const installed = usable.filter((c) => c.installed);
  const missing = usable.filter((c) => !c.installed);

  const showChanges = async () => {
    try {
      setPreview(await window.onesetupApi.syncNow({ scope, workspace: dashboard.workspace, dryRun: true, scopeAll: scope }));
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    }
  };

  const status = !isInit ? (
    <>
      <h2 className="text-sm font-semibold text-foreground">{scope === 'global' ? 'You have no setup yet' : `${project} has no setup of its own`}</h2>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {scope === 'global'
          ? 'Start with the instructions, skills, and MCP servers your agents already have, or start empty.'
          : 'You only need one to share a setup with everyone who works on this project. Your “All projects” setup works here without it.'}
      </p>
      <div className="flex flex-wrap gap-2">
        {scope === 'global' && (
          <button type="button" disabled={busy} onClick={() => void onInitScope(true)} className={primaryButton}>
            Use what my agents have
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => void onInitScope(false)} className={secondaryButton}>
          {scope === 'global' ? 'Start empty' : 'Add a setup to this project'}
        </button>
      </div>
    </>
  ) : check.changes.length === 0 && check.conflicts.length === 0 ? (
    <>
      <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <CheckCircle2 className="h-5 w-5 text-success" />
        Your agents are up to date
      </h2>
      <p className="text-xs leading-relaxed text-muted-foreground">They have the setup shown below. There is nothing to do.</p>
    </>
  ) : (
    <>
      <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <AlertTriangle className="h-5 w-5 text-warning" />
        {check.changes.length > 0 ? `${plural(check.changes.length, 'change')} your agents do not have yet` : 'Some files need your attention'}
      </h2>
      {check.changes.length > 0 && (
        <>
          <p className="text-xs leading-relaxed text-muted-foreground">The setup changed, or one of your agents&apos; own files did. Updating brings them in line, and you can undo it.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void onSyncNow()} className={primaryButton}>
              Update agents
            </button>
            <button type="button" disabled={busy} onClick={() => void showChanges()} className={secondaryButton}>
              Show the changes first
            </button>
          </div>
        </>
      )}
      {check.conflicts.length > 0 && (
        <div className="w-full text-xs text-warning">
          <p>Conflicts. Onesetup left these alone, so nothing of yours is overwritten:</p>
          <ul className="mt-1.5 max-h-40 space-y-1 overflow-y-auto">
            {check.conflicts.map((c) => (
              <li key={c} className="rounded-md bg-background px-2.5 py-1.5 [overflow-wrap:anywhere]">
                {c}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );

  return (
    <div className="space-y-5">
      <PageHeader title="Home" about="See whether your agents have your latest setup, and what is in it." />

      {!introSeen && (
        <section aria-label="How Onesetup works" className="rounded-xl border border-primary/40 bg-primary/10 p-4">
          <div className="flex items-start justify-between gap-4">
            <h2 className="text-sm font-semibold text-foreground">How Onesetup works</h2>
            <button
              type="button"
              onClick={() => {
                localStorage.setItem(INTRO_KEY, '1');
                setIntroSeen(true);
              }}
              className="text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              Got it, hide this
            </button>
          </div>
          <ol className="mt-3 grid gap-4 md:grid-cols-3">
            {STEPS.map(([title, text], i) => (
              <li key={title} className="flex gap-3">
                <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/25 text-xs font-semibold text-foreground">
                  {i + 1}
                </span>
                <span>
                  <span className="block text-sm font-medium text-foreground">{title}</span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{text}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-label="Status" className={`${card} flex flex-col items-start gap-3`}>
          {status}
          {!doctor.ok && check.inSync && (
            <p className="text-xs text-warning">{plural(doctor.issues.length, 'problem')} found. Open “Technical details” at the bottom of this page.</p>
          )}
        </section>

        <section aria-label="Continue work" className={`${card} flex flex-col items-start gap-3`}>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <GitBranch className="h-5 w-5 text-link" />
            Continue a task in another agent
          </h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Hit a usage limit, or want another agent to take over? Onesetup writes down where your task in {project} stands, and the next agent carries on from there.
          </p>
          <button type="button" onClick={() => onOpen('handoff')} className={secondaryButton}>
            Choose an agent <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </section>
      </div>

      {preview && check.changes.length > 0 && (
        <section aria-label="Changes" className={card}>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-foreground">What “Update agents” would change</h2>
            <button type="button" onClick={() => setPreview(null)} className="text-xs font-medium text-muted-foreground hover:text-foreground">
              Close
            </button>
          </div>
          <div tabIndex={0} role="region" aria-label="List of changes" className="max-h-80 space-y-1 overflow-auto rounded-lg bg-background p-3 font-mono text-[11px] text-foreground">
            {preview.changes.map((c) => (
              <div key={c}>{c}</div>
            ))}
            {preview.diff && <DiffView diff={preview.diff} />}
          </div>
        </section>
      )}

      <section aria-labelledby="parts">
        <h2 id="parts" className="mb-3 text-sm font-semibold text-foreground">
          What is in this setup
        </h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {PARTS.map(({ part, tab, what, count }) => (
            <button key={part} type="button" onClick={() => onOpen(tab)} className={`${card} flex flex-col text-left transition hover:border-primary`}>
              <span className="text-sm font-semibold text-foreground">{PART_NAMES[part]}</span>
              <span className="mt-1 flex-1 text-xs leading-relaxed text-muted-foreground">{what}</span>
              <span className="mt-3 text-xs font-semibold text-link">{amount(part, count(counts), inherited && count(inherited))}</span>
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby="agents" className={card}>
        <h2 id="agents" className="text-sm font-semibold text-foreground">
          Your agents
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
          What each agent can get from {scope === 'global' ? 'your “All projects” setup' : `the setup inside ${project}`}. A dash means Onesetup cannot give it that part there.
        </p>
        {installed.length === 0 ? (
          <p className="mt-3 text-xs text-muted-foreground">No supported agent was found on this computer.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[560px] text-xs">
              <thead>
                <tr className="text-muted-foreground">
                  <th scope="col" className="py-2 text-left font-medium">
                    Agent
                  </th>
                  {ALL_PARTS.map((part) => (
                    <th key={part} scope="col" className="p-2 text-center font-medium">
                      {PART_NAMES[part]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {installed.map((client) => {
                  const off = configuredClients.length > 0 && !configuredClients.includes(client.id);
                  return (
                    <tr key={client.id} className="border-t border-border/30">
                      <th scope="row" className="py-2.5 text-left text-sm font-medium text-foreground">
                        {AGENT_NAMES[client.id]}
                        {off && <span className="ml-2 text-xs font-normal text-muted-foreground">not included in this setup</span>}
                      </th>
                      {ALL_PARTS.map((part) => {
                        const gets = !off && AGENT_READS[scope][client.id].includes(part);
                        const Icon = gets ? Check : Minus;
                        return (
                          <td key={part} className="px-2 py-2.5">
                            <Icon role="img" aria-label={gets ? 'Yes' : 'No'} className={`mx-auto h-4 w-4 ${gets ? 'text-success' : 'text-muted-foreground'}`} />
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {missing.length > 0 && (
          <p className="mt-3 border-t border-border/30 pt-3 text-xs text-muted-foreground">Also supported, but not found on this computer: {missing.map((c) => AGENT_NAMES[c.id]).join(', ')}.</p>
        )}
      </section>

      <TerminalCommandPanel notify={notify} />

      <More title="Technical details" hint="Where the files are, and the result of every check. Useful when something does not work.">
        <p className="text-xs text-muted-foreground">
          This setup is stored in{' '}
          <button type="button" onClick={() => void window.onesetupApi.openPathInExplorer(root)} className="break-all font-mono text-[11px] text-link hover:underline">
            {root}
          </button>
        </p>
        <div className="mt-3 max-h-64 space-y-1 overflow-y-auto rounded-lg bg-background p-3 font-mono text-[11px] text-muted-foreground">
          {doctor.issues.map((issue) => (
            <div key={issue} className="text-destructive">
              Problem: {issue}
            </div>
          ))}
          {doctor.summary.map((line, idx) => (
            <div key={idx} className={line.startsWith('===') ? 'pt-1 font-semibold text-foreground' : ''}>
              {line}
            </div>
          ))}
        </div>
      </More>
    </div>
  );
}
