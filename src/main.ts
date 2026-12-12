import { app, BrowserWindow, Menu, shell } from 'electron';
import started from 'electron-squirrel-startup';
import { AgentControlApp } from './main/app';
import { registerIpc } from './main/ipc';

declare const MAIN_WINDOW_WEBPACK_ENTRY: string;
declare const MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY: string;

if (started) {
  app.quit();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let controller: AgentControlApp | null = null;
let mainWindow: BrowserWindow | null = null;

const createWindow = (): BrowserWindow => {
  const window = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 880,
    minHeight: 620,
    backgroundColor: '#faf9f5',
    title: 'Agent Control',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  window.loadURL(MAIN_WINDOW_WEBPACK_ENTRY);
  window.once('ready-to-show', () => window.show());

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (!app.isPackaged && process.env.AGENT_CONTROL_DEVTOOLS === '1') {
    window.webContents.openDevTools({ mode: 'detach' });
  }

  window.on('focus', () => {
    void controller?.rescanIfStale(45000);
  });

  return window;
};

app.whenReady().then(async () => {
  controller = new AgentControlApp(app.getPath('userData'));
  registerIpc(controller);
  Menu.setApplicationMenu(null);

  const startupScan = controller.init();
  mainWindow = createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow();
    }
  });

  await startupScan;
});

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  controller?.dispose();
  controller = null;
});
