import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, shell } from 'electron';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');

if (!app.requestSingleInstanceLock()) app.quit();

let mainWindow = null;
let webServer = null;

function openExternal(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return shell.openExternal(url);
  } catch {
    // ignore
  }
  return undefined;
}

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  webServer?.close().catch(() => {});
});

app.whenReady().then(async () => {
  try {
    if (app.isPackaged && !process.env.COMIC_STUDIO_DATA_DIR) {
      process.env.COMIC_STUDIO_DATA_DIR = path.join(app.getPath('userData'), 'data');
    }
    const { startServer } = await import('../src/server.mjs');
    webServer = await startServer({ port: Number(process.env.PORT || 3200) });
    mainWindow = new BrowserWindow({
      width: 1480,
      height: 920,
      minWidth: 1120,
      minHeight: 720,
      backgroundColor: '#0c0f15',
      title: 'Comic Story Veo 3 Studio',
      icon: path.join(APP_ROOT, 'app.ico'),
      autoHideMenuBar: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (!url.startsWith(webServer.origin)) {
        openExternal(url);
        return { action: 'deny' };
      }
      return { action: 'allow' };
    });
    mainWindow.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith(webServer.origin)) {
        event.preventDefault();
        openExternal(url);
      }
    });
    mainWindow.loadURL(webServer.origin);
    mainWindow.on('closed', () => { mainWindow = null; });
  } catch (err) {
    console.error('Startup failed:', err);
    dialog.showErrorBox('Comic Story Veo 3 Studio không khởi động được', err?.stack || String(err));
    app.quit();
  }
});
