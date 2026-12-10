import { useCallback, useEffect, useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { Toast, type ToastState } from './components/Toast';
import { Topbar } from './components/Topbar';
import { BackupsPage } from './pages/BackupsPage';
import { HandoffPage } from './pages/HandoffPage';
import { HooksAgentsPage } from './pages/HooksAgentsPage';
import { McpPage } from './pages/McpPage';
import { OverviewPage } from './pages/OverviewPage';
import { RulesPage } from './pages/RulesPage';
import { SkillsPage } from './pages/SkillsPage';
import type {
  ActiveScope,
  BackupEntry,
  DashboardData,
  HookManifestEntry,
  McpServerDef,
  NavTab,
  SkillEntry,
  SubagentItem,
} from './types/ipc';

const WORKSPACE_STORAGE_KEY = 'braid.desktop.workspace';

export function App() {
  const [scope, setScope] = useState<ActiveScope>('global');
  const [workspace, setWorkspace] = useState<string>(() => localStorage.getItem(WORKSPACE_STORAGE_KEY) || '');
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [mcpServers, setMcpServers] = useState<Record<string, McpServerDef>>({});
  const [rules, setRules] = useState<{
    filePath: string;
    content: string;
    previews: { claude: string; cursor: string; copilot: string; windsurf: string };
  }>({ filePath: '', content: '', previews: { claude: '', cursor: '', copilot: '', windsurf: '' } });
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [hooksAgents, setHooksAgents] = useState<{ hooks: HookManifestEntry[]; subagents: SubagentItem[] }>({
    hooks: [],
    subagents: [],
  });
  const [handoffData, setHandoffData] = useState<{
    handoff: string;
    decisions: string;
    globalMemory: string;
    globalActive: string;
    sessionLog: string;
    archives: Array<{ name: string; fullPath: string; mtime: string }>;
  }>({ handoff: '', decisions: '', globalMemory: '', globalActive: '', sessionLog: '', archives: [] });
  const [backups, setBackups] = useState<BackupEntry[]>([]);

  const notify = useCallback((kind: 'success' | 'error', message: string) => {
    setToast({ id: Date.now(), kind, message });
  }, []);

  const refreshAll = useCallback(
    async (targetScope = scope, targetWs = workspace) => {
      setBusy(true);
      try {
        const opts = { scope: targetScope, ...(targetWs ? { workspace: targetWs } : {}) };
        const dash = await window.braidApi.getDashboard(opts);
        setDashboard(dash);
        if (!targetWs && dash.workspace) {
          setWorkspace(dash.workspace);
        }
        const effectiveOpts = { scope: targetScope, workspace: targetWs || dash.workspace };
        const [mcps, rls, sks, ha, hf, bks] = await Promise.all([
          window.braidApi.getMcpServers(effectiveOpts),
          window.braidApi.getRules(effectiveOpts),
          window.braidApi.getSkills(effectiveOpts),
          window.braidApi.getHooksAndSubagents(effectiveOpts),
          window.braidApi.getHandoffAndMemory({ workspace: effectiveOpts.workspace }),
          window.braidApi.listBackups(effectiveOpts),
        ]);
        setMcpServers(mcps);
        setRules(rls);
        setSkills(sks);
        setHooksAgents(ha);
        setHandoffData(hf);
        setBackups(bks);
      } catch (err) {
        notify('error', err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [scope, workspace, notify]
  );

  useEffect(() => {
    void refreshAll(scope, workspace);
  }, [scope, workspace, refreshAll]);

  const handlePickWorkspace = async () => {
    const picked = await window.braidApi.pickWorkspaceFolder();
    if (picked) {
      localStorage.setItem(WORKSPACE_STORAGE_KEY, picked);
      setWorkspace(picked);
      setScope('workspace');
    }
  };

  const handleSyncNow = async () => {
    setBusy(true);
    try {
      const res = await window.braidApi.syncNow({ scope, workspace, scopeAll: scope });
      notify('success', res.changes.length === 0 ? 'Already in sync (0 changes).' : `Synced ${res.changes.length} item(s).`);
      await refreshAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleInitScope = async (importExisting: boolean) => {
    setBusy(true);
    try {
      const res = await window.braidApi.initScope({ scope, workspace, importExisting });
      notify('success', `Initialized ${scope}: ${res.created.length} file(s) created.`);
      await refreshAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const opts = { scope, workspace };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#0E1116] text-[#E6ECF4]">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        driftCount={dashboard?.check.changes.length || 0}
        counts={{
          mcpServers: dashboard?.counts.mcpServers || 0,
          skills: dashboard?.counts.skills || 0,
          hooks: dashboard?.counts.hooks || 0,
          subagents: dashboard?.counts.subagents || 0,
        }}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          scope={scope}
          onChangeScope={setScope}
          workspace={workspace || dashboard?.workspace || '...'}
          onPickWorkspace={() => void handlePickWorkspace()}
          inSync={dashboard?.check.inSync ?? true}
          driftCount={dashboard?.check.changes.length || 0}
          busy={busy}
          onSync={() => void handleSyncNow()}
          onRefresh={() => void refreshAll()}
          onJumpToDiff={() => setActiveTab('backups')}
        />

        <main className="flex-1 overflow-y-auto p-5">
          {!dashboard ? (
            <div className="flex h-full items-center justify-center text-xs text-[#8B97A8]">
              Loading Braid workbench...
            </div>
          ) : activeTab === 'overview' ? (
            <OverviewPage
              scope={scope}
              dashboard={dashboard}
              busy={busy}
              onInitScope={handleInitScope}
              onSyncNow={handleSyncNow}
            />
          ) : activeTab === 'mcp' ? (
            <McpPage
              scope={scope}
              servers={mcpServers}
              onUpsert={async (id, def) => {
                await window.braidApi.upsertMcpServer({ ...opts, id, def });
                notify('success', `Saved MCP server "${id}". Click Sync Now to propagate.`);
                await refreshAll();
              }}
              onToggle={async (id, enabled) => {
                await window.braidApi.toggleMcpServer({ ...opts, id, enabled });
                notify('success', `${enabled ? 'Enabled' : 'Disabled'} "${id}".`);
                await refreshAll();
              }}
              onDelete={async (id) => {
                await window.braidApi.deleteMcpServer({ ...opts, id });
                notify('success', `Removed "${id}" from mcp.json.`);
                await refreshAll();
              }}
            />
          ) : activeTab === 'rules' ? (
            <RulesPage
              scope={scope}
              filePath={rules.filePath}
              initialContent={rules.content}
              previews={rules.previews}
              onSaveAndSync={async (content) => {
                await window.braidApi.saveRules({ ...opts, content });
                await window.braidApi.syncNow({ ...opts, scopeAll: scope });
                notify('success', 'Saved AGENTS.md and synced rules.');
                await refreshAll();
              }}
            />
          ) : activeTab === 'skills' ? (
            <SkillsPage
              scope={scope}
              skills={skills}
              onCreateSkill={async (args) => {
                await window.braidApi.createSkill({ ...opts, ...args });
                await window.braidApi.syncNow({ ...opts, scopeAll: scope });
                notify('success', `Created and linked skill "${args.name}".`);
                await refreshAll();
              }}
            />
          ) : activeTab === 'hooks' ? (
            <HooksAgentsPage
              scope={scope}
              hooks={hooksAgents.hooks}
              subagents={hooksAgents.subagents}
              onToggleHook={async (id, enabled) => {
                await window.braidApi.toggleHook({ ...opts, id, enabled });
                await window.braidApi.syncNow({ ...opts, scopeAll: scope });
                notify('success', `${enabled ? 'Enabled' : 'Disabled'} hook "${id}".`);
                await refreshAll();
              }}
              onSaveSubagent={async (args) => {
                await window.braidApi.saveSubagent({ ...opts, ...args });
                await window.braidApi.syncNow({ ...opts, scopeAll: scope });
                notify('success', `Saved and synced subagent "${args.name}".`);
                await refreshAll();
              }}
              onDeleteSubagent={async (name) => {
                await window.braidApi.deleteSubagent({ ...opts, name });
                await window.braidApi.syncNow({ ...opts, scopeAll: scope });
                notify('success', `Deleted subagent "${name}".`);
                await refreshAll();
              }}
            />
          ) : activeTab === 'handoff' ? (
            <HandoffPage
              workspace={workspace || dashboard.workspace}
              data={handoffData}
              onSaveMemory={async (kind, content) => {
                await window.braidApi.saveMemoryFile({ kind, content, workspace });
                notify('success', `Saved ${kind} memory.`);
                await refreshAll();
              }}
              onInitHandoff={async () => {
                await window.braidApi.initHandoff({ workspace });
                notify('success', 'Initialized HANDOFF.md with current git context.');
                await refreshAll();
              }}
              onArchiveHandoff={async (slug) => {
                const res = await window.braidApi.archiveHandoff({ workspace, slug });
                notify('success', res.archivedTo ? `Archived to ${res.archivedTo}` : 'Nothing to archive.');
                await refreshAll();
              }}
            />
          ) : (
            <BackupsPage
              scope={scope}
              backups={backups}
              onRunDryRun={async () => window.braidApi.syncNow({ ...opts, dryRun: true, scopeAll: scope })}
              onRestoreBackup={async (backupFilePath, targetPath) => {
                const res = await window.braidApi.restoreBackupFile({ ...opts, backupFilePath, targetPath });
                notify('success', `Restored backup to ${res.restoredTo}`);
                await refreshAll();
              }}
            />
          )}
        </main>
      </div>

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
export default App;
