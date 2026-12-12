import { useCallback, useEffect, useRef, useState } from 'react';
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

const WORKSPACE_STORAGE_KEY = 'onesetup.desktop.workspace';

type Result<K extends keyof OnesetupApi> = Awaited<ReturnType<OnesetupApi[K]>>;

/**
 * Everything the pages show, together with the scope and workspace it came from. Pages also write to that scope and
 * workspace, so an edit can never end up in another place than the one it was read from. A part that could not be
 * read is null.
 */
interface Loaded {
  scope: ActiveScope;
  workspace: string;
  dashboard: Result<'getDashboard'>;
  mcpServers: Result<'getMcpServers'> | null;
  rules: Result<'getRules'> | null;
  skills: Result<'getSkills'> | null;
  hooksAgents: Result<'getHooksAndSubagents'> | null;
  handoff: Result<'getHandoffAndMemory'> | null;
  backups: Result<'listBackups'> | null;
  /** What agents also use in this workspace. Empty in the global scope. */
  global: {
    mcpServers: Result<'getMcpServers'> | null;
    skills: Result<'getSkills'> | null;
    hooksAgents: Result<'getHooksAndSubagents'> | null;
  };
}

type Outcome = string | { kind: 'success' | 'error'; message: string };

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function Notice({ children }: { children: string }) {
  return <div className="flex h-full items-center justify-center text-sm text-muted-foreground">{children}</div>;
}

export function App() {
  const [scope, setScope] = useState<ActiveScope>('global');
  /** Empty until a folder is chosen; the service then picks its own default. */
  const [workspace, setWorkspace] = useState<string>(() => localStorage.getItem(WORKSPACE_STORAGE_KEY) || '');
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const latestRequest = useRef(0);
  /** Whether the open page has edits that are not saved yet. */
  const dirty = useRef(false);

  const notify = useCallback((kind: 'success' | 'error', message: string) => {
    // Electron puts the IPC channel name in front of errors from the main process.
    const text = message.replace(/Error invoking remote method '[^']*': (?:Error: )?/g, '');
    setToast({ id: Date.now(), kind, message: text });
  }, []);

  const load = useCallback(async () => {
    const api = window.onesetupApi;
    latestRequest.current += 1;
    const request = latestRequest.current;
    const isLatest = () => request === latestRequest.current;
    setBusy(true);
    setLoadFailed(false);
    try {
      const dashboard = await api.getDashboard({ scope, ...(workspace ? { workspace } : {}) });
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
      if (problems.size > 0) notify('error', [...problems].join(' '));
    } catch (err) {
      if (!isLatest()) return;
      setLoadFailed(true);
      notify('error', errorText(err));
    } finally {
      if (isLatest()) setBusy(false);
    }
  }, [scope, workspace, notify]);

  const latestLoad = useRef(load);
  useEffect(() => {
    latestLoad.current = load;
    void load();
  }, [load]);
  /** Reload what is selected now, also when that changed while an action was running. */
  const refresh = useCallback(() => latestLoad.current(), []);

  /** Run an action, say how it went, and show the new state. Resolves to false when it failed. */
  const act = async (work: () => Promise<Outcome>): Promise<boolean> => {
    let ok = true;
    setBusy(true);
    try {
      const outcome = await work();
      if (typeof outcome === 'string') notify('success', outcome);
      else notify(outcome.kind, outcome.message);
    } catch (err) {
      ok = false;
      notify('error', errorText(err));
    }
    await refresh();
    return ok;
  };

  const setDirty = useCallback((value: boolean) => {
    dirty.current = value;
  }, []);
  const mayLeave = () => !dirty.current || window.confirm('Discard your unsaved edits?');
  const selectTab = (tab: NavTab) => {
    if (tab !== activeTab && mayLeave()) setActiveTab(tab);
  };
  const selectScope = (next: ActiveScope) => {
    if (next !== scope && mayLeave()) setScope(next);
  };
  const pickWorkspace = async () => {
    if (!mayLeave()) return;
    try {
      const picked = await window.onesetupApi.pickWorkspaceFolder();
      if (!picked) return;
      localStorage.setItem(WORKSPACE_STORAGE_KEY, picked);
      setWorkspace(picked);
      setScope('workspace');
    } catch (err) {
      notify('error', errorText(err));
    }
  };

  const current = loaded && loaded.scope === scope && (!workspace || loaded.workspace === workspace) ? loaded : null;
  const dashboard = current?.dashboard;
  const isSetUp = dashboard && (scope === 'workspace' ? dashboard.workspaceInitialized : dashboard.globalInitialized);
  const status = isSetUp ? { changes: dashboard.check.changes.length, conflicts: dashboard.check.conflicts.length } : null;
  /** These pages are about the project as a whole, so there is no setup to choose. */
  const hasScope = activeTab !== 'handoff' && activeTab !== 'security';

  const syncNow = () =>
    act(async () => {
      const res = await window.onesetupApi.syncNow({ scope, workspace: current?.workspace ?? workspace, scopeAll: scope });
      if (res.conflicts.length > 0) {
        return { kind: 'error', message: `${plural(res.changes.length, 'change')} made. ${plural(res.conflicts.length, 'conflict')} left alone; see Home.` };
      }
      return res.changes.length === 0 ? 'Your agents were already up to date.' : `Your agents are up to date. ${plural(res.changes.length, 'change')} made.`;
    });

  const renderPage = (data: Loaded) => {
    const api = window.onesetupApi;
    const opts = { scope: data.scope, workspace: data.workspace };
    /** Sync after an edit that was already saved. */
    const thenSync = async (done: string): Promise<Outcome> => {
      const { conflicts } = await api.syncNow({ ...opts, scopeAll: data.scope });
      return conflicts.length === 0 ? done : { kind: 'error', message: `${done} ${plural(conflicts.length, 'conflict')} left alone; see Home.` };
    };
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
                return `Your setup is ready. ${plural(res.created.length, 'file')} created.`;
              })
            }
            onSyncNow={syncNow}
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
                return `Saved "${id}". Choose “Update agents” to start using it.`;
              })
            }
            onToggle={(id, enabled) =>
              act(async () => {
                await api.toggleMcpServer({ ...opts, id, enabled });
                return `Turned ${enabled ? 'on' : 'off'} "${id}". Choose “Update agents” to apply it.`;
              })
            }
            onDelete={(id) =>
              act(async () => {
                await api.deleteMcpServer({ ...opts, id });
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
            onDirtyChange={setDirty}
            onSaveAndSync={(content) =>
              act(async () => {
                await api.saveRules({ ...opts, content });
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
            onToggleHook={(id, enabled) =>
              act(async () => {
                await api.toggleHook({ ...opts, id, enabled });
                return thenSync(`Turned ${enabled ? 'on' : 'off'} the hook.`);
              })
            }
            onSaveSubagent={(args) =>
              act(async () => {
                await api.saveSubagent({ ...opts, ...args });
                return thenSync(`Saved "${args.name}". Your agents can use it now.`);
              })
            }
            onDeleteSubagent={(name) =>
              act(async () => {
                await api.deleteSubagent({ ...opts, name });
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
                return 'Wrote the note. Read it before you share it.' + (res.archivedTo ? ' The earlier one is under “Older handoff notes”.' : '');
              })
            }
            onArchiveHandoff={() =>
              act(async () => {
                const res = await api.archiveHandoff({ workspace: data.workspace, slug: 'session' });
                return res.archivedTo ? 'Moved the note to “Older handoff notes”.' : 'There is no note to put away.';
              })
            }
          />
        );
      case 'memory':
        return <MemoryPage key={key} workspace={data.workspace} notify={notify} onDirtyChange={setDirty} onChanged={refresh} />;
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
            onRestoreSnapshot={(id) =>
              act(async () => {
                const res = await api.restoreSnapshot({ ...opts, id });
                const skipped = res.conflicts.length > 0 ? ` ${plural(res.conflicts.length, 'file')} changed since then, so left alone.` : '';
                return { kind: skipped ? 'error' : 'success', message: `Undone. ${plural(res.changes.length, 'file')} put back.${skipped}` };
              })
            }
            onRestoreBackup={(backupFilePath, targetPath) =>
              act(async () => {
                const res = await api.restoreBackupFile({ ...opts, backupFilePath, targetPath });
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
        waiting={status ? status.changes + status.conflicts : 0}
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
          onSync={() => void syncNow()}
          onRefresh={() => void refresh()}
          onShowConflicts={() => selectTab('overview')}
        />

        <main className="flex-1 overflow-y-auto p-5">
          {current ? (
            renderPage(current)
          ) : (
            <Notice>{loadFailed ? 'This setup could not be loaded. Fix the problem, then choose Refresh.' : 'Loading your setup...'}</Notice>
          )}
        </main>
      </div>

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
export default App;
