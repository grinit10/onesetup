/**
 * Settings card for automatic context optimization on the "All projects" Home page.
 *
 * One main switch turns the feature on or off for every agent. Below it, each part (shorter shell output, trimmed
 * long results, savings tracking) and each group of shell commands can be switched on or off on its own.
 */
import { useEffect, useState } from 'react';
import { useLiveRevision } from '../live';
import type { ContextSettingsView } from 'onesetup';
import { card, Switch } from './ui';

type Part = { name: 'shell' | 'native' | 'metrics'; label: string; about: string };

const PARTS: Part[] = [
  { name: 'shell', label: 'Shorter command output', about: 'Runs supported commands through RTK OSS, which keeps the useful lines and drops the noise.' },
  { name: 'native', label: 'Trimmed long results', about: 'Claude Code only. Previews long log files and folds repeated lines in plain-text MCP results.' },
  { name: 'metrics', label: 'Savings tracking', about: 'Keeps local counts for the savings card below. Nothing leaves your computer.' },
];

export function ContextSettingsPanel() {
  const [settings, setSettings] = useState<ContextSettingsView | null>(null);
  const revision = useLiveRevision();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    void window.onesetupApi.getContextSettings().then(
      (result) => { if (active) setSettings(result); },
      (err: unknown) => { if (active) setStatus({ kind: 'error', text: err instanceof Error ? err.message : String(err) }); },
    );
    return () => { active = false; };
  }, [revision]);

  const change = async (name: string, enabled: boolean, done: string) => {
    setBusy(true);
    setStatus(null);
    try {
      const result = await window.onesetupApi.setContextSetting({ name, enabled });
      setSettings(result.settings);
      setStatus({ kind: 'info', text: done });
    } catch (err) {
      setStatus({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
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
          </ul>
          {settings.shell && (
            <section aria-label="Command groups" className="border-t border-border/35 pt-3">
              <h3 className="text-xs font-semibold text-foreground">Which commands to shorten</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Claude Code can use every group. Codex and Cursor only shorten read-only git commands, so these switches don’t change them. A change applies to the next command, with no restart.
              </p>
              {settings.shellBackend === 'missing' && (
                <p className="mt-1 text-xs text-warning">The shell program isn’t installed yet. Turn this switch off and on again, or run <code className="font-mono">onesetup context on</code>, to install it.</p>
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
