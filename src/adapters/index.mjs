import { antigravityAdapter } from './antigravity.mjs';
import { claudeCodeAdapter } from './claude-code.mjs';
import { claudeDesktopAdapter } from './claude-desktop.mjs';
import { codexAdapter } from './codex.mjs';
import { copilotAdapter } from './copilot.mjs';
import { cursorAdapter } from './cursor.mjs';
import { geminiCliAdapter } from './gemini-cli.mjs';
import { opencodeAdapter } from './opencode.mjs';
import { windsurfAdapter } from './windsurf.mjs';

export const ALL_ADAPTERS = [
  antigravityAdapter,
  claudeCodeAdapter,
  claudeDesktopAdapter,
  codexAdapter,
  cursorAdapter,
  windsurfAdapter,
  copilotAdapter,
  geminiCliAdapter,
  opencodeAdapter,
];

export const ADAPTER_MAP = new Map(ALL_ADAPTERS.map((a) => [a.id, a]));

export const DEFAULT_WORKSPACE_CLIENTS = ['antigravity', 'claude-code', 'codex'];

export function resolveSelectedAdapters({ clientsArg, configClients, detectedClients, scope }) {
  let ids;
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

  const adapters = [];
  for (const id of ids) {
    const adapter = ADAPTER_MAP.get(id);
    if (!adapter) {
      throw new Error(`Unknown client adapter "${id}". Available: ${ALL_ADAPTERS.map((a) => a.id).join(', ')}`);
    }
    adapters.push(adapter);
  }
  return adapters;
}
