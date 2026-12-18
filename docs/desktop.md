# Onesetup Desktop

> [!IMPORTANT]
> The desktop app is **experimental**. It is not part of the npm package, its installers are not signed, and it may change or be removed. The CLI is the supported way to use Onesetup.

Onesetup Desktop provides a cross-platform GUI (Windows, macOS, Linux) built with **Electron**, **React**, **TypeScript**, **Vite**, and **Tailwind CSS** on top of the `onesetup` library.

[Watch the desktop walkthrough](./assets/desktop-walkthrough.mp4) or [read the transcript](./desktop-walkthrough.md) to see how to choose a project, update agents, and review a handoff.

Anonymous usage counts are on by default; detailed usage is opt-in. Change either under **Home → Usage reporting**. [Data collection declaration](./adoption.md#data-collection-declaration)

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
│   ├── components/    # SwitchPanel, DiffView, AutoCapturePanel, InheritedList, Modal, Sidebar, Topbar, Toast, ui
│   ├── pages/         # Overview (Home), Handoff (Continue work), Rules (Instructions), Skills, MCP, Hooks & Subagents, Security, Backups
│   ├── index.css      # The Fallout theme: every colour, light and dark
│   ├── theme.ts       # Auto, Light or Dark
│   ├── words.ts      # Names and explanations shown in the app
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

At the top you choose which setup you see. The command line calls these the global and the workspace scope:
- **All projects** (global, `~/.agents/`): your personal setup, which your agents use everywhere.
- **Only \<project\>** (workspace, `.agents/` in the project): a setup for everyone who works on that project. Its pages also list what comes from **All projects**.

| Page | What it is for |
| :--- | :--- |
| **Home** | See whether your agents have your latest setup, look at the changes first, and update them. Also shows what each installed agent gets, and the result of `onesetup doctor` under **Technical details**. |
| **Continue work** | Move a task to another agent: pick a session and an agent, [preview the handoff](#reviewing-a-handoff), and open the agent in a new terminal window. **Always keep a note ready** turns automatic capture on. You can also edit the shared notes: `HANDOFF.md`, `DECISIONS.md`, and the global `MEMORY.md` and `active-context.md`. |
| **Instructions** | Edit `AGENTS.md`, and see what an agent receives. |
| **Skills** | Search and read skills, see which agents have them, and write a new one. |
| **MCP servers** | Add, edit, and turn off servers, and choose which agents may use each one (`mcp.json`). Choose **Update agents** afterwards. |
| **Hooks & subagents** | Turn hooks on or off, and write subagents. |
| **Security check** | The findings of `onesetup audit` for both setups, with the affected files. |
| **Undo & backups** | Undo one whole change, or bring back a single file. |

### Context savings

On **Home**, choose **All projects** to see the last seven days of local savings
by agent. Use **Refresh savings** after running an agent. The panel shows
estimated savings from shorter tool output and lists token counts reported by
Codex separately. [How savings are measured](./context.md#view-savings-in-the-desktop-app)

### Light and dark

The app follows the light or dark setting of your computer. Choose **Light** or **Dark** at the bottom left to keep one.

The colours are the [Fallout](https://tweakcn.com/themes/cmoqms5x8000504lbhwlu5snm) theme from tweakcn, defined once in `desktop/src/index.css` under shadcn/ui's names. A few shades differ from the original, so small text stays readable; a UI test checks the contrast.

### Reviewing a handoff

**Preview** shows three things together before anything is written or started:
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

- **Shorter tool output** on Home (All projects) switches context optimization on or off, and turns each part and each group of commands on or off. [Setup and controls](./context.md)
- Installing the command enables context optimization and local savings tracking for detected Claude Code, Codex, and Cursor installations. `onesetup context off` saves your opt-out across reinstalls. [Setup and controls](./context.md)
- **Where it goes:** `%LOCALAPPDATA%\onesetup-cli` on Windows, `~/.local/share/onesetup-cli` on macOS and Linux. That folder is added to the end of your PATH: in your Windows account, or in your shell's startup file.
- **With an npm copy:** the npm copy is the one that runs. If it is already there, the app does not add another.
- **Updates:** the command is updated the next time you open a newer version of the app.
- **Node.js:** the command uses your Node.js 20 or later. Without it, the installed app runs the command instead, but hooks do not work, and on Windows `onesetup switch` shows the command to run rather than opening the agent. The AppImage and the Windows version without an installer always need Node.js.
- **Removing it:** choose **Remove command** on the Home page. Uninstalling the app on Windows does it for you. On macOS and Linux, remove the command before you delete the app.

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
