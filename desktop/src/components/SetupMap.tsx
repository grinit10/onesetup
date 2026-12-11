import type { ActiveScope, ClientCapabilities, ClientId, DetectedClient, SetupCounts } from '../types/ipc';

/** "2 + 44" in a workspace: its own items, and the ones that come from the global setup. */
export const countLabel = (own: number, inherited = 0): string => (inherited > 0 ? `${own} + ${inherited}` : `${own}`);

interface SetupMapProps {
  scope: ActiveScope;
  clients: DetectedClient[];
  capabilities: Record<ClientId, ClientCapabilities>;
  inSync: boolean;
  counts: SetupCounts;
  inherited: SetupCounts | null;
  selectedClientId: ClientId | null;
  onSelectClient: (id: ClientId) => void;
}

const PARTS = [
  { key: 'rules', label: 'Rules (AGENTS.md)', color: '#4F8BFF' },
  { key: 'skills', label: 'Skills', color: '#2EC486' },
  { key: 'mcp', label: 'MCP Registry', color: '#8B7CFF' },
  { key: 'hooks', label: 'Hooks', color: '#E5A93C' },
  { key: 'subagents', label: 'Subagents', color: '#38BDF8' },
] as const;

export function SetupMap({
  scope,
  clients,
  capabilities,
  inSync,
  counts,
  inherited,
  selectedClientId,
  onSelectClient,
}: SetupMapProps) {
  const partValues: Record<(typeof PARTS)[number]['key'], string> = {
    rules: counts.rulesChars > 0 ? `${counts.rulesChars} chars` : inherited?.rulesChars ? 'global' : 'empty',
    skills: countLabel(counts.skills, inherited?.skills),
    mcp: countLabel(counts.mcpServers, inherited?.mcpServers),
    hooks: countLabel(counts.hooks, inherited?.hooks),
    subagents: countLabel(counts.subagents, inherited?.subagents),
  };

  const width = 880;
  const height = 370;
  const leftX = 205;
  const rightX = 640;

  return (
    <div className="rounded-xl border border-[#242C38] bg-[#151A22] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-[#E6ECF4]">Setup Map</h2>
          <p className="text-xs text-[#8B97A8]">
            Click any client node on the right to inspect its resolved {scope} paths and capabilities.
            {inherited && ' Numbers on the left: this repository + your global setup, which works here too.'}
          </p>
        </div>
        <div className="flex items-center gap-4 text-xs text-[#8B97A8]">
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#2EC486]" />
            Installed &amp; Synced
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#E5A93C]" />
            Drift Detected
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#4B5565]" />
            Not Detected
          </span>
        </div>
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto min-w-[680px] w-full select-none"
          role="group"
          aria-label="What .agents/ shares with each AI coding client"
        >
          {/* Woven curves */}
          {PARTS.map((part, sIdx) => {
            const sy = 52 + sIdx * 66;
            return clients.map((client, cIdx) => {
              const cap = capabilities[client.id];
              const supportsPart = cap ? cap[part.key] : false;
              const supportsScope = client.scopeSupport.includes(scope);
              if (!supportsPart || !supportsScope) return null;

              const cy = 24 + cIdx * 38;
              const isHighlighted = selectedClientId === client.id;
              const active = client.installed || scope === 'workspace';
              const opacity = selectedClientId
                ? isHighlighted
                  ? 0.92
                  : 0.12
                : active
                  ? 0.42
                  : 0.14;
              const strokeWidth = isHighlighted ? 2.2 : 1.35;
              const c1x = leftX + 165;
              const c2x = rightX - 165;

              return (
                <path
                  key={`${part.key}-${client.id}`}
                  d={`M ${leftX} ${sy} C ${c1x} ${sy}, ${c2x} ${cy}, ${rightX} ${cy}`}
                  fill="none"
                  stroke={part.color}
                  strokeWidth={strokeWidth}
                  strokeOpacity={opacity}
                  strokeDasharray={active ? undefined : '4 4'}
                />
              );
            });
          })}

          {/* Left: Shared parts */}
          {PARTS.map((part, sIdx) => {
            const sy = 52 + sIdx * 66;
            return (
              <g key={part.key} transform={`translate(12, ${sy - 20})`}>
                <rect
                  width={leftX - 12}
                  height={40}
                  rx={8}
                  fill="#0E1116"
                  stroke="#242C38"
                  strokeWidth={1}
                />
                <circle cx={16} cy={20} r={4.5} fill={part.color} />
                <text x={30} y={24} fill="#E6ECF4" fontSize="12" fontWeight="600">
                  {part.label}
                </text>
                <text x={leftX - 24} y={24} textAnchor="end" fill="#8B97A8" fontSize="11">
                  {partValues[part.key]}
                </text>
              </g>
            );
          })}

          {/* Right: Client Nodes */}
          {clients.map((client, cIdx) => {
            const cy = 24 + cIdx * 38;
            const isSelected = selectedClientId === client.id;
            const supportsScope = client.scopeSupport.includes(scope);
            const dotColor = !client.installed
              ? '#4B5565'
              : inSync
                ? '#2EC486'
                : '#E5A93C';

            return (
              <g
                key={client.id}
                transform={`translate(${rightX}, ${cy - 15})`}
                className="cursor-pointer"
                role="button"
                tabIndex={0}
                aria-pressed={isSelected}
                aria-label={client.label}
                onClick={() => onSelectClient(client.id)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' && e.key !== ' ') return;
                  e.preventDefault();
                  onSelectClient(client.id);
                }}
              >
                <rect
                  width={224}
                  height={30}
                  rx={7}
                  fill={isSelected ? '#1E2736' : '#0E1116'}
                  stroke={isSelected ? '#4F8BFF' : '#242C38'}
                  strokeWidth={isSelected ? 1.5 : 1}
                />
                <circle cx={14} cy={15} r={4} fill={dotColor} />
                <text x={26} y={19} fill="#E6ECF4" fontSize="12" fontWeight={isSelected ? '600' : '500'}>
                  {client.label}
                </text>
                <text x={214} y={19} textAnchor="end" fill="#8B97A8" fontSize="10">
                  {!supportsScope ? 'global-only' : client.installed ? 'ready' : 'absent'}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
