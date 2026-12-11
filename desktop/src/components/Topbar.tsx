import { FolderOpen, Play, RefreshCw, ShieldAlert, Stethoscope } from 'lucide-react';
import type { ActiveScope } from '../types/ipc';

interface TopbarProps {
  scope: ActiveScope;
  onChangeScope: (scope: ActiveScope) => void;
  workspace: string;
  onPickWorkspace: () => void;
  inSync: boolean;
  driftCount: number;
  busy: boolean;
  onSync: () => void;
  onRefresh: () => void;
  onJumpToDiff: () => void;
}

export function Topbar({
  scope,
  onChangeScope,
  workspace,
  onPickWorkspace,
  inSync,
  driftCount,
  busy,
  onSync,
  onRefresh,
  onJumpToDiff,
}: TopbarProps) {
  const shortWs = workspace.length > 42 ? `...${workspace.slice(-39)}` : workspace;

  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#242C38] bg-[#11151C] px-5 py-3">
      <div className="flex flex-wrap items-center gap-3">
        {/* Scope Switcher */}
        <div role="group" aria-label="Scope" className="inline-flex rounded-lg border border-[#242C38] bg-[#0E1116] p-0.5 text-xs">
          <button
            type="button"
            aria-pressed={scope === 'global'}
            onClick={() => onChangeScope('global')}
            className={`rounded-md px-3 py-1 font-medium transition ${
              scope === 'global'
                ? 'bg-[#2563EB] text-white'
                : 'text-[#8B97A8] hover:text-[#E6ECF4]'
            }`}
          >
            Global (~/.agents)
          </button>
          <button
            type="button"
            aria-pressed={scope === 'workspace'}
            onClick={() => onChangeScope('workspace')}
            className={`rounded-md px-3 py-1 font-medium transition ${
              scope === 'workspace'
                ? 'bg-[#2563EB] text-white'
                : 'text-[#8B97A8] hover:text-[#E6ECF4]'
            }`}
          >
            Workspace
          </button>
        </div>

        {/* Workspace Picker */}
        <button
          type="button"
          onClick={onPickWorkspace}
          title={workspace}
          className="inline-flex items-center gap-2 rounded-lg border border-[#242C38] bg-[#151A22] px-3 py-1.5 text-xs text-[#E6ECF4] transition hover:border-[#4F8BFF]/50"
        >
          <FolderOpen className="h-3.5 w-3.5 text-[#4F8BFF]" />
          <span className="font-mono text-[11px]">{shortWs}</span>
        </button>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onJumpToDiff}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
            inSync
              ? 'border-[#2EC486]/30 bg-[#2EC486]/10 text-[#2EC486]'
              : 'border-[#E5A93C]/40 bg-[#E5A93C]/15 text-[#E5A93C] hover:bg-[#E5A93C]/20'
          }`}
        >
          {inSync ? (
            <>
              <Stethoscope className="h-3.5 w-3.5" />
              In Sync
            </>
          ) : (
            <>
              <ShieldAlert className="h-3.5 w-3.5" />
              {driftCount} Drift
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onRefresh}
          disabled={busy}
          title="Re-run check & doctor"
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#242C38] bg-[#151A22] px-2.5 py-1.5 text-xs font-medium text-[#E6ECF4] transition hover:border-[#4F8BFF]/50 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
          Refresh
        </button>

        <button
          type="button"
          onClick={onSync}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-[#1D4ED8] disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5" />
          Sync Now
        </button>
      </div>
    </header>
  );
}
