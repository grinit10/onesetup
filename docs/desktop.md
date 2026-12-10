# Braid Desktop (Electron App)

Braid Desktop provides a cross-platform GUI (Windows, macOS, Linux) built with **Electron**, **React**, **TypeScript**, **Vite**, and **Tailwind CSS** on top of the zero-dependency `agent-braid` core library.

---

## Architecture & Security Model

```text
desktop/
├── electron/
│   ├── main.ts        # BrowserWindow, IPC handlers, dialog & shell integration, --smoke-test
│   ├── preload.cts    # Sandboxed CommonJS preload exposing typed window.braidApi
│   └── service.ts     # Pure Node/TS service calling agent-braid APIs (unit-tested)
├── src/               # React + Tailwind v4 UI
│   ├── components/    # LoomTopology SVG, Sidebar, Topbar, Toast
│   ├── pages/         # Overview, MCP, Rules, Skills, Hooks & Subagents, Handoff, Backups
│   └── types/ipc.ts
├── test/              # Automated service tests (node --test)
├── vite.config.ts
└── electron-builder.yml
```

### Security Boundaries
- `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true` are enforced on the renderer window.
- All filesystem and CLI operations run exclusively in Electron's main process (`electron/service.ts`) via typed `ipcRenderer.invoke('braid:*')` channels exposed by `electron/preload.cts`.
- Backup reading/restoration validates that source paths resolve strictly inside `.agents/.backups/`.

---

## Features
1. **Overview & Loom Topology**: Interactive SVG mapping Rules, Skills, MCPs, Hooks, and Subagents to all 9 clients, plus live drift checks, Doctor diagnostics, and one-click `Init` / `Init & Import`.
2. **MCP Server Registry**: Visual CRUD editor for `stdio` and `http` servers, enable/disable toggles, and per-client target pills (`mcp.json`).
3. **Rules Editor (`AGENTS.md`)**: Split-pane Markdown editor with live compiled previews for Claude Code, Cursor (`.mdc`), GitHub Copilot, and Windsurf.
4. **Skills Manager**: Searchable skills list, `SKILL.md` viewer, per-client junction/symlink health badges, and skill creation modal.
5. **Hooks & Subagents**: Enable/disable lifecycle hooks in `hooks.manifest.json` and author/edit/delete Markdown subagents compiled to Antigravity, Claude Code, and Codex.
6. **Cross-Agent Handoff & Memory Center**: Edit active `HANDOFF.md`, `DECISIONS.md`, global `MEMORY.md`, and `active-context.md`; run `Init from Git` or `Archive` milestones.
7. **Dry-Run Diff & Backup Browser**: Preview every planned sync action before writing, inspect timestamped `.agents/.backups/` snapshots, and restore files safely.

---

## Local Development

From the repository root (`C:\Projects\braid`):

```bash
npm run build
npm run desktop:install
npm run desktop:dev
```

> [!NOTE]
> If your npm configuration restricts postinstall scripts (`allow-scripts`), allow `electron` (`npm --prefix desktop approve-scripts`) so the Electron runtime binary is extracted before running `desktop:dev`.

---

## Building Native Installers

From `desktop/`:

```bash
npm run dist:win     # Windows NSIS installer & portable executable
npm run dist:mac     # macOS DMG & zip
npm run dist:linux   # Linux AppImage & .deb
```

Packaged outputs are emitted to `desktop/release/`.
