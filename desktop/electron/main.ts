import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as service from './service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isSmokeTest = process.argv.includes('--smoke-test');

function registerIpc(): void {
  ipcMain.handle('braid:getDashboard', (_e, opts) => service.getDashboard(opts));
  ipcMain.handle('braid:syncNow', (_e, opts) => service.syncNow(opts));
  ipcMain.handle('braid:initScope', (_e, opts) => service.initScope(opts));
  ipcMain.handle('braid:getMcpServers', (_e, opts) => service.getMcpServers(opts));
  ipcMain.handle('braid:upsertMcpServer', (_e, opts) => service.upsertMcpServer(opts));
  ipcMain.handle('braid:toggleMcpServer', (_e, opts) => service.toggleMcpServer(opts));
  ipcMain.handle('braid:deleteMcpServer', (_e, opts) => service.deleteMcpServer(opts));
  ipcMain.handle('braid:getRules', (_e, opts) => service.getRules(opts));
  ipcMain.handle('braid:saveRules', (_e, opts) => service.saveRules(opts));
  ipcMain.handle('braid:getSkills', (_e, opts) => service.getSkills(opts));
  ipcMain.handle('braid:readSkill', (_e, opts) => service.readSkill(opts));
  ipcMain.handle('braid:createSkill', (_e, opts) => service.createSkill(opts));
  ipcMain.handle('braid:getHooksAndSubagents', (_e, opts) => service.getHooksAndSubagents(opts));
  ipcMain.handle('braid:toggleHook', (_e, opts) => service.toggleHook(opts));
  ipcMain.handle('braid:saveSubagent', (_e, opts) => service.saveSubagent(opts));
  ipcMain.handle('braid:deleteSubagent', (_e, opts) => service.deleteSubagent(opts));
  ipcMain.handle('braid:getHandoffAndMemory', (_e, opts) => service.getHandoffAndMemory(opts));
  ipcMain.handle('braid:saveMemoryFile', (_e, opts) => service.saveMemoryFile(opts));
  ipcMain.handle('braid:initHandoff', (_e, opts) => service.initHandoff(opts));
  ipcMain.handle('braid:archiveHandoff', (_e, opts) => service.archiveHandoff(opts));
  ipcMain.handle('braid:listBackups', (_e, opts) => service.listBackups(opts));
  ipcMain.handle('braid:readBackupFile', (_e, opts) => service.readBackupFile(opts));
  ipcMain.handle('braid:restoreBackupFile', (_e, opts) => service.restoreBackupFile(opts));

  ipcMain.handle('braid:pickWorkspaceFolder', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Select Repository Workspace',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0] ?? null;
  });

  ipcMain.handle('braid:openPathInExplorer', (_e, targetPath: string) => {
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
    backgroundColor: '#0E1116',
    title: 'Braid — Unified Agentic Layer',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL || (process.argv.includes('--dev') ? 'http://localhost:5173' : '');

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
        const probe = (await win.webContents.executeJavaScript(`(() => {
          const hasApi = typeof window.braidApi?.getDashboard === 'function';
          const rootHtml = document.getElementById('root')?.innerHTML || '';
          return { hasApi, rootLen: rootHtml.length };
        })()`)) as { hasApi: boolean; rootLen: number };

        clearTimeout(timeout);
        if (!probe.hasApi || probe.rootLen === 0) {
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
    const indexHtml = path.resolve(__dirname, '..', 'dist-renderer', 'index.html');
    await win.loadFile(indexHtml);
  }
}

app.whenReady().then(async () => {
  registerIpc();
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
