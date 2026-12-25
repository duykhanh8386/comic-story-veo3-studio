import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_COMIC_WORLD_STYLE,
  DEFAULT_MASCOT_NARRATOR_STYLE,
  detectTextLanguage,
  ensureSceneDirectorFields,
} from './script-planner.mjs';
import { resolveVoiceForLanguage } from '../voice/adam-tts.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(__dirname, '..', '..');
export const DATA_ROOT = process.env.COMIC_STUDIO_DATA_DIR
  ? path.resolve(process.env.COMIC_STUDIO_DATA_DIR)
  : path.join(APP_ROOT, 'data');
export const LEGACY_PROJECTS_ROOT = path.join(DATA_ROOT, 'projects');
export const STORAGE_CONFIG_FILE = path.join(DATA_ROOT, 'storage-config.json');
export const BUNDLED_REFS_DIR = path.join(APP_ROOT, 'assets', 'references');

function readStorageConfig() {
  try {
    if (!fs.existsSync(STORAGE_CONFIG_FILE)) return {};
    return parseJsonSafe(fs.readFileSync(STORAGE_CONFIG_FILE, 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeStorageConfig(cfg) {
  fs.mkdirSync(path.dirname(STORAGE_CONFIG_FILE), { recursive: true });
  atomicWriteJson(STORAGE_CONFIG_FILE, cfg);
}

function getExistingAncestor(targetPath) {
  let current = path.resolve(targetPath);
  while (true) {
    if (fs.existsSync(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) return current;
    current = parent;
  }
}

export function getDriveFreeInfo(targetPath) {
  try {
    const probe = getExistingAncestor(targetPath);
    if (typeof fs.statfsSync !== 'function') return { freeBytes: null, freeGb: null };
    const stat = fs.statfsSync(probe);
    const freeBytes = Number(stat.bavail) * Number(stat.bsize);
    if (!Number.isFinite(freeBytes) || freeBytes < 0) return { freeBytes: null, freeGb: null };
    return {
      freeBytes,
      freeGb: Math.round((freeBytes / (1024 ** 3)) * 100) / 100,
    };
  } catch {
    return { freeBytes: null, freeGb: null };
  }
}

function isPathWritableDir(dirPath) {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    const probeFile = path.join(dirPath, `.write-test-${crypto.randomUUID().slice(0, 8)}.tmp`);
    fs.writeFileSync(probeFile, 'ok', 'utf8');
    fs.unlinkSync(probeFile);
    return true;
  } catch {
    return false;
  }
}

export function getMediaStorageRoot() {
  const cfg = readStorageConfig();
  if (cfg.mediaStorageRoot && typeof cfg.mediaStorageRoot === 'string') {
    const configured = path.resolve(cfg.mediaStorageRoot);
    const rootDrive = path.parse(configured).root;
    if (rootDrive && fs.existsSync(rootDrive) && isPathWritableDir(configured)) {
      return configured;
    }
  }
  if (process.env.COMIC_STUDIO_MEDIA_DIR && process.env.COMIC_STUDIO_MEDIA_DIR.trim()) {
    const envDir = path.resolve(process.env.COMIC_STUDIO_MEDIA_DIR.trim());
    const rootDrive = path.parse(envDir).root;
    if (rootDrive && fs.existsSync(rootDrive)) {
      return envDir;
    }
  }
  if (process.platform === 'win32' && /^c:/i.test(path.resolve(DATA_ROOT))) {
    if (fs.existsSync('D:\\')) {
      return 'D:\\ComicStoryStudio_Data';
    }
    const minFreeBytes = 10 * 1024 * 1024 * 1024;
    for (const letter of ['E', 'F', 'G']) {
      const driveRoot = `${letter}:\\`;
      if (!fs.existsSync(driveRoot)) continue;
      const { freeBytes } = getDriveFreeInfo(driveRoot);
      if (freeBytes !== null && freeBytes > minFreeBytes) {
        const candidate = `${driveRoot}ComicStoryStudio_Data`;
        if (isPathWritableDir(candidate)) return candidate;
      }
    }
  }
  return DATA_ROOT;
}

export function getActiveProjectsRoot() {
  return path.join(getMediaStorageRoot(), 'projects');
}

export function getVoicePreviewsDir() {
  return path.join(getMediaStorageRoot(), 'voice-previews');
}

export const PROJECTS_ROOT = getActiveProjectsRoot();
export const VOICE_PREVIEWS_DIR = getVoicePreviewsDir();

export function setMediaStorageRoot(newDir) {
  const clean = String(newDir ?? '').trim();
  if (!clean) throw new Error('Đường dẫn thư mục lưu trữ không được để trống.');
  const resolved = path.resolve(clean);
  const rootDrive = path.parse(resolved).root;
  if (!rootDrive || !fs.existsSync(rootDrive)) {
    throw new Error(`Ổ đĩa hoặc đường dẫn gốc không tồn tại: ${rootDrive || resolved}`);
  }
  if (!isPathWritableDir(resolved)) {
    throw new Error(`Không có quyền ghi vào thư mục: ${resolved}`);
  }
  writeStorageConfig({ mediaStorageRoot: resolved, updatedAt: new Date().toISOString() });
  projectMemCache.clear();
  return getStorageStatus();
}

function normalizeCmpPath(p) {
  return path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
}

function listProjectIdsInDir(rootDir) {
  if (!fs.existsSync(rootDir)) return [];
  try {
    return fs
      .readdirSync(rootDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(rootDir, entry.name, 'project.json')))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

export function getStorageStatus() {
  const mediaRoot = getMediaStorageRoot();
  const activeProjectsRoot = getActiveProjectsRoot();
  const differentRoot = normalizeCmpPath(mediaRoot) !== normalizeCmpPath(DATA_ROOT);
  const legacyIds = differentRoot ? listProjectIdsInDir(LEGACY_PROJECTS_ROOT) : [];
  const mediaFree = getDriveFreeInfo(mediaRoot);
  const legacyFree = getDriveFreeInfo(DATA_ROOT);
  return {
    mediaRoot,
    activeProjectsRoot,
    tempAssembleRoot: path.join(mediaRoot, 'temp_assemble'),
    voicePreviewsDir: getVoicePreviewsDir(),
    mediaDriveFreeBytes: mediaFree.freeBytes,
    mediaDriveFreeGb: mediaFree.freeGb,
    legacyDataRoot: DATA_ROOT,
    legacyProjectsRoot: LEGACY_PROJECTS_ROOT,
    legacyDriveFreeBytes: legacyFree.freeBytes,
    legacyDriveFreeGb: legacyFree.freeGb,
    hasLegacyProjectsOnDifferentRoot: legacyIds.length > 0,
    legacyProjectCount: legacyIds.length,
  };
}

export function cleanupStaleAssembleTempDirs() {
  const removed = [];
  const activeProjectsRoot = getActiveProjectsRoot();
  const rootsToScan = new Set([activeProjectsRoot, LEGACY_PROJECTS_ROOT]);
  for (const projRoot of rootsToScan) {
    if (!fs.existsSync(projRoot)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(projRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const exportsDir = path.join(projRoot, entry.name, 'exports');
      if (!fs.existsSync(exportsDir)) continue;
      let subEntries = [];
      try {
        subEntries = fs.readdirSync(exportsDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const sub of subEntries) {
        if (!sub.isDirectory()) continue;
        if (!/^\.?assemble-/i.test(sub.name)) continue;
        const target = path.join(exportsDir, sub.name);
        try {
          fs.rmSync(target, { recursive: true, force: true });
          removed.push(target);
        } catch {
          // ignore busy temp dir
        }
      }
    }
  }
  const mediaTempDir = path.join(getMediaStorageRoot(), 'temp_assemble');
  if (fs.existsSync(mediaTempDir)) {
    try {
      for (const sub of fs.readdirSync(mediaTempDir, { withFileTypes: true })) {
        if (!sub.isDirectory() || !/^\.?assemble-/i.test(sub.name)) continue;
        const target = path.join(mediaTempDir, sub.name);
        try {
          fs.rmSync(target, { recursive: true, force: true });
          removed.push(target);
        } catch {
          // ignore busy temp dir
        }
      }
    } catch {
      // ignore
    }
  }
  return removed;
}

export const BUNDLED_REFERENCES = {
  veo3Settings: {
    filename: 'ref-veo3-settings.png',
    url: '/references/ref-veo3-settings.png',
    path: path.join(BUNDLED_REFS_DIR, 'ref-veo3-settings.png'),
  },
  comicWorld: {
    filename: 'ref-comic-world.jpg',
    url: '/references/ref-comic-world.jpg',
    path: path.join(BUNDLED_REFS_DIR, 'ref-comic-world.jpg'),
  },
  narratorMascot: {
    filename: 'ref-narrator-mascot.jpg',
    url: '/references/ref-narrator-mascot.jpg',
    path: path.join(BUNDLED_REFS_DIR, 'ref-narrator-mascot.jpg'),
  },
};

export function createDefaultSettings() {
  return {
    aspectRatio: '16:9',
    videoSubMode: 'frames',
    videoModelTier: 'lite_low_priority',
    clipDurationSec: 8,
    videoOutputCount: 4,
    imageModel: 'Nano Banana 3',
    imageOutputCount: 2,
    accountId: '',
    attachComicRef: true,
    attachMascotRef: true,
    defaultNarratorMode: 'alternate',
    defaultNarratorSide: 'left',
    comicWorldStyle: DEFAULT_COMIC_WORLD_STYLE,
    mascotNarratorStyle: DEFAULT_MASCOT_NARRATOR_STYLE,
    language: 'vi',
    voiceId: 'capcut:vi:BV075_streaming',
    syncMode: 'smart',
    narrationStyle: 'news_broadcast',
    minVoiceRate: 0.92,
    maxVoiceRate: 1.2,
    maxVideoSpeedup: 1.25,
    keepAmbientAudio: true,
    veoAudioMode: 'sfx_only',
    outputResolution: '1080p',
    includeSrt: true,
    burnSubtitles: false,
  };
}

function ensureRoot() {
  fs.mkdirSync(getActiveProjectsRoot(), { recursive: true });
}

function safeId(id) {
  const clean = String(id ?? '').trim();
  if (!/^[a-zA-Z0-9_-]{3,80}$/.test(clean)) {
    throw new Error('ID dự án không hợp lệ.');
  }
  return clean;
}

export function getProjectPaths(id) {
  const clean = safeId(id);
  const mediaRoot = getMediaStorageRoot();
  const root = path.join(mediaRoot, 'projects', clean);
  const legacyRoot = path.join(LEGACY_PROJECTS_ROOT, clean);
  return {
    root,
    legacyRoot,
    tempAssembleRoot: path.join(mediaRoot, 'temp_assemble'),
    metaFile: path.join(root, 'project.json'),
    legacyMetaFile: path.join(legacyRoot, 'project.json'),
    images: path.join(root, 'images'),
    videos: path.join(root, 'videos'),
    audio: path.join(root, 'audio'),
    exports: path.join(root, 'exports'),
    references: path.join(root, 'references'),
  };
}

export function resolveProjectFilePath(id, folder, filename) {
  const clean = safeId(id);
  const safeFolder = String(folder || '').trim();
  const safeName = path.basename(String(filename || ''));
  if (!safeName) return null;
  const activeCandidate = path.join(getActiveProjectsRoot(), clean, safeFolder, safeName);
  if (fs.existsSync(activeCandidate)) return activeCandidate;
  const legacyCandidate = path.join(LEGACY_PROJECTS_ROOT, clean, safeFolder, safeName);
  if (fs.existsSync(legacyCandidate)) return legacyCandidate;
  return activeCandidate;
}

export function resolveSceneMediaPath(projectId, folder, item) {
  if (!item) return null;
  if (item.filePath && fs.existsSync(item.filePath)) return item.filePath;
  if (item.filename) {
    const resolved = resolveProjectFilePath(projectId, folder, item.filename);
    if (resolved && fs.existsSync(resolved)) return resolved;
  }
  return null;
}

function resolveReadableMetaFile(id) {
  const paths = getProjectPaths(id);
  const hasActive = fs.existsSync(paths.metaFile);
  const hasLegacy = normalizeCmpPath(paths.metaFile) !== normalizeCmpPath(paths.legacyMetaFile) && fs.existsSync(paths.legacyMetaFile);
  if (hasActive && hasLegacy) {
    try {
      const aStat = fs.statSync(paths.metaFile);
      const lStat = fs.statSync(paths.legacyMetaFile);
      return aStat.mtimeMs >= lStat.mtimeMs ? paths.metaFile : paths.legacyMetaFile;
    } catch {
      return paths.metaFile;
    }
  }
  if (hasActive) return paths.metaFile;
  if (hasLegacy) return paths.legacyMetaFile;
  return null;
}

function ensureProjectDirs(id) {
  const p = getProjectPaths(id);
  for (const dir of [p.root, p.images, p.videos, p.audio, p.exports, p.references]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return p;
}

function atomicWriteJson(filePath, data) {
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

function parseJsonSafe(raw) {
  return JSON.parse(String(raw ?? '').replace(/^\uFEFF/, ''));
}

const projectMemCache = new Map(); // id -> { metaFile, mtimeMs, size, project }

export function listProjects() {
  ensureRoot();
  const activeRoot = getActiveProjectsRoot();
  const roots = [activeRoot];
  if (normalizeCmpPath(activeRoot) !== normalizeCmpPath(LEGACY_PROJECTS_ROOT) && fs.existsSync(LEGACY_PROJECTS_ROOT)) {
    roots.push(LEGACY_PROJECTS_ROOT);
  }
  const byId = new Map();
  for (const rootDir of roots) {
    if (!fs.existsSync(rootDir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const metaFile = path.join(rootDir, entry.name, 'project.json');
      if (!fs.existsSync(metaFile)) continue;
      try {
        const stat = fs.statSync(metaFile);
        const prev = byId.get(entry.name);
        if (prev && prev._mtimeMs > stat.mtimeMs) continue;
        const data = parseJsonSafe(fs.readFileSync(metaFile, 'utf8'));
        const itemId = data.id || entry.name;
        const existing = byId.get(itemId);
        if (existing && existing._mtimeMs > stat.mtimeMs) continue;
        byId.set(itemId, {
          _mtimeMs: stat.mtimeMs,
          id: itemId,
          name: data.name,
          updatedAt: data.updatedAt,
          createdAt: data.createdAt,
          sceneCount: Array.isArray(data.scenes) ? data.scenes.length : 0,
          selectedVideoCount: Array.isArray(data.scenes)
            ? data.scenes.reduce((sum, s) => sum + (s.selectedVideoIds?.length || 0), 0)
            : 0,
          hasMasterVideo: Boolean(data.masterOutput?.masterVideoFile),
        });
      } catch {
        // ignore corrupt
      }
    }
  }
  const projects = [...byId.values()].map(({ _mtimeMs, ...rest }) => rest);
  projects.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return projects;
}

export function createProject({ name = 'Truyện tranh Veo 3 mới', scriptText = '', settings = {} } = {}) {
  ensureRoot();
  const id = `story_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
  const paths = ensureProjectDirs(id);
  const now = new Date().toISOString();
  const project = {
    id,
    name: String(name || 'Truyện tranh Veo 3 mới').trim().slice(0, 120),
    createdAt: now,
    updatedAt: now,
    flowProjectId: null,
    scriptText: String(scriptText ?? ''),
    settings: { ...createDefaultSettings(), ...settings },
    customReferences: [],
    scenes: [],
    masterOutput: null,
  };
  atomicWriteJson(paths.metaFile, project);
  return project;
}

export function getProject(id) {
  const metaFile = resolveReadableMetaFile(id);
  if (!metaFile) {
    projectMemCache.delete(id);
    const err = new Error('Không tìm thấy dự án.');
    err.status = 404;
    throw err;
  }
  const stat = fs.statSync(metaFile);
  const cached = projectMemCache.get(id);
  if (cached && cached.metaFile === metaFile && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return structuredClone(cached.project);
  }
  const data = parseJsonSafe(fs.readFileSync(metaFile, 'utf8'));
  const rawSettings = data.settings || {};
  const sampleText = String(data.scriptText || data.scenes?.[0]?.narrationText || '').trim();
  const inferredLang =
    rawSettings.language ||
    (String(rawSettings.voiceId || '').includes(':ko:')
      ? 'ko'
      : String(rawSettings.voiceId || '').includes(':ja:')
        ? 'ja'
        : sampleText
          ? detectTextLanguage(sampleText)
          : 'vi');
  const migratedVeoAudioMode = rawSettings.veoAudioMode || 'sfx_only';
  data.settings = {
    ...createDefaultSettings(),
    ...rawSettings,
    language: inferredLang,
    veoAudioMode: migratedVeoAudioMode,
    keepAmbientAudio: migratedVeoAudioMode !== 'mute',
  };
  data.settings.voiceId = resolveVoiceForLanguage(data.settings.voiceId, data.settings.language).id;
  data.customReferences = Array.isArray(data.customReferences) ? data.customReferences : [];
  data.scenes = Array.isArray(data.scenes) ? data.scenes : [];
  ensureSceneDirectorFields(data.scenes, data.settings);
  projectMemCache.set(id, { metaFile, mtimeMs: stat.mtimeMs, size: stat.size, project: structuredClone(data) });
  return data;
}

export function saveProject(project) {
  const paths = ensureProjectDirs(project.id);
  project.updatedAt = new Date().toISOString();
  atomicWriteJson(paths.metaFile, project);
  try {
    const stat = fs.statSync(paths.metaFile);
    projectMemCache.set(project.id, { metaFile: paths.metaFile, mtimeMs: stat.mtimeMs, size: stat.size, project: structuredClone(project) });
  } catch {
    projectMemCache.delete(project.id);
  }
  return project;
}

export function updateProject(id, mutator) {
  const project = getProject(id);
  const next = mutator(project) ?? project;
  return saveProject(next);
}

export function deleteProject(id) {
  projectMemCache.delete(id);
  const paths = getProjectPaths(id);
  if (fs.existsSync(paths.root)) {
    fs.rmSync(paths.root, { recursive: true, force: true });
  }
  if (normalizeCmpPath(paths.legacyRoot) !== normalizeCmpPath(paths.root) && fs.existsSync(paths.legacyRoot)) {
    fs.rmSync(paths.legacyRoot, { recursive: true, force: true });
  }
  return { ok: true };
}

function collectFilesRecursively(rootDir, rel = '') {
  const files = [];
  if (!fs.existsSync(rootDir)) return files;
  const current = rel ? path.join(rootDir, rel) : rootDir;
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    const entryRel = rel ? path.join(rel, entry.name) : entry.name;
    const full = path.join(rootDir, entryRel);
    if (entry.isDirectory()) {
      files.push(...collectFilesRecursively(rootDir, entryRel));
    } else if (entry.isFile()) {
      files.push({ rel: entryRel, src: full, size: fs.statSync(full).size });
    }
  }
  return files;
}

function rewriteProjectMediaPaths(project, srcRoot, dstRoot) {
  const srcPrefix = path.resolve(srcRoot);
  const srcNorm = srcPrefix.toLowerCase();
  const remap = (fp) => {
    if (!fp || typeof fp !== 'string') return fp;
    const resolved = path.resolve(fp);
    const resNorm = resolved.toLowerCase();
    if (resNorm === srcNorm || resNorm.startsWith(srcNorm + path.sep)) {
      const rel = resolved.slice(srcPrefix.length).replace(/^[\\/]+/, '');
      return path.join(dstRoot, rel);
    }
    return fp;
  };
  for (const scene of project.scenes || []) {
    for (const img of scene.keyframeImages || []) {
      if (img?.filePath) img.filePath = remap(img.filePath);
    }
    for (const vid of scene.videos || []) {
      if (vid?.filePath) vid.filePath = remap(vid.filePath);
    }
  }
  if (project.masterOutput && typeof project.masterOutput === 'object') {
    for (const key of ['masterVideoPath', 'masterAudioPath', 'srtPath']) {
      if (project.masterOutput[key]) project.masterOutput[key] = remap(project.masterOutput[key]);
    }
  }
  return project;
}

export async function migrateLegacyProjectsToActiveRoot({ onProgress, signal } = {}) {
  const activeProjectsRoot = getActiveProjectsRoot();
  if (normalizeCmpPath(activeProjectsRoot) === normalizeCmpPath(LEGACY_PROJECTS_ROOT)) {
    return { ok: true, migratedProjects: 0, copiedFiles: 0, freedBytes: 0, storage: getStorageStatus() };
  }
  const projectIds = listProjectIdsInDir(LEGACY_PROJECTS_ROOT);
  if (projectIds.length === 0) {
    return { ok: true, migratedProjects: 0, copiedFiles: 0, freedBytes: 0, storage: getStorageStatus() };
  }
  fs.mkdirSync(activeProjectsRoot, { recursive: true });
  let migratedProjects = 0;
  let copiedFiles = 0;
  let freedBytes = 0;

  for (let pIdx = 0; pIdx < projectIds.length; pIdx++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const id = projectIds[pIdx];
    const srcDir = path.join(LEGACY_PROJECTS_ROOT, id);
    const dstDir = path.join(activeProjectsRoot, id);
    const files = collectFilesRecursively(srcDir);
    const totalFiles = Math.max(1, files.length);

    let projectBytes = 0;
    for (let fIdx = 0; fIdx < files.length; fIdx++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const f = files[fIdx];
      // Do not overwrite a newer project.json already written on the active drive
      if (f.rel === 'project.json' && fs.existsSync(path.join(dstDir, f.rel))) {
        const srcStat = fs.statSync(f.src);
        const dstStat = fs.statSync(path.join(dstDir, f.rel));
        if (dstStat.mtimeMs >= srcStat.mtimeMs) {
          projectBytes += f.size;
          continue;
        }
      }
      const dstFile = path.join(dstDir, f.rel);
      fs.mkdirSync(path.dirname(dstFile), { recursive: true });
      const needCopy = !fs.existsSync(dstFile) || fs.statSync(dstFile).size !== f.size;
      if (needCopy) {
        const tmpFile = `${dstFile}.${crypto.randomUUID().slice(0, 6)}.tmp`;
        try {
          fs.copyFileSync(f.src, tmpFile);
          const copiedSize = fs.statSync(tmpFile).size;
          if (copiedSize !== f.size) {
            throw new Error(`Kích thước tệp sau khi chép không khớp: ${f.rel}`);
          }
          fs.renameSync(tmpFile, dstFile);
        } finally {
          if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
        }
        copiedFiles += 1;
      }
      projectBytes += f.size;
      if (fIdx % 20 === 0 || fIdx === files.length - 1) {
        const overallPct = Math.round((((pIdx + (fIdx + 1) / totalFiles) / projectIds.length)) * 95);
        onProgress?.({
          progress: overallPct,
          message: `Đang chuyển dự án ${pIdx + 1}/${projectIds.length} (${id}): ${fIdx + 1}/${files.length} tệp sang ổ đích...`,
        });
      }
    }

    const activeMeta = path.join(dstDir, 'project.json');
    if (fs.existsSync(activeMeta)) {
      const data = parseJsonSafe(fs.readFileSync(activeMeta, 'utf8'));
      rewriteProjectMediaPaths(data, srcDir, dstDir);
      atomicWriteJson(activeMeta, data);
    }

    // Remove legacy folder ONLY after every file verified on destination drive
    fs.rmSync(srcDir, { recursive: true, force: true });
    projectMemCache.delete(id);
    migratedProjects += 1;
    freedBytes += projectBytes;
  }

  cleanupStaleAssembleTempDirs();
  onProgress?.({
    progress: 100,
    message: `Đã chuyển xong ${migratedProjects} dự án (${copiedFiles} tệp, giải phóng ${(freedBytes / (1024 ** 3)).toFixed(2)} GB ở ổ cũ)!`,
  });
  return {
    ok: true,
    migratedProjects,
    copiedFiles,
    freedBytes,
    freedGb: Math.round((freedBytes / (1024 ** 3)) * 100) / 100,
    storage: getStorageStatus(),
  };
}
