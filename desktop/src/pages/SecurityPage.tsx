import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { AuditResult } from '../types/ipc';

interface SecurityPageProps {
  workspace: string;
  notify: (kind: 'success' | 'error', message: string) => void;
}

const TONES = {
  high: 'bg-[#E55D5D]/15 text-[#E55D5D]',
  medium: 'bg-[#E5A93C]/15 text-[#E5A93C]',
  low: 'bg-[#242C38] text-[#8B97A8]',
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
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-[#E6ECF4]">Security Check</h2>
          <p className="mt-1 text-xs text-[#8B97A8]">
            Looks for leaked keys, risky MCP servers, unsafe hooks, and hidden text in your global setup and this repository. It only reads files, and never shows the
            values it finds.
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void check()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#242C38] bg-[#151A22] px-3 py-1.5 text-xs font-medium text-[#E6ECF4] hover:border-[#4F8BFF] disabled:opacity-40"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
          {busy ? 'Checking...' : 'Check again'}
        </button>
      </div>

      {result && (
        <p className="text-xs text-[#E6ECF4]">
          {result.findings.length === 0 ? 'Nothing found' : `${result.findings.length} finding(s)`} in {result.filesChecked} file(s).
          {result.findings.length === 0 && ' This looks for common mistakes; it does not prove that a setup is safe.'}
        </p>
      )}

      {result && result.unreadable.length > 0 && (
        <div className="rounded-xl border border-[#E5A93C]/40 bg-[#E5A93C]/10 p-3 text-xs text-[#E5A93C]">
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
          <li key={`${f.rule}:${f.title}`} className="rounded-xl border border-[#242C38] bg-[#151A22] p-4">
            <div className="flex items-start gap-2.5">
              <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${TONES[f.severity]}`}>{f.severity}</span>
              <span className="text-sm font-medium text-[#E6ECF4]">{f.title}</span>
            </div>
            <p className="mt-2 text-xs text-[#8B97A8]">{f.fix}</p>
            <div className="mt-2 flex flex-col items-start gap-1">
              {f.files.map((file) => (
                <button
                  key={file}
                  type="button"
                  title="Show in folder"
                  onClick={() => void window.onesetupApi.openPathInExplorer(file)}
                  className="mono break-all text-left text-[11px] text-[#4F8BFF] hover:underline"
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
