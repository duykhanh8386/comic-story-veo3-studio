import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..', '..');
const DATA_DIR = process.env.COMIC_STUDIO_DATA_DIR
  ? path.resolve(process.env.COMIC_STUDIO_DATA_DIR)
  : path.join(APP_ROOT, 'data');
const ACCOUNTS_DIR = path.join(DATA_DIR, 'accounts', 'veo3');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');

export const FLOW_HOME_URL = 'https://flow.google.com/';

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium-browser',
].filter(Boolean);

function findChromeExecutable() {
  for (const candidate of CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('Không tìm thấy Google Chrome trên máy. Vui lòng cài Google Chrome hoặc đặt biến CHROME_PATH.');
}

function parseJsonSafe(raw) {
  return JSON.parse(String(raw ?? '').replace(/^\uFEFF/, ''));
}

function readAccountsStore() {
  fs.mkdirSync(ACCOUNTS_DIR, { recursive: true });
  if (!fs.existsSync(ACCOUNTS_FILE)) {
    const firstId = `veo3_${crypto.randomUUID()}`;
    const initial = {
      accounts: [
        {
          id: firstId,
          provider: 'veo3',
          name: 'Veo3 1',
          email: null,
          profileDir: path.join(ACCOUNTS_DIR, firstId),
          active: true,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          lastLoginStatus: 'logged_out',
        },
      ],
    };
    writeAccountsStore(initial);
    return initial;
  }
  const raw = parseJsonSafe(fs.readFileSync(ACCOUNTS_FILE, 'utf8'));
  const accounts = Array.isArray(raw.accounts) ? raw.accounts : [];
  let changed = false;
  for (const acc of accounts) {
    const localDir = path.join(ACCOUNTS_DIR, acc.id);
    if (!acc.profileDir || (!fs.existsSync(acc.profileDir) && fs.existsSync(localDir))) {
      acc.profileDir = localDir;
      changed = true;
    }
    fs.mkdirSync(acc.profileDir, { recursive: true });
  }
  if (accounts.length > 0 && !accounts.some((a) => a.active)) {
    accounts[0].active = true;
    changed = true;
  }
  const store = { accounts };
  if (changed) writeAccountsStore(store);
  return store;
}

function writeAccountsStore(store) {
  fs.mkdirSync(path.dirname(ACCOUNTS_FILE), { recursive: true });
  const tmp = `${ACCOUNTS_FILE}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, ACCOUNTS_FILE);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

export function listVeo3Accounts() {
  return readAccountsStore().accounts.map((a) => ({
    id: a.id,
    name: a.name,
    email: a.email || null,
    active: Boolean(a.active),
    lastLoginStatus: a.lastLoginStatus || 'logged_out',
    profileDir: a.profileDir,
    updatedAt: a.updatedAt,
  }));
}

export function getVeo3Account(id) {
  return readAccountsStore().accounts.find((a) => a.id === id) || null;
}

export function getActiveVeo3Account() {
  const accounts = readAccountsStore().accounts;
  return (
    accounts.find((a) => a.active && a.lastLoginStatus === 'logged_in') ||
    accounts.find((a) => a.lastLoginStatus === 'logged_in') ||
    accounts.find((a) => a.active) ||
    accounts[0] ||
    null
  );
}

export function addVeo3Account(name) {
  const store = readAccountsStore();
  const id = `veo3_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const account = {
    id,
    provider: 'veo3',
    name: String(name || `Veo3 ${store.accounts.length + 1}`).trim(),
    email: null,
    profileDir: path.join(ACCOUNTS_DIR, id),
    active: store.accounts.length === 0,
    createdAt: now,
    updatedAt: now,
    lastLoginStatus: 'logged_out',
  };
  fs.mkdirSync(account.profileDir, { recursive: true });
  store.accounts.push(account);
  writeAccountsStore(store);
  return account;
}

export function activateVeo3Account(id) {
  const store = readAccountsStore();
  const target = store.accounts.find((a) => a.id === id);
  if (!target) throw new Error('Không tìm thấy tài khoản Veo 3.');
  for (const acc of store.accounts) {
    acc.active = acc.id === id;
    if (acc.active) acc.updatedAt = new Date().toISOString();
  }
  writeAccountsStore(store);
  return target;
}

export function updateAccountStatus(id, status, email) {
  const store = readAccountsStore();
  const target = store.accounts.find((a) => a.id === id);
  if (!target) return null;
  target.lastLoginStatus = status;
  if (email && /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(String(email).trim())) {
    target.email = String(email).trim();
  }
  target.updatedAt = new Date().toISOString();
  writeAccountsStore(store);
  return target;
}

export function isFlowDomain(url) {
  try {
    const { hostname } = new URL(url);
    return hostname === 'flow.google.com' || hostname === 'labs.google';
  } catch {
    return false;
  }
}

export function isLoginRedirectUrl(url) {
  const s = String(url || '');
  return s.includes('accounts.google.com') || s.includes('/signin');
}

function clearCrashedFlag(filePath) {
  try {
    if (!fs.existsSync(filePath)) return;
    const data = parseJsonSafe(fs.readFileSync(filePath, 'utf8'));
    if (!data || typeof data !== 'object') return;
    data.profile = data.profile && typeof data.profile === 'object' ? data.profile : {};
    let dirty = false;
    if (data.profile.exit_type === 'Crashed') {
      data.profile.exit_type = 'Normal';
      dirty = true;
    }
    if (data.profile.exited_cleanly === false) {
      data.profile.exited_cleanly = true;
      dirty = true;
    }
    if (dirty) fs.writeFileSync(filePath, JSON.stringify(data), 'utf8');
  } catch {
    // ignore
  }
}

function cleanChromeProfileState(userDataDir) {
  try {
    clearCrashedFlag(path.join(userDataDir, 'Local State'));
    if (!fs.existsSync(userDataDir)) return;
    for (const entry of fs.readdirSync(userDataDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        clearCrashedFlag(path.join(userDataDir, entry.name, 'Preferences'));
      }
    }
  } catch {
    // ignore
  }
}

function probeCdpPort(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/json/version`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1200, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForCdp(port, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probeCdpPort(port)) return true;
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error('Không kết nối được với Chrome (CDP timeout).');
}

// Track active browser sessions per accountId
const sessions = new Map();

function pickPortForAccount(accountId) {
  const existing = sessions.get(accountId);
  if (existing?.port) return existing.port;
  const accounts = readAccountsStore().accounts;
  const idx = Math.max(0, accounts.findIndex((a) => a.id === accountId));
  return 9420 + idx;
}

async function setBrowserWindowVisibility(browser, page, visible) {
  if (!browser || !browser.connected) return false;
  let targetPage = page && !page.isClosed() ? page : null;
  if (!targetPage) {
    const pages = await browser.pages().catch(() => []);
    targetPage = pages.find((p) => !p.isClosed() && isFlowDomain(p.url())) || pages.find((p) => !p.isClosed()) || null;
  }
  if (!targetPage) return false;

  const cdp = await targetPage.createCDPSession().catch(() => null);
  if (!cdp) return false;
  try {
    const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget');
    if (bounds?.windowState === 'minimized') {
      // Un-minimize first so Chromium keeps rendering frames (IntersectionObserver / rAF / layout)
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { windowState: 'normal' },
      });
    }
    if (visible) {
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { windowState: 'normal', left: 100, top: 80, width: 1380, height: 900 },
      });
      await targetPage.bringToFront().catch(() => {});
    } else {
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { windowState: 'normal', left: -4200, top: 40, width: 1440, height: 960 },
      });
    }
    return true;
  } catch {
    return false;
  } finally {
    await cdp.detach().catch(() => {});
  }
}

async function launchOrConnect(accountId, { visible = false } = {}) {
  const account = getVeo3Account(accountId);
  if (!account) throw new Error('Không tìm thấy tài khoản Veo 3.');

  let session = sessions.get(accountId);
  if (session?.browser?.connected) {
    return session;
  }

  const port = pickPortForAccount(accountId);
  const chromeExe = findChromeExecutable();
  fs.mkdirSync(account.profileDir, { recursive: true });
  cleanChromeProfileState(account.profileDir);

  let child = null;
  let backgroundCapable = false;
  if (!(await probeCdpPort(port))) {
    const args = [
      `--remote-debugging-port=${port}`,
      '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${account.profileDir}`,
      '--remote-allow-origins=*',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-session-crashed-bubble',
      '--disable-sync',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--window-size=1440,960',
      ...(visible ? ['--window-position=100,80'] : ['--window-position=-4200,40']),
      FLOW_HOME_URL,
    ];
    child = spawn(chromeExe, args, { stdio: 'ignore', detached: false });
    backgroundCapable = true;
    await waitForCdp(port, 30_000);
  }

  const browser = await puppeteer.connect({
    browserURL: `http://127.0.0.1:${port}`,
    defaultViewport: null,
    protocolTimeout: 60_000,
  });

  session = {
    accountId,
    account,
    port,
    process: child,
    browser,
    flowPage: null,
    backgroundCapable,
    busy: Promise.resolve(),
  };
  browser.once('disconnected', () => {
    if (sessions.get(accountId)?.browser === browser) {
      sessions.delete(accountId);
    }
  });
  sessions.set(accountId, session);
  if (!visible && backgroundCapable) {
    await setBrowserWindowVisibility(browser, null, false).catch(() => {});
  }
  return session;
}

export async function getOrReuseFlowPage(sessionOrBrowser, flowProjectId = '') {
  const isSession = Boolean(sessionOrBrowser && sessionOrBrowser.browser);
  const browser = isSession ? sessionOrBrowser.browser : sessionOrBrowser;

  if (isSession && sessionOrBrowser.flowPage && !sessionOrBrowser.flowPage.isClosed()) {
    const cachedUrl = sessionOrBrowser.flowPage.url();
    if (isFlowDomain(cachedUrl) && (!flowProjectId || cachedUrl.includes(flowProjectId))) {
      return sessionOrBrowser.flowPage;
    }
  }

  const pages = await browser.pages();
  let page = null;
  if (flowProjectId) {
    page = pages.find((p) => !p.isClosed() && isFlowDomain(p.url()) && p.url().includes(flowProjectId)) || null;
  }
  if (!page) {
    page =
      pages.find((p) => !p.isClosed() && isFlowDomain(p.url())) ||
      pages.find((p) => !p.isClosed() && p.url() === 'about:blank') ||
      (await browser.newPage());
  }

  if (isSession) {
    sessionOrBrowser.flowPage = page;
  }
  return page;
}

export async function openAccountLoginWindow(accountId) {
  activateVeo3Account(accountId);
  const session = await launchOrConnect(accountId, { visible: true });
  const pages = await session.browser.pages();
  const page =
    pages.find((p) => !p.isClosed() && isFlowDomain(p.url())) ||
    pages.find((p) => !p.isClosed()) ||
    (await session.browser.newPage());
  if (!isFlowDomain(page.url()) && !isLoginRedirectUrl(page.url())) {
    await page.goto(FLOW_HOME_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
  }
  await setBrowserWindowVisibility(session.browser, page, true);
  updateAccountStatus(accountId, 'checking');
  return session;
}

export async function showAccountBrowser(accountId) {
  const session = await launchOrConnect(accountId, { visible: true });
  const page = await getOrReuseFlowPage(session);
  await setBrowserWindowVisibility(session.browser, page, true);
  return { ok: true };
}

export async function hideAccountBrowser(accountId) {
  const session = sessions.get(accountId);
  if (!session?.browser?.connected) {
    return { ok: true };
  }
  await setBrowserWindowVisibility(session.browser, session.flowPage, false);
  return { ok: true };
}

export async function checkAccountLoginStatus(accountId) {
  const session = await launchOrConnect(accountId, { visible: false });
  const pages = await session.browser.pages();
  const page =
    pages.find((p) => !p.isClosed() && isFlowDomain(p.url())) ||
    pages.find((p) => !p.isClosed() && p.url() === 'about:blank') ||
    (await session.browser.newPage());

  if (!isFlowDomain(page.url()) && !isLoginRedirectUrl(page.url())) {
    await page.goto(FLOW_HOME_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
  }

  await page
    .waitForFunction(() => document.readyState === 'interactive' || document.readyState === 'complete', {
      timeout: 8000,
    })
    .catch(() => {});

  const url = page.url();
  if (isLoginRedirectUrl(url)) {
    updateAccountStatus(accountId, 'logged_out');
    return 'logged_out';
  }

  const info = await page
    .evaluate(() => {
      const emailRe = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
      const metaEmail = document.querySelector('meta[name="og-profile-acct"]')?.content?.match(emailRe)?.[0] || null;
      const panelText =
        document.querySelector('flow-account-panel, .flow-account-panel-overlay, .user-email')?.textContent || '';
      const panelEmail = panelText.match(emailRe)?.[0] || null;
      const bodyLower = (document.body?.innerText || '').toLowerCase();
      const hasAccountUi = Boolean(
        document.querySelector(
          'flow-account-panel, flow-header-user-icon, [aria-label*="Google Account"], [aria-label*="Tài khoản"], [data-ogsr-up]',
        ),
      );
      const hasFlowWorkspace =
        location.pathname.startsWith('/project/') ||
        bodyLower.includes('new project') ||
        bodyLower.includes('dự án mới') ||
        Boolean(document.querySelector('flow-prompt-box'));
      const looksLoggedOut =
        bodyLower.includes('sign in') && !hasFlowWorkspace && !hasAccountUi;
      return {
        email: metaEmail || panelEmail,
        loggedIn: !looksLoggedOut && (hasAccountUi || hasFlowWorkspace || Boolean(metaEmail || panelEmail)),
      };
    })
    .catch(() => ({ email: null, loggedIn: false }));

  const status = info.loggedIn ? 'logged_in' : 'logged_out';
  updateAccountStatus(accountId, status, info.email);
  return status;
}

export async function acquireVeo3Worker(accountId, { signal } = {}) {
  const chosen = accountId ? getVeo3Account(accountId) : getActiveVeo3Account();
  if (!chosen) throw new Error('Chưa có tài khoản Veo 3. Hãy thêm tài khoản trước.');

  const session = await launchOrConnect(chosen.id, { visible: false });
  if (session.backgroundCapable) {
    await setBrowserWindowVisibility(session.browser, session.flowPage, false).catch(() => {});
  }
  const prev = session.busy;
  let releaseLock;
  session.busy = new Promise((res) => {
    releaseLock = res;
  });

  if (signal?.aborted) {
    releaseLock();
    throw new DOMException('Aborted', 'AbortError');
  }
  await prev;

  return {
    account: session.account,
    browser: session.browser,
    session,
    getFlowPage: (flowProjectId = '') => getOrReuseFlowPage(session, flowProjectId),
    release: async () => {
      releaseLock();
    },
  };
}

export async function acquirePersistentVeo3Session(accountId, { signal } = {}) {
  return acquireVeo3Worker(accountId, { signal });
}

export async function closeAccountBrowser(accountId) {
  const session = sessions.get(accountId);
  if (!session) return false;
  sessions.delete(accountId);
  try {
    await session.browser.close();
  } catch {
    // ignore
  }
  try {
    if (session.process && session.process.exitCode === null) {
      session.process.kill('SIGTERM');
    }
  } catch {
    // ignore
  }
  return true;
}

export async function closeAllBrowsers() {
  const ids = [...sessions.keys()];
  await Promise.allSettled(ids.map((id) => closeAccountBrowser(id)));
}
