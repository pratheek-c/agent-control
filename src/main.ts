import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, Menu, Tray, nativeImage, shell } from 'electron';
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
let tray: Tray | null = null;

interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

function windowStateFile(): string {
  return join(app.getPath('userData'), 'window-state.json');
}

function loadWindowState(): WindowState {
  try {
    const raw = JSON.parse(
      readFileSync(windowStateFile(), 'utf8'),
    ) as WindowState;
    if (typeof raw.width === 'number' && typeof raw.height === 'number')
      return raw;
  } catch {
    /* first run */
  }
  return { width: 1320, height: 860 };
}

function saveWindowState(window: BrowserWindow): void {
  try {
    if (window.isMinimized() || window.isMaximized()) return;
    const b = window.getBounds();
    writeFileSync(
      windowStateFile(),
      JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height }),
      'utf8',
    );
  } catch {
    /* ignore */
  }
}

function setupTray(window: BrowserWindow): void {
  try {
    // 16x16 clay-colored pixel icon as a data URL (no bundled asset needed).
    const icon = nativeImage.createFromDataURL(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAADf8d/lAAAAKUlEQVR42mP8z8DwHwAIMQAB0Pz8z8DwHwAIMQAB0Pz8HwAIIAAAAAElFTkSuQmCC',
    );
    tray = new Tray(icon);
    tray.setToolTip('Agent Control');
    const show = () => {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    };
    tray.on('click', show);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Show Agent Control', click: show },
        { type: 'separator' },
        { label: 'Quit', click: () => app.quit() },
      ]),
    );
  } catch {
    tray = null;
  }
}

const createWindow = (): BrowserWindow => {
  const saved = loadWindowState();
  const window = new BrowserWindow({
    x: saved.x,
    y: saved.y,
    width: saved.width,
    height: saved.height,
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
      // Sandboxed preloads can only require a restricted module set. The
      // dev preload bundle includes the webpack-dev-server/HMR client,
      // which requires Node's `events` module and fails to load sandboxed
      // (blank window under `npm start`). Packaged preloads have no HMR
      // client and load fine sandboxed, so sandbox only shipped builds.
      sandbox: app.isPackaged,
    },
  });
  window.on('resize', () => saveWindowState(window));
  window.on('move', () => saveWindowState(window));
  window.on('close', () => saveWindowState(window));

  window.loadURL(MAIN_WINDOW_WEBPACK_ENTRY);
  window.once('ready-to-show', () => window.show());

  // Surface renderer/preload failures in the terminal during development.
  window.webContents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 'warning') {
      console.error(
        `[renderer] ${event.message} (${event.sourceId}:${event.lineNumber})`,
      );
    }
  });
  window.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error(
      `[preload-error] ${preloadPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    console.error(
      `[render-process-gone] reason=${details.reason} exitCode=${details.exitCode}`,
    );
  });
  window.webContents.on('did-finish-load', () => {
    console.log('[renderer] did-finish-load', window.webContents.getURL());
  });
  window.webContents.on('did-fail-load', (_event, code, desc, url) => {
    console.error(`[did-fail-load] ${code} ${desc} ${url}`);
  });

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
  setupTray(mainWindow);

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
  if (mainWindow) saveWindowState(mainWindow);
  tray?.destroy();
  tray = null;
  controller?.dispose();
  controller = null;
});
