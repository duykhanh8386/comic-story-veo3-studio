import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import multer from 'multer';

import {
  activateVeo3Account,
  addVeo3Account,
  checkAccountLoginStatus,
  closeAccountBrowser,
  closeAllBrowsers,
  getVeo3Account,
  hideAccountBrowser,
  listVeo3Accounts,
  openAccountLoginWindow,
  showAccountBrowser,
} from './browser/veo3-browser.mjs';
import { checkMediaBinaries, probeMedia } from './studio/media-tools.mjs';
import {
  DEFAULT_COMIC_WORLD_STYLE,
  DEFAULT_MASCOT_NARRATOR_STYLE,
  NARRATOR_EXPRESSIONS,
  NARRATOR_MODES,
  SAMPLE_SCRIPTS,
  SAMPLE_VIETNAMESE_SCRIPT,
  buildScenePrompts,
  detectTextLanguage,
  estimateSpeechSeconds,
  planStoryFromScript,
  reimagineProjectScenes,
  reimagineSingleScene,
} from './studio/script-planner.mjs';
import {
  APP_ROOT,
  BUNDLED_REFS_DIR,
  BUNDLED_REFERENCES,
  cleanupStaleAssembleTempDirs,
  createProject,
  deleteProject,
  getMediaStorageRoot,
  getProject,
  getProjectPaths,
  getStorageStatus,
  getVoicePreviewsDir,
  listProjects,
  migrateLegacyProjectsToActiveRoot,
  resolveProjectFilePath,
  setMediaStorageRoot,
  updateProject,
} from './studio/story-store.mjs';
import { createRenderQueue } from './studio/render-queue.mjs';
import { buildSafeEditorialSceneRewrite } from './veo3/flow-dom-runner.mjs';
import {
  applyAiDirectorPlan,
  getAntigravityBridgeStatus,
  installAntigravityBridge,
  updateAiDirectedScenes,
} from './studio/ai-director-bridge.mjs';
import {
  getAiDirectorConfig,
  getAgyStatus,
  installAgyCli,
  openAgyLoginTerminal,
  runAutoAiDirector,
  saveAiDirectorConfig,
} from './studio/ai-director-runner.mjs';
import { translateTextsBatch } from './studio/translator.mjs';
import { assembleStoryMasterVideo, upscaleExistingMasterVideo } from './studio/video-assembler.mjs';
import { applyLatestUpdate, checkLatestUpdate, getLocalVersionInfo } from './updater.mjs';
import {
  DEFAULT_ADAM_VOICE,
  SUPPORTED_VOICE_LANGUAGES,
  getDefaultVoiceForLanguage,
  getSampleTextForLanguage,
  listNarratorVoices,
  normalizeLanguageCode,
  resolveVoiceConfig,
  resolveVoiceForLanguage,
  synthesizeSpeechToFile,
} from './voice/adam-tts.mjs';

const PUBLIC_DIR = path.join(APP_ROOT, 'public');
try {
  fs.mkdirSync(getVoicePreviewsDir(), { recursive: true });
} catch {
  // will retry on demand
}

const MIME_MAP = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.srt': 'text/plain; charset=utf-8',
};

function sendFileWithRange(req, res, filePath, { download = false } = {}) {
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Không tìm thấy tệp.' });
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) return res.status(404).json({ error: 'Không phải tệp hợp lệ.' });

  const ext = path.extname(filePath).toLowerCase();
  res.setHeader('Content-Type', MIME_MAP[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-store');
  if (download) res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(path.basename(filePath))}"`);

  const range = req.headers.range;
  if (!range) {
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', stat.size);
    return fs.createReadStream(filePath).pipe(res);
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
  if (!match || stat.size === 0) {
    res.setHeader('Content-Range', `bytes */${stat.size}`);
    return res.status(416).end();
  }
  const start = match[1] ? Number(match[1]) : Math.max(0, stat.size - Number(match[2] || 0));
  const end = match[1] && match[2] ? Math.min(stat.size - 1, Number(match[2])) : stat.size - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= stat.size) {
    res.setHeader('Content-Range', `bytes */${stat.size}`);
    return res.status(416).end();
  }
  res.status(206);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
  res.setHeader('Content-Length', end - start + 1);
  return fs.createReadStream(filePath, { start, end }).pipe(res);
}

function resolveProjectReferenceItems(project) {
  const paths = getProjectPaths(project.id);
  const refs = [];
  if (project.settings?.attachComicRef !== false && fs.existsSync(BUNDLED_REFERENCES.comicWorld.path)) {
    refs.push({ role: 'comic', name: 'ref-comic-world.jpg', path: BUNDLED_REFERENCES.comicWorld.path });
  }
  if (project.settings?.attachMascotRef !== false && fs.existsSync(BUNDLED_REFERENCES.narratorMascot.path)) {
    refs.push({ role: 'mascot', name: 'ref-narrator-mascot.jpg', path: BUNDLED_REFERENCES.narratorMascot.path });
  }
  for (const r of project.customReferences || []) {
    if (!r.enabled) continue;
    const full = resolveProjectFilePath(project.id, 'references', path.basename(r.filename));
    if (full && fs.existsSync(full)) refs.push({ role: 'custom', name: r.filename, path: full });
  }
  return refs;
}

function createDiskUpload(subfolder) {
  return multer({
    storage: multer.diskStorage({
      destination: (req, _file, cb) => {
        try {
          const target = getProjectPaths(req.params.id)[subfolder];
          fs.mkdirSync(target, { recursive: true });
          cb(null, target);
        } catch (err) {
          cb(err, '');
        }
      },
      filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname || '').replace(/[^.a-zA-Z0-9]/g, '').toLowerCase() || '.bin';
        const base = path
          .basename(file.originalname || 'file', path.extname(file.originalname || ''))
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 40);
        cb(null, `${base || 'media'}_${Date.now()}_${crypto.randomUUID().slice(0, 5)}${ext}`);
      },
    }),
    limits: { fileSize: 500 * 1024 * 1024 },
  });
}

function createJobStore() {
  const jobs = new Map();
  return {
    jobs,
    create({ projectId, type, total = 1 }) {
      const id = `job_${crypto.randomUUID().slice(0, 10)}`;
      const job = {
        id,
        projectId,
        type,
        status: 'running',
        progress: 0,
        done: 0,
        total,
        message: 'Đang khởi tạo tác vụ...',
        logs: [],
        result: null,
        error: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        _controller: new AbortController(),
      };
      jobs.set(id, job);
      return job;
    },
    pushLog(job, message) {
      if (!message) return;
      job.message = message;
      job.updatedAt = new Date().toISOString();
      job.logs.push({ time: new Date().toISOString(), message });
      if (job.logs.length > 80) job.logs.shift();
    },
    publicView(job) {
      if (!job) return null;
      const { _controller, ...rest } = job;
      return rest;
    },
  };
}

function buildApp() {
  const app = express();
  const jobStore = createJobStore();
  const renderQueue = createRenderQueue({ resolveReferenceItems: resolveProjectReferenceItems });
  app.locals.renderQueue = renderQueue;
  try {
    cleanupStaleAssembleTempDirs();
  } catch {
    // ignore startup temp cleanup errors
  }

  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));
  app.use('/references', express.static(BUNDLED_REFS_DIR, { dotfiles: 'deny' }));
  app.use('/voice-previews', (req, res, next) => {
    const filePath = path.join(getVoicePreviewsDir(), path.basename(decodeURIComponent(String(req.path || ''))));
    if (fs.existsSync(filePath)) return sendFileWithRange(req, res, filePath);
    return next();
  });
  app.use(express.static(PUBLIC_DIR, { dotfiles: 'deny' }));

  app.get('/api/health', (_req, res) => {
    const ffmpeg = checkMediaBinaries();
    const accounts = listVeo3Accounts();
    const activeAccount =
      accounts.find((a) => a.active && a.lastLoginStatus === 'logged_in') ||
      accounts.find((a) => a.lastLoginStatus === 'logged_in') ||
      accounts.find((a) => a.active) ||
      null;
    res.json({
      ok: true,
      standalone: true,
      appRoot: APP_ROOT,
      versionInfo: getLocalVersionInfo(),
      queue: renderQueue.getSnapshot(),
      ffmpeg,
      references: {
        veo3Settings: { ...BUNDLED_REFERENCES.veo3Settings, exists: fs.existsSync(BUNDLED_REFERENCES.veo3Settings.path) },
        comicWorld: { ...BUNDLED_REFERENCES.comicWorld, exists: fs.existsSync(BUNDLED_REFERENCES.comicWorld.path) },
        narratorMascot: { ...BUNDLED_REFERENCES.narratorMascot, exists: fs.existsSync(BUNDLED_REFERENCES.narratorMascot.path) },
      },
      adamVoice: DEFAULT_ADAM_VOICE,
      voiceLanguages: SUPPORTED_VOICE_LANGUAGES,
      accountsCount: accounts.length,
      activeAccount,
      defaults: {
        comicWorldStyle: DEFAULT_COMIC_WORLD_STYLE,
        mascotNarratorStyle: DEFAULT_MASCOT_NARRATOR_STYLE,
        narratorModes: Object.values(NARRATOR_MODES).map(({ id, label }) => ({ id, label })),
        narratorExpressions: Object.values(NARRATOR_EXPRESSIONS).map(({ id, label }) => ({ id, label })),
        sampleScript: SAMPLE_VIETNAMESE_SCRIPT,
        sampleScripts: SAMPLE_SCRIPTS,
      },
    });
  });

  // Accounts (standalone Chrome profiles under ./data/accounts/veo3)
  app.get('/api/accounts', (_req, res) => res.json({ accounts: listVeo3Accounts() }));
  app.post('/api/accounts', (req, res) => {
    try {
      const account = addVeo3Account(String(req.body?.name || '').trim() || undefined);
      res.status(201).json({ ok: true, account, accounts: listVeo3Accounts() });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post('/api/accounts/:id/activate', (req, res) => {
    try {
      activateVeo3Account(req.params.id);
      res.json({ ok: true, accounts: listVeo3Accounts() });
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });
  app.post('/api/accounts/:id/open-login', async (req, res) => {
    try {
      if (!getVeo3Account(req.params.id)) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
      await openAccountLoginWindow(req.params.id);
      res.json({
        ok: true,
        message: 'Đã mở Chrome. Hãy đăng nhập Google Flow trong cửa sổ đó rồi bấm "Kiểm tra".',
        accounts: listVeo3Accounts(),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post('/api/accounts/:id/check-login', async (req, res) => {
    try {
      if (!getVeo3Account(req.params.id)) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
      const status = await checkAccountLoginStatus(req.params.id);
      res.json({ ok: true, status, accounts: listVeo3Accounts() });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post('/api/accounts/:id/close-browser', async (req, res) => {
    try {
      await closeAccountBrowser(req.params.id);
      res.json({ ok: true, accounts: listVeo3Accounts() });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post('/api/accounts/:id/show-browser', async (req, res) => {
    try {
      await showAccountBrowser(req.params.id);
      res.json({ ok: true, message: 'Đã hiện cửa sổ Chrome Google Flow.', accounts: listVeo3Accounts() });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post('/api/accounts/:id/hide-browser', async (req, res) => {
    try {
      await hideAccountBrowser(req.params.id);
      res.json({ ok: true, message: 'Đã thu nhỏ Chrome chạy ngầm.', accounts: listVeo3Accounts() });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Voices
  app.get('/api/voices', (req, res) => {
    const lang = req.query?.language ? String(req.query.language).trim().toLowerCase() : null;
    res.json({
      languages: SUPPORTED_VOICE_LANGUAGES,
      defaultVoice: getDefaultVoiceForLanguage(lang || 'en'),
      voices: listNarratorVoices(lang),
    });
  });
  app.post('/api/voices/preview', async (req, res) => {
    try {
      const requested = resolveVoiceConfig(req.body?.voiceId);
      const lang = normalizeLanguageCode(req.body?.language || requested.language || 'en');
      const voiceConfig = resolveVoiceForLanguage(requested.id, lang);
      const text = String(req.body?.text || '').trim() || getSampleTextForLanguage(lang);
      const voicePreviewDir = getVoicePreviewsDir();
      fs.mkdirSync(voicePreviewDir, { recursive: true });
      const result = await synthesizeSpeechToFile({
        text: text.slice(0, 300),
        voiceConfig,
        rate: 1.0,
        cacheDir: voicePreviewDir,
        trimSilence: true,
      });
      res.json({
        ok: true,
        voice: voiceConfig,
        language: lang,
        duration: result.duration,
        cached: result.cached,
        url: `/voice-previews/${encodeURIComponent(path.basename(result.path))}`,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Projects CRUD
  app.get('/api/projects', (_req, res) => res.json({ projects: listProjects() }));
  app.post('/api/projects', (req, res) => {
    try {
      const project = createProject({
        name: req.body?.name,
        scriptText: req.body?.scriptText || '',
        settings: req.body?.settings || {},
      });
      res.status(201).json({ ok: true, project });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.get('/api/projects/:id', (req, res) => {
    try {
      res.json({ project: getProject(req.params.id) });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });
  app.patch('/api/projects/:id', (req, res) => {
    try {
      const project = updateProject(req.params.id, (p) => {
        if (typeof req.body?.name === 'string' && req.body.name.trim()) p.name = req.body.name.trim().slice(0, 120);
        if (typeof req.body?.scriptText === 'string') p.scriptText = req.body.scriptText;
        if (req.body?.settings && typeof req.body.settings === 'object') p.settings = { ...p.settings, ...req.body.settings };
        if (Array.isArray(req.body?.customReferences)) p.customReferences = req.body.customReferences;
        if (req.body?.flowProjectId === null || typeof req.body?.flowProjectId === 'string') p.flowProjectId = req.body.flowProjectId;
        return p;
      });
      res.json({ ok: true, project });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });
  app.delete('/api/projects/:id', (req, res) => {
    try {
      deleteProject(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  function hasRunningJobOfTypes(types) {
    for (const job of jobStore.jobs.values()) {
      if (job.status === 'running' && types.includes(job.type)) return true;
    }
    return false;
  }

  async function pickFolderNative(defaultPath) {
    try {
      const electronMod = await import('electron');
      if (electronMod?.dialog?.showOpenDialog) {
        const win = electronMod.BrowserWindow?.getFocusedWindow?.() || electronMod.BrowserWindow?.getAllWindows?.()?.[0];
        const result = await electronMod.dialog.showOpenDialog(win || undefined, {
          title: 'Chọn thư mục lưu Video & Ghép tạm (ưu tiên ổ D)',
          defaultPath,
          properties: ['openDirectory', 'createDirectory'],
        });
        if (result.canceled || !result.filePaths?.[0]) return null;
        return result.filePaths[0];
      }
    } catch {
      // fall through to Windows PowerShell dialog
    }
    if (process.platform === 'win32') {
      const { spawnSync } = await import('node:child_process');
      const safeDefault = String(defaultPath || '').replace(/'/g, "''");
      const psScript = [
        'Add-Type -AssemblyName System.Windows.Forms;',
        '$d = New-Object System.Windows.Forms.FolderBrowserDialog;',
        "$d.Description = 'Chon thu muc luu Video & Ghep tam (uu tien o D)';",
        '$d.ShowNewFolderButton = $true;',
        safeDefault ? `if (Test-Path '${safeDefault}') { $d.SelectedPath = '${safeDefault}' };` : '',
        'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }',
      ].filter(Boolean).join(' ');
      const res = spawnSync('powershell.exe', ['-NoProfile', '-STA', '-Command', psScript], {
        encoding: 'utf8',
        windowsHide: false,
        timeout: 120_000,
      });
      const picked = String(res.stdout || '').trim();
      return picked || null;
    }
    return null;
  }

  // Storage management (prefer Drive D for heavy project media, exports, and FFmpeg temp)
  app.get('/api/storage', (_req, res) => {
    try {
      res.json({ ok: true, storage: getStorageStatus() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/storage', (req, res) => {
    try {
      if (renderQueue.hasActiveWork() || hasRunningJobOfTypes(['assemble', 'upscale_master', 'migrate_storage'])) {
        return res.status(409).json({
          ok: false,
          error: 'Đang có tác vụ render/ghép/chuyển ổ đĩa chạy. Hãy dừng hoặc chờ hoàn tất trước khi đổi thư mục lưu trữ.',
        });
      }
      const storage = setMediaStorageRoot(req.body?.mediaRoot);
      res.json({ ok: true, storage });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/storage/pick-folder', async (_req, res) => {
    try {
      if (renderQueue.hasActiveWork() || hasRunningJobOfTypes(['assemble', 'upscale_master', 'migrate_storage'])) {
        return res.status(409).json({
          ok: false,
          error: 'Đang có tác vụ render/ghép/chuyển ổ đĩa chạy. Hãy dừng hoặc chờ hoàn tất trước khi đổi thư mục lưu trữ.',
        });
      }
      const picked = await pickFolderNative(getMediaStorageRoot());
      if (!picked) {
        return res.json({ ok: true, picked: false, storage: getStorageStatus() });
      }
      const storage = setMediaStorageRoot(picked);
      res.json({ ok: true, picked: true, storage });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/storage/migrate-legacy', (req, res) => {
    try {
      if (renderQueue.hasActiveWork() || hasRunningJobOfTypes(['assemble', 'upscale_master', 'migrate_storage'])) {
        return res.status(409).json({
          ok: false,
          error: 'Đang có tác vụ render/ghép khác đang chạy. Hãy chờ hoàn tất trước khi chuyển dự án sang ổ D.',
        });
      }
      const status = getStorageStatus();
      if (!status.hasLegacyProjectsOnDifferentRoot) {
        return res.json({ ok: true, alreadyMigrated: true, storage: status });
      }
      const job = jobStore.create({ projectId: req.body?.projectId || 'storage', type: 'migrate_storage', total: 100 });
      jobStore.pushLog(job, `Đang bắt đầu chuyển ${status.legacyProjectCount} dự án cũ từ ổ C sang ${status.mediaRoot}...`);
      res.status(202).json({ ok: true, job: jobStore.publicView(job) });
      migrateLegacyProjectsToActiveRoot({
        signal: job._controller.signal,
        onProgress: ({ progress, message }) => {
          jobStore.pushLog(job, message);
          if (typeof progress === 'number') job.progress = progress;
        },
      })
        .then((result) => {
          job.status = 'done';
          job.progress = 100;
          job.result = result;
          jobStore.pushLog(
            job,
            `Đã chuyển xong ${result.migratedProjects} dự án sang ${result.storage.mediaRoot} (giải phóng ${result.freedGb} GB ở ổ cũ)!`,
          );
        })
        .catch((err) => {
          job.status = err?.name === 'AbortError' ? 'cancelled' : 'failed';
          job.error = err?.name === 'AbortError' ? null : err.message;
          jobStore.pushLog(job, err?.name === 'AbortError' ? 'Đã dừng chuyển dự án.' : `Lỗi chuyển dữ liệu: ${err.message}`);
        });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.get('/api/projects/:id/files/:folder/:filename', (req, res) => {
    try {
      const folder = String(req.params.folder || '');
      if (!['images', 'videos', 'audio', 'exports', 'references'].includes(folder)) {
        return res.status(400).json({ error: 'Thư mục không hợp lệ.' });
      }
      const resolvedPath = resolveProjectFilePath(
        req.params.id,
        folder,
        path.basename(decodeURIComponent(String(req.params.filename || ''))),
      );
      return sendFileWithRange(req, res, resolvedPath, {
        download: req.query.download === '1',
      });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  // Script Planner
  app.post('/api/projects/:id/plan-script', (req, res) => {
    try {
      let detectedLanguage = 'vi';
      const project = updateProject(req.params.id, (p) => {
        if (typeof req.body?.scriptText === 'string') p.scriptText = req.body.scriptText;
        if (req.body?.settings && typeof req.body.settings === 'object') p.settings = { ...p.settings, ...req.body.settings };
        if (!String(p.scriptText || '').trim()) {
          throw Object.assign(new Error('Kịch bản đang trống.'), { status: 400 });
        }
        detectedLanguage = detectTextLanguage(p.scriptText);
        p.settings.language = detectedLanguage;
        p.settings.voiceId = resolveVoiceForLanguage(p.settings.voiceId, detectedLanguage).id;
        p.scenes = planStoryFromScript({ scriptText: p.scriptText, settings: p.settings });
        p.masterOutput = null;
        return p;
      });
      res.json({ ok: true, detectedLanguage, project });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.post('/api/projects/:id/scenes', (req, res) => {
    try {
      const project = updateProject(req.params.id, (p) => {
        const narrationText = String(req.body?.narrationText || '').trim();
        const scene = {
          id: `scene_${crypto.randomUUID().slice(0, 8)}`,
          order: p.scenes.length + 1,
          narrationText,
          sceneSetting: String(req.body?.sceneSetting || ''),
          sceneAction: String(req.body?.sceneAction || ''),
          visualNote: String(req.body?.visualNote || req.body?.sceneAction || ''),
          shotType: String(req.body?.shotType || ''),
          shotLabel: String(req.body?.shotLabel || ''),
          cameraMotion: String(req.body?.cameraMotion || ''),
          narratorMode: req.body?.narratorMode || 'corner_stand',
          narratorSide: req.body?.narratorSide || 'left',
          narratorExpression: req.body?.narratorExpression || 'happy',
          ...estimateSpeechSeconds(narrationText, p.settings.clipDurationSec),
          imagePrompt: '',
          videoPrompt: '',
          keyframeImages: [],
          selectedImageId: null,
          videos: [],
          selectedVideoIds: [],
          status: 'draft',
          lastError: null,
          notice: null,
        };
        p.scenes.push(scene);
        if (scene.sceneSetting || scene.sceneAction) {
          const prompts = buildScenePrompts(scene, p.settings);
          scene.imagePrompt = prompts.imagePrompt;
          scene.videoPrompt = prompts.videoPrompt;
        } else {
          reimagineSingleScene(scene, p.scenes, p.settings);
        }
        return p;
      });
      res.status(201).json({ ok: true, project });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.post('/api/projects/:id/reimagine-scenes', (req, res) => {
    try {
      let updatedCount = 0;
      const onlyPending = req.body?.onlyPending !== false;
      const project = updateProject(req.params.id, (p) => {
        updatedCount = reimagineProjectScenes(p, { onlyPending });
        return p;
      });
      res.json({ ok: true, updatedCount, onlyPending, project });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.post('/api/projects/:id/translate-narration', async (req, res) => {
    try {
      const p = getProject(req.params.id);
      const targetLang = normalizeLanguageCode(req.body?.language || p.settings?.language || 'ko');
      const paths = getProjectPaths(p.id);
      const rawLines = p.scenes.map((s) => String(s.narrationText || '').trim());
      const translated = await translateTextsBatch(rawLines, targetLang, { cacheDir: paths.audio });
      let translatedCount = 0;
      const project = updateProject(p.id, (proj) => {
        proj.settings.language = targetLang;
        proj.settings.voiceId = resolveVoiceForLanguage(proj.settings.voiceId, targetLang).id;
        proj.scenes.forEach((scene, idx) => {
          const nextText = String(translated[idx] || '').trim();
          if (nextText && nextText !== scene.narrationText) {
            scene.narrationText = nextText;
            translatedCount += 1;
          }
          Object.assign(scene, estimateSpeechSeconds(scene.narrationText, proj.settings.clipDurationSec, targetLang));
        });
        return proj;
      });
      res.json({ ok: true, translatedCount, language: targetLang, project });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  app.patch('/api/projects/:id/scenes/:sceneId', (req, res) => {
    try {
      const autoSyncFields = ['sceneSetting', 'sceneAction', 'narratorMode', 'narratorSide', 'narratorExpression', 'narrationText'];
      const project = updateProject(req.params.id, (p) => {
        const scene = p.scenes.find((s) => s.id === req.params.sceneId);
        if (!scene) throw Object.assign(new Error('Không tìm thấy phân cảnh.'), { status: 404 });
        for (const key of [
          'narrationText',
          'sceneSetting',
          'sceneAction',
          'visualNote',
          'shotType',
          'shotLabel',
          'cameraMotion',
          'narratorMode',
          'narratorSide',
          'narratorExpression',
          'imagePrompt',
          'videoPrompt',
          'selectedImageId',
        ]) {
          if (req.body?.[key] !== undefined) scene[key] = req.body[key];
        }
        if (req.body?.sceneAction !== undefined) {
          scene.visualNote = String(req.body.sceneAction || '');
        } else if (req.body?.visualNote !== undefined && !scene.sceneAction) {
          scene.sceneAction = String(req.body.visualNote || '');
        }
        if (Array.isArray(req.body?.selectedVideoIds)) {
          const valid = new Set((scene.videos || []).map((v) => v.id));
          scene.selectedVideoIds = [...new Set(req.body.selectedVideoIds.filter((id) => valid.has(id)))];
        }
        Object.assign(scene, estimateSpeechSeconds(scene.narrationText, p.settings.clipDurationSec));

        const touchedAutoSync = autoSyncFields.some((k) => req.body?.[k] !== undefined);
        const manualPromptEdit = req.body?.imagePrompt !== undefined || req.body?.videoPrompt !== undefined;
        if (req.body?.safeRewrite === true) {
          const safe = buildSafeEditorialSceneRewrite(scene, p.settings);
          scene.sceneSetting = safe.sceneSetting;
          scene.sceneAction = safe.sceneAction;
          scene.visualNote = safe.sceneAction;
          scene.imagePrompt = safe.imagePrompt;
          scene.videoPrompt = safe.videoPrompt;
          scene.lastError = null;
          scene.status = 'draft';
          scene.notice = 'Đã chuyển sang góc máy tư liệu an toàn & tách sang dự án Flow mới.';
          p.flowProjectId = '';
        } else if (req.body?.reimagine === true) {
          reimagineSingleScene(scene, p.scenes, p.settings);
        } else if (req.body?.rebuildPrompts === true || (touchedAutoSync && !manualPromptEdit)) {
          const prompts = buildScenePrompts(scene, p.settings);
          scene.imagePrompt = prompts.imagePrompt;
          scene.videoPrompt = prompts.videoPrompt;
        }
        return p;
      });
      res.json({ ok: true, project });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.post('/api/projects/:id/reset-flow-project', (req, res) => {
    try {
      const project = updateProject(req.params.id, (p) => {
        p.flowProjectId = '';
        return p;
      });
      res.json({ ok: true, project });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.delete('/api/projects/:id/scenes/:sceneId', (req, res) => {
    try {
      const project = updateProject(req.params.id, (p) => {
        p.scenes = p.scenes.filter((s) => s.id !== req.params.sceneId);
        p.scenes.forEach((s, idx) => { s.order = idx + 1; });
        return p;
      });
      res.json({ ok: true, project });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  // Uploads
  app.post('/api/projects/:id/upload-reference', createDiskUpload('references').single('file'), (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'Thiếu file ảnh.' });
      const project = updateProject(req.params.id, (p) => {
        p.customReferences.push({ id: `ref_${crypto.randomUUID().slice(0, 8)}`, name: req.file.originalname, filename: req.file.filename, enabled: true });
        return p;
      });
      res.status(201).json({ ok: true, project });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/projects/:id/scenes/:sceneId/upload-image', createDiskUpload('images').single('file'), (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'Thiếu file ảnh.' });
      const imgRecord = {
        id: `img_${crypto.randomUUID().slice(0, 8)}`,
        filename: req.file.filename,
        filePath: req.file.path,
        mime: req.file.mimetype || 'image/png',
        size: req.file.size,
        uploaded: true,
        createdAt: new Date().toISOString(),
      };
      const project = updateProject(req.params.id, (p) => {
        const scene = p.scenes.find((s) => s.id === req.params.sceneId);
        if (!scene) throw Object.assign(new Error('Không tìm thấy phân cảnh.'), { status: 404 });
        scene.keyframeImages.push(imgRecord);
        scene.selectedImageId = imgRecord.id;
        return p;
      });
      res.status(201).json({ ok: true, image: imgRecord, project });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.post('/api/projects/:id/scenes/:sceneId/upload-video', createDiskUpload('videos').single('file'), async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'Thiếu file video MP4.' });
      const info = await probeMedia(req.file.path).catch(() => ({ duration: 0, width: 0, height: 0 }));
      const vidRecord = {
        id: `vid_${crypto.randomUUID().slice(0, 8)}`,
        filename: req.file.filename,
        filePath: req.file.path,
        variantIndex: 1,
        modelLabel: 'Tải lên thủ công',
        durationSec: Math.round((info.duration || 0) * 100) / 100,
        width: info.width || 0,
        height: info.height || 0,
        size: req.file.size,
        uploaded: true,
        createdAt: new Date().toISOString(),
      };
      const project = updateProject(req.params.id, (p) => {
        const scene = p.scenes.find((s) => s.id === req.params.sceneId);
        if (!scene) throw Object.assign(new Error('Không tìm thấy phân cảnh.'), { status: 404 });
        vidRecord.variantIndex = (scene.videos?.length || 0) + 1;
        scene.videos.push(vidRecord);
        if (!scene.selectedVideoIds.includes(vidRecord.id)) scene.selectedVideoIds = [vidRecord.id];
        return p;
      });
      res.status(201).json({ ok: true, video: vidRecord, project });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  // Jobs
  app.get('/api/jobs/:jobId', (req, res) => {
    const job = jobStore.jobs.get(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy tác vụ.' });
    res.json({ job: jobStore.publicView(job) });
  });
  app.post('/api/jobs/:jobId/cancel', (req, res) => {
    const job = jobStore.jobs.get(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Không tìm thấy tác vụ.' });
    job._controller.abort();
    job.status = 'cancelled';
    jobStore.pushLog(job, 'Đã gửi yêu cầu dừng tác vụ.');
    res.json({ ok: true, job: jobStore.publicView(job) });
  });

  // Persistent FIFO Render Queue endpoints
  app.get('/api/queue', (_req, res) => {
    res.json({ ok: true, queue: renderQueue.getSnapshot() });
  });

  app.post('/api/queue/config', (req, res) => {
    const concurrency = renderQueue.setConcurrency(req.body?.concurrency);
    res.json({ ok: true, concurrency, queue: renderQueue.getSnapshot() });
  });

  app.post('/api/projects/:id/queue', (req, res) => {
    try {
      const mode = String(req.body?.mode || 'one_shot');
      const sceneIds = Array.isArray(req.body?.sceneIds) ? req.body.sceneIds : null;
      const onlyPending = Boolean(req.body?.onlyPending);
      if (req.body?.concurrency !== undefined) {
        renderQueue.setConcurrency(Number(req.body.concurrency));
      }
      const result = renderQueue.enqueue({ projectId: req.params.id, sceneIds, mode, onlyPending });
      res.status(202).json({ ok: true, ...result });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.post('/api/queue/:taskId/cancel', (req, res) => {
    const result = renderQueue.cancelTask(req.params.taskId);
    res.status(result.ok ? 200 : 404).json(result);
  });

  app.post('/api/queue/cancel-all', (_req, res) => {
    const result = renderQueue.cancelAll();
    res.json(result);
  });

  // Legacy job endpoints routed through the unified FIFO Render Queue
  function enqueueAsLegacyJob(req, res, mode) {
    try {
      const sceneIds = Array.isArray(req.body?.sceneIds) ? req.body.sceneIds : null;
      const result = renderQueue.enqueue({ projectId: req.params.id, sceneIds, mode });
      const first = result.added[0] || result.queue.activeItems[0] || null;
      res.status(202).json({
        ok: true,
        ...result,
        job: first
          ? {
              id: first.id,
              projectId: req.params.id,
              type: mode,
              status: 'running',
              progress: result.queue.progress,
              message: result.queue.message,
            }
          : null,
      });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  }

  app.post('/api/projects/:id/jobs/keyframes', (req, res) => enqueueAsLegacyJob(req, res, 'keyframes'));
  app.post('/api/projects/:id/jobs/videos', (req, res) => enqueueAsLegacyJob(req, res, 'videos'));
  app.post('/api/projects/:id/jobs/auto-pipeline', (req, res) => enqueueAsLegacyJob(req, res, 'one_shot'));
  app.post('/api/projects/:id/jobs/render-one-shot', (req, res) => enqueueAsLegacyJob(req, res, 'one_shot'));

  // GitHub Commit Self-Updater
  app.get('/api/updater/check', async (_req, res) => {
    try {
      const status = await checkLatestUpdate();
      res.json(status);
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/updater/apply', async (req, res) => {
    try {
      if (renderQueue.hasActiveWork()) {
        if (req.body?.force !== true) {
          return res.status(409).json({
            ok: false,
            error: 'Đang có tác vụ render trong hàng chờ. Hãy dừng hàng chờ hoặc xác nhận ép cập nhật.',
          });
        }
        renderQueue.cancelAll();
      }
      const result = await applyLatestUpdate();
      res.json({ ...result, restarting: true });
      setTimeout(() => {
        process.emit('comic-studio:apply-update', result);
      }, 350);
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/projects/:id/jobs/assemble', (req, res) => {
    try {
      const p = getProject(req.params.id);
      const paths = getProjectPaths(p.id);
      const requestedLang = normalizeLanguageCode(req.body?.language || p.settings?.language || 'vi');
      const voiceConfig = resolveVoiceForLanguage(req.body?.voiceId || p.settings?.voiceId, requestedLang);
      const requestedVeoAudioMode = ['sfx_only', 'mute', 'raw_ambient'].includes(String(req.body?.veoAudioMode || ''))
        ? req.body.veoAudioMode
        : typeof req.body?.keepAmbientAudio === 'boolean'
          ? (req.body.keepAmbientAudio ? 'sfx_only' : 'mute')
          : (p.settings?.veoAudioMode || 'sfx_only');
      const syncOptions = {
        language: requestedLang,
        outputResolution: req.body?.outputResolution || p.settings?.outputResolution || '1080p',
        syncMode: req.body?.syncMode || p.settings?.syncMode || 'smart',
        narrationStyle: req.body?.narrationStyle || p.settings?.narrationStyle || 'news_broadcast',
        minVoiceRate: req.body?.minVoiceRate ?? p.settings?.minVoiceRate ?? 0.92,
        maxVoiceRate: req.body?.maxVoiceRate ?? p.settings?.maxVoiceRate ?? 1.2,
        maxVideoSpeedup: req.body?.maxVideoSpeedup ?? p.settings?.maxVideoSpeedup ?? 1.25,
        veoAudioMode: requestedVeoAudioMode,
        keepAmbientAudio: requestedVeoAudioMode !== 'mute',
        burnSubtitles: Boolean(req.body?.burnSubtitles ?? p.settings?.burnSubtitles ?? false),
      };
      updateProject(p.id, (proj) => {
        proj.settings.language = requestedLang;
        proj.settings.outputResolution = syncOptions.outputResolution;
        proj.settings.voiceId = voiceConfig.id;
        proj.settings.syncMode = syncOptions.syncMode;
        proj.settings.narrationStyle = syncOptions.narrationStyle;
        proj.settings.veoAudioMode = syncOptions.veoAudioMode;
        proj.settings.keepAmbientAudio = syncOptions.keepAmbientAudio;
        proj.settings.burnSubtitles = syncOptions.burnSubtitles;
      });
      const job = jobStore.create({ projectId: p.id, type: 'assemble', total: 100 });
      res.status(202).json({ job: jobStore.publicView(job) });
      assembleStoryMasterVideo({
        project: getProject(p.id),
        paths,
        voiceConfig,
        syncOptions,
        signal: job._controller.signal,
        onProgress: ({ message, progress }) => {
          jobStore.pushLog(job, message);
          if (typeof progress === 'number') job.progress = progress;
        },
      })
        .then((masterOutput) => {
          updateProject(p.id, (proj) => { proj.masterOutput = masterOutput; });
          job.status = 'done';
          job.progress = 100;
          job.result = masterOutput;
          jobStore.pushLog(job, `Ghép thành công Video Lớn ${masterOutput.width}×${masterOutput.height} (${masterOutput.totalDurationSec.toFixed(1)}s) kèm giọng ${voiceConfig.name}!`);
        })
        .catch((err) => {
          job.status = err?.name === 'AbortError' ? 'cancelled' : 'failed';
          job.error = err?.name === 'AbortError' ? null : err.message;
          jobStore.pushLog(job, err?.name === 'AbortError' ? 'Đã dừng.' : `Lỗi ghép video: ${err.message}`);
        });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.post('/api/projects/:id/jobs/upscale-master', (req, res) => {
    try {
      const p = getProject(req.params.id);
      const paths = getProjectPaths(p.id);
      if (!p.masterOutput?.masterVideoFile) {
        return res.status(400).json({ error: 'Chưa có Video Lớn để nâng cấp độ phân giải.' });
      }
      const outputResolution = req.body?.outputResolution || '1080p';
      const job = jobStore.create({ projectId: p.id, type: 'upscale_master', total: 100 });
      res.status(202).json({ job: jobStore.publicView(job) });
      upscaleExistingMasterVideo({
        project: getProject(p.id),
        paths,
        outputResolution,
        signal: job._controller.signal,
        onProgress: ({ message, progress }) => {
          jobStore.pushLog(job, message);
          if (typeof progress === 'number') job.progress = progress;
        },
      })
        .then((masterOutput) => {
          updateProject(p.id, (proj) => {
            proj.masterOutput = masterOutput;
            proj.settings.outputResolution = masterOutput.outputResolution;
          });
          job.status = 'done';
          job.progress = 100;
          job.result = masterOutput;
          jobStore.pushLog(job, `Đã nâng cấp Video Lớn lên ${masterOutput.width}×${masterOutput.height} sắc nét!`);
        })
        .catch((err) => {
          job.status = err?.name === 'AbortError' ? 'cancelled' : 'failed';
          job.error = err?.name === 'AbortError' ? null : err.message;
          jobStore.pushLog(job, err?.name === 'AbortError' ? 'Đã dừng.' : `Lỗi nâng cấp video: ${err.message}`);
        });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.post('/api/open-path', (req, res) => {
    const fp = String(req.body?.path || '');
    if (!fp || !fs.existsSync(fp)) return res.status(404).json({ error: 'Không tìm thấy tệp.' });
    if (process.platform === 'win32') spawn('explorer.exe', ['/select,', fp], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'darwin') spawn('open', ['-R', fp], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [path.dirname(fp)], { detached: true, stdio: 'ignore' }).unref();
    res.json({ ok: true });
  });

  // Antigravity AI Director Bridge (1-Click agy CLI / Gemini API + MCP + Global Skill + Direct JSON Import)
  app.get('/api/antigravity/status', (_req, res) => {
    try {
      const bridge = getAntigravityBridgeStatus();
      const aiConfig = getAiDirectorConfig({ maskSecret: true });
      const agy = getAgyStatus();
      res.json({
        ok: true,
        ...bridge,
        aiConfig,
        agy,
        readyForOneClick: Boolean(aiConfig.hasGeminiApiKey || agy.installed),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/antigravity/config', (req, res) => {
    try {
      const aiConfig = saveAiDirectorConfig(req.body || {});
      const agy = getAgyStatus();
      res.json({
        ok: true,
        aiConfig,
        agy,
        readyForOneClick: Boolean(aiConfig.hasGeminiApiKey || agy.installed),
      });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/antigravity/install-agy', async (_req, res) => {
    try {
      const agy = await installAgyCli();
      const aiConfig = getAiDirectorConfig({ maskSecret: true });
      res.json({
        ok: true,
        agy,
        aiConfig,
        readyForOneClick: Boolean(aiConfig.hasGeminiApiKey || agy.installed),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/antigravity/login-agy', (_req, res) => {
    try {
      const out = openAgyLoginTerminal();
      res.json({ ok: true, ...out });
    } catch (err) {
      res.status(err.status || 400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/projects/:id/jobs/ai-direct', (req, res) => {
    try {
      const p = getProject(req.params.id);
      const scriptText = String(req.body?.scriptText ?? p.scriptText ?? '').trim();
      if (!scriptText) {
        return res.status(400).json({ ok: false, error: 'Kịch bản đang trống. Hãy dán kịch bản vào ô trước khi bấm.' });
      }
      const cfg = getAiDirectorConfig({ maskSecret: false });
      const agy = getAgyStatus();
      const canRunGemini = cfg.hasGeminiApiKey && (cfg.provider === 'gemini' || cfg.provider === 'auto');
      const canRunAgy = agy.installed && (cfg.provider === 'agy' || cfg.provider === 'auto');
      if (!canRunGemini && !canRunAgy) {
        return res.status(400).json({
          ok: false,
          code: 'AI_NOT_CONFIGURED',
          error: 'Chưa cấu hình AI 1-Click. Hãy cài/đăng nhập Antigravity CLI (agy) hoặc nhập Gemini API Key (1 lần duy nhất).',
        });
      }

      const settings = req.body?.settings && typeof req.body.settings === 'object' ? req.body.settings : p.settings;
      const job = jobStore.create({ projectId: p.id, type: 'ai_direct', total: 100 });
      job.progress = 8;
      jobStore.pushLog(job, 'Đang khởi động AI Director tự động phân cảnh & chọn giọng kể...');
      res.status(202).json({ job: jobStore.publicView(job) });

      runAutoAiDirector({
        projectId: p.id,
        scriptText,
        settings,
        signal: job._controller.signal,
        onProgress: ({ message, progress }) => {
          if (message) jobStore.pushLog(job, message);
          if (typeof progress === 'number') job.progress = progress;
        },
      })
        .then((result) => {
          job.status = 'done';
          job.progress = 100;
          job.result = {
            projectId: result.project.id,
            sceneCount: result.sceneCount,
            voiceName: result.chosenVoice?.name || '',
            effectiveLang: result.effectiveLang,
            pacingWarningsCount: result.pacingWarnings?.length || 0,
            engine: result.engine,
          };
          jobStore.pushLog(
            job,
            `✨ AI đã phân xong ${result.sceneCount} cảnh · giọng ${result.chosenVoice?.name || result.effectiveLang}!`,
          );
        })
        .catch((err) => {
          job.status = err?.name === 'AbortError' ? 'cancelled' : 'failed';
          job.error = err?.name === 'AbortError' ? null : err.message;
          job.errorCode = err?.code || null;
          jobStore.pushLog(job, err?.name === 'AbortError' ? 'Đã dừng.' : `Lỗi AI phân cảnh: ${err.message}`);
        });
    } catch (err) {
      res.status(err.status || 400).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/antigravity/install-bridge', (req, res) => {
    try {
      const origin = `${req.protocol}://${req.get('host')}`;
      const status = installAntigravityBridge({ serverOrigin: origin });
      res.json({ ok: true, ...status });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  app.post('/api/ai-director/import', (req, res) => {
    try {
      const result = applyAiDirectorPlan(req.body || {});
      res.json({
        ok: true,
        project: result.project,
        chosenVoice: result.chosenVoice,
        effectiveLang: result.effectiveLang,
        sceneCount: result.sceneCount,
        preservedCount: result.preservedCount,
        pacingWarnings: result.pacingWarnings,
      });
    } catch (err) {
      res.status(err.status || 400).json({ ok: false, error: err.message });
    }
  });

  app.patch('/api/ai-director/projects/:id/scenes', (req, res) => {
    try {
      const result = updateAiDirectedScenes({
        projectId: req.params.id,
        ...(req.body || {}),
      });
      res.json({
        ok: true,
        project: result.project,
        chosenVoice: result.chosenVoice,
        effectiveLang: result.effectiveLang,
        updatedCount: result.updatedCount,
      });
    } catch (err) {
      res.status(err.status || 400).json({ ok: false, error: err.message });
    }
  });

  return app;
}

function isPortBusy(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => { socket.destroy(); resolve(false); });
    socket.setTimeout(350, () => { socket.destroy(); resolve(false); });
  });
}

export async function startServer({ port = Number(process.env.PORT || 3200), host = '127.0.0.1' } = {}) {
  // Heal stale in-memory ESM module caches in already-installed v1.1.0/v1.1.1 Setup apps
  if (process.versions?.electron && !process.env.PORTABLE_EXECUTABLE_FILE) {
    try {
      const electronMod = await import('electron');
      const eApp = electronMod.app;
      const eWin = electronMod.BrowserWindow;
      if (eApp && eWin && eWin.getAllWindows().length > 0) {
        setTimeout(() => {
          try {
            eApp.relaunch();
            eApp.exit(0);
          } catch {
            // ignore
          }
        }, 150);
      }
    } catch {
      // not running in Electron main process
    }
  }
  const app = buildApp();
  const chosenPort = port > 0 && (await isPortBusy(port, host)) ? 0 : port;
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(chosenPort, host, () => resolve(s));
    s.once('error', reject);
  });
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : chosenPort;
  const origin = `http://${host}:${actualPort}`;
  return {
    app,
    server,
    port: actualPort,
    origin,
    close: async () => {
      app.locals.renderQueue?.cancelAll?.();
      await closeAllBrowsers().catch(() => {});
      await new Promise((resolve) => {
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}

const isDirectRun = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  startServer()
    .then(({ origin }) => console.log(`Comic Story Veo 3 Studio (Web): ${origin}`))
    .catch((err) => { console.error(err); process.exitCode = 1; });
}
