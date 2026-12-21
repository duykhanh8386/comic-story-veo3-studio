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
  listVeo3Accounts,
  openAccountLoginWindow,
} from './browser/veo3-browser.mjs';
import { checkMediaBinaries, probeMedia } from './studio/media-tools.mjs';
import {
  DEFAULT_COMIC_WORLD_STYLE,
  DEFAULT_MASCOT_NARRATOR_STYLE,
  NARRATOR_EXPRESSIONS,
  NARRATOR_MODES,
  SAMPLE_VIETNAMESE_SCRIPT,
  buildScenePrompts,
  estimateSpeechSeconds,
  planStoryFromScript,
} from './studio/script-planner.mjs';
import {
  APP_ROOT,
  BUNDLED_REFS_DIR,
  BUNDLED_REFERENCES,
  VOICE_PREVIEWS_DIR,
  createProject,
  deleteProject,
  getProject,
  getProjectPaths,
  listProjects,
  updateProject,
} from './studio/story-store.mjs';
import { assembleStoryMasterVideo } from './studio/video-assembler.mjs';
import { generateKeyframesForScene, generateVideosForScene, withFlowProjectPage } from './veo3/flow-dom-runner.mjs';
import { DEFAULT_ADAM_VOICE, listNarratorVoices, resolveVoiceConfig, synthesizeSpeechToFile } from './voice/adam-tts.mjs';

const PUBLIC_DIR = path.join(APP_ROOT, 'public');
fs.mkdirSync(VOICE_PREVIEWS_DIR, { recursive: true });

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
    const full = path.join(paths.references, path.basename(r.filename));
    if (fs.existsSync(full)) refs.push({ role: 'custom', name: r.filename, path: full });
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

  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));
  app.use('/references', express.static(BUNDLED_REFS_DIR, { dotfiles: 'deny' }));
  app.use('/voice-previews', express.static(VOICE_PREVIEWS_DIR, { dotfiles: 'deny' }));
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
      ffmpeg,
      references: {
        veo3Settings: { ...BUNDLED_REFERENCES.veo3Settings, exists: fs.existsSync(BUNDLED_REFERENCES.veo3Settings.path) },
        comicWorld: { ...BUNDLED_REFERENCES.comicWorld, exists: fs.existsSync(BUNDLED_REFERENCES.comicWorld.path) },
        narratorMascot: { ...BUNDLED_REFERENCES.narratorMascot, exists: fs.existsSync(BUNDLED_REFERENCES.narratorMascot.path) },
      },
      adamVoice: DEFAULT_ADAM_VOICE,
      accountsCount: accounts.length,
      activeAccount,
      defaults: {
        comicWorldStyle: DEFAULT_COMIC_WORLD_STYLE,
        mascotNarratorStyle: DEFAULT_MASCOT_NARRATOR_STYLE,
        narratorModes: Object.values(NARRATOR_MODES).map(({ id, label }) => ({ id, label })),
        narratorExpressions: Object.values(NARRATOR_EXPRESSIONS).map(({ id, label }) => ({ id, label })),
        sampleScript: SAMPLE_VIETNAMESE_SCRIPT,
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

  // Voices
  app.get('/api/voices', (_req, res) => res.json({ defaultVoice: DEFAULT_ADAM_VOICE, voices: listNarratorVoices() }));
  app.post('/api/voices/preview', async (req, res) => {
    try {
      const voiceConfig = resolveVoiceConfig(req.body?.voiceId);
      const text =
        String(req.body?.text || '').trim() ||
        'Xin chào các bạn, tôi là Adam. Đây là giọng đọc kể chuyện khớp nhịp tự động cùng truyện tranh Veo 3.';
      const result = await synthesizeSpeechToFile({
        text: text.slice(0, 300),
        voiceConfig,
        rate: 1.0,
        cacheDir: VOICE_PREVIEWS_DIR,
        trimSilence: true,
      });
      res.json({
        ok: true,
        voice: voiceConfig,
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

  app.get('/api/projects/:id/files/:folder/:filename', (req, res) => {
    try {
      const folder = String(req.params.folder || '');
      if (!['images', 'videos', 'audio', 'exports', 'references'].includes(folder)) {
        return res.status(400).json({ error: 'Thư mục không hợp lệ.' });
      }
      const p = getProjectPaths(req.params.id);
      return sendFileWithRange(req, res, path.join(p[folder], path.basename(decodeURIComponent(String(req.params.filename || '')))), {
        download: req.query.download === '1',
      });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  // Script Planner
  app.post('/api/projects/:id/plan-script', (req, res) => {
    try {
      const project = updateProject(req.params.id, (p) => {
        if (typeof req.body?.scriptText === 'string') p.scriptText = req.body.scriptText;
        if (req.body?.settings && typeof req.body.settings === 'object') p.settings = { ...p.settings, ...req.body.settings };
        if (!String(p.scriptText || '').trim()) {
          throw Object.assign(new Error('Kịch bản đang trống.'), { status: 400 });
        }
        p.scenes = planStoryFromScript({ scriptText: p.scriptText, settings: p.settings });
        p.masterOutput = null;
        return p;
      });
      res.json({ ok: true, project });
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
          visualNote: String(req.body?.visualNote || ''),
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
        const prompts = buildScenePrompts(scene, p.settings);
        scene.imagePrompt = prompts.imagePrompt;
        scene.videoPrompt = prompts.videoPrompt;
        p.scenes.push(scene);
        return p;
      });
      res.status(201).json({ ok: true, project });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.patch('/api/projects/:id/scenes/:sceneId', (req, res) => {
    try {
      const project = updateProject(req.params.id, (p) => {
        const scene = p.scenes.find((s) => s.id === req.params.sceneId);
        if (!scene) throw Object.assign(new Error('Không tìm thấy phân cảnh.'), { status: 404 });
        for (const key of ['narrationText', 'visualNote', 'narratorMode', 'narratorSide', 'narratorExpression', 'imagePrompt', 'videoPrompt', 'selectedImageId']) {
          if (req.body?.[key] !== undefined) scene[key] = req.body[key];
        }
        if (Array.isArray(req.body?.selectedVideoIds)) {
          const valid = new Set((scene.videos || []).map((v) => v.id));
          scene.selectedVideoIds = [...new Set(req.body.selectedVideoIds.filter((id) => valid.has(id)))];
        }
        Object.assign(scene, estimateSpeechSeconds(scene.narrationText, p.settings.clipDurationSec));
        if (req.body?.rebuildPrompts === true) {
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

  async function runKeyframesBatch(job, projectId, sceneIds) {
    const p = getProject(projectId);
    const paths = getProjectPaths(projectId);
    const scenes = p.scenes.filter((s) => !sceneIds?.length || sceneIds.includes(s.id));
    if (!scenes.length) throw new Error('Không có phân cảnh nào.');
    const refs = resolveProjectReferenceItems(p);
    job.total = scenes.length;
    job.done = 0;

    await withFlowProjectPage(
      {
        accountId: p.settings.accountId,
        flowProjectId: p.flowProjectId,
        projectTitle: p.name,
        signal: job._controller.signal,
        onProgress: ({ message }) => jobStore.pushLog(job, message),
        onFlowProjectId: (newId) => updateProject(projectId, (proj) => { proj.flowProjectId = newId; }),
      },
      async ({ page, flowProjectId }) => {
        for (let i = 0; i < scenes.length; i++) {
          if (job._controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const liveProj = getProject(projectId);
          const liveScene = liveProj.scenes.find((s) => s.id === scenes[i].id);
          if (!liveScene) continue;
          updateProject(projectId, (proj) => {
            const s = proj.scenes.find((x) => x.id === liveScene.id);
            if (s) { s.status = 'generating_image'; s.lastError = null; }
          });
          try {
            const result = await generateKeyframesForScene({
              page,
              flowProjectId,
              scene: liveScene,
              settings: liveProj.settings,
              referenceItems: refs,
              outputDir: paths.images,
              signal: job._controller.signal,
              onProgress: ({ message }) => jobStore.pushLog(job, message),
            });
            updateProject(projectId, (proj) => {
              const s = proj.scenes.find((x) => x.id === liveScene.id);
              if (!s) return;
              s.keyframeImages.push(...result.images);
              if (!s.selectedImageId && result.images[0]) s.selectedImageId = result.images[0].id;
              s.status = 'image_ready';
              if (result.notice) s.notice = result.notice;
            });
          } catch (err) {
            if (err?.name === 'AbortError') throw err;
            updateProject(projectId, (proj) => {
              const s = proj.scenes.find((x) => x.id === liveScene.id);
              if (s) { s.status = 'error'; s.lastError = err.message; }
            });
            jobStore.pushLog(job, `Lỗi ảnh Cảnh ${liveScene.order}: ${err.message}`);
            if (err?.code === 'need_login') throw err;
          }
          job.done = i + 1;
          job.progress = Math.round((job.done / job.total) * 100);
        }
      },
    );
  }

  async function runVideosBatch(job, projectId, sceneIds) {
    const p = getProject(projectId);
    const paths = getProjectPaths(projectId);
    const scenes = p.scenes.filter((s) => !sceneIds?.length || sceneIds.includes(s.id));
    if (!scenes.length) throw new Error('Không có phân cảnh nào.');
    job.total = scenes.length;
    job.done = 0;

    await withFlowProjectPage(
      {
        accountId: p.settings.accountId,
        flowProjectId: p.flowProjectId,
        projectTitle: p.name,
        signal: job._controller.signal,
        onProgress: ({ message }) => jobStore.pushLog(job, message),
        onFlowProjectId: (newId) => updateProject(projectId, (proj) => { proj.flowProjectId = newId; }),
      },
      async ({ page, flowProjectId }) => {
        for (let i = 0; i < scenes.length; i++) {
          if (job._controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const liveProj = getProject(projectId);
          const liveScene = liveProj.scenes.find((s) => s.id === scenes[i].id);
          if (!liveScene) continue;
          const img = liveScene.keyframeImages.find((x) => x.id === liveScene.selectedImageId) || liveScene.keyframeImages[0];
          if (!img?.filePath || !fs.existsSync(img.filePath)) {
            updateProject(projectId, (proj) => {
              const s = proj.scenes.find((x) => x.id === liveScene.id);
              if (s) { s.status = 'error'; s.lastError = 'Chưa có ảnh khung hình gốc.'; }
            });
            job.done = i + 1;
            job.progress = Math.round((job.done / job.total) * 100);
            continue;
          }
          updateProject(projectId, (proj) => {
            const s = proj.scenes.find((x) => x.id === liveScene.id);
            if (s) { s.status = 'generating_video'; s.lastError = null; }
          });
          try {
            const result = await generateVideosForScene({
              page,
              flowProjectId,
              scene: liveScene,
              keyframeFilePath: img.filePath,
              settings: liveProj.settings,
              outputDir: paths.videos,
              signal: job._controller.signal,
              onProgress: ({ message, progress }) => {
                jobStore.pushLog(job, message);
                if (typeof progress === 'number') job.progress = Math.min(99, Math.round(((i + progress / 100) / job.total) * 100));
              },
              onVideoReady: (vid) => {
                updateProject(projectId, (proj) => {
                  const s = proj.scenes.find((x) => x.id === liveScene.id);
                  if (!s) return;
                  s.videos.push(vid);
                  if (s.selectedVideoIds.length === 0) s.selectedVideoIds = [vid.id];
                });
                jobStore.pushLog(job, `Cảnh ${liveScene.order}: Đã tải video #${vid.variantIndex} (${vid.durationSec}s)!`);
              },
            });
            updateProject(projectId, (proj) => {
              const s = proj.scenes.find((x) => x.id === liveScene.id);
              if (!s) return;
              s.status = 'video_ready';
              if (result.notice) s.notice = result.notice;
            });
          } catch (err) {
            if (err?.name === 'AbortError') throw err;
            updateProject(projectId, (proj) => {
              const s = proj.scenes.find((x) => x.id === liveScene.id);
              if (s) { s.status = 'error'; s.lastError = err.message; }
            });
            jobStore.pushLog(job, `Lỗi video Cảnh ${liveScene.order}: ${err.message}`);
            if (err?.code === 'need_login') throw err;
          }
          job.done = i + 1;
          job.progress = Math.round((job.done / job.total) * 100);
        }
      },
    );
  }

  app.post('/api/projects/:id/jobs/keyframes', (req, res) => {
    try {
      const p = getProject(req.params.id);
      const sceneIds = Array.isArray(req.body?.sceneIds) ? req.body.sceneIds : null;
      const job = jobStore.create({ projectId: p.id, type: 'keyframes', total: sceneIds?.length || p.scenes.length });
      res.status(202).json({ job: jobStore.publicView(job) });
      runKeyframesBatch(job, p.id, sceneIds)
        .then(() => { job.status = 'done'; job.progress = 100; jobStore.pushLog(job, 'Hoàn tất tạo ảnh khung hình!'); })
        .catch((err) => {
          job.status = err?.name === 'AbortError' ? 'cancelled' : 'failed';
          job.error = err?.name === 'AbortError' ? null : err.message;
          jobStore.pushLog(job, err?.name === 'AbortError' ? 'Đã dừng.' : `Lỗi: ${err.message}`);
        });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.post('/api/projects/:id/jobs/videos', (req, res) => {
    try {
      const p = getProject(req.params.id);
      const sceneIds = Array.isArray(req.body?.sceneIds) ? req.body.sceneIds : null;
      const job = jobStore.create({ projectId: p.id, type: 'videos', total: sceneIds?.length || p.scenes.length });
      res.status(202).json({ job: jobStore.publicView(job) });
      runVideosBatch(job, p.id, sceneIds)
        .then(() => { job.status = 'done'; job.progress = 100; jobStore.pushLog(job, 'Hoàn tất tạo video ngắn Veo 3!'); })
        .catch((err) => {
          job.status = err?.name === 'AbortError' ? 'cancelled' : 'failed';
          job.error = err?.name === 'AbortError' ? null : err.message;
          jobStore.pushLog(job, err?.name === 'AbortError' ? 'Đã dừng.' : `Lỗi: ${err.message}`);
        });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.post('/api/projects/:id/jobs/auto-pipeline', (req, res) => {
    try {
      const p = getProject(req.params.id);
      const job = jobStore.create({ projectId: p.id, type: 'auto_pipeline', total: p.scenes.length * 2 });
      res.status(202).json({ job: jobStore.publicView(job) });
      (async () => {
        try {
          jobStore.pushLog(job, 'Giai đoạn 1/2: Đang tạo ảnh khung hình...');
          await runKeyframesBatch(job, p.id, null);
          jobStore.pushLog(job, 'Giai đoạn 2/2: Tự động prompt tạo video ngắn Veo 3.1 Lite...');
          await runVideosBatch(job, p.id, null);
          job.status = 'done';
          job.progress = 100;
          jobStore.pushLog(job, 'Hoàn tất toàn bộ! Vào Bước 3 để chọn clip ghép video lớn.');
        } catch (err) {
          job.status = err?.name === 'AbortError' ? 'cancelled' : 'failed';
          job.error = err?.name === 'AbortError' ? null : err.message;
          jobStore.pushLog(job, err?.name === 'AbortError' ? 'Đã dừng.' : `Lỗi: ${err.message}`);
        }
      })();
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.post('/api/projects/:id/jobs/assemble', (req, res) => {
    try {
      const p = getProject(req.params.id);
      const paths = getProjectPaths(p.id);
      const voiceConfig = resolveVoiceConfig(req.body?.voiceId || p.settings?.voiceId);
      const syncOptions = {
        syncMode: req.body?.syncMode || p.settings?.syncMode || 'smart',
        minVoiceRate: req.body?.minVoiceRate ?? p.settings?.minVoiceRate ?? 0.92,
        maxVoiceRate: req.body?.maxVoiceRate ?? p.settings?.maxVoiceRate ?? 1.2,
        maxVideoSpeedup: req.body?.maxVideoSpeedup ?? p.settings?.maxVideoSpeedup ?? 1.25,
        keepAmbientAudio: Boolean(req.body?.keepAmbientAudio ?? p.settings?.keepAmbientAudio ?? false),
        burnSubtitles: Boolean(req.body?.burnSubtitles ?? p.settings?.burnSubtitles ?? false),
      };
      updateProject(p.id, (proj) => {
        proj.settings.voiceId = voiceConfig.id;
        proj.settings.syncMode = syncOptions.syncMode;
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
          jobStore.pushLog(job, `Ghép thành công Video Lớn (${masterOutput.totalDurationSec.toFixed(1)}s) kèm giọng ${voiceConfig.name}!`);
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

  app.post('/api/open-path', (req, res) => {
    const fp = String(req.body?.path || '');
    if (!fp || !fs.existsSync(fp)) return res.status(404).json({ error: 'Không tìm thấy tệp.' });
    if (process.platform === 'win32') spawn('explorer.exe', ['/select,', fp], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'darwin') spawn('open', ['-R', fp], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [path.dirname(fp)], { detached: true, stdio: 'ignore' }).unref();
    res.json({ ok: true });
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
