import { useState } from 'react';
import { Globe, Plus, Terminal, Trash2, Pencil } from 'lucide-react';
import type { ActiveScope, ClientId, McpServerDef } from '../types/ipc';

const ALL_CLIENT_IDS: ClientId[] = [
  'antigravity',
  'claude-code',
  'claude-desktop',
  'codex',
  'cursor',
  'windsurf',
  'copilot',
  'gemini-cli',
  'opencode',
];

interface McpPageProps {
  scope: ActiveScope;
  servers: Record<string, McpServerDef>;
  onUpsert: (id: string, def: McpServerDef) => Promise<void>;
  onToggle: (id: string, enabled: boolean) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export function McpPage({ scope, servers, onUpsert, onToggle, onDelete }: McpPageProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const [id, setId] = useState('');
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio');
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
    if (def.transport === 'http') {
      setTransport('http');
      setUrl(def.url);
      setCommand('');
      setArgsText('');
      setEnvText('');
    } else {
      setTransport('stdio');
      setCommand(def.command);
      setArgsText((def.args || []).join(' '));
      setUrl('');
      setEnvText(
        Object.entries(def.env || {})
          .map(([k, v]) => `${k}=${v}`)
          .join('\n')
      );
    }
    setTargets(def.targets || ['antigravity', 'claude-code', 'claude-desktop', 'codex']);
    setModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = id.trim();
    if (!cleanId) return;

    let def: McpServerDef;
    if (transport === 'http') {
      def = {
        enabled: true,
        transport: 'http',
        url: url.trim(),
        targets,
      };
    } else {
      const args = argsText
        .split(/\s+/)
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
        enabled: true,
        transport: 'stdio',
        command: command.trim(),
        args,
        ...(Object.keys(env).length > 0 ? { env } : {}),
        targets,
      };
    }

    await onUpsert(cleanId, def);
    setModalOpen(false);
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
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#4F8BFF] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#3E7BFA]"
        >
          <Plus className="h-3.5 w-3.5" />
          Add MCP Server
        </button>
      </div>

      {entries.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#242C38] bg-[#151A22] p-8 text-center text-xs text-[#8B97A8]">
          No MCP servers configured in this scope yet. Click <span className="text-[#E6ECF4]">Add MCP Server</span> to add one.
        </div>
      ) : (
        <div className="space-y-3">
          {entries.map(([srvId, def]) => {
            const isEnabled = def.enabled !== false;
            const isHttp = def.transport === 'http';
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
                      {isHttp ? 'http' : 'stdio'}
                    </span>
                    {!isEnabled && (
                      <span className="rounded bg-[#242C38] px-2 py-0.5 text-[10px] text-[#8B97A8]">disabled</span>
                    )}
                  </div>

                  <div className="truncate font-mono text-xs text-[#8B97A8]">
                    {def.transport === 'http'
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
                    onClick={() => void onDelete(srvId)}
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

      {modalOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="w-full max-w-lg space-y-4 rounded-xl border border-[#242C38] bg-[#151A22] p-5 shadow-2xl"
          >
            <h3 className="text-sm font-semibold text-[#E6ECF4]">
              {editingId ? `Edit MCP Server: ${editingId}` : 'Add MCP Server'}
            </h3>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-[#8B97A8]">Server ID</label>
                <input
                  required
                  disabled={Boolean(editingId)}
                  value={id}
                  onChange={(e) => setId(e.target.value)}
                  placeholder="context7"
                  className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none disabled:opacity-60"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#8B97A8]">Transport</label>
                <select
                  value={transport}
                  onChange={(e) => setTransport(e.target.value as 'stdio' | 'http')}
                  className="w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
                >
                  <option value="stdio">stdio (local command)</option>
                  <option value="http">http (Streamable HTTP)</option>
                </select>
              </div>
            </div>

            {transport === 'http' ? (
              <div>
                <label className="mb-1 block text-xs text-[#8B97A8]">Endpoint URL</label>
                <input
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://mcp.example.com/mcp"
                  className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
                />
              </div>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="mb-1 block text-xs text-[#8B97A8]">Command</label>
                    <input
                      required
                      value={command}
                      onChange={(e) => setCommand(e.target.value)}
                      placeholder="uvx"
                      className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="mb-1 block text-xs text-[#8B97A8]">Args (space-separated)</label>
                    <input
                      value={argsText}
                      onChange={(e) => setArgsText(e.target.value)}
                      placeholder="mcp-server-git"
                      className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-xs text-[#8B97A8]">Env Vars (KEY=VALUE per line, optional)</label>
                  <textarea
                    rows={2}
                    value={envText}
                    onChange={(e) => setEnvText(e.target.value)}
                    placeholder="API_TOKEN=${MY_TOKEN}"
                    className="mono w-full rounded-lg border border-[#242C38] bg-[#0E1116] px-3 py-1.5 text-xs text-[#E6ECF4] focus:border-[#4F8BFF] focus:outline-none"
                  />
                </div>
              </>
            )}

            <div>
              <label className="mb-1.5 block text-xs text-[#8B97A8]">Target Clients</label>
              <div className="flex flex-wrap gap-1.5">
                {ALL_CLIENT_IDS.map((cid) => {
                  const selected = targets.includes(cid);
                  return (
                    <button
                      key={cid}
                      type="button"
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
                className="rounded-lg bg-[#4F8BFF] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#3E7BFA]"
              >
                Save Server
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
