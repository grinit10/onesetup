import { useRef, useState } from 'react';
import { Eye, Play, RotateCcw } from 'lucide-react';
import { DiffView } from '../components/DiffView';
import type { ActiveScope, BackupEntry, SyncResult } from '../types/ipc';

interface BackupsPageProps {
  scope: ActiveScope;
  workspace: string;
  backups: BackupEntry[];
  notify: (kind: 'success' | 'error', message: string) => void;
  /** Actions resolve to false when they failed. */
  onRestoreSnapshot: (id: string) => Promise<boolean>;
  onRestoreBackup: (backupFilePath: string, targetPath: string) => Promise<boolean>;
}

export function BackupsPage({ scope, workspace, backups, notify, onRestoreSnapshot, onRestoreBackup }: BackupsPageProps) {
  const [dryRunRes, setDryRunRes] = useState<SyncResult | null>(null);
  const [selectedFile, setSelectedFile] = useState<BackupEntry['files'][number] | null>(null);
  const [previewText, setPreviewText] = useState('');
  const [restoreTarget, setRestoreTarget] = useState('');

  const inspected = useRef('');
  const fail = (err: unknown) => notify('error', err instanceof Error ? err.message : String(err));

  const handleDryRun = async () => {
    try {
      setDryRunRes(await window.onesetupApi.syncNow({ scope, workspace, dryRun: true, scopeAll: scope }));
    } catch (err) {
      fail(err);
    }
  };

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
      fail(err);
    }
  };

  return (
    <div className="space-y-6">
      {/* Dry-run Diff Preview */}
      <section className="rounded-xl border border-[#242C38] bg-[#151A22] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF4]">Dry-Run Diff Preview</h2>
            <p className="text-xs text-[#8B97A8]">Preview every create, update, link, or prune action before writing.</p>
          </div>
          <button
            type="button"
            onClick={() => void handleDryRun()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#4F8BFF]/50 bg-[#4F8BFF]/15 px-3 py-1.5 text-xs font-semibold text-[#E6ECF4] hover:bg-[#4F8BFF]/25"
          >
            <Play className="h-3.5 w-3.5 text-[#4F8BFF]" />
            Run Dry-Run
          </button>
        </div>

        {dryRunRes && (
          <div className="max-h-52 space-y-1 overflow-y-auto rounded-lg bg-[#0E1116] p-3 font-mono text-[11px]">
            {dryRunRes.changes.length === 0 ? (
              <div className="text-[#2EC486]">In sync — 0 changes would be applied.</div>
            ) : (
              dryRunRes.changes.map((c, idx) => (
                <div key={idx} className="text-[#E5A93C]">
                  {c}
                </div>
              ))
            )}
            {dryRunRes.conflicts.map((c) => (
              <div key={c} className="text-[#E55D5D]">
                CONFLICT (left untouched): {c}
              </div>
            ))}
            {dryRunRes.diff && <DiffView diff={dryRunRes.diff} />}
          </div>
        )}
      </section>

      {/* Backups Browser */}
      <section className="space-y-3">
        <div>
          <h2 className="text-base font-semibold text-[#E6ECF4]">Timestamped Backups ({scope})</h2>
          <p className="text-xs text-[#8B97A8]">
            Automatically captured before any file or skill directory is replaced.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="max-h-[440px] space-y-3 overflow-y-auto rounded-xl border border-[#242C38] bg-[#151A22] p-3">
            {backups.length === 0 ? (
              <p className="p-3 text-xs text-[#8B97A8]">No backups recorded in this scope yet.</p>
            ) : (
              backups.map((b) => (
                <div key={b.timestamp} className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-semibold text-[#4F8BFF]">{b.timestamp}</span>
                    {b.restorable && (
                      <button
                        type="button"
                        onClick={() => {
                          if (window.confirm(`Undo the run of ${b.timestamp}? The current state is backed up first.`)) void onRestoreSnapshot(b.timestamp);
                        }}
                        className="rounded border border-[#242C38] px-2 py-0.5 text-[11px] text-[#8B97A8] hover:text-[#E6ECF4]"
                      >
                        Undo this run
                      </button>
                    )}
                  </div>
                  {b.files.map((f) => (
                    <button
                      key={f.fullPath}
                      type="button"
                      aria-current={selectedFile?.fullPath === f.fullPath}
                      onClick={() => void handleInspect(f)}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                        selectedFile?.fullPath === f.fullPath
                          ? 'bg-[#4F8BFF]/15 text-[#E6ECF4]'
                          : 'text-[#8B97A8] hover:bg-[#0E1116] hover:text-[#E6ECF4]'
                      }`}
                    >
                      <span className="truncate font-mono text-[11px]">{f.relPath}</span>
                      <Eye className="h-3.5 w-3.5 shrink-0" />
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>

          <div className="flex flex-col gap-3 rounded-xl border border-[#242C38] bg-[#151A22] p-4 lg:col-span-2">
            {selectedFile ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={restoreTarget}
                    onChange={(e) => setRestoreTarget(e.target.value)}
                    aria-label="Restore to"
                    placeholder="Target restore path (e.g. C:\Users\...\.claude.json)"
                    className="mono flex-1 rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!restoreTarget.trim()}
                    onClick={() => {
                      if (window.confirm(`Replace ${restoreTarget} with this backup?`)) void onRestoreBackup(selectedFile.fullPath, restoreTarget);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3 py-1.5 text-xs font-semibold text-[#0E1116] hover:bg-[#f0b74f] disabled:opacity-40"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Restore File
                  </button>
                </div>
                <pre className="mono max-h-[360px] flex-1 overflow-auto rounded-lg border border-[#242C38] bg-[#0E1116] p-3 text-xs text-[#8B97A8] whitespace-pre-wrap">
                  {previewText}
                </pre>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center text-xs text-[#8B97A8]">
                Select a backup snapshot on the left to inspect or restore it.
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
