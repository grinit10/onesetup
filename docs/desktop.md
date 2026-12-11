# Onesetup Desktop

> [!IMPORTANT]
> The desktop app is **experimental**. It is not part of the npm package, its installers are not signed, and it may change or be removed. The CLI is the supported way to use Onesetup.

Onesetup Desktop provides a cross-platform GUI (Windows, macOS, Linux) built with **Electron**, **React**, **TypeScript**, **Vite**, and **Tailwind CSS** on top of the `onesetup` library.

---

## Architecture & Security Model

```text
desktop/
├── electron/
│   ├── main.ts        # BrowserWindow, IPC handlers, dialog & shell integration, --smoke-test
│   ├── preload.cts    # Sandboxed CommonJS preload exposing typed window.onesetupApi
│   ├── service.ts     # Pure Node/TS service calling onesetup APIs (unit-tested)
│   └── terminal-command.ts # Installs and removes the onesetup command (unit-tested)
├── src/               # React + Tailwind v4 UI
│   ├── components/    # SwitchPanel, DiffView, AutoCapturePanel, SetupMap SVG, Modal, Sidebar, Topbar, Toast
│   ├── pages/         # Overview, MCP, Rules, Skills, Hooks & Subagents, Handoff, Security, Backups
│   └── types/ipc.ts
├── test/              # Service tests (npm test), and UI tests in a hidden window (npm run test:ui)
├── vite.config.ts
└── electron-builder.yml
```

### Security Boundaries
- `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true` are enforced on the renderer window.
- All filesystem and CLI operations run exclusively in Electron's main process (`electron/service.ts`) via typed `ipcRenderer.invoke('onesetup:*')` channels exposed by `electron/preload.cts`.
- The window cannot navigate away from the bundled UI or open new windows, its content security policy blocks inline scripts, and the main process refuses requests from any other page.
- Backup reading/restoration validates that source paths resolve strictly inside `.agents/.backups/`.

---

## Features
1. **Continue Work**: Pick a session and the agent that continues it, [review the handoff](#reviewing-a-handoff), and open the agent in a new terminal window. Turn automatic capture on or off. Edit `HANDOFF.md`, `DECISIONS.md`, global `MEMORY.md`, and `active-context.md`, or run `Capture`, `Init from Git`, and `Archive` yourself.
2. **Overview & Setup Map**: Interactive SVG mapping Rules, Skills, MCPs, Hooks, and Subagents to all 10 clients, plus live drift checks, Doctor diagnostics, and one-click `Init` / `Init & Import`.
3. **MCP Server Registry**: Visual editor for `stdio`, `http`, and `sse` servers, enable/disable toggles, and per-client target pills (`mcp.json`).
4. **Rules Editor (`AGENTS.md`)**: Split-pane Markdown editor with live compiled previews for Claude Code, Cursor (`.mdc`), GitHub Copilot, and Windsurf.
5. **Skills Manager**: Searchable skills list, `SKILL.md` viewer, per-client junction/symlink health badges, and skill creation modal.
6. **Hooks & Subagents**: Enable/disable lifecycle hooks in `hooks.manifest.json` and author/edit/delete Markdown subagents compiled to Antigravity, Claude Code, Codex, and Cursor.
7. **Security Check**: The findings of `onesetup audit` for your global setup and the selected repository, with the affected files.
8. **Dry-Run Diff & Backup Browser**: See the diff of every planned change and any conflicts before writing, inspect `.agents/.backups/`, undo a whole run, or restore a single file.

### Reviewing a handoff

**Review the handoff** shows three things together before anything is written or started:
- the note, which you can edit
- what the chosen agent can take over: instructions, skills, MCP servers, hooks, and subagents
- the exact changes to its configuration

Your edits are kept when you choose another agent. The agent then starts with the note and the changes you reviewed. If the setup changed in the meantime, nothing is written and you are asked to review it again.

---

## Local Development

From the repository root:

```bash
npm run build
npm run desktop:install
npm run desktop:dev
```

> [!NOTE]
> If your npm configuration restricts postinstall scripts (`allow-scripts`), allow `electron` (`npm --prefix desktop approve-scripts`) so the Electron runtime binary is extracted before running `desktop:dev`.

---

## The onesetup Command

The app includes the CLI. Choose **Install command** to use `onesetup` in your terminal without installing it from npm. No administrator rights are needed.

- **Where it goes:** `%LOCALAPPDATA%\onesetup-cli` on Windows, `~/.local/share/onesetup-cli` on macOS and Linux. That folder is added to the end of your PATH: in your Windows account, or in your shell's startup file.
- **With an npm copy:** the npm copy is the one that runs. If it is already there, the app does not add another.
- **Updates:** the command is updated the next time you open a newer version of the app.
- **Node.js:** the command uses your Node.js 20 or later. Without it, the installed app runs the command instead, but hooks do not work, and on Windows `onesetup switch` shows the command to run rather than opening the agent. The AppImage and the Windows version without an installer always need Node.js.
- **Removing it:** choose **Remove command** on the Overview page. Uninstalling the app on Windows does it for you. On macOS and Linux, remove the command before you delete the app.

Scripts can use `--install-terminal-command` and `--remove-terminal-command` with the app's program.

---

## Building Native Installers

From `desktop/`:

```bash
npm run dist:win     # Windows NSIS installer & portable executable
npm run dist:mac     # macOS DMG & zip
npm run dist:linux   # Linux AppImage & .deb
```

Packaged outputs are emitted to `desktop/release/`.

To build all of them on GitHub, run the **Installers** workflow from the Actions tab. The files are attached to the finished run as artifacts for 30 days. They are not signed, so Windows and macOS warn before opening them.

Pushing a version tag such as `v0.2.0` builds the same files, together with the CLI package and their checksums, and attaches them to a draft release.
