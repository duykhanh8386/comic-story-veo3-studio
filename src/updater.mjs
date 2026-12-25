import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');

export const GITHUB_REPO = 'duykhanh8386/comic-story-veo3-studio';
export const GITHUB_BRANCH = 'main';
const GITHUB_API_BASE = `https://api.github.com/repos/${GITHUB_REPO}`;
const GITHUB_ZIP_URL = `https://codeload.github.com/${GITHUB_REPO}/zip/refs/heads/${GITHUB_BRANCH}`;

const OVERLAY_ENTRIES = ['src', 'public', 'electron', 'assets', 'package.json', 'README.md', 'app.ico'];

function parseJsonSafe(raw) {
  return JSON.parse(String(raw ?? '').replace(/^\uFEFF/, ''));
}

function readJsonIfExists(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return parseJsonSafe(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonNoBom(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2), 'utf8');
}

function runGit(args, cwd = APP_ROOT) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  });
  if (res.error || res.status !== 0) {
    return { ok: false, stdout: (res.stdout || '').trim(), stderr: (res.stderr || res.error?.message || '').trim() };
  }
  return { ok: true, stdout: (res.stdout || '').trim(), stderr: (res.stderr || '').trim() };
}

function hasUsableGitRepo(dir = APP_ROOT) {
  if (!fs.existsSync(path.join(dir, '.git'))) return false;
  return runGit(['rev-parse', '--is-inside-work-tree'], dir).ok;
}

export function getLocalVersionInfo() {
  const pkg = readJsonIfExists(path.join(APP_ROOT, 'package.json')) || {};
  const liveDir = process.env.COMIC_STUDIO_LIVE_APP_DIR ? path.resolve(process.env.COMIC_STUDIO_LIVE_APP_DIR) : null;
  const infoCandidates = [
    path.join(APP_ROOT, 'version-info.json'),
    ...(liveDir ? [path.join(liveDir, 'version-info.json')] : []),
    ...(process.env.COMIC_STUDIO_BUNDLED_ROOT ? [path.join(process.env.COMIC_STUDIO_BUNDLED_ROOT, 'version-info.json')] : []),
  ];

  let versionInfo = null;
  for (const p of infoCandidates) {
    const data = readJsonIfExists(p);
    if (data?.commitSha) {
      versionInfo = data;
      break;
    }
  }

  let commitSha = versionInfo?.commitSha || '';
  let commitMessage = versionInfo?.commitMessage || '';
  let commitDate = versionInfo?.commitDate || '';
  const gitRepo = hasUsableGitRepo(APP_ROOT);

  if (!commitSha && gitRepo) {
    const shaRes = runGit(['rev-parse', 'HEAD'], APP_ROOT);
    if (shaRes.ok) commitSha = shaRes.stdout;
    const logRes = runGit(['log', '-1', '--pretty=%s%n%cI'], APP_ROOT);
    if (logRes.ok) {
      const [msg = '', date = ''] = logRes.stdout.split(/\r?\n/);
      commitMessage = msg;
      commitDate = date;
    }
  }

  return {
    version: pkg.version || versionInfo?.version || '1.0.0',
    commitSha: commitSha || '',
    localShortSha: commitSha ? commitSha.slice(0, 7) : 'unknown',
    commitMessage,
    commitDate,
    appRoot: APP_ROOT,
    mode: gitRepo ? 'git' : 'bundle',
    updateTargetDir: gitRepo ? APP_ROOT : liveDir || APP_ROOT,
  };
}

async function fetchGithubJson(url) {
  const res = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Comic-Story-Veo3-Studio',
    },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`Không kiểm tra được GitHub (HTTP ${res.status}).`);
  }
  return res.json();
}

export async function checkLatestUpdate() {
  const local = getLocalVersionInfo();
  const [commitData, releaseData] = await Promise.all([
    fetchGithubJson(`${GITHUB_API_BASE}/commits/${GITHUB_BRANCH}`),
    fetchGithubJson(`${GITHUB_API_BASE}/releases/latest`).catch(() => null),
  ]);

  const remoteSha = String(commitData?.sha || '').trim();
  const remoteMessage = String(commitData?.commit?.message || '').split(/\r?\n/)[0];
  const remoteDate = String(commitData?.commit?.committer?.date || commitData?.commit?.author?.date || '');
  const remoteAuthor = String(commitData?.commit?.author?.name || commitData?.author?.login || '');
  const remoteHtmlUrl = String(commitData?.html_url || `https://github.com/${GITHUB_REPO}/commit/${remoteSha}`);

  const hasUpdate = Boolean(
    remoteSha &&
    (!local.commitSha || local.commitSha.toLowerCase() !== remoteSha.toLowerCase()),
  );

  const assets = Array.isArray(releaseData?.assets)
    ? releaseData.assets.map((a) => ({
        name: a.name,
        size: a.size,
        downloadUrl: a.browser_download_url,
      }))
    : [];

  return {
    ok: true,
    repo: GITHUB_REPO,
    branch: GITHUB_BRANCH,
    currentVersion: local.version,
    localCommit: local.commitSha,
    localShortSha: local.localShortSha,
    localCommitMessage: local.commitMessage,
    localCommitDate: local.commitDate,
    updateMode: local.mode,
    hasUpdate,
    remoteCommit: {
      sha: remoteSha,
      shortSha: remoteSha ? remoteSha.slice(0, 7) : '',
      message: remoteMessage,
      date: remoteDate,
      author: remoteAuthor,
      htmlUrl: remoteHtmlUrl,
    },
    latestRelease: releaseData
      ? {
          tagName: releaseData.tag_name,
          name: releaseData.name,
          htmlUrl: releaseData.html_url,
          publishedAt: releaseData.published_at,
          assets,
        }
      : null,
  };
}

function extractZipFile(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const winTar = 'C:\\Windows\\System32\\tar.exe';
  if (process.platform === 'win32' && fs.existsSync(winTar)) {
    const r = spawnSync(winTar, ['-xf', zipPath, '-C', destDir], { windowsHide: true, encoding: 'utf8', timeout: 120_000 });
    if (r.status === 0) return;
  } else {
    const r = spawnSync('tar', ['-xf', zipPath, '-C', destDir], { windowsHide: true, encoding: 'utf8', timeout: 120_000 });
    if (r.status === 0) return;
  }

  if (process.platform === 'win32') {
    const ps = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`],
      { windowsHide: true, encoding: 'utf8', timeout: 120_000 },
    );
    if (ps.status === 0) return;
    throw new Error(`Giải nén bản cập nhật thất bại: ${(ps.stderr || ps.stdout || '').slice(0, 300)}`);
  }
  throw new Error('Không tìm thấy công cụ giải nén ZIP trên hệ thống.');
}

function copyEntry(src, dst) {
  if (!fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    fs.cpSync(src, dst, { recursive: true, force: true });
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

export async function applyLatestUpdate() {
  const info = await checkLatestUpdate();
  const remoteSha = info.remoteCommit.sha;
  if (!remoteSha) throw new Error('Không lấy được thông tin commit mới nhất từ GitHub.');

  const local = getLocalVersionInfo();
  const updatedAt = new Date().toISOString();

  // Mode A: Git clone workspace
  if (hasUsableGitRepo(APP_ROOT)) {
    const fetchRes = runGit(['fetch', 'origin', GITHUB_BRANCH], APP_ROOT);
    if (!fetchRes.ok) {
      throw new Error(`Lỗi git fetch: ${fetchRes.stderr || fetchRes.stdout}`);
    }
    const resetRes = runGit(['reset', '--hard', `origin/${GITHUB_BRANCH}`], APP_ROOT);
    if (!resetRes.ok) {
      throw new Error(`Lỗi git reset: ${resetRes.stderr || resetRes.stdout}`);
    }
    const newPkg = readJsonIfExists(path.join(APP_ROOT, 'package.json')) || {};
    writeJsonNoBom(path.join(APP_ROOT, 'version-info.json'), {
      version: newPkg.version || info.currentVersion,
      commitSha: remoteSha,
      commitMessage: info.remoteCommit.message,
      commitDate: info.remoteCommit.date,
      updatedAt,
    });
    return {
      ok: true,
      mode: 'git',
      targetDir: APP_ROOT,
      updatedTo: remoteSha,
      shortSha: remoteSha.slice(0, 7),
      version: newPkg.version || info.currentVersion,
      message: `Đã cập nhật thành công lên commit ${remoteSha.slice(0, 7)}!`,
    };
  }

  // Mode B: Packaged EXE or standalone folder without .git
  const targetDir = process.env.COMIC_STUDIO_LIVE_APP_DIR
    ? path.resolve(process.env.COMIC_STUDIO_LIVE_APP_DIR)
    : APP_ROOT;
  let tmpBase = os.tmpdir();
  if (process.platform === 'win32' && fs.existsSync('D:\\')) {
    try {
      const dTmp = 'D:\\ComicStoryStudio_Data\\temp_updater';
      fs.mkdirSync(dTmp, { recursive: true });
      tmpBase = dTmp;
    } catch {
      // fall back to os.tmpdir()
    }
  }
  const tmpRoot = fs.mkdtempSync(path.join(tmpBase, 'comic-studio-upd-'));
  const zipPath = path.join(tmpRoot, 'update.zip');
  const extractDir = path.join(tmpRoot, 'extracted');

  try {
    const zipRes = await fetch(GITHUB_ZIP_URL, {
      headers: { 'User-Agent': 'Comic-Story-Veo3-Studio' },
      redirect: 'follow',
      signal: AbortSignal.timeout(90_000),
    });
    if (!zipRes.ok) {
      throw new Error(`Tải gói cập nhật từ GitHub thất bại (HTTP ${zipRes.status}).`);
    }
    const buf = Buffer.from(await zipRes.arrayBuffer());
    if (buf.length < 10_000) {
      throw new Error('Gói cập nhật tải về không hợp lệ.');
    }
    fs.writeFileSync(zipPath, buf);
    extractZipFile(zipPath, extractDir);

    const entries = fs.readdirSync(extractDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    const extractedRoot = entries.length === 1 ? path.join(extractDir, entries[0].name) : extractDir;
    if (!fs.existsSync(path.join(extractedRoot, 'package.json')) || !fs.existsSync(path.join(extractedRoot, 'src', 'server.mjs'))) {
      throw new Error('Gói cập nhật thiếu tệp nguồn (package.json / src/server.mjs).');
    }

    fs.mkdirSync(targetDir, { recursive: true });
    for (const entry of OVERLAY_ENTRIES) {
      copyEntry(path.join(extractedRoot, entry), path.join(targetDir, entry));
    }

    let activeRevDir = '';
    if (process.env.PORTABLE_EXECUTABLE_FILE) {
      activeRevDir = path.join(targetDir, 'revs', `${remoteSha.slice(0, 7)}_${Date.now()}`);
      fs.mkdirSync(activeRevDir, { recursive: true });
      for (const entry of OVERLAY_ENTRIES) {
        copyEntry(path.join(extractedRoot, entry), path.join(activeRevDir, entry));
      }
    }

    const newPkg = readJsonIfExists(path.join(targetDir, 'package.json')) || {};
    writeJsonNoBom(path.join(targetDir, 'version-info.json'), {
      version: newPkg.version || info.currentVersion,
      commitSha: remoteSha,
      commitMessage: info.remoteCommit.message,
      commitDate: info.remoteCommit.date,
      updatedAt,
      ...(activeRevDir ? { activeRevDir } : {}),
    });

    return {
      ok: true,
      mode: 'bundle',
      targetDir,
      activeRevDir,
      updatedTo: remoteSha,
      shortSha: remoteSha.slice(0, 7),
      version: newPkg.version || local.version,
      message: `Đã tải & áp dụng commit ${remoteSha.slice(0, 7)} thành công!`,
    };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}
