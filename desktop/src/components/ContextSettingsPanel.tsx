/**
 * Settings card for automatic context optimization on the "All projects" Home page.
 *
 * One main switch turns the feature on or off for every agent. Below it, each part (shorter shell output, trimmed
 * long results, savings tracking, Claude Code auto mode), each supported agent's hooks, and each group of shell
 * commands can be switched on or off on its own.
 */
import { useEffect, useRef, useState } from 'react';
import { useLiveRevision } from '../live';
import type { ContextClientView, ContextSettingsView } from 'onesetup';
import { AGENT_NAMES } from '../words';
import { card, secondaryButton, Switch } from './ui';

type Part = { name: 'shell' | 'native' | 'metrics'; label: string; about: string };

const PARTS: Part[] = [
  { name: 'shell', label: 'Shorter command output', about: 'Runs supported commands through RTK OSS, which keeps the useful lines and drops the noise.' },
  { name: 'native', label: 'Trimmed long results', about: 'Claude Code only. Previews long log files and folds repeated lines in plain-text MCP results.' },
  { name: 'metrics', label: 'Savings tracking', about: 'Keeps local counts for the savings card below. Nothing leaves your computer.' },
];

function agentHasPossibleHooks(entry: ContextClientView, settings: ContextSettingsView): boolean {
  const hasShell = settings.shell && settings.shellBackend === 'ready';
  if (entry.client === 'claude-code') return hasShell || settings.native;
  if (entry.client === 'codex') return hasShell || settings.metrics;
  return hasShell;
}

function agentStatus(entry: ContextClientView, settings: ContextSettingsView): string {
  if (entry.hooks.length > 0) {
    const suffix = entry.approval === 'approved'
      ? ' · Approved in Codex'
      : entry.approval === 'feature-disabled'
        ? ' · Hooks feature disabled in Codex'
        : '';
    return `Hooks registered: ${entry.hooks.join(', ')}${suffix}`;
  }
  if (!entry.enabled) return 'Turned off for this agent.';
  if (entry.client !== 'claude-code' && entry.client !== 'codex' && settings.shell && settings.shellBackend === 'missing') {
    return 'Waiting for shell backend to be installed.';
  }
  return entry.detected ? 'Installed, hooks not registered yet.' : 'Not detected on this computer.';
}

export function ContextSettingsPanel({ syncRevision = 0, onChanged }: { syncRevision?: number; onChanged?: () => void } = {}) {
  const [settings, setSettings] = useState<ContextSettingsView | null>(null);
  const revision = useLiveRevision();
  const [busy, setBusy] = useState(false);
  const [copiedHooks, setCopiedHooks] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [status, setStatus] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  useEffect(() => {
    let active = true;
    const load = () => {
      void window.onesetupApi.getContextSettings().then(
        (result) => { if (active) setSettings(result); },
        (err: unknown) => { if (active) setStatus({ kind: 'error', text: err instanceof Error ? err.message : String(err) }); },
      );
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      active = false;
      window.removeEventListener('focus', load);
    };
  }, [revision, syncRevision]);

  const clearCopied = () => {
    if (copyTimer.current) {
      clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
    setCopiedHooks(false);
  };

  const change = async (name: string, enabled: boolean, done: string) => {
    setBusy(true);
    setStatus(null);
    if (name === 'codex' || name === 'enabled') clearCopied();
    try {
      const result = await window.onesetupApi.setContextSetting({ name, enabled });
      setSettings(result.settings);
      setStatus({ kind: 'info', text: done });
      onChanged?.();
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const openCodexHooks = async () => {
    clearCopied();
    setBusy(true);
    setStatus(null);
    try {
      const result = await window.onesetupApi.openCodexForHooks();
      if (result.copied) {
        setCopiedHooks(true);
        copyTimer.current = setTimeout(() => {
          copyTimer.current = null;
          setCopiedHooks(false);
        }, 2500);
      }
      if (result.launched === 'cli') {
        setStatus({ kind: 'info', text: 'Opened Codex CLI and copied /hooks. Paste it there and approve the hooks.' });
      } else if (result.launched === 'app') {
        setStatus({ kind: 'info', text: 'Opened Codex app and copied /hooks. Paste it there and approve the hooks.' });
      } else {
        setStatus({ kind: 'info', text: 'Copied /hooks. Open Codex, paste /hooks, and approve the hooks.' });
      }
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const checkCodexApproval = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const next = await window.onesetupApi.getContextSettings();
      setSettings(next);
      onChanged?.();
      const codex = next.clients.find((entry) => entry.client === 'codex');
      if (codex?.approval === 'approved') {
        setStatus({ kind: 'info', text: 'Codex hooks are approved and ready.' });
      } else if (codex?.approval === 'feature-disabled') {
        setStatus({ kind: 'error', text: 'Codex hooks are turned off in config.toml. Click “Enable hooks in Codex” to turn them on.' });
      } else if (codex?.approval === 'needs-approval') {
        setStatus({ kind: 'info', text: 'Still waiting for approval in Codex. Run /hooks in Codex and confirm.' });
      }
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const copyCodexHooks = async () => {
    clearCopied();
    const ok = await window.onesetupApi.copyText('/hooks').catch(() => false);
    if (ok) {
      setCopiedHooks(true);
      copyTimer.current = setTimeout(() => {
        copyTimer.current = null;
        setCopiedHooks(false);
      }, 2500);
      setStatus({ kind: 'info', text: 'Copied /hooks. Paste it in Codex to review and approve the hooks.' });
    } else {
      setStatus({ kind: 'info', text: 'Open Codex and run /hooks to review and approve the hooks.' });
    }
  };

  const on = settings?.enabled === true;
  return (
    <section aria-labelledby="context-settings" className={`${card} space-y-4`} aria-busy={busy}>
      <header className="flex items-start justify-between gap-4">
        <div>
          <h2 id="context-settings" className="text-sm font-semibold text-foreground">Shorter tool output</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Trims noisy command and tool output before your agent reads it, so it uses fewer tokens. It works in all your projects.
          </p>
        </div>
        <Switch
          label="Shorter tool output"
          checked={on}
          disabled={busy || settings === null}
          onChange={(next) => void change('enabled', next, next ? 'Turned on. Restart your agents. In Codex, run /hooks once to approve the hooks.' : 'Turned off.')}
        />
      </header>
      {status && <p role="status" className={`text-xs ${status.kind === 'error' ? 'text-warning' : 'text-muted-foreground'}`}>{status.text}</p>}
      {settings?.bypassed && <p className="text-xs text-warning">ONESETUP_CONTEXT_DISABLE is set in this environment, so the hooks do nothing here.</p>}
      {on && settings && (
        <>
          <ul className="space-y-2 border-t border-border/35 pt-3" aria-label="Parts">
            {PARTS.map((part) => (
              <li key={part.name} className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-medium text-foreground">{part.label}</p>
                  <p className="text-xs text-muted-foreground">{part.about}</p>
                </div>
                <Switch
                  label={part.label}
                  checked={settings[part.name]}
                  disabled={busy}
                  onChange={(next) => void change(part.name, next, `${next ? 'Turned on' : 'Turned off'}. Restart your agents so they pick up the change.`)}
                />
              </li>
            ))}
            <li className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-medium text-foreground">Claude Code auto mode</p>
                <p className="text-xs text-muted-foreground">
                  Allow shorter shell output while Claude Code is in auto mode. Claude’s own classifier still decides approval and may reject rewritten commands.
                </p>
              </div>
              <Switch
                label="Claude Code auto mode"
                checked={settings.autoMode}
                disabled={busy}
                onChange={(next) => void change('auto-mode', next, next ? 'Turned on for Claude Code auto mode. Applies on the next command.' : 'Turned off for Claude Code auto mode.')}
              />
            </li>
          </ul>
          <section aria-label="Agents" className="border-t border-border/35 pt-3">
            <h3 className="text-xs font-semibold text-foreground">Agents</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Choose which supported agents have Onesetup context hooks registered. Restart an agent after changing its hooks.
            </p>
            <ul className="mt-2 space-y-2">
              {settings.clients.map((entry) => {
                const label = AGENT_NAMES[entry.client];
                const checked = agentHasPossibleHooks(entry, settings) ? entry.hooks.length > 0 : entry.enabled;
                const message = (next: boolean) => {
                  if (!next) return `Turned off ${label}. Restart it so it picks up the change.`;
                  return entry.client === 'codex'
                    ? 'Registered Codex hooks. Open Codex and run /hooks once to approve them.'
                    : `Turned on ${label}. Restart it so it picks up the change.`;
                };
                return (
                  <li key={entry.client} className="space-y-2">
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="text-xs font-medium text-foreground">{label}</p>
                        <p className="text-xs text-muted-foreground">{agentStatus(entry, settings)}</p>
                      </div>
                      <Switch
                        label={label}
                        checked={checked}
                        disabled={busy}
                        onChange={(next) => void change(entry.client, next, message(next))}
                      />
                    </div>
                    {entry.client === 'codex' && entry.approval === 'feature-disabled' && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/50 bg-background px-3 py-2">
                        <p className="text-xs text-warning">
                          Hooks are turned off in Codex’s config (<code className="font-mono text-foreground">[features] hooks = false</code>).
                        </p>
                        <button
                          type="button"
                          className={secondaryButton}
                          disabled={busy}
                          onClick={() => void change('codex', true, 'Enabled [features] hooks in Codex. Open Codex and run /hooks once to approve them.')}
                        >
                          Enable hooks in Codex
                        </button>
                      </div>
                    )}
                    {entry.client === 'codex' && entry.approval === 'needs-approval' && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/50 bg-background px-3 py-2">
                        <p className="text-xs text-warning">
                          Needs one-time approval in Codex: open Codex and run <code className="font-mono text-foreground">/hooks</code>.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" className={secondaryButton} disabled={busy} onClick={() => void openCodexHooks()}>
                            Open Codex to approve
                          </button>
                          <button type="button" className={secondaryButton} disabled={busy} onClick={() => void copyCodexHooks()}>
                            {copiedHooks ? 'Copied /hooks' : 'Copy /hooks'}
                          </button>
                          <button type="button" className={secondaryButton} disabled={busy} onClick={() => void checkCodexApproval()}>
                            Check approval
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
          {settings.shell && (
            <section aria-label="Command groups" className="border-t border-border/35 pt-3">
              <h3 className="text-xs font-semibold text-foreground">Which commands to shorten</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Claude Code can use every group. Other agents only shorten read-only git commands, so these switches don’t change them. A change applies to the next command, with no restart.
              </p>
              {settings.shellBackend === 'missing' && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/50 bg-background px-3 py-2">
                  <p className="text-xs text-warning">The shell program isn’t installed yet.</p>
                  <button
                    type="button"
                    className={secondaryButton}
                    disabled={busy}
                    onClick={() => void change('enabled', true, 'Installed shell backend and refreshed hooks. Restart your agents.')}
                  >
                    Install shell backend
                  </button>
                </div>
              )}
              <ul className="mt-2 space-y-2">
                {settings.commands.map((group) => (
                  <li key={group.id} className="flex items-start justify-between gap-4">
                    <div>
                      <p className="text-xs font-medium text-foreground">{group.label}</p>
                      <p className="text-xs text-muted-foreground">
                        {group.description}
                        {group.unavailableOn !== null && ` · Not available on ${group.unavailableOn}. It needs Unix tools that this system doesn’t have.`}
                      </p>
                    </div>
                    <Switch
                      label={group.label}
                      checked={group.available && group.enabled}
                      disabled={busy || !group.available}
                      onChange={(next) => void change(group.id, next, `${group.label} ${next ? 'on' : 'off'}. It applies to the next command.`)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </section>
  );
}
