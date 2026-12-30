/**
 * Persistent header bar across the top of the main workspace pane.
 *
 * Displays the scope toggle ("All projects" vs. "Only <project>"), the active project folder picker,
 * live sync/conflict indicators, the primary "Update agents" sync button when changes are pending,
 * and a "Refresh" button to re-read files from disk.
 */
import { AlertTriangle, CheckCircle2, FolderOpen, RefreshCw } from 'lucide-react';
import type { ActiveScope } from '../types/ipc';
import { folderName, plural } from '../words';
import { primaryButton, secondaryButton } from './ui';

/** Props accepted by {@link Topbar}. */
interface TopbarProps {
  /** Null on pages that are about the project as a whole, where choosing a setup would do nothing. */
  scope: ActiveScope | null;
  /** Switches between `'global'` and `'workspace'` setup scopes. */
  onChangeScope: (scope: ActiveScope) => void;
  /** Full path to the active project folder. */
  workspace: string;
  /** Opens the OS folder picker to choose a different project directory. */
  onPickWorkspace: () => void;
  /** Null while loading, and when there is no setup yet. */
  status: { changes: number; conflicts: number; warnings: number } | null;
  /** `true` while a sync or write operation is running; disables sync/refresh actions. */
  busy: boolean;
  /** `true` while files are being read because the user asked; spins the Refresh icon. */
  loading?: boolean;
  /** Runs `syncNow` for the active scope. */
  onSync: () => void;
  /** Re-reads all setup files from disk. */
  onRefresh: () => void;
  /** Jumps to the Home page where pending conflicts are explained. */
  onShowConflicts: () => void;
}

/**
 * Top bar showing the active scope/project controls on the left and sync/refresh actions on the
 * right, plus a one-line scope explanation underneath when `scope` is active.
 *
 * @example
 * ```tsx
 * <Topbar
 *   scope="workspace"
 *   onChangeScope={selectScope}
 *   workspace="C:\\Projects\\braid"
 *   onPickWorkspace={pickWorkspace}
 *   status={{ changes: 2, conflicts: 0, warnings: 0 }}
 *   busy={false}
 *   onSync={syncNow}
 *   onRefresh={refresh}
 *   onShowConflicts={() => selectTab('overview')}
 * />
 * ```
 */
export function Topbar({ scope, onChangeScope, workspace, onPickWorkspace, status, busy, loading = false, onSync, onRefresh, onShowConflicts }: TopbarProps) {
  const project = folderName(workspace);
  const choices = [
    ['global', 'All projects'],
    ['workspace', `Only ${project}`],
  ] as const;

  return (
    <header className="border-b border-border bg-sidebar px-5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="text-muted-foreground">{scope ? 'Setup for' : 'Project'}</span>
          {scope ? (
            <div role="group" aria-label="Setup for" className="inline-flex rounded-lg border border-border bg-background p-0.5">
              {choices.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={scope === value}
                  onClick={() => onChangeScope(value)}
                  className={`max-w-60 truncate rounded-md px-3 py-1.5 font-medium transition ${scope === value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : (
            <span className="text-sm font-semibold text-foreground" title={workspace}>
              {project}
            </span>
          )}
          <button type="button" onClick={onPickWorkspace} title={`Now: ${workspace}`} className={secondaryButton}>
            <FolderOpen className="h-3.5 w-3.5 text-link" />
            Change project
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs">
          {scope && status && status.changes === 0 && status.conflicts === 0 && status.warnings === 0 && (
            <span className="inline-flex items-center gap-1.5 px-1 text-success">
              <CheckCircle2 className="h-4 w-4" />
              Agents are up to date
            </span>
          )}
          {scope && status && status.warnings > 0 && (
            <button type="button" onClick={onShowConflicts} className="inline-flex items-center gap-1.5 rounded-lg p-2 font-medium text-warning hover:underline">
              <AlertTriangle className="h-4 w-4" />
              {plural(status.warnings, 'warning')}
            </button>
          )}
          {scope && status && status.conflicts > 0 && (
            <button type="button" onClick={onShowConflicts} className="inline-flex items-center gap-1.5 rounded-lg p-2 font-medium text-warning hover:underline">
              <AlertTriangle className="h-4 w-4" />
              {plural(status.conflicts, 'conflict')}
            </button>
          )}
          {scope && status && status.changes > 0 && (
            <button type="button" onClick={onSync} disabled={busy} className={primaryButton}>
              Update agents ({plural(status.changes, 'change')})
            </button>
          )}
          <button type="button" onClick={onRefresh} disabled={busy || loading} title="Read all files again" className={secondaryButton}>
            <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 motion-reduce:animate-none ${busy || loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <span role="status" className="sr-only">{loading ? 'Reading your files…' : ''}</span>
        </div>
      </div>
      {scope && (
        <p className="mt-2 text-xs text-muted-foreground">
          {scope === 'global'
            ? 'Your personal setup. Your agents use it in every project on this computer.'
            : `Saved inside ${project}, so everyone who works on it can get the same setup. Your “All projects” setup works here too.`}
        </p>
      )}
    </header>
  );
}
