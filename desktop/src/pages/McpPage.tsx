/**
 * @fileoverview "MCP servers" page for the Onesetup desktop app.
 *
 * Lets the user add, edit, toggle on/off, and delete Model Context Protocol
 * (MCP) servers in either global ("All projects") or project scope. Each server
 * can either run locally as a command (`stdio`, e.g. `uvx mcp-server-git`) or
 * connect to a remote URL (`http` or `sse`), and can optionally be limited to a
 * subset of supported agents.
 *
 * @example
 * // Adding a local stdio MCP server:
 * //   Name: "git"
 * //   Command: "uvx"
 * //   Arguments: "mcp-server-git"
 * // Adding an online HTTP MCP server:
 * //   Name: "docs"
 * //   Web address: "https://mcp.example.com/mcp"
 */
import { useState } from 'react';
import { Globe, Plus, Terminal, Trash2, Pencil } from 'lucide-react';
import { InheritedList, type Inherited } from '../components/InheritedList';
import { Modal } from '../components/Modal';
import { EmptyState, PageHeader, primaryButton, Switch } from '../components/ui';
import type { ActiveScope, ClientId, McpServerDef } from '../types/ipc';
import { AGENT_NAMES, ALL_AGENTS, globalReaders } from '../words';

/** Props passed to {@link McpPage}. */
interface McpPageProps {
  /** Whether the user is viewing global ("All projects") or project-level MCP servers. */
  scope: ActiveScope;
  /** Map of server ID (such as `"context7"`) to its MCP server configuration. */
  servers: Record<string, McpServerDef>;
  /** Global MCP servers inherited when viewing a project, or `null` in global scope. */
  inherited: Inherited<Record<string, McpServerDef>> | null;
  /** Creates or updates an MCP server definition; resolves to false when it failed. */
  onUpsert: (id: string, def: McpServerDef) => Promise<boolean>;
  /** Enables or disables an MCP server without deleting it; resolves to false when it failed. */
  onToggle: (id: string, enabled: boolean) => Promise<boolean>;
  /** Removes an MCP server (keeping a backup); resolves to false when it failed. */
  onDelete: (id: string) => Promise<boolean>;
}

/**
 * Renders the "MCP servers" list, inherited global servers (in project scope),
 * and the Add/Edit modal dialog.
 *
 * @param props - Component props; see {@link McpPageProps}.
 * @returns The MCP servers page view.
 */
export function McpPage({ scope, servers, inherited, onUpsert, onToggle, onDelete }: McpPageProps) {
  /** Server ID currently being edited, or `null` when creating a new server. */
  const [editingId, setEditingId] = useState<string | null>(null);
  /** Controls visibility of the Add/Edit MCP server modal. */
  const [modalOpen, setModalOpen] = useState(false);

  /** Server name/ID field inside the modal (locked while editing an existing server). */
  const [id, setId] = useState('');
  /** Connection type: local subprocess (`stdio`), Streamable HTTP (`http`), or legacy SSE (`sse`). */
  const [transport, setTransport] = useState<'stdio' | 'http' | 'sse'>('stdio');
  /** Executable command for `stdio` servers (e.g. `"uvx"` or `"npx"`). */
  const [command, setCommand] = useState('uvx');
  /** Newline-separated CLI arguments passed to `command`. */
  const [argsText, setArgsText] = useState('');
  /** Endpoint URL for `http` or `sse` servers. */
  const [url, setUrl] = useState('');
  /** Newline-separated `NAME=value` environment variables for `stdio` servers. */
  const [envText, setEnvText] = useState('');
  /** Which agents should receive this MCP server. */
  const [targets, setTargets] = useState<ClientId[]>(['antigravity', 'claude-code', 'claude-desktop', 'codex']);

  /** Opens the modal with clean defaults for adding a new MCP server. */
  const openNew = () => {
    setEditingId(null);
    setId('');
    setTransport('stdio');
    setCommand('uvx');
    setArgsText('');
    setUrl('');
    setEnvText('');
    setTargets(['antigravity', 'claude-code', 'claude-desktop', 'codex']);
    setModalOpen(true);
  };

  /**
   * Opens the modal pre-populated with an existing server's settings.
   *
   * @param srvId - The existing server key/name.
   * @param def - The existing server definition.
   */
  const openEdit = (srvId: string, def: McpServerDef) => {
    setEditingId(srvId);
    setId(srvId);
    if ('url' in def) {
      setTransport(def.transport);
      setUrl(def.url);
      setCommand('');
      setArgsText('');
      setEnvText('');
    } else {
      setTransport('stdio');
      setCommand(def.command);
      setArgsText((def.args || []).join('\n'));
      setUrl('');
      setEnvText(
        Object.entries(def.env || {})
          .map(([k, v]) => `${k}=${v}`)
          .join('\n')
      );
    }
    setTargets(def.targets || ALL_AGENTS);
    setModalOpen(true);
  };

  /**
   * Validates the modal form, builds a `stdio` or URL-based {@link McpServerDef},
   * saves it via `onUpsert`, and closes the modal if saving succeeded.
   *
   * @param e - Form submit event.
   */
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = id.trim();
    if (!cleanId) return;
    if (!editingId && Object.hasOwn(servers, cleanId) && !window.confirm(`Replace the existing MCP server "${cleanId}"?`)) return;

    const enabled = editingId ? servers[editingId]?.enabled !== false : true;
    // An entry without `targets` applies to every client, including ones Onesetup supports later.
    const targeting = targets.length === ALL_AGENTS.length ? {} : { targets };
    let def: McpServerDef;
    if (transport !== 'stdio') {
      def = {
        enabled,
        transport,
        url: url.trim(),
        ...targeting,
      };
    } else {
      // Split arguments one per line and drop blank lines.
      const args = argsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      // Parse "NAME=value" lines; slice after the first "=" so values containing "=" stay intact.
      const env: Record<string, string> = {};
      for (const line of envText.split(/\r?\n/)) {
        const idx = line.indexOf('=');
        if (idx > 0) {
          env[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
        }
      }
      def = {
        enabled,
        transport: 'stdio',
        command: command.trim(),
        args,
        ...(Object.keys(env).length > 0 ? { env } : {}),
        ...targeting,
      };
    }

    if (await onUpsert(cleanId, def)) setModalOpen(false);
  };

  /**
   * Toggles a single agent in or out of the selected `targets` list.
   *
   * @param cid - Agent ID to toggle.
   */
  const toggleTarget = (cid: ClientId) => {
    setTargets((prev) => (prev.includes(cid) ? prev.filter((x) => x !== cid) : [...prev, cid]));
  };

  const entries = Object.entries(servers);

  return (
    <div className="space-y-4">
      <PageHeader
        title="MCP servers"
        about="Connections that let your agents use other tools and data, such as a browser, a database, or documentation. Add one here once, and every agent you choose can use it."
      >
        <button type="button" onClick={openNew} className={primaryButton}>
          <Plus className="h-3.5 w-3.5" />
          Add MCP server
        </button>
      </PageHeader>

      {entries.length === 0 ? (
        <EmptyState>
          {scope === 'workspace' ? 'This project has no MCP servers of its own.' : 'You have no MCP servers yet.'} Choose <span className="text-foreground">Add MCP server</span> to add one.
        </EmptyState>
      ) : (
        <div className="space-y-3">
          {entries.map(([srvId, def]) => {
            const isEnabled = def.enabled !== false;
            const isHttp = 'url' in def;
            return (
              <div
                key={srvId}
                className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-card p-4"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center gap-2.5">
                    <span className="text-sm font-semibold text-foreground">{srvId}</span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ${
                        isHttp ? 'bg-info/15 text-info' : 'bg-primary/15 text-link'
                      }`}
                    >
                      {isHttp ? <Globe className="h-3 w-3" /> : <Terminal className="h-3 w-3" />}
                      {isHttp ? 'Online' : 'On this computer'}
                    </span>
                  </div>

                  <div className="truncate font-mono text-xs text-muted-foreground">
                    {'url' in def
                      ? def.url
                      : `${def.command} ${(def.args || []).join(' ')}`}
                  </div>

                  <div className="text-xs text-muted-foreground">
                    For {def.targets ? def.targets.map((t) => AGENT_NAMES[t]).join(', ') || 'no agent' : 'every agent that supports it'}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <Switch label={`Use ${srvId}`} checked={isEnabled} onChange={(next) => void onToggle(srvId, next)} />
                  <button
                    type="button"
                    onClick={() => openEdit(srvId, def)}
                    className="rounded-lg border border-border p-1.5 text-muted-foreground hover:border-primary hover:text-foreground"
                    aria-label={`Edit ${srvId}`}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm(`Delete the MCP server "${srvId}"? A backup is kept.`)) void onDelete(srvId);
                    }}
                    className="rounded-lg border border-border p-1.5 text-muted-foreground hover:border-destructive hover:text-destructive"
                    aria-label={`Delete ${srvId}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {inherited && (
        <InheritedList
          kind="MCP servers"
          agents={`${globalReaders('mcp')}, unless a server is only for certain agents`}
          items={Object.entries(inherited.items).map(([name, def]) => ({
            name,
            detail: 'url' in def ? def.url : `${def.command} ${(def.args || []).join(' ')}`,
            disabled: def.enabled === false,
            alsoHere: name in servers,
          }))}
          onOpenGlobal={inherited.onOpenGlobal}
        />
      )}

      {modalOpen && (
        <Modal title={editingId ? `Edit ${editingId}` : 'Add MCP server'} onClose={() => setModalOpen(false)}>
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="mb-1 block text-xs text-muted-foreground">Name</span>
                <input
                  required
                  disabled={Boolean(editingId)}
                  value={id}
                  onChange={(e) => setId(e.target.value)}
                  placeholder="context7"
                  className="mono w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none disabled:opacity-60"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-muted-foreground">Where does it run?</span>
                <select
                  value={transport}
                  onChange={(e) => setTransport(e.target.value as 'stdio' | 'http' | 'sse')}
                  className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                >
                  <option value="stdio">On this computer (stdio)</option>
                  <option value="http">Online (HTTP)</option>
                  <option value="sse">Online, older kind (SSE)</option>
                </select>
              </label>
            </div>

            {transport !== 'stdio' ? (
              <label className="block">
                <span className="mb-1 block text-xs text-muted-foreground">Web address</span>
                <input
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://mcp.example.com/mcp"
                  className="mono w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                />
              </label>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-3">
                  <label className="block">
                    <span className="mb-1 block text-xs text-muted-foreground">Command</span>
                    <input
                      required
                      value={command}
                      onChange={(e) => setCommand(e.target.value)}
                      placeholder="uvx"
                      className="mono w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                    />
                  </label>
                  <label className="block col-span-2">
                    <span className="mb-1 block text-xs text-muted-foreground">Arguments, one per line</span>
                    <textarea
                      rows={2}
                      value={argsText}
                      onChange={(e) => setArgsText(e.target.value)}
                      placeholder="mcp-server-git"
                      className="mono w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                    />
                  </label>
                </div>
                <label className="block">
                  <span className="mb-1 block text-xs text-muted-foreground">Settings it needs, one NAME=value per line (optional)</span>
                  <textarea
                    rows={2}
                    value={envText}
                    onChange={(e) => setEnvText(e.target.value)}
                    placeholder="API_TOKEN=${MY_TOKEN}"
                    className="mono w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                  />
                </label>
              </>
            )}

            <div role="group" aria-labelledby="mcp-targets">
              <span id="mcp-targets" className="mb-1.5 block text-xs text-muted-foreground">Which agents may use it?</span>
              <div className="flex flex-wrap gap-1.5">
                {ALL_AGENTS.map((cid) => {
                  const selected = targets.includes(cid);
                  return (
                    <button
                      key={cid}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleTarget(cid)}
                      className={`rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                        selected
                          ? 'border-primary bg-primary/20 text-foreground'
                          : 'border-border bg-background text-muted-foreground'
                      }`}
                    >
                      {AGENT_NAMES[cid]}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-primary shadow-sm px-3.5 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary-hover"
              >
                Save
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
