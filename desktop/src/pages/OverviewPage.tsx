import { useState } from 'react';
import { CheckCircle2, ExternalLink, FolderPlus, AlertTriangle, Stethoscope } from 'lucide-react';
import { SetupMap } from '../components/SetupMap';
import { TerminalCommandPanel } from '../components/TerminalCommandPanel';
import type { ActiveScope, ClientId, DashboardData } from '../types/ipc';

interface OverviewPageProps {
  scope: ActiveScope;
  dashboard: DashboardData;
  busy: boolean;
  onInitScope: (importExisting: boolean) => Promise<boolean>;
  onSyncNow: () => Promise<boolean>;
  notify: (kind: 'success' | 'error', message: string) => void;
}

export function OverviewPage({ scope, dashboard, busy, onInitScope, onSyncNow, notify }: OverviewPageProps) {
  const [selectedClientId, setSelectedClientId] = useState<ClientId | null>(null);
  const isInit = scope === 'workspace' ? dashboard.workspaceInitialized : dashboard.globalInitialized;
  const activeRoot = scope === 'workspace' ? dashboard.workspaceRoot : dashboard.globalRoot;

  return (
    <div className="space-y-5">
      {!isInit && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#4F8BFF]/40 bg-[#4F8BFF]/10 p-4">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF4]">
              {scope === 'global' ? 'Global ~/.agents/ not initialized' : 'Workspace .agents/ not initialized'}
            </h2>
            <p className="mt-1 text-xs text-[#8B97A8]">
              Scaffold <code className="text-[#E6ECF4]">{activeRoot}</code> and optionally import existing client skills &amp; MCP servers.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void onInitScope(false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#242C38] bg-[#151A22] px-3 py-1.5 text-xs font-medium text-[#E6ECF4] hover:border-[#4F8BFF]"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              Initialize Empty
            </button>
            {scope === 'global' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onInitScope(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                Initialize &amp; Import Existing
              </button>
            )}
          </div>
        </div>
      )}

      {/* Setup map */}
      <SetupMap
        scope={scope}
        clients={dashboard.clients}
        capabilities={dashboard.capabilities}
        inSync={dashboard.check.inSync}
        counts={dashboard.counts}
        inherited={dashboard.inherited}
        selectedClientId={selectedClientId}
        onSelectClient={(id) => setSelectedClientId((prev) => (prev === id ? null : id))}
      />

      {/* Drift & Doctor Split */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-[#242C38] bg-[#151A22] p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#8B97A8]">
              {dashboard.check.inSync ? (
                <CheckCircle2 className="h-4 w-4 text-[#2EC486]" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-[#E5A93C]" />
              )}
              Sync Status ({scope})
            </h3>
            {!dashboard.check.inSync && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onSyncNow()}
                className="rounded-md bg-[#E5A93C]/20 px-2.5 py-1 text-[11px] font-semibold text-[#E5A93C] hover:bg-[#E5A93C]/30"
              >
                Apply {dashboard.check.changes.length} change(s)
              </button>
            )}
          </div>

          {dashboard.check.inSync ? (
            <p className="text-xs text-[#8B97A8]">
              All configured targets in <span className="font-mono text-[#E6ECF4]">{activeRoot}</span> match canonical state with zero drift.
            </p>
          ) : (
            <ul className="max-h-48 space-y-1.5 overflow-y-auto font-mono text-[11px] text-[#E5A93C]">
              {[...dashboard.check.conflicts.map((c) => `CONFLICT (left untouched): ${c}`), ...dashboard.check.changes].map((c, idx) => (
                <li key={idx} className="rounded bg-[#0E1116] px-2.5 py-1.5">
                  {c}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-xl border border-[#242C38] bg-[#151A22] p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#8B97A8]">
              <Stethoscope className="h-4 w-4 text-[#4F8BFF]" />
              Doctor Diagnostics
            </h3>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                dashboard.doctor.ok ? 'bg-[#2EC486]/15 text-[#2EC486]' : 'bg-[#E55D5D]/15 text-[#E55D5D]'
              }`}
            >
              {dashboard.doctor.ok ? 'Healthy' : `${dashboard.doctor.issues.length} issue(s)`}
            </span>
          </div>
          <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg bg-[#0E1116] p-3 font-mono text-[11px] text-[#8B97A8]">
            {dashboard.doctor.issues.map((iss, idx) => (
              <div key={`err-${idx}`} className="text-[#E55D5D]">
                ERR: {iss}
              </div>
            ))}
            {dashboard.doctor.summary.map((line, idx) => (
              <div key={idx} className={line.startsWith('===') ? 'pt-1 font-semibold text-[#E6ECF4]' : ''}>
                {line}
              </div>
            ))}
          </div>
        </div>
      </div>

      <TerminalCommandPanel notify={notify} />

      {/* Client grid */}
      <div>
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[#8B97A8]">
          Detected Client Matrix
        </h3>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {dashboard.clients.map((client) => {
            const cap = dashboard.capabilities[client.id];
            const isSelected = selectedClientId === client.id;
            const capsList = cap
              ? (['rules', 'skills', 'mcp', 'hooks', 'subagents'] as const).filter((k) => cap[k])
              : [];

            return (
              <div
                key={client.id}
                className={`rounded-xl border p-3.5 transition ${
                  isSelected
                    ? 'border-[#4F8BFF] bg-[#1A212C]'
                    : 'border-[#242C38] bg-[#151A22] hover:border-[#344052]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <button type="button" aria-pressed={isSelected} onClick={() => setSelectedClientId(isSelected ? null : client.id)} className="min-w-0 flex-1 text-left">
                    <span className="flex items-center gap-2">
                      <span
                        role="img"
                        aria-label={client.installed ? 'Installed' : 'Not detected'}
                        className={`h-2 w-2 rounded-full ${
                          client.installed ? 'bg-[#2EC486]' : 'bg-[#4B5565]'
                        }`}
                      />
                      <span className="text-sm font-semibold text-[#E6ECF4]">{client.label}</span>
                    </span>
                    <span className="mt-0.5 block font-mono text-[11px] text-[#8B97A8]">{client.id}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void window.onesetupApi.openPathInExplorer(client.primaryPath)}
                    title="Open config location"
                    aria-label={`Open config location of ${client.label}`}
                    className="rounded-md border border-[#242C38] p-1 text-[#8B97A8] hover:border-[#4F8BFF] hover:text-[#E6ECF4]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="mt-2.5 truncate font-mono text-[10px] text-[#8B97A8]" title={client.primaryPath}>
                  {client.primaryPath}
                </div>

                <div className="mt-2.5 flex flex-wrap gap-1">
                  {capsList.map((k) => (
                    <span
                      key={k}
                      className="rounded bg-[#0E1116] px-1.5 py-0.5 text-[10px] font-medium text-[#8B97A8]"
                    >
                      {k}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
