import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as service from './service.js';
import { runWatchLoop } from 'onesetup';
import { getTerminalCommand, installTerminalCommand, refreshTerminalCommand, removeTerminalCommand, type TerminalCommandStatus } from './terminal-command.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isSmokeTest = process.argv.includes('--smoke-test');

const indexHtml = path.resolve(__dirname, '..', 'dist-renderer', 'index.html');

// Only an unpackaged build may load its UI over HTTP.
const devUrl = app.isPackaged
  ? ''
  : process.env.VITE_DEV_SERVER_URL || (process.argv.includes('--dev') ? 'http://localhost:5173' : '');

// An AppImage and the Windows version without an installer run from a temporary folder.
const terminalOpts = { app: process.env.APPIMAGE || process.env.PORTABLE_EXECUTABLE_FILE ? null : process.execPath };
const watcherCommand = {
  file: process.env.APPIMAGE || process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
  args: app.isPackaged ? [] : [path.resolve(__dirname, '..')],
};

/** Agents and checks started from this window should find the command too, without restarting the app. */
function addCommandToOwnPath(status: TerminalCommandStatus): TerminalCommandStatus {
  const key = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const dirs = (process.env[key] ?? '').split(path.delimiter);
  const bin = path.join(status.folder, 'bin');
  if (status.installed && !dirs.includes(bin)) process.env[key] = [...dirs, bin].join(path.delimiter);
  return status;
}

/** Two options do the same as the buttons in the window, for scripts and the Windows uninstaller. */
function runTerminalOption(): boolean {
  const install = process.argv.includes('--install-terminal-command');
  if (!app.isPackaged || (!install && !process.argv.includes('--remove-terminal-command'))) return false;
  try {
    const { installed, folder } = install ? installTerminalCommand(terminalOpts) : removeTerminalCommand(terminalOpts);
    console.log(installed ? `Installed onesetup ${installed} in ${folder}. Open a new terminal to use it.` : 'The onesetup command is not installed.');
    app.exit(0);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    app.exit(1);
  }
  return true;
}

/** True only for the bundled UI, or the development server that stands in for it. */
function isOwnPage(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (devUrl) return parsed.origin === new URL(devUrl).origin;
    return parsed.protocol === 'file:' && path.relative(indexHtml, fileURLToPath(parsed)) === '';
  } catch {
    return false;
  }
}

/** The handlers write files and start programs, so they answer nothing but the app's own page. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the same signature as ipcMain.handle
function handle(channel: string, listener: (event: IpcMainInvokeEvent, opts: any) => unknown): void {
  ipcMain.handle(channel, (event, opts) => {
    if (!isOwnPage(event.senderFrame?.url ?? '')) throw new Error('Refused: the request did not come from the Onesetup window.');
    return listener(event, opts);
  });
}

function registerIpc(): void {
  handle('onesetup:getDashboard', (_e, opts) => service.getDashboard(opts));
  handle('onesetup:syncNow', (_e, opts) => service.syncNow(opts));
  handle('onesetup:initScope', (_e, opts) => service.initScope(opts));
  handle('onesetup:getMcpServers', (_e, opts) => service.getMcpServers(opts));
  handle('onesetup:upsertMcpServer', (_e, opts) => service.upsertMcpServer(opts));
  handle('onesetup:toggleMcpServer', (_e, opts) => service.toggleMcpServer(opts));
  handle('onesetup:deleteMcpServer', (_e, opts) => service.deleteMcpServer(opts));
  handle('onesetup:getRules', (_e, opts) => service.getRules(opts));
  handle('onesetup:saveRules', (_e, opts) => service.saveRules(opts));
  handle('onesetup:getSkills', (_e, opts) => service.getSkills(opts));
  handle('onesetup:readSkill', (_e, opts) => service.readSkill(opts));
  handle('onesetup:createSkill', (_e, opts) => service.createSkill(opts));
  handle('onesetup:getHooksAndSubagents', (_e, opts) => service.getHooksAndSubagents(opts));
  handle('onesetup:toggleHook', (_e, opts) => service.toggleHook(opts));
  handle('onesetup:saveSubagent', (_e, opts) => service.saveSubagent(opts));
  handle('onesetup:deleteSubagent', (_e, opts) => service.deleteSubagent(opts));
  handle('onesetup:getHandoffAndMemory', (_e, opts) => service.getHandoffAndMemory(opts));
  handle('onesetup:saveMemoryFile', (_e, opts) => service.saveMemoryFile(opts));
  handle('onesetup:initHandoff', (_e, opts) => service.initHandoff(opts));
  handle('onesetup:captureHandoff', (_e, opts) => service.captureHandoff(opts));
  handle('onesetup:getSwitchTargets', (_e, opts) => service.getSwitchTargets(opts));
  handle('onesetup:getSessions', (_e, opts) => service.getSessions(opts));
  handle('onesetup:switchAgent', (_e, opts) => service.switchAgent(opts));
  handle('onesetup:getAutoCapture', (_e, opts) => service.getAutoCapture(opts));
  handle('onesetup:setAutoCapture', (_e, opts) => service.setAutoCapture(opts));
  handle('onesetup:audit', (_e, opts) => service.audit(opts));
  handle('onesetup:archiveHandoff', (_e, opts) => service.archiveHandoff(opts));
  handle('onesetup:listBackups', (_e, opts) => service.listBackups(opts));
  handle('onesetup:readBackupFile', (_e, opts) => service.readBackupFile(opts));
  handle('onesetup:restoreSnapshot', (_e, opts) => service.restoreSnapshot(opts));
  handle('onesetup:restoreBackupFile', (_e, opts) => service.restoreBackupFile(opts));
  handle('onesetup:getMemoryPage', (_e, opts) => service.getMemoryPage(opts));
  handle('onesetup:saveMemorySettings', (_e, opts) => service.saveMemorySettings(opts));
  handle('onesetup:saveProfileDoc', (_e, opts) => service.saveProfileDoc(opts));
  handle('onesetup:syncMemoryNow', (_e, opts) => service.syncMemoryNow(opts));
  handle('onesetup:setWatcher', (_e, opts) => service.setWatcher(opts, watcherCommand));
  handle('onesetup:setWorkspaceWatched', (_e, opts) => service.setWorkspaceWatched(opts));

  // A development build has no lasting location, so it does not offer the command.
  handle('onesetup:getTerminalCommand', () => (app.isPackaged ? getTerminalCommand(terminalOpts) : null));
  handle('onesetup:installTerminalCommand', () => addCommandToOwnPath(installTerminalCommand(terminalOpts)));
  handle('onesetup:removeTerminalCommand', () => removeTerminalCommand(terminalOpts));

  handle('onesetup:pickWorkspaceFolder', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Select Repository Workspace',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0] ?? null;
  });

  handle('onesetup:setTheme', (_e, theme: unknown) => {
    nativeTheme.themeSource = theme === 'light' || theme === 'dark' ? theme : 'system';
  });

  handle('onesetup:openPathInExplorer', (_e, targetPath: string) => {
    if (!targetPath) return;
    if (fs.existsSync(targetPath)) {
      const st = fs.statSync(targetPath);
      if (st.isDirectory()) {
        void shell.openPath(targetPath);
      } else {
        shell.showItemInFolder(targetPath);
      }
    } else {
      const parent = path.dirname(targetPath);
      if (fs.existsSync(parent)) void shell.openPath(parent);
    }
  });
}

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
          return { hasApi, rootLen: rootHtml.length, ipc };
        })()`)) as { hasApi: boolean; rootLen: number; ipc: string };

        clearTimeout(timeout);
        if (!probe.hasApi || probe.rootLen === 0 || probe.ipc !== 'ok') {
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

const watcherMode = process.argv.slice(app.isPackaged ? 1 : 2).join(' ') === 'watch --background';
const onlyOption = watcherMode || runTerminalOption();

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
  if (onlyOption) return;
  registerIpc();
  if (app.isPackaged && !isSmokeTest) {
    try {
      refreshTerminalCommand(terminalOpts);
      addCommandToOwnPath(getTerminalCommand(terminalOpts));
    } catch (err) {
      console.error('The onesetup command could not be updated:', err);
    }
  }
  await createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
