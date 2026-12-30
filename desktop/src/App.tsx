/**
 * Top-level shell for the Onesetup desktop app.
 *
 * This component owns the current scope ("global" for all projects vs. "workspace" for a single
 * repository), the selected workspace folder, the active navigation tab, and all data loaded from
 * the Electron main process via `window.onesetupApi`.
 *
 * Important safety rules enforced here:
 * - **Stale-response protection:** If the user switches scope or workspace while a read is still in
 *   flight, older responses are ignored (`latestRequest` and `current`) so old data never flashes or
 *   overwrites the new selection.
 * - **Unsaved-edits guard:** Pages with editors report dirty state through `setDirty`, prompting
 *   for confirmation before switching tabs, changing scope, or picking another workspace folder.
 * - **Partial-read tolerance:** A broken config file (for example invalid JSON in `mcp.json`) only
 *   blocks that specific tab instead of taking down the whole app.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { LiveRevision } from './live';
import { track } from './posthog';
import { Sidebar } from './components/Sidebar';
import { Toast, type ToastState } from './components/Toast';
import { Topbar } from './components/Topbar';
import { BackupsPage } from './pages/BackupsPage';
import { HandoffPage } from './pages/HandoffPage';
import { HooksAgentsPage } from './pages/HooksAgentsPage';
import { McpPage } from './pages/McpPage';
import { MemoryPage } from './pages/MemoryPage';
import { OverviewPage } from './pages/OverviewPage';
import { SecurityPage } from './pages/SecurityPage';
import { RulesPage } from './pages/RulesPage';
import { SkillsPage } from './pages/SkillsPage';
import type { ActiveScope, NavTab, OnesetupApi } from './types/ipc';
import { plural } from './words';

/** Browser storage key used to remember the last workspace folder the user picked. */
const WORKSPACE_STORAGE_KEY = 'onesetup.desktop.workspace';

/** Unwraps the resolved return type of any method on {@link OnesetupApi}. */
type Result<K extends keyof OnesetupApi> = Awaited<ReturnType<OnesetupApi[K]>>;

/**
 * Everything the pages show, together with the scope and workspace it came from. Pages also write to that scope and
 * workspace, so an edit can never end up in another place than the one it was read from. A part that could not be
 * read is null.
 */
interface Loaded {
  /** Whether this snapshot was loaded for `'global'` (all projects) or `'workspace'` (one project). */
  scope: ActiveScope;
  /** Absolute path to the workspace folder this snapshot belongs to. */
  workspace: string;
  /** High-level status, detected clients, counts, and sync/doctor checks for the Home page. */
  dashboard: Result<'getDashboard'>;
  /** Configured MCP servers for this scope, or `null` if `mcp.json` could not be parsed. */
  mcpServers: Result<'getMcpServers'> | null;
  /** Shared `AGENTS.md` content and client previews, or `null` if reading failed. */
  rules: Result<'getRules'> | null;
  /** Skills defined in this scope and their symlink status, or `null` if reading failed. */
  skills: Result<'getSkills'> | null;
  /** Hooks manifest entries and subagent definitions, or `null` if reading failed. */
  hooksAgents: Result<'getHooksAndSubagents'> | null;
  /** Handoff notes, decisions, global memory, and older archives, or `null` if reading failed. */
  handoff: Result<'getHandoffAndMemory'> | null;
  /** Timestamped backup snapshots available for restore, or `null` if listing failed. */
  backups: Result<'listBackups'> | null;
  /** What agents also use in this workspace. Empty in the global scope. */
  global: {
    /** Global MCP servers inherited by the current workspace. */
    mcpServers: Result<'getMcpServers'> | null;
    /** Global skills inherited by the current workspace. */
    skills: Result<'getSkills'> | null;
    /** Global hooks and subagents inherited by the current workspace. */
    hooksAgents: Result<'getHooksAndSubagents'> | null;
  };
}

/**
 * Return value of an action callback passed to `act`.
 * A plain string is shown as a success toast; an object lets the action report an error or warning message.
 */
type Outcome = string | { kind: 'success' | 'error'; message: string };

/**
 * Turns an unknown thrown value into a readable message for toast notifications.
 *
 * @param err - Caught error object or raw thrown value.
 * @returns Human-readable error message text.
 */
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Centered status message shown when the workspace is still loading or a page's files could not be read.
 *
 * @param props.children - Plain-language explanation to display in the center of the main pane.
 */
function Notice({ children }: { children: string }) {
  return <div className="flex h-full items-center justify-center text-sm text-muted-foreground">{children}</div>;
}

/**
 * Main desktop application component coordinating navigation, scope/workspace selection,
 * IPC data loading, action execution, and toast notifications.
 *
 * @example
 * ```tsx
 * <StrictMode>
 *   <App />
 * </StrictMode>
 * ```
 */
export function App() {
  const [scope, setScope] = useState<ActiveScope>('global');
  /** Empty until a folder is chosen; the service then picks its own default. */
  const [workspace, setWorkspace] = useState<string>(() => localStorage.getItem(WORKSPACE_STORAGE_KEY) || '');
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  /** True while an action the user started (save, sync, delete...) is running. Disables action buttons. */
  const [busy, setBusy] = useState(false);
  /** True while files are read because the user asked (Refresh, switching scope). Only spins the Refresh icon. */
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  /** Bumped when files change on disk, so panels that load their own data re-read them. See `live.ts`. */
  const [revision, setRevision] = useState(0);
  // Monotonic counter used to discard results from superseded load() calls.
  const latestRequest = useRef(0);
  /** Whether the open page has edits that are not saved yet. */
  const dirty = useRef(false);
  /** Number of actions running now; external changes wait until they finish. */
  const acting = useRef(0);
  /** An external change arrived while the user was editing or an action ran; apply it afterwards. */
  const pendingExternal = useRef(false);

  /**
   * Displays a toast banner in the bottom-right corner, stripping Electron's IPC wrapper prefix
   * so users see only the underlying error message.
   */
  const notify = useCallback((kind: 'success' | 'error', message: string) => {
    // Electron puts the IPC channel name in front of errors from the main process.
    const text = message.replace(/Error invoking remote method '[^']*': (?:Error: )?/g, '');
    setToast({ id: Date.now(), kind, message: text });
  }, []);

  /**
   * Loads dashboard data and every tab's state for the active scope and workspace.
   * Individual page reads are wrapped so one broken config file does not prevent other pages from opening.
   *
   * A `silent` load follows a change on disk: it shows no spinner and no error toast, and keeps the
   * current page if the read fails, so the window simply updates when it can.
   */
  const load = useCallback(async ({ silent = false }: { silent?: boolean } = {}) => {
    const api = window.onesetupApi;
    latestRequest.current += 1;
    const request = latestRequest.current;
    const isLatest = () => request === latestRequest.current;
    if (!silent) {
      setLoading(true);
      setLoadFailed(false);
    }
    try {
      const dashboard = await api.getDashboard({ scope, ...(workspace ? { workspace } : {}) });
      // Fall back to the main process's resolved workspace path when no folder has been chosen yet.
      const target = { scope, workspace: workspace || dashboard.workspace };
      const problems = new Set<string>();
      // One broken file must not keep the other pages from loading.
      const part = <T,>(promise: Promise<T>): Promise<T | null> =>
        promise.catch((err: unknown) => {
          problems.add(errorText(err));
          return null;
        });
      /** The same for the global setup, which only a workspace needs next to its own. */
      const globalPart = <T,>(read: (opts: { scope: 'global'; workspace: string }) => Promise<T>): Promise<T | null> =>
        scope === 'workspace' ? part(read({ scope: 'global', workspace: target.workspace })) : Promise.resolve(null);
      const [mcpServers, rules, skills, hooksAgents, handoff, backups, globalMcp, globalSkills, globalHooksAgents] = await Promise.all([
        part(api.getMcpServers(target)),
        part(api.getRules(target)),
        part(api.getSkills(target)),
        part(api.getHooksAndSubagents(target)),
        part(api.getHandoffAndMemory({ workspace: target.workspace })),
        part(api.listBackups(target)),
        globalPart(api.getMcpServers),
        globalPart(api.getSkills),
        globalPart(api.getHooksAndSubagents),
      ]);
      if (!isLatest()) return;
      setLoaded({
        ...target,
        dashboard,
        mcpServers,
        rules,
        skills,
        hooksAgents,
        handoff,
        backups,
        global: { mcpServers: globalMcp, skills: globalSkills, hooksAgents: globalHooksAgents },
      });
      if (problems.size > 0 && !silent) notify('error', [...problems].join(' '));
    } catch (err) {
      if (!isLatest() || silent) return;
      setLoadFailed(true);
      notify('error', errorText(err));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [scope, workspace, notify]);

  // Keep a ref to the latest `load` callback so `refresh()` after an async action always reloads
  // whatever scope/workspace is currently selected rather than a stale closure.
  const latestLoad = useRef(load);
  useEffect(() => {
    latestLoad.current = load;
    void load();
  }, [load]);
  /** Reload what is selected now, also when that changed while an action was running. */
  const refresh = useCallback(() => latestLoad.current(), []);

  /**
   * Show a change made outside this window (the background watcher, the CLI, an editor).
   * Never while the user has unsaved edits or an action is running: it waits, then runs once.
   */
  const applyExternalChange = useCallback(() => {
    if (dirty.current || acting.current > 0) {
      pendingExternal.current = true;
      return;
    }
    pendingExternal.current = false;
    void latestLoad.current({ silent: true });
    setRevision((r) => r + 1);
  }, []);

  // Listen for file changes from the main process, and re-read when the user comes back to the
  // window (agent config files outside the watched folders may have changed meanwhile).
  useEffect(() => {
    const unsubscribe = window.onesetupApi.onChanged(applyExternalChange);
    let lastFocus = Date.now();
    const onFocus = () => {
      if (Date.now() - lastFocus < 3000) return;
      lastFocus = Date.now();
      applyExternalChange();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', onFocus);
    };
  }, [applyExternalChange]);

  /** Run an action, say how it went, and show the new state. Resolves to false when it failed. */
  const act = async (work: () => Promise<Outcome>): Promise<boolean> => {
    let ok = true;
    acting.current += 1;
    setBusy(true);
    try {
      const outcome = await work();
      if (typeof outcome === 'string') notify('success', outcome);
      else notify(outcome.kind, outcome.message);
    } catch (err) {
      ok = false;
      notify('error', errorText(err));
    }
    try {
      await refresh();
    } finally {
      acting.current -= 1;
      if (acting.current === 0) {
        setBusy(false);
        // The reload above already showed the action's own changes; panels with their own data catch up here.
        if (pendingExternal.current && !dirty.current) {
          pendingExternal.current = false;
          setRevision((r) => r + 1);
        }
      }
    }
    return ok;
  };

  const setDirty = useCallback((value: boolean) => {
    const wasDirty = dirty.current;
    dirty.current = value;
    // Edits were saved or discarded: show what changed on disk in the meantime.
    if (wasDirty && !value && pendingExternal.current) queueMicrotask(applyExternalChange);
  }, [applyExternalChange]);
  /** Confirms before navigating away when the active page has unsaved editor changes. */
  const mayLeave = () => !dirty.current || window.confirm('Discard your unsaved edits?');
  const selectTab = (tab: NavTab) => {
    if (tab !== activeTab && mayLeave()) setActiveTab(tab);
  };
  const selectScope = (next: ActiveScope) => {
    if (next !== scope && mayLeave()) setScope(next);
  };
  /** Opens the native OS folder picker and switches the app into the chosen workspace scope. */
  const pickWorkspace = async () => {
    if (!mayLeave()) return;
    try {
      const picked = await window.onesetupApi.pickWorkspaceFolder();
      if (!picked) return;
      localStorage.setItem(WORKSPACE_STORAGE_KEY, picked);
      setWorkspace(picked);
      setScope('workspace');
      track('workspace_picked');
    } catch (err) {
      notify('error', errorText(err));
    }
  };

  // Only treat `loaded` as current if it matches the currently selected scope and workspace;
  // otherwise show the loading screen until the new snapshot finishes arriving.
  const current = loaded && loaded.scope === scope && (!workspace || loaded.workspace === workspace) ? loaded : null;
  /** While another scope or project loads, keep the last page on screen (dimmed, not clickable) instead of a blank "Loading" screen. */
  const stale = !current && loaded && !loadFailed ? loaded : null;

  // Watch the files of the project on screen, so changes made elsewhere show up by themselves.
  const watchedWorkspace = loaded?.workspace;
  useEffect(() => {
    // Live updates are a convenience: if watching fails, Refresh and window focus still work.
    if (watchedWorkspace) void window.onesetupApi.watchWorkspace(watchedWorkspace).catch(() => undefined);
  }, [watchedWorkspace]);
  const dashboard = current?.dashboard;
  const isSetUp = dashboard && (scope === 'workspace' ? dashboard.workspaceInitialized : dashboard.globalInitialized);
  const status = isSetUp ? { changes: dashboard.check.changes.length, conflicts: dashboard.check.conflicts.length, warnings: dashboard.check.warnings.length } : null;
  /** These pages are about the project as a whole, so there is no setup to choose. */
  const hasScope = activeTab !== 'handoff' && activeTab !== 'security';

  /** Syncs the currently selected scope to all configured agent targets. */
  const syncNow = () =>
    act(async () => {
      const res = await window.onesetupApi.syncNow({ scope, workspace: current?.workspace ?? workspace, scopeAll: scope });
      track('agents_synced', { scope, changes_count: res.changes.length, conflicts_count: res.conflicts.length });
      if (res.conflicts.length > 0) {
        return { kind: 'error', message: `${plural(res.changes.length, 'change')} made. ${plural(res.conflicts.length, 'conflict')} left alone; see Home.` };
      }
      if (res.warnings.length > 0) {
        return { kind: 'error', message: `${plural(res.changes.length, 'change')} made. Review ${plural(res.warnings.length, 'sync warning')} on Home.` };
      }
      return res.changes.length === 0 ? 'Your agents were already up to date.' : `Your agents are up to date. ${plural(res.changes.length, 'change')} made.`;
    });

  /**
   * Renders the page component corresponding to `activeTab` using the verified `data` snapshot.
   * Each page is keyed by `${data.scope} ${data.workspace}` so local draft state resets on switch.
   */
  const renderPage = (data: Loaded) => {
    const api = window.onesetupApi;
    const opts = { scope: data.scope, workspace: data.workspace };
    /** Sync after an edit that was already saved. */
    const thenSync = async (done: string): Promise<Outcome> => {
      const { conflicts } = await api.syncNow({ ...opts, scopeAll: data.scope });
      return conflicts.length === 0 ? done : { kind: 'error', message: `${done} ${plural(conflicts.length, 'conflict')} left alone; see Home.` };
    };
    /** Wraps global items with a quick-jump callback for the workspace view's inherited list. */
    const inherit = <T,>(items: T | null) => (items ? { items, onOpenGlobal: () => selectScope('global') } : null);
    // Selections on a page belong to one scope and workspace, so each combination gets a fresh page.
    const key = `${data.scope} ${data.workspace}`;

    switch (activeTab) {
      case 'overview':
        return (
          <OverviewPage
            key={key}
            scope={data.scope}
            dashboard={data.dashboard}
            busy={busy}
            onOpen={selectTab}
            onInitScope={(importExisting) =>
              act(async () => {
                const res = await api.initScope({ ...opts, importExisting });
                track('setup_initialized', { scope: data.scope, import_existing: Boolean(importExisting), files_created: res.created.length });
                return `Your setup is ready. ${plural(res.created.length, 'file')} created.`;
              })
            }
            onSyncNow={syncNow}
            onMergeConflict={(message) =>
              act(async () => {
                const result = await api.mergeTextConflict({ ...opts, message });
                if (!result.resolved) return { kind: 'error', message: 'The merge was saved. The conflict still needs attention on Home.' };
                if (result.warnings.length > 0) return { kind: 'error', message: 'Conflict merged. Review the remaining sync warnings on Home.' };
                return 'Merged the text into your shared setup and updated the agent.';
              })
            }
            notify={notify}
          />
        );
      case 'mcp':
        if (!data.mcpServers) return <Notice>mcp.json could not be read. Fix the file, then choose Refresh.</Notice>;
        return (
          <McpPage
            key={key}
            scope={data.scope}
            servers={data.mcpServers}
            inherited={inherit(data.global.mcpServers)}
            onUpsert={(id, def) =>
              act(async () => {
                await api.upsertMcpServer({ ...opts, id, def });
                track('mcp_server_saved', { scope: data.scope });
                return `Saved "${id}". Choose “Update agents” to start using it.`;
              })
            }
            onToggle={(id, enabled) =>
              act(async () => {
                await api.toggleMcpServer({ ...opts, id, enabled });
                track('mcp_server_toggled', { scope: data.scope, enabled });
                return `Turned ${enabled ? 'on' : 'off'} "${id}". Choose “Update agents” to apply it.`;
              })
            }
            onDelete={(id) =>
              act(async () => {
                await api.deleteMcpServer({ ...opts, id });
                track('mcp_server_deleted', { scope: data.scope });
                return `Removed "${id}". Choose “Update agents” to apply it, or “Undo & backups” to get it back.`;
              })
            }
          />
        );
      case 'rules':
        if (!data.rules) return <Notice>AGENTS.md could not be read. Fix the file, then choose Refresh.</Notice>;
        return (
          <RulesPage
            key={key}
            scope={data.scope}
            filePath={data.rules.filePath}
            hasGlobalRules={Boolean(data.dashboard.inherited?.rulesChars)}
            initialContent={data.rules.content}
            previews={data.rules.previews}
            warnings={data.rules.warnings}
            onDirtyChange={setDirty}
            onSaveAndSync={(content) =>
              act(async () => {
                await api.saveRules({ ...opts, content });
                track('rules_saved', { scope: data.scope });
                return thenSync('Saved. Your agents have the new instructions.');
              })
            }
          />
        );
      case 'skills':
        if (!data.skills) return <Notice>The skills could not be read. Fix the problem, then choose Refresh.</Notice>;
        return (
          <SkillsPage
            key={key}
            scope={data.scope}
            workspace={workspace}
            skills={data.skills}
            agents={
              data.dashboard.configuredClients.length > 0
                ? data.dashboard.configuredClients
                : data.dashboard.clients.filter((c) => c.installed).map((c) => c.id)
            }
            inherited={inherit(data.global.skills)}
            notify={notify}
            onCreateSkill={(args) =>
              act(async () => {
                await api.createSkill({ ...opts, ...args });
                track('skill_created', { scope: data.scope });
                return thenSync(`Created "${args.name}". Your agents can use it now.`);
              })
            }
          />
        );
      case 'hooks':
        if (!data.hooksAgents) return <Notice>The hooks or subagents could not be read. Fix the file, then choose Refresh.</Notice>;
        return (
          <HooksAgentsPage
            key={key}
            scope={data.scope}
            hooks={data.hooksAgents.hooks}
            subagents={data.hooksAgents.subagents}
            inherited={inherit(data.global.hooksAgents)}
            onDirtyChange={setDirty}
            onToggleHook={(id, enabled) =>
              act(async () => {
                await api.toggleHook({ ...opts, id, enabled });
                track('hook_toggled', { scope: data.scope, enabled });
                return thenSync(`Turned ${enabled ? 'on' : 'off'} the hook.`);
              })
            }
            onSaveSubagent={(args) =>
              act(async () => {
                await api.saveSubagent({ ...opts, ...args });
                track('subagent_saved', { scope: data.scope });
                return thenSync(`Saved "${args.name}". Your agents can use it now.`);
              })
            }
            onDeleteSubagent={(name) =>
              act(async () => {
                await api.deleteSubagent({ ...opts, name });
                track('subagent_deleted', { scope: data.scope });
                return thenSync(`Deleted "${name}". You can get it back in “Undo & backups”.`);
              })
            }
          />
        );
      case 'handoff':
        if (!data.handoff) return <Notice>The handoff note could not be read. Fix the file, then choose Refresh.</Notice>;
        return (
          <HandoffPage
            key={key}
            workspace={data.workspace}
            data={data.handoff}
            notify={notify}
            onChanged={refresh}
            onDirtyChange={setDirty}
            onSaveMemory={(kind, content) =>
              act(async () => {
                await api.saveMemoryFile({ kind, content, workspace: data.workspace });
                track('memory_note_saved', { note_kind: kind });
                return 'Saved the note.';
              })
            }
            onInitHandoff={() =>
              act(async () => {
                await api.initHandoff({ workspace: data.workspace });
                return 'Started a new handoff note.';
              })
            }
            onCaptureHandoff={(from) =>
              act(async () => {
                const res = await api.captureHandoff({ workspace: data.workspace, from });
                track('handoff_note_written', { source_agent: from, replaced_earlier_note: Boolean(res.archivedTo) });
                return 'Wrote the note. Read it before you share it.' + (res.archivedTo ? ' The earlier one is under “Older handoff notes”.' : '');
              })
            }
            onArchiveHandoff={() =>
              act(async () => {
                const res = await api.archiveHandoff({ workspace: data.workspace, slug: 'session' });
                if (res.archivedTo) track('handoff_note_archived');
                return res.archivedTo ? 'Moved the note to “Older handoff notes”.' : 'There is no note to put away.';
              })
            }
          />
        );
      case 'memory':
        return (
          <MemoryPage
            key={key}
            workspace={data.workspace}
            notify={notify}
            onDirtyChange={setDirty}
            onChanged={refresh}
            onReviewConflicts={(project) => {
              if (!mayLeave()) return;
              if (project) {
                localStorage.setItem(WORKSPACE_STORAGE_KEY, project);
                setWorkspace(project);
              }
              setScope(project ? 'workspace' : 'global');
              setActiveTab('overview');
            }}
          />
        );
      case 'security':
        return <SecurityPage key={key} workspace={data.workspace} notify={notify} />;
      case 'backups':
        if (!data.backups) return <Notice>The backups could not be read. Fix the problem, then choose Refresh.</Notice>;
        return (
          <BackupsPage
            key={key}
            scope={data.scope}
            workspace={data.workspace}
            backups={data.backups}
            notify={notify}
            onRestoreSnapshot={async (id) => {
              let conflicts: string[] = [];
              const ok = await act(async () => {
                const res = await api.restoreSnapshot({ ...opts, id });
                conflicts = res.conflicts;
                track('backup_snapshot_restored', { scope: data.scope, files_restored: res.changes.length, conflicts_count: res.conflicts.length });
                const skipped = res.conflicts.length > 0 ? ` ${plural(res.conflicts.length, 'file')} skipped. Review the list below.` : '';
                return { kind: skipped ? 'error' : 'success', message: `Undone. ${plural(res.changes.length, 'file')} put back.${skipped}` };
              });
              return ok ? conflicts : null;
            }}
            onRestoreBackup={(backupFilePath, targetPath) =>
              act(async () => {
                const res = await api.restoreBackupFile({ ...opts, backupFilePath, targetPath });
                track('backup_file_restored', { scope: data.scope });
                return `Put back ${res.restoredTo}`;
              })
            }
          />
        );
    }
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={selectTab}
        waiting={status ? status.changes + status.conflicts + status.warnings : 0}
        counts={dashboard?.counts}
        inherited={dashboard?.inherited}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          scope={hasScope ? scope : null}
          onChangeScope={selectScope}
          workspace={workspace || loaded?.workspace || '...'}
          onPickWorkspace={() => void pickWorkspace()}
          status={status}
          busy={busy}
          loading={loading}
          onSync={() => void syncNow()}
          onRefresh={() => void refresh()}
          onShowConflicts={() => selectTab('overview')}
        />

        <main className="flex-1 overflow-y-auto p-5" aria-busy={loading}>
          <LiveRevision.Provider value={revision}>
            {current || stale ? (
              // The same wrapper either way, so pages keep their state instead of remounting.
              // `h-full` keeps pages that fill the window (Skills) the same height as before.
              <div inert={!current} className={`h-full transition-opacity duration-150 motion-reduce:transition-none ${current ? '' : 'opacity-50'}`}>
                {renderPage((current ?? stale)!)}
              </div>
            ) : (
              <Notice>{loadFailed ? 'This setup could not be loaded. Fix the problem, then choose Refresh.' : 'Loading your setup...'}</Notice>
            )}
          </LiveRevision.Provider>
        </main>
      </div>

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
export default App;
