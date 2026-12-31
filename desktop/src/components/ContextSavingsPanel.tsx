import { useEffect, useState } from 'react';
import { useLiveRevision } from '../live';
import type { ContextAgentSavings, ContextSavingsReport } from 'onesetup';
import { AGENT_NAMES } from '../words';
import { card, secondaryButton } from './ui';

const integer = new Intl.NumberFormat();
const size = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${size.format(bytes / 1_000_000)} MB`;
  if (bytes >= 1_000) return `${size.format(bytes / 1_000)} KB`;
  return `${integer.format(bytes)} B`;
}

function outputRemoved({ nativeBytesRemoved, shellEstimatedTokensSaved }: ContextAgentSavings): number {
  return nativeBytesRemoved + shellEstimatedTokensSaved * 4;
}

function estimatedTokens(row: ContextAgentSavings): number {
  return Math.round(row.nativeBytesRemoved / 4) + row.shellEstimatedTokensSaved;
}

export function ContextSavingsPanel({ syncRevision = 0, onChanged }: { syncRevision?: number; onChanged?: () => void } = {}) {
  const [report, setReport] = useState<ContextSavingsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const revision = useLiveRevision();

  useEffect(() => {
    let active = true;
    void window.onesetupApi.getContextSavings().then(
      (result) => { if (active) { setReport(result); setErrorMessage(null); setLoading(false); } },
      () => { if (active) { setErrorMessage('Couldn’t refresh local savings. Try refreshing again.'); setLoading(false); } },
    );
    return () => { active = false; };
  }, [refresh, revision, syncRevision]);

  const enableSetting = async (name: 'enabled' | 'metrics') => {
    setBusy(true);
    setErrorMessage(null);
    try {
      await window.onesetupApi.setContextSetting({ name, enabled: true });
      setLoading(true);
      setRefresh((value) => value + 1);
      onChanged?.();
    } catch {
      setErrorMessage('Couldn’t update savings settings. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const rows = report?.agents.filter((agent) => agent.toolResults > 0) ?? [];
  const providers = report?.agents.flatMap((agent) => agent.provider ? [{ client: agent.client, ...agent.provider }] : []) ?? [];
  const bytes = rows.reduce((total, agent) => total + outputRemoved(agent), 0);
  const tokens = rows.reduce((total, agent) => total + estimatedTokens(agent), 0);
  const count = rows.reduce((total, agent) => total + agent.toolResults, 0);
  const approximate = rows.some((agent) => agent.shellEstimatedTokensSaved > 0);

  return (
    <section aria-labelledby="context-savings" className={`${card} space-y-4`} aria-busy={loading || busy}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="context-savings" className="text-sm font-semibold text-foreground">Context savings</h2>
          <p className="mt-1 text-xs text-muted-foreground">All projects{report ? ` · Last ${report.days} days` : ''}</p>
        </div>
        <button type="button" className={secondaryButton} disabled={loading || busy} onClick={() => { setLoading(true); setRefresh((value) => value + 1); }}>
          Refresh savings
        </button>
      </header>
      {errorMessage && <p role="status" className="text-xs text-warning">{errorMessage}</p>}
      {loading && !report && <p role="status" className="text-xs text-muted-foreground">Reading local savings…</p>}
      {report && rows.length === 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            {report.collecting ? 'Savings appear after an agent runs a supported command or Onesetup shortens a tool result.'
              : report.enabled ? 'Local savings collection is paused.'
                : 'Turn on context optimization to start recording savings.'}
          </p>
          {!report.enabled && (
            <button type="button" className={secondaryButton} disabled={busy} onClick={() => void enableSetting('enabled')}>
              Turn on savings
            </button>
          )}
          {report.enabled && !report.collecting && (
            <button type="button" className={secondaryButton} disabled={busy} onClick={() => void enableSetting('metrics')}>
              Resume tracking
            </button>
          )}
        </div>
      )}
      {rows.length > 0 && (
        <>
          {report && !report.collecting && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-muted-foreground">
                {report.enabled
                  ? 'Local savings collection is paused. Recent results are shown below.'
                  : 'Context optimization is off. Recent results are shown below.'}
              </p>
              {!report.enabled ? (
                <button type="button" className={secondaryButton} disabled={busy} onClick={() => void enableSetting('enabled')}>
                  Turn on savings
                </button>
              ) : (
                <button type="button" className={secondaryButton} disabled={busy} onClick={() => void enableSetting('metrics')}>
                  Resume tracking
                </button>
              )}
            </div>
          )}
          <dl className="grid grid-cols-1 gap-3 border-y border-border/35 py-3 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">Tool output removed</dt>
              <dd className="mt-1 font-mono text-lg font-semibold text-success">{approximate ? '≈ ' : ''}{formatBytes(bytes)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Estimated input tokens saved</dt>
              <dd className="mt-1 font-mono text-lg font-semibold text-foreground">{integer.format(tokens)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Tool results tracked</dt>
              <dd className="mt-1 font-mono text-lg font-semibold text-foreground">{integer.format(count)}</dd>
            </div>
          </dl>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[330px] text-left text-xs">
              <caption className="sr-only">Context savings by agent</caption>
              <thead className="text-muted-foreground">
                <tr>
                  <th scope="col" className="pb-2 pr-3 font-medium">Agent</th>
                  <th scope="col" className="pb-2 pr-3 text-right font-medium">Output removed</th>
                  <th scope="col" className="pb-2 text-right font-medium">Est. tokens saved</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((agent) => (
                  <tr key={agent.client} className="border-t border-border/20">
                    <th scope="row" className="py-2 pr-3 font-medium text-foreground">{AGENT_NAMES[agent.client]}</th>
                    <td className="whitespace-nowrap py-2 pr-3 text-right font-mono">{agent.shellEstimatedTokensSaved > 0 ? '≈ ' : ''}{formatBytes(outputRemoved(agent))}</td>
                    <td className="py-2 text-right font-mono">{integer.format(estimatedTokens(agent))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">Shell savings are estimated by RTK OSS. Token estimates describe removed tool output. Bills depend on the provider and plan.</p>
        </>
      )}
      {providers.length > 0 && (
        <section aria-label="Provider-reported usage" className="border-t border-border/35 pt-3">
          <h3 className="text-xs font-semibold text-foreground">Provider-reported usage</h3>
          <ul className="mt-2 space-y-1.5">
            {providers.map((usage) => (
              <li key={usage.client} className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs">
                <span className="font-medium">{AGENT_NAMES[usage.client]}</span>
                <span className="text-muted-foreground">
                  {integer.format(usage.inputTokens)} input ({integer.format(usage.cachedInputTokens)} cached) · {integer.format(usage.outputTokens)} output tokens
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">Includes model requests that reported usage to Onesetup.</p>
        </section>
      )}
    </section>
  );
}
