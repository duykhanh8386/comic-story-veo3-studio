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
export const PROJECTS_ROOT = path.join(DATA_ROOT, 'projects');
export const VOICE_PREVIEWS_DIR = path.join(DATA_ROOT, 'voice-previews');
export const BUNDLED_REFS_DIR = path.join(APP_ROOT, 'assets', 'references');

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
  fs.mkdirSync(PROJECTS_ROOT, { recursive: true });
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
  const root = path.join(PROJECTS_ROOT, clean);
  return {
    root,
    metaFile: path.join(root, 'project.json'),
    images: path.join(root, 'images'),
    videos: path.join(root, 'videos'),
    audio: path.join(root, 'audio'),
    exports: path.join(root, 'exports'),
    references: path.join(root, 'references'),
  };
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

const projectMemCache = new Map(); // id -> { mtimeMs, size, project }

export function listProjects() {
  ensureRoot();
  const entries = fs.readdirSync(PROJECTS_ROOT, { withFileTypes: true });
  const projects = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const metaFile = path.join(PROJECTS_ROOT, entry.name, 'project.json');
    if (!fs.existsSync(metaFile)) continue;
    try {
      const data = parseJsonSafe(fs.readFileSync(metaFile, 'utf8'));
      projects.push({
        id: data.id,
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
  const paths = getProjectPaths(id);
  if (!fs.existsSync(paths.metaFile)) {
    projectMemCache.delete(id);
    const err = new Error('Không tìm thấy dự án.');
    err.status = 404;
    throw err;
  }
  const stat = fs.statSync(paths.metaFile);
  const cached = projectMemCache.get(id);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return structuredClone(cached.project);
  }
  const data = parseJsonSafe(fs.readFileSync(paths.metaFile, 'utf8'));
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
  projectMemCache.set(id, { mtimeMs: stat.mtimeMs, size: stat.size, project: structuredClone(data) });
  return data;
}

export function saveProject(project) {
  const paths = ensureProjectDirs(project.id);
  project.updatedAt = new Date().toISOString();
  atomicWriteJson(paths.metaFile, project);
  try {
    const stat = fs.statSync(paths.metaFile);
    projectMemCache.set(project.id, { mtimeMs: stat.mtimeMs, size: stat.size, project: structuredClone(project) });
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
  return { ok: true };
}
