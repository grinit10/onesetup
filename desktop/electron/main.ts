/**
 * Electron main process entry point for the Onesetup desktop application.
 *
 * In plain terms, this file is the "launcher and security gatekeeper" for the desktop app:
 * - It starts the desktop window and loads either the Vite dev server (during development)
 *   or the built React UI (`dist-renderer/index.html`) when packaged.
 * - It registers every `onesetup:*` IPC handler so the UI can read and update agent configs
 *   through `service.ts` and manage the standalone CLI through `terminal-command.ts`.
 * - It handles special non-window launch modes: running the background memory watcher
 *   (`watch --background`), installing/removing the terminal command (`--install-terminal-command` /
 *   `--remove-terminal-command`), and running an automated headless startup check (`--smoke-test`).
 *
 * Safety rules and OS quirks:
 * - The window runs with `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`.
 *   Every IPC handler goes through `handle()`, which checks `isOwnPage()` so no external or
 *   unexpected page can ever trigger file writes or launch programs.
 * - Popups (`setWindowOpenHandler`) and navigating away from the app (`will-navigate`) are blocked.
 * - Portable builds (Linux AppImage and Windows portable `.exe`) unpack into a temporary folder
 *   each time they run, so `terminalOpts.app` is set to `null` for them while `watcherCommand`
 *   points to the permanent `APPIMAGE` or `PORTABLE_EXECUTABLE_FILE` path instead.
 */

import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, session, shell, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as service from './service.js';
import { reportDesktopAdoption, showDesktopAdoption, startDesktopAnalytics } from './adoption.js';
import { isDirectory, isInside, listWatchedWorkspaces, runWatchLoop, upgradeWatcher } from 'onesetup';
import { getTerminalCommand, installTerminalCommandWithContext, refreshTerminalCommand, removeTerminalCommand, type TerminalCommandStatus } from './terminal-command.js';
import { flushLogs, log } from './logger.js';
import { createChangeWatcher } from './change-watcher.js';

/**
 * Watches the open setup's folders and tells every window when they change, so the UI updates
 * after the background watcher, the CLI, or an editor writes a file. See `change-watcher.ts`.
 */
const changeWatcher = createChangeWatcher({
  onChange: () => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('onesetup:changed');
    }
  },
});

/** Points {@link changeWatcher} at the global setup, `workspace`'s `AGENTS.md` and `.agents/`, and `~/.codex/config.toml`. */
function watchWorkspace(workspace: string): void {
  const roots = service.getChangeRoots({ workspace });
  changeWatcher.setRoots([
    { dir: roots.globalRoot, recursive: true },
    { dir: roots.workspaceRoot, recursive: true },
    { dir: roots.workspace, recursive: false, only: ['AGENTS.md'] },
    ...(isDirectory(roots.codexConfigDir) ? [{ dir: roots.codexConfigDir, recursive: false, only: [roots.codexConfigFile] }] : []),
  ]);
}

/** Directory containing the compiled `main.js` file (`desktop/dist-electron`). */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** When true, runs an invisible startup verification (`--smoke-test`) and exits with code 0 or 1. */
const isSmokeTest = process.argv.includes('--smoke-test');

/** Path to the packaged React UI entry point (`desktop/dist-renderer/index.html`). */
const indexHtml = path.resolve(__dirname, '..', 'dist-renderer', 'index.html');

// Only an unpackaged build may load its UI over HTTP.
const devUrl = app.isPackaged
  ? ''
  : process.env.VITE_DEV_SERVER_URL || (process.argv.includes('--dev') ? 'http://localhost:5173' : '');

// An AppImage and the Windows version without an installer run from a temporary folder,
// so the terminal launcher cannot rely on `process.execPath` staying at the same path.
const terminalOpts = { app: process.env.APPIMAGE || process.env.PORTABLE_EXECUTABLE_FILE ? null : process.execPath };
/**
 * Command used by OS scheduled/background tasks to run `onesetup watch --background`.
 * Packaged builds invoke the app binary directly; unpackaged dev builds pass the `desktop` folder to Electron.
 */
const watcherCommand = {
  file: process.env.APPIMAGE || process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
  args: app.isPackaged ? [] : [path.resolve(__dirname, '..')],
};

/**
 * Adds the installed `onesetup-cli/bin` directory to this Electron process's `PATH` if it is not already there.
 *
 * Agents and CLI checks spawned from this desktop window inherit `process.env`, so updating `PATH`
 * in memory lets them find `onesetup` immediately without requiring the user to restart the app.
 *
 * @example
 * // On Windows, `process.env.Path` is preserved by matching key name case-insensitively:
 * // Before: Path = "C:\\Windows\\System32"
 * // After:  Path = "C:\\Windows\\System32;C:\\Users\\Ada\\AppData\\Local\\onesetup-cli\\bin"
 *
 * @param status Current terminal command status returned by `installTerminalCommand` or `getTerminalCommand`.
 * @returns The same `status` object unchanged so calls can be chained in IPC handlers.
 */
function addCommandToOwnPath(status: TerminalCommandStatus): TerminalCommandStatus {
  // Windows stores PATH under "Path" rather than "PATH"; look up the actual key so we do not create a duplicate.
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const dirs = (process.env[key] ?? '').split(path.delimiter);
  const bin = path.join(status.folder, 'bin');
  if (status.installed && !dirs.includes(bin)) process.env[key] = [...dirs, bin].join(path.delimiter);
  return status;
}

/** Install the CLI and add it to the current app's PATH. */
async function installUserTerminalCommand(): Promise<TerminalCommandStatus> {
  return addCommandToOwnPath(await installTerminalCommandWithContext(terminalOpts));
}

/**
 * Handles `--install-terminal-command` and `--remove-terminal-command` CLI flags for packaged builds.
 *
 * Two options do the same as the buttons in the window, for scripts and the Windows uninstaller:
 * when passed, the app performs the install or removal silently without opening a window and exits.
 *
 * @returns `true` if a terminal-command flag was handled (after calling `app.exit`), or `false` to continue normal startup.
 */
async function runTerminalOption(): Promise<boolean> {
  const install = process.argv.includes('--install-terminal-command');
  if (!app.isPackaged || (!install && !process.argv.includes('--remove-terminal-command'))) return false;
  try {
    const { installed, folder } = install ? await installUserTerminalCommand() : removeTerminalCommand(terminalOpts);
    console.log(installed ? `Installed onesetup ${installed} in ${folder}. Open a new terminal to use it.` : 'The onesetup command is not installed.');
    app.exit(0);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    app.exit(1);
  }
  return true;
}

/**
 * Checks whether a URL belongs to Onesetup's own UI page.
 *
 * True only for the bundled `index.html` file, or the development server origin that stands in for it.
 *
 * @param url Full URL string from a navigation event or IPC `senderFrame`.
 * @returns `true` when the URL is Onesetup's own page; `false` for anything else or malformed URLs.
 */
function isOwnPage(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (devUrl) return parsed.origin === new URL(devUrl).origin;
    return parsed.protocol === 'file:' && path.relative(indexHtml, fileURLToPath(parsed)) === '';
  } catch {
    return false;
  }
}

/**
 * Registers an `ipcMain.handle` listener that refuses calls from any page other than Onesetup's own UI.
 *
 * Because these handlers write canonical files and launch external agents, every request must
 * come from `isOwnPage(event.senderFrame.url)`.
 *
 * @example
 * handle('onesetup:getRules', (_e, opts) => service.getRules(opts));
 *
 * @param channel IPC channel name (for example, `'onesetup:getDashboard'`).
 * @param listener Handler function invoked after the sender frame passes `isOwnPage`.
 * @throws {Error} When an IPC message originates from a frame URL that is not Onesetup's own page.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the same signature as ipcMain.handle
function handle(channel: string, listener: (event: IpcMainInvokeEvent, opts: any) => unknown): void {
  ipcMain.handle(channel, (event, opts) => {
    if (!isOwnPage(event.senderFrame?.url ?? '')) throw new Error('Refused: the request did not come from the Onesetup window.');
    return listener(event, opts);
  });
}

/** Workspaces explicitly opened via the native folder picker in this session. */
const pickedWorkspaces = new Set<string>([path.resolve(process.cwd())]);

/**
 * Strips test-only process environment overrides (`home`, `env`, `platform`) from renderer IPC
 * payloads so a compromised renderer cannot redirect home paths, PATH lookup, or OS detection.
 */
function sanitizeOpts<T>(opts: T): T {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) return opts;
  const clean = { ...(opts as Record<string, unknown>) };
  delete clean.home;
  delete clean.env;
  delete clean.platform;
  return clean as T;
}

/** True when `targetPath` is a local path inside the user's home folder, picked workspaces, or watched workspaces. */
function isAllowedExplorerPath(targetPath: string): boolean {
  const roots = [os.homedir(), ...pickedWorkspaces, ...listWatchedWorkspaces()];
  return roots.some((root) => isInside(targetPath, root));
}

/**
 * Wires all `onesetup:*` IPC channels exposed to the renderer via `preload.cts`.
 *
 * Most channels forward straight to `service.ts` after stripping test-only overrides; the
 * remainder handle packaged terminal-command management, native folder-picker dialogs,
 * light/dark window theme switching, and opening validated local paths in the OS file manager.
 */
function registerIpc(): void {
  handle('onesetup:getDashboard', (_e, opts) => service.getDashboard(sanitizeOpts(opts)));
  handle('onesetup:getContextSavings', () => service.getContextSavings());
  handle('onesetup:getContextSettings', () => service.getContextSettings());
  handle('onesetup:setContextSetting', (_e, opts) => service.setContextSetting({ name: String(opts?.name), enabled: opts?.enabled }));
  handle('onesetup:openCodexForHooks', () => {
    clipboard.writeText('/hooks');
    return { copied: true, ...service.openCodexForHooks() };
  });
  handle('onesetup:syncNow', (_e, opts) => {
    const result = service.syncNow(sanitizeOpts(opts));
    if (!opts?.dryRun && result.exitCode === 0) reportDesktopAdoption('sync');
    return result;
  });
  handle('onesetup:initScope', (_e, opts) => {
    const result = service.initScope(sanitizeOpts(opts));
    reportDesktopAdoption('init');
    return result;
  });
  handle('onesetup:mergeTextConflict', (_e, opts) => service.mergeTextConflict(sanitizeOpts(opts)));
  handle('onesetup:getMcpServers', (_e, opts) => service.getMcpServers(sanitizeOpts(opts)));
  handle('onesetup:upsertMcpServer', (_e, opts) => service.upsertMcpServer(sanitizeOpts(opts)));
  handle('onesetup:toggleMcpServer', (_e, opts) => service.toggleMcpServer(sanitizeOpts(opts)));
  handle('onesetup:deleteMcpServer', (_e, opts) => service.deleteMcpServer(sanitizeOpts(opts)));
  handle('onesetup:getRules', (_e, opts) => service.getRules(sanitizeOpts(opts)));
  handle('onesetup:saveRules', (_e, opts) => service.saveRules(sanitizeOpts(opts)));
  handle('onesetup:getSkills', (_e, opts) => service.getSkills(sanitizeOpts(opts)));
  handle('onesetup:readSkill', (_e, opts) => service.readSkill(sanitizeOpts(opts)));
  handle('onesetup:createSkill', (_e, opts) => service.createSkill(sanitizeOpts(opts)));
  handle('onesetup:getHooksAndSubagents', (_e, opts) => service.getHooksAndSubagents(sanitizeOpts(opts)));
  handle('onesetup:toggleHook', (_e, opts) => service.toggleHook(sanitizeOpts(opts)));
  handle('onesetup:saveSubagent', (_e, opts) => service.saveSubagent(sanitizeOpts(opts)));
  handle('onesetup:deleteSubagent', (_e, opts) => service.deleteSubagent(sanitizeOpts(opts)));
  handle('onesetup:getHandoffAndMemory', (_e, opts) => service.getHandoffAndMemory(sanitizeOpts(opts)));
  handle('onesetup:saveMemoryFile', (_e, opts) => service.saveMemoryFile(sanitizeOpts(opts)));
  handle('onesetup:initHandoff', (_e, opts) => service.initHandoff(sanitizeOpts(opts)));
  handle('onesetup:captureHandoff', (_e, opts) => service.captureHandoff(sanitizeOpts(opts)));
  handle('onesetup:getSwitchTargets', (_e, opts) => service.getSwitchTargets(sanitizeOpts(opts)));
  handle('onesetup:getSessions', (_e, opts) => service.getSessions(sanitizeOpts(opts)));
  handle('onesetup:switchAgent', (_e, opts) => {
    let result: ReturnType<typeof service.switchAgent>;
    try {
      result = service.switchAgent(sanitizeOpts(opts));
      log.info('agent switch completed in main process');
    } catch (err) {
      log.error('agent switch failed in main process', { error_name: err instanceof Error ? err.name : 'unknown' });
      throw err;
    }
    if (!opts?.dryRun && result.exitCode === 0) reportDesktopAdoption('switch');
    return result;
  });
  handle('onesetup:getAutoCapture', (_e, opts) => service.getAutoCapture(sanitizeOpts(opts)));
  handle('onesetup:setAutoCapture', (_e, opts) => service.setAutoCapture(sanitizeOpts(opts)));
  handle('onesetup:audit', (_e, opts) => service.audit(sanitizeOpts(opts)));
  handle('onesetup:archiveHandoff', (_e, opts) => service.archiveHandoff(sanitizeOpts(opts)));
  handle('onesetup:listBackups', (_e, opts) => service.listBackups(sanitizeOpts(opts)));
  handle('onesetup:readBackupFile', (_e, opts) => service.readBackupFile(sanitizeOpts(opts)));
  handle('onesetup:restoreSnapshot', (_e, opts) => {
    const result = service.restoreSnapshot(sanitizeOpts(opts));
    if (result.exitCode === 0) reportDesktopAdoption('restore');
    return result;
  });
  handle('onesetup:restoreBackupFile', (_e, opts) => service.restoreBackupFile(sanitizeOpts(opts)));
  handle('onesetup:getMemoryPage', (_e, opts) => service.getMemoryPage(sanitizeOpts(opts)));
  handle('onesetup:saveMemorySettings', (_e, opts) => service.saveMemorySettings(sanitizeOpts(opts)));
  handle('onesetup:saveProfileDoc', (_e, opts) => service.saveProfileDoc(sanitizeOpts(opts)));
  handle('onesetup:syncMemoryNow', (_e, opts) => service.syncMemoryNow(sanitizeOpts(opts)));
  handle('onesetup:setWatcher', (_e, opts) => service.setWatcher(sanitizeOpts(opts), watcherCommand));
  handle('onesetup:setWorkspaceWatched', (_e, opts) => service.setWorkspaceWatched(sanitizeOpts(opts)));

  // A development build has no lasting location, so it does not offer the command.
  handle('onesetup:getTerminalCommand', () => (app.isPackaged ? getTerminalCommand(terminalOpts) : null));
  handle('onesetup:installTerminalCommand', installUserTerminalCommand);
  handle('onesetup:removeTerminalCommand', () => removeTerminalCommand(terminalOpts));
  // Usage reporting: both return the renderer's PostHog settings, or null unless the user turned on detailed usage.
  handle('onesetup:startAnalytics', async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    return window && !isSmokeTest ? startDesktopAnalytics(window) : null;
  });
  handle('onesetup:showAdoption', async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    return window ? showDesktopAdoption(window) : null;
  });

  handle('onesetup:pickWorkspaceFolder', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Select Repository Workspace',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const picked = res.filePaths[0] ?? null;
    if (picked) pickedWorkspaces.add(path.resolve(picked));
    log.info('workspace folder picked', { picked: Boolean(picked), picked_workspace_count: pickedWorkspaces.size });
    return picked;
  });

  // The window says which project it shows; only an existing absolute folder is accepted.
  handle('onesetup:watchWorkspace', (_e, workspace: unknown) => {
    if (typeof workspace !== 'string' || !path.isAbsolute(workspace) || !isDirectory(workspace)) return false;
    watchWorkspace(path.resolve(workspace));
    return true;
  });

  handle('onesetup:copyText', (_e, text: unknown) => {
    if (typeof text !== 'string' || text.length === 0 || text.length > 2048) return false;
    clipboard.writeText(text);
    return true;
  });

  handle('onesetup:setTheme', (_e, theme: unknown) => {
    nativeTheme.themeSource = theme === 'light' || theme === 'dark' ? theme : 'system';
  });

  // Opens a validated local path in Finder / Explorer: folders open directly, existing files are
  // highlighted, and missing files fall back to opening their parent folder if it is a directory.
  handle('onesetup:openPathInExplorer', (_e, targetPath: unknown) => {
    if (typeof targetPath !== 'string' || !targetPath.trim()) return;
    // Block UNC / network shares and Windows extended device paths to prevent SMB/NTLM leaks.
    if (/^(?:\\\\|\/\/)/.test(targetPath.trim())) {
      throw new Error('Refused: network paths cannot be opened from Onesetup.');
    }
    const resolved = path.resolve(targetPath);
    if (!isAllowedExplorerPath(resolved)) {
      throw new Error('Refused: path is outside the user home directory and active workspaces.');
    }
    if (fs.existsSync(resolved)) {
      const st = fs.statSync(resolved);
      if (st.isDirectory()) {
        void shell.openPath(resolved);
      } else {
        shell.showItemInFolder(resolved);
      }
    } else {
      const parent = path.dirname(resolved);
      if (isAllowedExplorerPath(parent) && isDirectory(parent)) {
        void shell.openPath(parent);
      }
    }
  });
}

/**
 * Creates the main Onesetup desktop window, secures navigation, and loads the UI.
 *
 * When launched with `--smoke-test`, the window stays hidden and runs a quick in-page check
 * verifying that `window.onesetupApi` is exposed, React mounted content into `#root`, and an
 * IPC call succeeds within 15 seconds, then exits with code 0 (pass) or 1 (fail).
 */
async function createMainWindow(): Promise<void> {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 980,
    minHeight: 660,
    show: !isSmokeTest,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#050505' : '#f2e1c1',
    title: 'Onesetup',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // The window exposes file-writing IPC, so it must never show anything except the bundled UI.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!isOwnPage(url)) event.preventDefault();
  });
  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  if (isSmokeTest) {
    const timeout = setTimeout(() => {
      console.error('SMOKE_TEST_FAILED: timed out waiting for renderer');
      app.exit(1);
    }, 15000);

    win.webContents.on('did-fail-load', (_e, code, desc) => {
      clearTimeout(timeout);
      console.error(`SMOKE_TEST_FAILED: did-fail-load (${code}) ${desc}`);
      app.exit(1);
    });

    win.webContents.once('did-finish-load', async () => {
      try {
        // Allow React initial mount microtasks to settle
        await new Promise((r) => setTimeout(r, 400));
        const probe = (await win.webContents.executeJavaScript(`(async () => {
          const hasApi = typeof window.onesetupApi?.getDashboard === 'function';
          const rootHtml = document.getElementById('root')?.innerHTML || '';
          const ipc = await window.onesetupApi.getSwitchTargets({}).then(() => 'ok', (err) => String(err));
          const savings = await window.onesetupApi.getContextSavings().then((report) => Array.isArray(report.agents), () => false);
          return { hasApi, rootLen: rootHtml.length, ipc, savings };
        })()`)) as { hasApi: boolean; rootLen: number; ipc: string; savings: boolean };

        clearTimeout(timeout);
        if (!probe.hasApi || probe.rootLen === 0 || probe.ipc !== 'ok' || !probe.savings) {
          console.error('SMOKE_TEST_FAILED:', JSON.stringify(probe));
          app.exit(1);
          return;
        }
        console.log('SMOKE_TEST_PASSED:', JSON.stringify(probe));
        app.exit(0);
      } catch (err) {
        clearTimeout(timeout);
        console.error('SMOKE_TEST_FAILED:', err);
        app.exit(1);
      }
    });
  }

  if (devUrl) {
    await win.loadURL(devUrl);
  } else {
    await win.loadFile(indexHtml);
  }
}

// Packaged apps pass subcommand args starting at argv[1]; unpackaged Electron passes the app path at argv[1].
const watcherMode = process.argv.slice(app.isPackaged ? 1 : 2).join(' ') === 'watch --background';

app.whenReady().then(async () => {
  if (watcherMode) {
    try {
      runWatchLoop({ quiet: true });
    } catch (err) {
      console.error('The Onesetup watcher could not start:', err);
      app.exit(1);
    }
    return;
  }
  if (await runTerminalOption()) return;
  // Held until the user's reporting decision is known, and sent only if they turned on detailed usage.
  log.info('desktop app started', { packaged: app.isPackaged, platform: process.platform, smoke_test: isSmokeTest });
  registerIpc();
  if (app.isPackaged && !isSmokeTest) {
    try {
      // If the user already installed the terminal command, keep its copy in sync after app updates or moves.
      refreshTerminalCommand(terminalOpts);
      addCommandToOwnPath(getTerminalCommand(terminalOpts));
    } catch (err) {
      console.error('The onesetup command could not be updated:', err);
    }
  }
  await createMainWindow();
  log.info('main window loaded');
  if (app.isPackaged && !isSmokeTest) {
    // Restarting an older background watcher can wait a few seconds for it to exit,
    // so it runs after the window is up instead of delaying the first paint.
    void upgradeWatcher({ command: watcherCommand }).catch((err: unknown) => {
      console.error('The background watcher could not be upgraded:', err);
    });
  }

  // macOS keeps apps alive when all windows close; clicking the dock icon recreates the window.
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });
});

// Send buffered PostHog log lines once before quitting, waiting at most a couple of seconds.
let logsFlushed = false;
app.on('before-quit', (event) => {
  changeWatcher.close();
  if (logsFlushed) return;
  logsFlushed = true;
  event.preventDefault();
  void flushLogs().finally(() => app.quit());
});

// Standard desktop behavior: quit when the last window closes on Windows/Linux, stay open on macOS.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
