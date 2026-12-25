import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, shell } from 'electron';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');

if (!app.requestSingleInstanceLock()) app.quit();

let mainWindow = null;
let webServer = null;
let activePort = Number(process.env.PORT || 3200);
let isRestartingServer = false;

function readJsonIfExists(fp) {
  try {
    if (!fs.existsSync(fp)) return null;
    return JSON.parse(fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function unlinkJunctionSafe(junctionPath) {
  try {
    const stat = fs.lstatSync(junctionPath);
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(junctionPath);
    }
  } catch {
    try {
      if (fs.existsSync(junctionPath)) fs.rmdirSync(junctionPath);
    } catch {
      // ignore if not empty real dir
    }
  }
}

function ensureLiveNodeModulesJunction(liveDir) {
  const srcModules = path.join(APP_ROOT, 'node_modules');
  const dstModules = path.join(liveDir, 'node_modules');
  if (!fs.existsSync(srcModules)) return;
  try {
    unlinkJunctionSafe(dstModules);
    if (!fs.existsSync(dstModules)) {
      fs.symlinkSync(srcModules, dstModules, process.platform === 'win32' ? 'junction' : 'dir');
    }
  } catch {
    // ignore if already linked or unsupported
  }
}

function resolveBootServerModule(forceLive = false, overrideRevDir = '') {
  if (overrideRevDir) {
    const revServer = path.join(overrideRevDir, 'src', 'server.mjs');
    if (fs.existsSync(revServer)) {
      ensureLiveNodeModulesJunction(overrideRevDir);
      return revServer;
    }
  }
  if (app.isPackaged) {
    const liveDir = path.join(app.getPath('userData'), 'live-app');
    const liveInfo = readJsonIfExists(path.join(liveDir, 'version-info.json'));
    const bundledInfo = readJsonIfExists(path.join(APP_ROOT, 'version-info.json'));

    if (liveInfo?.commitSha && bundledInfo?.commitSha && liveInfo.commitSha === bundledInfo.commitSha) {
      return path.join(APP_ROOT, 'src', 'server.mjs');
    }

    const revRoot = liveInfo?.activeRevDir && fs.existsSync(path.join(liveInfo.activeRevDir, 'src', 'server.mjs'))
      ? liveInfo.activeRevDir
      : liveDir;
    const liveServer = path.join(revRoot, 'src', 'server.mjs');

    const liveValid = fs.existsSync(liveServer) && Boolean(liveInfo?.commitSha);
    const liveTime = Date.parse(liveInfo?.updatedAt || '') || 0;
    const bundledTime = Date.parse(bundledInfo?.builtAt || bundledInfo?.commitDate || '') || 0;
    const shouldUseLive = liveValid && (forceLive || liveTime > bundledTime);

    if (shouldUseLive) {
      ensureLiveNodeModulesJunction(revRoot);
      return liveServer;
    }
  }
  return path.join(APP_ROOT, 'src', 'server.mjs');
}

async function bootOrReloadServer({ forceLive = false, overrideRevDir = '' } = {}) {
  const prevServer = webServer;
  const preferredPort = prevServer?.port || activePort;
  if (prevServer) {
    await prevServer.close().catch(() => {});
    webServer = null;
  }
  const serverFile = resolveBootServerModule(forceLive, overrideRevDir);
  const modUrl = `${pathToFileURL(serverFile).href}?v=${Date.now()}`;
  const { startServer } = await import(modUrl);
  webServer = await startServer({ port: preferredPort });
  activePort = webServer.port;
  return webServer;
}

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
    process.env.COMIC_STUDIO_BUNDLED_ROOT = APP_ROOT;
    if (app.isPackaged) {
      if (!process.env.COMIC_STUDIO_DATA_DIR) {
        process.env.COMIC_STUDIO_DATA_DIR = path.join(app.getPath('userData'), 'data');
      }
      if (!process.env.COMIC_STUDIO_MEDIA_DIR && process.platform === 'win32' && fs.existsSync('D:\\')) {
        process.env.COMIC_STUDIO_MEDIA_DIR = 'D:\\ComicStoryStudio_Data';
      }
      process.env.COMIC_STUDIO_LIVE_APP_DIR = path.join(app.getPath('userData'), 'live-app');
      process.env.COMIC_STUDIO_BIN_DIR = path.join(process.resourcesPath, 'bin');
    }

    webServer = await bootOrReloadServer();

    process.on('comic-studio:apply-update', async (payload = {}) => {
      if (isRestartingServer) return;
      isRestartingServer = true;
      try {
        if (!process.env.PORTABLE_EXECUTABLE_FILE) {
          if (webServer) {
            await webServer.close().catch(() => {});
            webServer = null;
          }
          app.relaunch();
          app.exit(0);
          return;
        }
        const useLive = Boolean(payload?.targetDir && payload.targetDir !== APP_ROOT);
        const srv = await bootOrReloadServer({ forceLive: useLive, overrideRevDir: payload?.activeRevDir || '' });
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.loadURL(srv.origin);
        }
      } catch (err) {
        console.error('Update reload failed:', err);
        dialog.showErrorBox('Cập nhật cần khởi động lại', `Đã tải bản mới nhưng nạp lại thất bại. Vui lòng tắt và mở lại ứng dụng.\n\n${err?.message || err}`);
      } finally {
        isRestartingServer = false;
      }
    });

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
