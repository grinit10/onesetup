import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { PageHeader, secondaryButton } from '../components/ui';
import type { AuditResult } from '../types/ipc';
import { plural } from '../words';

interface SecurityPageProps {
  workspace: string;
  notify: (kind: 'success' | 'error', message: string) => void;
}

const TONES = {
  high: 'bg-destructive/15 text-destructive',
  medium: 'bg-warning/15 text-warning',
  low: 'bg-muted text-muted-foreground',
};

export function SecurityPage({ workspace, notify }: SecurityPageProps) {
  const [result, setResult] = useState<AuditResult | null>(null);
  const [busy, setBusy] = useState(false);

  const check = useCallback(async () => {
    setBusy(true);
    try {
      setResult(await window.onesetupApi.audit({ workspace }));
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [workspace, notify]);

  useEffect(() => void check(), [check]);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Security check"
        about="Looks for leaked keys, risky MCP servers, unsafe hooks, and hidden text, in your “All projects” setup and in this project. It only reads files, and never shows the keys it finds."
      >
        <button type="button" disabled={busy} onClick={() => void check()} className={secondaryButton}>
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
          {busy ? 'Checking...' : 'Check again'}
        </button>
      </PageHeader>

      {result && (
        <p className="text-sm text-foreground">
          {result.findings.length === 0 ? 'No problems found' : `${plural(result.findings.length, 'thing')} to look at`} in {plural(result.filesChecked, 'file')}.
          {result.findings.length === 0 && ' This looks for common mistakes; it does not prove that a setup is safe.'}
        </p>
      )}

      {result && result.unreadable.length > 0 && (
        <div className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs text-warning">
          <p className="font-semibold">Not checked</p>
          {result.unreadable.map((u) => (
            <p key={u} className="mono mt-1 break-all text-[11px]">
              {u}
            </p>
          ))}
        </div>
      )}

      <ul className="space-y-3">
        {result?.findings.map((f) => (
          <li key={`${f.rule}:${f.title}`} className="rounded-xl border border-border bg-card p-4">
            <div className="flex items-start gap-2.5">
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold first-letter:uppercase ${TONES[f.severity]}`}>{f.severity} risk</span>
              <span className="text-sm font-medium text-foreground">{f.title}</span>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{f.fix}</p>
            <div className="mt-2 flex flex-col items-start gap-1">
              {f.files.map((file) => (
                <button
                  key={file}
                  type="button"
                  title="Show in folder"
                  onClick={() => void window.onesetupApi.openPathInExplorer(file)}
                  className="mono break-all text-left text-[11px] text-link hover:underline"
                >
                  {file}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
