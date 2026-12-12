import type { ClientAdapter, ClientId, DetectedClient } from '../types.js';
import { antigravityAdapter } from './antigravity.js';
import { claudeCodeAdapter } from './claude-code.js';
import { claudeDesktopAdapter } from './claude-desktop.js';
import { codexAdapter } from './codex.js';
import { copilotAdapter } from './copilot.js';
import { cursorAdapter } from './cursor.js';
import { devinAdapter } from './devin.js';
import { geminiCliAdapter } from './gemini-cli.js';
import { hermesAdapter } from './hermes.js';
import { openclawAdapter } from './openclaw.js';
import { opencodeAdapter } from './opencode.js';
import { windsurfAdapter } from './windsurf.js';

export const ALL_ADAPTERS: readonly ClientAdapter[] = [
  antigravityAdapter,
  claudeCodeAdapter,
  claudeDesktopAdapter,
  codexAdapter,
  cursorAdapter,
  windsurfAdapter,
  devinAdapter,
  copilotAdapter,
  geminiCliAdapter,
  opencodeAdapter,
  hermesAdapter,
  openclawAdapter,
];

export const ADAPTER_MAP = new Map<ClientId, ClientAdapter>(ALL_ADAPTERS.map((a) => [a.id, a]));

export const DEFAULT_WORKSPACE_CLIENTS: readonly ClientId[] = ['antigravity', 'claude-code', 'codex'];

export function resolveSelectedAdapters(args: {
  clientsArg?: string;
  configClients?: ClientId[] | null;
  detectedClients?: DetectedClient[];
  scope: 'global' | 'workspace';
}): ClientAdapter[] {
  const { clientsArg, configClients, detectedClients, scope } = args;
  let ids: string[];
  if (clientsArg === 'all') {
    ids = ALL_ADAPTERS.map((a) => a.id);
  } else if (clientsArg === 'auto') {
    if (scope === 'workspace') {
      ids = [...DEFAULT_WORKSPACE_CLIENTS];
    } else {
      const installedIds = (detectedClients || []).filter((d) => d.installed).map((d) => d.id);
      ids = installedIds.length > 0 ? installedIds : [...DEFAULT_WORKSPACE_CLIENTS, 'claude-desktop'];
    }
  } else if (typeof clientsArg === 'string' && clientsArg.trim()) {
    ids = clientsArg
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  } else if (Array.isArray(configClients) && configClients.length > 0) {
    ids = configClients;
  } else if (scope === 'workspace') {
    ids = [...DEFAULT_WORKSPACE_CLIENTS];
  } else {
    const installedIds = (detectedClients || []).filter((d) => d.installed).map((d) => d.id);
    ids = installedIds.length > 0 ? installedIds : [...DEFAULT_WORKSPACE_CLIENTS, 'claude-desktop'];
  }

  const adapters: ClientAdapter[] = [];
  for (const id of ids) {
    const adapter = ADAPTER_MAP.get(id as ClientId);
    if (!adapter) {
      throw new Error(`Unknown client adapter "${id}". Available: ${ALL_ADAPTERS.map((a) => a.id).join(', ')}`);
    }
    adapters.push(adapter);
  }
  return adapters;
}
