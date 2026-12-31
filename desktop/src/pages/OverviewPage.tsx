/**
 * @fileoverview "Home" (Overview) dashboard page for the Onesetup desktop app.
 *
 * Gives the user an at-a-glance view of whether their agents are up to date
 * with the current scope's setup ("All projects" or the active project):
 * - First-run 3-step intro banner (dismissible via `localStorage`).
 * - Sync status card (initialize scope, update agents, preview dry-run diffs, or inspect conflicts).
 * - Quick shortcut to "Continue work" (agent handoff).
 * - Summary cards for the 5 setup parts (Instructions, Skills, MCP servers, Hooks, Subagents).
 * - Capability matrix showing which installed agents receive each part in this scope.
 * - {@link TerminalCommandPanel} and expandable "Technical details" (`doctor` output).
 */
import { useState } from 'react';
import { AlertTriangle, ArrowRight, Check, CheckCircle2, GitBranch, Minus } from 'lucide-react';
import { DiffView } from '../components/DiffView';
import { ContextSavingsPanel } from '../components/ContextSavingsPanel';
import { ContextSettingsPanel } from '../components/ContextSettingsPanel';
import { TerminalCommandPanel } from '../components/TerminalCommandPanel';
import { applyAnalytics } from '../posthog';
import { card, More, PageHeader, primaryButton, secondaryButton } from '../components/ui';
import type { ActiveScope, DashboardData, NavTab, SetupCounts, SyncResult } from '../types/ipc';
import { AGENT_NAMES, AGENT_READS, ALL_PARTS, folderName, PART_NAMES, plural, type SetupPart } from '../words';

/** Props passed to {@link OverviewPage}. */
interface OverviewPageProps {
  /** Whether the user is viewing global ("All projects") or the active project setup. */
  scope: ActiveScope;
  /** Full dashboard snapshot returned by the main process (status, counts, clients, doctor checks). */
  dashboard: DashboardData;
  /** True while an init or sync action is running in the parent app shell. */
  busy: boolean;
  /** Switches to another navigation tab (for example, clicking a part card opens Rules or Skills). */
  onOpen: (tab: NavTab) => void;
  /** Initializes the active scope; when `importExisting` is true, imports current agent configs. */
  onInitScope: (importExisting: boolean) => Promise<boolean>;
  /** Syncs the active scope's canonical files out to all configured agents. */
  onSyncNow: () => Promise<boolean>;
  /** Keeps the agent's Markdown in the shared file and syncs the affected agent. */
  onMergeConflict: (message: string) => Promise<boolean>;
  /** Shows a toast banner in the desktop app. */
  notify: (kind: 'success' | 'error', message: string) => void;
}

/** `localStorage` key used to remember that the user dismissed the 3-step intro banner. */
const INTRO_KEY = 'onesetup.desktop.introSeen';

const CONFLICT_GUIDANCE = {
  text: 'Copy the agent file’s existing content into the shared file and save it.',
  mcp: 'Compare the server settings. Make the definitions match, or give the shared server a different ID.',
  hook: 'Compare the hook settings. To keep both hooks, give the shared hook a different ID.',
  skill: 'Compare the skill folders. Make their contents match, or rename the shared skill folder to keep both.',
  subagent: 'Compare the subagent definitions. To keep both, give the shared definition a different name.',
  command: 'Compare the command prompts. To keep both, give the shared command a different name.',
};

/** Plain-English 3-step overview shown to first-time users until dismissed. */
const STEPS = [
  ['Write your setup once', 'Instructions, skills, and connections to other tools live in one place: here.'],
  ['Onesetup gives it to your agents', 'Each agent, such as Claude Code or Codex, gets it in its own format.'],
  ['Switch agents any time', 'Hit a limit? Another agent continues the same task with the same setup.'],
];

/**
 * Configuration for the five "What is in this setup" summary cards, mapping each
 * setup part to its navigation tab, description, and count extractor.
 */
const PARTS: Array<{ part: SetupPart; tab: NavTab; what: string; count: (c: SetupCounts) => number }> = [
  { part: 'rules', tab: 'rules', what: 'What every agent should know and follow, such as your coding style.', count: (c) => (c.rulesChars > 0 ? 1 : 0) },
  { part: 'skills', tab: 'skills', what: 'How-to guides an agent opens when a task needs them.', count: (c) => c.skills },
  { part: 'mcp', tab: 'mcp', what: 'Connections that let agents use other tools, such as a browser.', count: (c) => c.mcpServers },
  { part: 'hooks', tab: 'hooks', what: 'Scripts that run by themselves, such as a check before a risky command.', count: (c) => c.hooks },
  { part: 'subagents', tab: 'hooks', what: 'Helpers for one kind of job, such as reviewing code.', count: (c) => c.subagents },
];

/**
 * Formats the count label shown at the bottom of each setup-part card,
 * combining the current scope's count with inherited "All projects" items when
 * viewing a project. `shared` is `null` outside a project.
 *
 * @param part - Which setup part is being summarized (`'rules'`, `'skills'`, etc.).
 * @param own - Count (or 1/0 for rules) defined in the current scope.
 * @param shared - Count inherited from "All projects", or `null` when viewing global scope.
 * @returns Human-readable summary string.
 *
 * @example
 * amount('skills', 2, 5);      // => "2 here, 5 from All projects"
 * amount('skills', 0, 5);      // => "5 from All projects"
 * amount('rules', 0, 1);       // => "From All projects"
 */
function amount(part: SetupPart, own: number, shared: number | null): string {
  if (part === 'rules') return own ? 'Written' : shared ? 'From All projects' : 'Not written yet';
  if (!shared) return String(own);
  return own > 0 ? `${own} here, ${shared} from All projects` : `${shared} from All projects`;
}

/**
 * Renders the "Home" overview page for the active scope.
 *
 * @param props - Component props; see {@link OverviewPageProps}.
 * @returns The Home dashboard view.
 */
export function OverviewPage({ scope, dashboard, busy, onOpen, onInitScope, onSyncNow, onMergeConflict, notify }: OverviewPageProps) {
  /** Whether the user has previously dismissed the "How Onesetup works" banner. */
  const [introSeen, setIntroSeen] = useState(() => localStorage.getItem(INTRO_KEY) !== null);
  /** Shared revision bumped whenever either context card updates settings, so both refresh immediately. */
  const [contextRev, setContextRev] = useState(0);
  const bumpContext = () => setContextRev((value) => value + 1);
  /** Dry-run sync preview returned when the user clicks "Show the changes first". */
  const [preview, setPreview] = useState<SyncResult | null>(null);
  const { check, doctor, counts, inherited, configuredClients } = dashboard;
  const conflictDetails = new Map(check.conflictDetails?.map((conflict) => [conflict.message, conflict]));
  const isInit = scope === 'workspace' ? dashboard.workspaceInitialized : dashboard.globalInitialized;
  const root = scope === 'workspace' ? dashboard.workspaceRoot : dashboard.globalRoot;
  const project = folderName(dashboard.workspace);
  // Only show agents that actually support reading config from the active scope (global vs project).
  const usable = dashboard.clients.filter((c) => c.scopeSupport.includes(scope));
  const installed = usable.filter((c) => c.installed);
  const missing = usable.filter((c) => !c.installed);

  /**
   * Runs a dry-run sync (`dryRun: true`) without modifying files on disk so the
   * user can inspect the exact file changes and diffs before clicking "Update agents".
   */
  const showChanges = async () => {
    try {
      setPreview(await window.onesetupApi.syncNow({ scope, workspace: dashboard.workspace, dryRun: true, scopeAll: scope }));
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    }
  };

  const showFile = async (filePath: string) => {
    try {
      await window.onesetupApi.openPathInExplorer(filePath);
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
  ) : check.changes.length === 0 && check.conflicts.length === 0 && check.warnings.length === 0 ? (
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
        {check.changes.length > 0 ? `${plural(check.changes.length, 'change')} your agents do not have yet` : 'Some setup needs your attention'}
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
          {conflictDetails.size > 0 && (
            <p>Review the items below, then choose Update agents after making changes.</p>
          )}
          <ul className="mt-1.5 max-h-60 space-y-1 overflow-y-auto">
            {check.conflicts.map((message) => {
              const conflict = conflictDetails.get(message);
              return (
                <li key={message} className="space-y-2 rounded-md bg-background px-2.5 py-1.5 [overflow-wrap:anywhere]">
                  <p>{message}</p>
                  {conflict && (
                    <>
                      <p>{CONFLICT_GUIDANCE[conflict.kind]}</p>
                      <div className="flex flex-wrap gap-2">
                        {conflict.autoMerge && (
                          <button
                            type="button"
                            disabled={busy}
                            className={primaryButton}
                            onClick={() => {
                              if (window.confirm('Add the agent’s text to the shared file and update this agent? Onesetup saves backups of changed files.')) {
                                void onMergeConflict(message);
                              }
                            }}
                          >
                            Merge and sync
                          </button>
                        )}
                        <button type="button" className={secondaryButton} onClick={() => void showFile(conflict.clientPath)}>
                          {conflict.kind === 'skill' ? 'Locate agent skill folder' : 'Locate agent file'}
                        </button>
                        <button type="button" className={secondaryButton} onClick={() => void showFile(conflict.sourcePath)}>
                          {conflict.kind === 'skill' || conflict.kind === 'subagent' || conflict.kind === 'command' ? 'Locate shared folder' : 'Locate shared file'}
                        </button>
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          {conflictDetails.size > 0 && check.changes.length === 0 && (
            <button type="button" disabled={busy} onClick={() => void onSyncNow()} className={`${primaryButton} mt-3`}>
              Update agents
            </button>
          )}
        </div>
      )}
      {check.warnings.length > 0 && (
        <ul aria-label="Sync warnings" className="space-y-1 text-xs text-warning [overflow-wrap:anywhere]">
          {check.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
        </ul>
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

      {scope === 'global' && <ContextSettingsPanel syncRevision={contextRev} onChanged={bumpContext} />}
      {scope === 'global' && <ContextSavingsPanel syncRevision={contextRev} onChanged={bumpContext} />}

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
                  // An empty `configuredClients` array means no client filter is set (all agents included).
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
      <button
        type="button"
        className="self-start text-sm text-muted-foreground underline hover:text-foreground"
        onClick={() => void window.onesetupApi.showAdoption()
          .then(applyAnalytics)
          .catch((err: unknown) => notify('error', err instanceof Error ? err.message : String(err)))}
      >
        Usage reporting
      </button>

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
