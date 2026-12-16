/**
 * @fileoverview "Undo & backups" page for the Onesetup desktop app.
 *
 * Before Onesetup overwrites or deletes any agent configuration file, it saves
 * a backup snapshot. This page lets the user either roll back an entire
 * change at once (when `restorable` is true) or inspect individual backed-up
 * files and restore a single file to any target path on disk.
 *
 * @example
 * // A typical backup snapshot listed on the left might contain:
 * // - Label: "Today, 2:15 PM" (from timestamp "2026-05-01T14-15-00Z")
 * // - Files: [".claude/CLAUDE.md", ".codex/AGENTS.md"]
 * // Clicking a file previews its contents on the right and pre-fills
 * // "Put it back here" with its guessed original path.
 */
import { useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { card, EmptyState, PageHeader, primaryButton, secondaryButton } from '../components/ui';
import type { ActiveScope, BackupEntry } from '../types/ipc';
import { backupDate, backupLabel, plural } from '../words';

/** Props passed to {@link BackupsPage}. */
interface BackupsPageProps {
  /** Whether the user is currently viewing global ("All projects") or a single project's backups. */
  scope: ActiveScope;
  /** Absolute path to the active project folder (used when `scope` is `'workspace'`). */
  workspace: string;
  /** List of recorded backup snapshots and their individual saved files. */
  backups: BackupEntry[];
  /** Shows a toast banner in the desktop app when reading or restoring fails or succeeds. */
  notify: (kind: 'success' | 'error', message: string) => void;
  /** Rolls back a snapshot by ID and returns skipped file messages, or null on failure. */
  onRestoreSnapshot: (id: string) => Promise<string[] | null>;
  /** Copies a single backed-up file back to `targetPath`; resolves to false when it failed. */
  onRestoreBackup: (backupFilePath: string, targetPath: string) => Promise<boolean>;
}

/**
 * Renders the "Undo & backups" page with a list of snapshots on the left
 * and an individual file preview + restore form on the right.
 *
 * @param props - Component props; see {@link BackupsPageProps}.
 * @returns The backups page view.
 */
export function BackupsPage({ scope, workspace, backups, notify, onRestoreSnapshot, onRestoreBackup }: BackupsPageProps) {
  /** Currently selected individual file from a backup snapshot, shown in the right-hand pane. */
  const [selectedFile, setSelectedFile] = useState<BackupEntry['files'][number] | null>(null);
  /** Text contents of `selectedFile` loaded asynchronously from disk. */
  const [previewText, setPreviewText] = useState('');
  /** Destination path where the user wants to restore `selectedFile`. */
  const [restoreTarget, setRestoreTarget] = useState('');
  const [skipped, setSkipped] = useState<{ id: string; conflicts: string[] } | null>(null);
  const [restoring, setRestoring] = useState(false);
  /**
   * Tracks the latest `fullPath` requested by the user so an older, slower file
   * read cannot overwrite the preview after the user clicks a different file.
   */
  const inspected = useRef('');

  const undoSnapshot = async (id: string) => {
    if (!window.confirm(`Undo the change of ${backupLabel(id)}? Your current setup is backed up first.`)) return;
    setRestoring(true);
    try {
      const conflicts = await onRestoreSnapshot(id);
      setSkipped(conflicts?.length ? { id, conflicts } : null);
    } finally {
      setRestoring(false);
    }
  };

  /**
   * Selects a backed-up file, pre-fills its restore path, and reads its contents
   * from the main process for previewing.
   *
   * @param f - The backed-up file entry the user clicked.
   */
  const handleInspect = async (f: BackupEntry['files'][number]) => {
    setSelectedFile(f);
    setRestoreTarget(f.guessedTarget || '');
    setPreviewText('');
    inspected.current = f.fullPath;
    try {
      const text = await window.onesetupApi.readBackupFile({ scope, workspace, filePath: f.fullPath });
      // Another file may have been chosen in the meantime.
      if (inspected.current === f.fullPath) setPreviewText(text);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    }
  };

  /** Converts a backup folder timestamp into milliseconds, placing non-date names at the end. */
  const time = (b: BackupEntry) => backupDate(b.timestamp)?.getTime() ?? 0;
  // Sort newest first; backups that are not named after a moment get 0 and land at the end.
  const ordered = [...backups].sort((a, b) => time(b) - time(a));

  return (
    <div className="space-y-5">
      <PageHeader
        title="Undo & backups"
        about="Before Onesetup changes your files, it keeps a copy. Undo one whole change, or open it to bring back a single file."
      />
      {skipped && (
        <section aria-label="Skipped files" className={card}>
          <h2 className="text-sm font-semibold text-warning">Files skipped while undoing {backupLabel(skipped.id)}</h2>
          <p className="text-xs text-muted-foreground">Open that backup to compare a saved file with the current version before restoring it individually.</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs [overflow-wrap:anywhere]">
            {skipped.conflicts.map((conflict, index) => <li key={index}>{conflict}</li>)}
          </ul>
        </section>
      )}

      {ordered.length === 0 ? (
        <EmptyState>Nothing to undo yet. Backups appear here after the first change.</EmptyState>
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
          <ul className="max-h-[calc(100vh-240px)] min-h-72 space-y-2 overflow-y-auto pr-1">
            {ordered.map((b) => (
              <li key={b.timestamp} className={card}>
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">{backupLabel(b.timestamp)}</h2>
                    {!b.restorable && <p className="mt-0.5 text-xs text-muted-foreground">Only single files can be brought back.</p>}
                  </div>
                  {b.restorable && (
                    <button
                      type="button"
                      disabled={restoring}
                      onClick={() => void undoSnapshot(b.timestamp)}
                      className={secondaryButton}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Undo this change
                    </button>
                  )}
                </div>
                {b.files.length === 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">No older files were kept for this change.</p>
                ) : (
                  <details className="mt-2 text-xs">
                    <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{plural(b.files.length, 'earlier file')}</summary>
                    <ul className="mt-2 space-y-0.5">
                      {b.files.map((f) => (
                        <li key={f.fullPath}>
                          <button
                            type="button"
                            aria-current={selectedFile?.fullPath === f.fullPath}
                            onClick={() => void handleInspect(f)}
                            title={f.guessedTarget ?? undefined}
                            className={`w-full truncate rounded-lg px-2.5 py-1.5 text-left font-mono text-[11px] ${
                              selectedFile?.fullPath === f.fullPath ? 'bg-primary/15 text-foreground' : 'text-muted-foreground hover:bg-background hover:text-foreground'
                            }`}
                          >
                            {f.relPath}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ul>

          {selectedFile ? (
            <section aria-label="Earlier file" className={`${card} space-y-3`}>
              <h2 className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]">Earlier version of {selectedFile.name}</h2>
              <pre tabIndex={0} className="mono max-h-[45vh] overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-background p-3 text-xs text-foreground">
                {previewText}
              </pre>
              <label className="block text-xs text-muted-foreground">
                Put it back here
                <input
                  value={restoreTarget}
                  onChange={(e) => setRestoreTarget(e.target.value)}
                  placeholder="Full path of the file to replace"
                  className="mono mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground focus:border-primary focus:outline-none"
                />
              </label>
              <button
                type="button"
                disabled={!restoreTarget.trim()}
                onClick={() => {
                  if (window.confirm(`Replace ${restoreTarget} with this earlier version?`)) void onRestoreBackup(selectedFile.fullPath, restoreTarget);
                }}
                className={primaryButton}
              >
                Bring back this file
              </button>
            </section>
          ) : (
            <EmptyState>To bring back one file, open a change on the left and choose the file.</EmptyState>
          )}
        </div>
      )}
    </div>
  );
}
