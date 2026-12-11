import { useState } from 'react';
import { Globe, Plus, Terminal, Trash2, Pencil } from 'lucide-react';
import { InheritedList, type Inherited } from '../components/InheritedList';
import { Modal } from '../components/Modal';
import type { ActiveScope, ClientId, McpServerDef } from '../types/ipc';

const ALL_CLIENT_IDS: ClientId[] = [
  'antigravity',
  'claude-code',
  'claude-desktop',
  'codex',
  'cursor',
  'windsurf',
  'devin',
  'copilot',
  'gemini-cli',
  'opencode',
];

interface McpPageProps {
  scope: ActiveScope;
  servers: Record<string, McpServerDef>;
  inherited: Inherited<Record<string, McpServerDef>> | null;
  /** Actions resolve to false when they failed. */
  onUpsert: (id: string, def: McpServerDef) => Promise<boolean>;
  onToggle: (id: string, enabled: boolean) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
}

export function McpPage({ scope, servers, inherited, onUpsert, onToggle, onDelete }: McpPageProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const [id, setId] = useState('');
  const [transport, setTransport] = useState<'stdio' | 'http' | 'sse'>('stdio');
  const [command, setCommand] = useState('uvx');
  const [argsText, setArgsText] = useState('');
  const [url, setUrl] = useState('');
  const [envText, setEnvText] = useState('');
  const [targets, setTargets] = useState<ClientId[]>(['antigravity', 'claude-code', 'claude-desktop', 'codex']);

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
    setTargets(def.targets || ALL_CLIENT_IDS);
    setModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = id.trim();
    if (!cleanId) return;
    if (!editingId && Object.hasOwn(servers, cleanId) && !window.confirm(`Replace the existing MCP server "${cleanId}"?`)) return;

    const enabled = editingId ? servers[editingId]?.enabled !== false : true;
    // An entry without targets applies to every client, including ones Onesetup supports later.
    const targeting = targets.length === ALL_CLIENT_IDS.length ? {} : { targets };
    let def: McpServerDef;
    if (transport !== 'stdio') {
      def = {
        enabled,
        transport,
        url: url.trim(),
        ...targeting,
      };
    } else {
      const args = argsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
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

  const toggleTarget = (cid: ClientId) => {
    setTargets((prev) => (prev.includes(cid) ? prev.filter((x) => x !== cid) : [...prev, cid]));
  };

  const entries = Object.entries(servers);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-[#E6ECF4]">MCP Server Registry ({scope})</h2>
          <p className="text-xs text-[#8B97A8]">
            Manage stdio and Streamable HTTP servers once in <code className="text-[#E6ECF4]">mcp.json</code>.
          </p>
        </div>
        <button
          type="button"
          onClick={openNew}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
        >
          <Plus className="h-3.5 w-3.5" />
          Add MCP Server
        </button>
      </div>

      {entries.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#242C38] bg-[#151A22] p-8 text-center text-xs text-[#8B97A8]">
          {scope === 'workspace' ? 'This repository has no MCP servers of its own.' : 'No MCP servers configured yet.'} Click <span className="text-[#E6ECF4]">Add MCP Server</span> to add one.
        </div>
      ) : (
        <div className="space-y-3">
          {entries.map(([srvId, def]) => {
            const isEnabled = def.enabled !== false;
            const isHttp = 'url' in def;
            return (
              <div
                key={srvId}
                className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#242C38] bg-[#151A22] p-4"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center gap-2.5">
                    <span className="text-sm font-semibold text-[#E6ECF4]">{srvId}</span>
                    <span
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold uppercase ${
                        isHttp ? 'bg-[#8B7CFF]/15 text-[#8B7CFF]' : 'bg-[#4F8BFF]/15 text-[#4F8BFF]'
                      }`}
                    >
                      {isHttp ? <Globe className="h-3 w-3" /> : <Terminal className="h-3 w-3" />}
                      {def.transport ?? 'stdio'}
                    </span>
                    {!isEnabled && (
                      <span className="rounded bg-[#242C38] px-2 py-0.5 text-[10px] text-[#8B97A8]">disabled</span>
                    )}
                  </div>

                  <div className="truncate font-mono text-xs text-[#8B97A8]">
                    {'url' in def
                      ? def.url
                      : `${def.command} ${(def.args || []).join(' ')}`}
                  </div>

                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {(def.targets || ALL_CLIENT_IDS).map((t) => (
                      <span
                        key={t}
                        className="rounded border border-[#242C38] bg-[#0E1116] px-1.5 py-0.5 text-[10px] text-[#8B97A8]"
                      >
                        {t}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isEnabled}
                    aria-label={`Enable ${srvId}`}
                    onClick={() => void onToggle(srvId, !isEnabled)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                      isEnabled
                        ? 'border-[#2EC486]/40 bg-[#2EC486]/15 text-[#2EC486]'
                        : 'border-[#242C38] bg-[#0E1116] text-[#8B97A8]'
                    }`}
                  >
                    {isEnabled ? 'Enabled' : 'Disabled'}
                  </button>
                  <button
                    type="button"
                    onClick={() => openEdit(srvId, def)}
                    className="rounded-lg border border-[#242C38] p-1.5 text-[#8B97A8] hover:border-[#4F8BFF] hover:text-[#E6ECF4]"
                    aria-label={`Edit ${srvId}`}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm(`Delete the MCP server "${srvId}"? A backup is kept.`)) void onDelete(srvId);
                    }}
                    className="rounded-lg border border-[#242C38] p-1.5 text-[#8B97A8] hover:border-[#E55D5D] hover:text-[#E55D5D]"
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
          agents="all except Copilot, unless a server is limited to certain agents"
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
        <Modal title={editingId ? `Edit MCP Server: ${editingId}` : 'Add MCP Server'} onClose={() => setModalOpen(false)}>
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="mb-1 block text-xs text-[#8B97A8]">Server ID</span>
                <input
                  required
                  disabled={Boolean(editingId)}
                  value={id}
                  onChange={(e) => setId(e.target.value)}
                  placeholder="context7"
                  className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none disabled:opacity-60"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-[#8B97A8]">Transport</span>
                <select
                  value={transport}
                  onChange={(e) => setTransport(e.target.value as 'stdio' | 'http' | 'sse')}
                  className="w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
                >
                  <option value="stdio">stdio (local command)</option>
                  <option value="http">http (Streamable HTTP)</option>
                  <option value="sse">sse (legacy HTTP+SSE)</option>
                </select>
              </label>
            </div>

            {transport !== 'stdio' ? (
              <label className="block">
                <span className="mb-1 block text-xs text-[#8B97A8]">Endpoint URL</span>
                <input
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://mcp.example.com/mcp"
                  className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
                />
              </label>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-3">
                  <label className="block">
                    <span className="mb-1 block text-xs text-[#8B97A8]">Command</span>
                    <input
                      required
                      value={command}
                      onChange={(e) => setCommand(e.target.value)}
                      placeholder="uvx"
                      className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
                    />
                  </label>
                  <label className="block col-span-2">
                    <span className="mb-1 block text-xs text-[#8B97A8]">Args (one per line)</span>
                    <textarea
                      rows={2}
                      value={argsText}
                      onChange={(e) => setArgsText(e.target.value)}
                      placeholder="mcp-server-git"
                      className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
                    />
                  </label>
                </div>
                <label className="block">
                  <span className="mb-1 block text-xs text-[#8B97A8]">Env Vars (KEY=VALUE per line, optional)</span>
                  <textarea
                    rows={2}
                    value={envText}
                    onChange={(e) => setEnvText(e.target.value)}
                    placeholder="API_TOKEN=${MY_TOKEN}"
                    className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
                  />
                </label>
              </>
            )}

            <div role="group" aria-labelledby="mcp-targets">
              <span id="mcp-targets" className="mb-1.5 block text-xs text-[#8B97A8]">Target Clients</span>
              <div className="flex flex-wrap gap-1.5">
                {ALL_CLIENT_IDS.map((cid) => {
                  const selected = targets.includes(cid);
                  return (
                    <button
                      key={cid}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleTarget(cid)}
                      className={`rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                        selected
                          ? 'border-[#4F8BFF] bg-[#4F8BFF]/20 text-[#E6ECF4]'
                          : 'border-[#242C38] bg-[#0E1116] text-[#8B97A8]'
                      }`}
                    >
                      {cid}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg border border-[#242C38] px-3 py-1.5 text-xs text-[#8B97A8] hover:text-[#E6ECF4]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-[#2563EB] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
              >
                Save Server
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
