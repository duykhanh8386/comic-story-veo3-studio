import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_COMIC_WORLD_STYLE,
  DEFAULT_MASCOT_NARRATOR_STYLE,
  NARRATOR_EXPRESSIONS,
  NARRATOR_MODES,
  SHOT_STYLES,
  buildScenePrompts,
  detectTextLanguage,
  directSceneVisuals,
  estimateSpeechSeconds,
} from './script-planner.mjs';
import {
  APP_ROOT,
  DATA_ROOT,
  createDefaultSettings,
  createProject,
  getProject,
  updateProject,
} from './story-store.mjs';
import {
  getDefaultVoiceForLanguage,
  listNarratorVoices,
  normalizeLanguageCode,
} from '../voice/adam-tts.mjs';

const VALID_NARRATOR_MODES = Object.keys(NARRATOR_MODES);
const VALID_EXPRESSIONS = Object.keys(NARRATOR_EXPRESSIONS);
const VALID_SHOT_TYPES = Object.keys(SHOT_STYLES);

const SFX_GUARD_RE = /FOLEY SOUND EFFECTS ONLY|MUTE ALL VOICES/i;

export function resolveVoiceByHint(voiceHint, language) {
  const lang = normalizeLanguageCode(language || 'vi');
  const pool = listNarratorVoices(lang);
  const raw = String(voiceHint || '').trim();
  if (!raw) return getDefaultVoiceForLanguage(lang);

  const exactId = pool.find((v) => v.id === raw || v.providerVoiceId === raw);
  if (exactId) return exactId;

  const lower = raw.toLowerCase();
  const byName = pool.find((v) => v.name.toLowerCase().includes(lower));
  if (byName) return byName;

  if (/\b(female|woman|nu|nữ|girl)\b/i.test(lower)) {
    const f = pool.find((v) => v.gender === 'female' && v.recommended) || pool.find((v) => v.gender === 'female');
    if (f) return f;
  }
  if (/\b(male|man|nam|boy)\b/i.test(lower)) {
    const m = pool.find((v) => v.gender === 'male' && v.recommended) || pool.find((v) => v.gender === 'male');
    if (m) return m;
  }

  return getDefaultVoiceForLanguage(lang);
}

function normalizeShotType(shotType) {
  const key = String(shotType || '').trim();
  if (VALID_SHOT_TYPES.includes(key)) return key;
  return null;
}

function normalizeNarratorMode(mode, idx) {
  const key = String(mode || '').trim();
  if (VALID_NARRATOR_MODES.includes(key)) return key;
  return idx % 2 === 0 ? 'corner_stand' : 'corner_walk';
}

function normalizeNarratorSide(side, idx) {
  const key = String(side || '').trim().toLowerCase();
  if (key === 'left' || key === 'right') return key;
  return idx % 2 === 0 ? 'left' : 'right';
}

function normalizeExpression(expr) {
  const key = String(expr || '').trim().toLowerCase();
  if (VALID_EXPRESSIONS.includes(key)) return key;
  return 'happy';
}

function compileAiScenePrompts(scene, mergedSettings, { customImagePrompt = '', customVideoPrompt = '', sfxPrompt = '' } = {}) {
  const base = buildScenePrompts(scene, mergedSettings);
  const cleanCustomImg = String(customImagePrompt || '').trim();
  const cleanCustomVid = String(customVideoPrompt || '').trim();
  const cleanSfx = String(sfxPrompt || '').trim();

  let imagePrompt = base.imagePrompt;
  if (cleanCustomImg) {
    imagePrompt = cleanCustomImg;
    if (!/no text|zero embedded readable text|no watermarks/i.test(imagePrompt)) {
      imagePrompt += ' Sharp static comic keyframe illustration, zero embedded readable text, no speech-bubble letters, no subtitles, no watermarks.';
    }
  }

  let videoPrompt = base.videoPrompt;
  if (cleanCustomVid) {
    videoPrompt = cleanCustomVid;
    if (!SFX_GUARD_RE.test(videoPrompt)) {
      const sfxDesc = cleanSfx || 'gentle comic motion whooshes and subtle environment foley';
      videoPrompt += ` AUDIO TRACK (FOLEY SOUND EFFECTS ONLY — MUTE ALL VOICES): Generate ONLY clean non-vocal sound effects (${sfxDesc}). STRICTLY NO human speech, NO character voices, NO dialogue, NO announcer or narrator voice, NO mumbling, NO crowd chatter, and NO vocalizations. All characters and the corner mascot keep their mouths closed in silent expressive pantomime (zero lip-sync talking).`;
    }
  } else if (cleanSfx) {
    videoPrompt = videoPrompt.replace(
      /Generate ONLY clean non-vocal sound effects \([^)]*\)\./i,
      `Generate ONLY clean non-vocal sound effects (${cleanSfx}).`,
    );
  }

  return { imagePrompt, videoPrompt };
}

function sanitizeIncomingSettings(input = {}, fallback = {}) {
  const base = { ...createDefaultSettings(), ...fallback };
  const out = { ...base };
  if (['16:9', '9:16'].includes(input.aspectRatio)) out.aspectRatio = input.aspectRatio;
  if (['frames', 'ingredients'].includes(input.videoSubMode)) out.videoSubMode = input.videoSubMode;
  if (['lite_low_priority', 'lite', 'fast', 'quality'].includes(input.videoModelTier)) out.videoModelTier = input.videoModelTier;
  if ([4, 6, 8].includes(Number(input.clipDurationSec))) out.clipDurationSec = Number(input.clipDurationSec);
  if ([1, 2, 3, 4].includes(Number(input.videoOutputCount))) out.videoOutputCount = Number(input.videoOutputCount);
  if ([1, 2, 3, 4].includes(Number(input.imageOutputCount))) out.imageOutputCount = Number(input.imageOutputCount);
  if (typeof input.imageModel === 'string' && input.imageModel.trim()) out.imageModel = input.imageModel.trim();
  if (['1080p', '1440p', '720p'].includes(input.outputResolution)) out.outputResolution = input.outputResolution;
  if (['sfx_only', 'mute', 'raw_ambient'].includes(input.veoAudioMode)) {
    out.veoAudioMode = input.veoAudioMode;
    out.keepAmbientAudio = input.veoAudioMode !== 'mute';
  } else if (typeof input.keepAmbientAudio === 'boolean') {
    out.keepAmbientAudio = input.keepAmbientAudio;
    out.veoAudioMode = input.keepAmbientAudio ? 'sfx_only' : 'mute';
  }
  if (['smart', 'preserve_video'].includes(input.syncMode)) out.syncMode = input.syncMode;
  if (typeof input.burnSubtitles === 'boolean') out.burnSubtitles = input.burnSubtitles;
  if (typeof input.attachComicRef === 'boolean') out.attachComicRef = input.attachComicRef;
  if (typeof input.attachMascotRef === 'boolean') out.attachMascotRef = input.attachMascotRef;
  if (typeof input.comicWorldStyle === 'string' && input.comicWorldStyle.trim()) out.comicWorldStyle = input.comicWorldStyle.trim();
  else if (!out.comicWorldStyle) out.comicWorldStyle = DEFAULT_COMIC_WORLD_STYLE;
  if (typeof input.mascotNarratorStyle === 'string' && input.mascotNarratorStyle.trim()) out.mascotNarratorStyle = input.mascotNarratorStyle.trim();
  else if (!out.mascotNarratorStyle) out.mascotNarratorStyle = DEFAULT_MASCOT_NARRATOR_STYLE;
  return out;
}

export function applyAiDirectorPlan(payload = {}) {
  const incomingScenes = Array.isArray(payload.scenes) ? payload.scenes : [];
  if (incomingScenes.length === 0) {
    throw Object.assign(new Error('Danh sách phân cảnh (scenes) phải là mảng có ít nhất 1 cảnh.'), { status: 400 });
  }

  const preserveCompleted = payload.preserveCompletedScenes !== false;
  const existingProject = payload.projectId ? getProject(String(payload.projectId)) : null;

  const combinedNarration = incomingScenes
    .map((s) => String(s?.narrationText ?? '').trim())
    .filter(Boolean)
    .join(' ');
  const detectedLang = combinedNarration || payload.scriptText
    ? detectTextLanguage(combinedNarration || payload.scriptText)
    : existingProject?.settings?.language || 'vi';
  const effectiveLang = normalizeLanguageCode(payload.language || payload.settings?.language || detectedLang);
  const chosenVoice = resolveVoiceByHint(
    payload.voiceId || payload.settings?.voiceId || existingProject?.settings?.voiceId,
    effectiveLang,
  );

  const mergedSettings = sanitizeIncomingSettings(
    payload.settings || {},
    existingProject?.settings || {},
  );
  mergedSettings.language = effectiveLang;
  mergedSettings.voiceId = chosenVoice.id;

  const durationSec = mergedSettings.clipDurationSec || 8;
  const oldScenes = existingProject?.scenes || [];
  let preservedCount = 0;
  const pacingWarnings = [];
  let prevContext = null;

  const nextScenes = incomingScenes.map((raw, idx) => {
    const order = idx + 1;
    const matchOld = oldScenes.find((s) => (raw.id && s.id === raw.id) || (s.order === order));
    const hasMedia = Boolean(
      preserveCompleted &&
        matchOld &&
        ((Array.isArray(matchOld.videos) && matchOld.videos.length > 0) ||
          (Array.isArray(matchOld.keyframeImages) && matchOld.keyframeImages.length > 0)),
    );
    if (hasMedia) preservedCount += 1;

    const narrationText = String(raw.narrationText ?? '').trim();
    const explicitSetting = String(raw.sceneSetting ?? '').trim();
    const explicitAction = String(raw.sceneAction ?? '').trim();
    const sfxPrompt = String(raw.sfxPrompt ?? '').trim();
    const directed = directSceneVisuals(
      {
        narrationText,
        explicitSetting,
        explicitAction,
        narratorMode: raw.narratorMode,
        narratorExpression: raw.narratorExpression,
      },
      { index: idx, totalCount: incomingScenes.length, prevContext, settings: mergedSettings },
    );
    prevContext = directed.nextContext;

    const shotType = normalizeShotType(raw.shotType) || directed.shotType;
    const shotLabel = String(raw.shotLabel || SHOT_STYLES[shotType]?.label || directed.shotLabel).trim();
    const cameraMotion = String(raw.cameraMotion || SHOT_STYLES[shotType]?.cameraMotion || directed.cameraMotion).trim();
    const narratorMode = normalizeNarratorMode(raw.narratorMode || directed.narratorMode, idx);
    const narratorSide = normalizeNarratorSide(raw.narratorSide || matchOld?.narratorSide, idx);
    const narratorExpression = normalizeExpression(raw.narratorExpression || directed.narratorExpression);

    const timing = estimateSpeechSeconds(narrationText, durationSec, effectiveLang);
    if (timing.pacingStatus === 'long') {
      pacingWarnings.push({
        order,
        estimatedSpeechSec: timing.estimatedSpeechSec,
        clipDurationSec: durationSec,
        narrationText,
      });
    }

    const scene = {
      id: matchOld?.id || (typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `scene_${crypto.randomUUID().slice(0, 8)}`),
      order,
      narrationText,
      sceneSetting: explicitSetting || directed.sceneSetting,
      sceneAction: explicitAction || directed.sceneAction,
      visualNote: explicitAction || directed.sceneAction,
      sfxPrompt,
      shotType,
      shotLabel,
      cameraMotion,
      narratorMode,
      narratorSide,
      narratorExpression,
      ...timing,
      imagePrompt: '',
      videoPrompt: '',
      keyframeImages: hasMedia ? matchOld.keyframeImages : [],
      selectedImageId: hasMedia ? matchOld.selectedImageId : null,
      videos: hasMedia ? matchOld.videos : [],
      selectedVideoIds: hasMedia ? matchOld.selectedVideoIds : [],
      status: hasMedia ? matchOld.status : 'draft',
      lastError: null,
      notice: null,
    };

    const compiled = compileAiScenePrompts(scene, mergedSettings, {
      customImagePrompt: raw.imagePrompt,
      customVideoPrompt: raw.videoPrompt,
      sfxPrompt,
    });
    scene.imagePrompt = compiled.imagePrompt;
    scene.videoPrompt = compiled.videoPrompt;
    return scene;
  });

  const derivedScriptText =
    typeof payload.scriptText === 'string' && payload.scriptText.trim()
      ? payload.scriptText.trim()
      : nextScenes.map((s) => s.narrationText).filter(Boolean).join('\n');

  let saved;
  if (existingProject) {
    saved = updateProject(existingProject.id, (p) => {
      if (typeof payload.name === 'string' && payload.name.trim()) p.name = payload.name.trim().slice(0, 120);
      p.scriptText = derivedScriptText;
      p.settings = mergedSettings;
      p.scenes = nextScenes;
      p.aiDirectorMeta = {
        source: 'antigravity',
        updatedAt: new Date().toISOString(),
        voiceReason: String(payload.voiceReason || '').trim(),
      };
      if (preservedCount === 0) p.masterOutput = null;
      return p;
    });
  } else {
    saved = createProject({
      name: String(payload.name || `Antigravity Story (${effectiveLang.toUpperCase()})`).trim().slice(0, 120),
      scriptText: derivedScriptText,
      settings: mergedSettings,
    });
    saved = updateProject(saved.id, (p) => {
      p.scenes = nextScenes;
      p.aiDirectorMeta = {
        source: 'antigravity',
        updatedAt: new Date().toISOString(),
        voiceReason: String(payload.voiceReason || '').trim(),
      };
      return p;
    });
  }

  return {
    project: saved,
    chosenVoice,
    effectiveLang,
    sceneCount: nextScenes.length,
    preservedCount,
    pacingWarnings,
  };
}

export function updateAiDirectedScenes({ projectId, settings, voiceId, language, updates = [] } = {}) {
  if (!projectId) {
    throw Object.assign(new Error('Thiếu projectId.'), { status: 400 });
  }
  const patchList = Array.isArray(updates) ? updates : [];
  let updatedCount = 0;
  let chosenVoice = null;
  let effectiveLang = null;

  const project = updateProject(String(projectId), (p) => {
    const nextLang = normalizeLanguageCode(language || settings?.language || p.settings?.language || 'vi');
    effectiveLang = nextLang;
    p.settings = sanitizeIncomingSettings(settings || {}, p.settings || {});
    p.settings.language = nextLang;
    chosenVoice = resolveVoiceByHint(voiceId || settings?.voiceId || p.settings?.voiceId, nextLang);
    p.settings.voiceId = chosenVoice.id;

    const dur = p.settings.clipDurationSec || 8;
    for (const u of patchList) {
      if (!u || typeof u !== 'object') continue;
      const target = p.scenes.find((s) => (u.sceneId && s.id === u.sceneId) || (u.id && s.id === u.id) || (Number(u.order) > 0 && s.order === Number(u.order)));
      if (!target) continue;

      if (typeof u.narrationText === 'string') target.narrationText = u.narrationText.trim();
      if (typeof u.sceneSetting === 'string') target.sceneSetting = u.sceneSetting.trim();
      if (typeof u.sceneAction === 'string') {
        target.sceneAction = u.sceneAction.trim();
        target.visualNote = target.sceneAction;
      }
      if (typeof u.sfxPrompt === 'string') target.sfxPrompt = u.sfxPrompt.trim();
      if (u.shotType && normalizeShotType(u.shotType)) {
        target.shotType = normalizeShotType(u.shotType);
        target.shotLabel = String(u.shotLabel || SHOT_STYLES[target.shotType]?.label || target.shotLabel);
        target.cameraMotion = String(u.cameraMotion || SHOT_STYLES[target.shotType]?.cameraMotion || target.cameraMotion);
      } else {
        if (typeof u.shotLabel === 'string' && u.shotLabel.trim()) target.shotLabel = u.shotLabel.trim();
        if (typeof u.cameraMotion === 'string' && u.cameraMotion.trim()) target.cameraMotion = u.cameraMotion.trim();
      }
      if (u.narratorMode && VALID_NARRATOR_MODES.includes(u.narratorMode)) target.narratorMode = u.narratorMode;
      if (u.narratorSide && ['left', 'right'].includes(u.narratorSide)) target.narratorSide = u.narratorSide;
      if (u.narratorExpression && VALID_EXPRESSIONS.includes(u.narratorExpression)) target.narratorExpression = u.narratorExpression;

      Object.assign(target, estimateSpeechSeconds(target.narrationText, dur, nextLang));

      const compiled = compileAiScenePrompts(target, p.settings, {
        customImagePrompt: u.imagePrompt,
        customVideoPrompt: u.videoPrompt,
        sfxPrompt: target.sfxPrompt,
      });
      target.imagePrompt = compiled.imagePrompt;
      target.videoPrompt = compiled.videoPrompt;
      updatedCount += 1;
    }

    p.aiDirectorMeta = {
      source: 'antigravity',
      updatedAt: new Date().toISOString(),
    };
    return p;
  });

  return {
    project,
    chosenVoice,
    effectiveLang,
    updatedCount,
  };
}

function resolveBridgePaths() {
  const home = os.homedir();
  const configDir = path.join(home, '.gemini', 'config');
  const mcpConfigPath = path.join(configDir, 'mcp_config.json');
  const skillDir = path.join(configDir, 'skills', 'comic-story-director');
  const skillDestPath = path.join(skillDir, 'SKILL.md');
  const skillSrcPath = path.join(APP_ROOT, 'antigravity-skill', 'SKILL.md');
  const mcpScriptPath = path.join(APP_ROOT, 'src', 'mcp', 'comic-studio-mcp.mjs');
  return { configDir, mcpConfigPath, skillDir, skillDestPath, skillSrcPath, mcpScriptPath };
}

function resolveRunnerExecutable() {
  if (process.versions?.electron && process.execPath && fs.existsSync(process.execPath)) {
    return { command: process.execPath, needsElectronNodeFlag: true };
  }
  const bundledElectron = path.join(APP_ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
  if (fs.existsSync(bundledElectron)) {
    return { command: bundledElectron, needsElectronNodeFlag: true };
  }
  return { command: process.execPath || 'node', needsElectronNodeFlag: false };
}

export function getAntigravityBridgeStatus() {
  const { mcpConfigPath, skillDestPath, mcpScriptPath } = resolveBridgePaths();
  let mcpConfigured = false;
  let mcpEntry = null;
  let configError = null;
  if (fs.existsSync(mcpConfigPath)) {
    try {
      const raw = fs.readFileSync(mcpConfigPath, 'utf8').replace(/^\uFEFF/, '').trim();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.mcpServers?.['comic-story-studio']) {
          mcpConfigured = true;
          mcpEntry = parsed.mcpServers['comic-story-studio'];
        }
      }
    } catch (err) {
      configError = err.message;
    }
  }
  const skillInstalled = fs.existsSync(skillDestPath);
  const mcpScriptExists = fs.existsSync(mcpScriptPath);
  return {
    connected: Boolean(mcpConfigured && skillInstalled && mcpScriptExists),
    mcpConfigured,
    skillInstalled,
    mcpScriptExists,
    mcpConfigPath,
    skillDestPath,
    mcpScriptPath,
    dataDir: DATA_ROOT,
    mcpEntry,
    configError,
  };
}

export function installAntigravityBridge({ serverOrigin = 'http://127.0.0.1:3200' } = {}) {
  const { configDir, mcpConfigPath, skillDir, skillDestPath, skillSrcPath, mcpScriptPath } = resolveBridgePaths();
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(skillDir, { recursive: true });

  let existing = {};
  if (fs.existsSync(mcpConfigPath)) {
    const raw = fs.readFileSync(mcpConfigPath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (raw) {
      existing = JSON.parse(raw);
    }
  }
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) existing = {};
  if (!existing.mcpServers || typeof existing.mcpServers !== 'object' || Array.isArray(existing.mcpServers)) {
    existing.mcpServers = {};
  }

  const runner = resolveRunnerExecutable();
  const env = {
    COMIC_STUDIO_DATA_DIR: DATA_ROOT,
    COMIC_STUDIO_ORIGIN: String(serverOrigin || 'http://127.0.0.1:3200'),
  };
  if (runner.needsElectronNodeFlag) env.ELECTRON_RUN_AS_NODE = '1';

  existing.mcpServers['comic-story-studio'] = {
    command: runner.command,
    args: [mcpScriptPath],
    env,
  };

  fs.writeFileSync(mcpConfigPath, JSON.stringify(existing, null, 2) + '\n', 'utf8');

  if (fs.existsSync(skillSrcPath)) {
    fs.copyFileSync(skillSrcPath, skillDestPath);
  }

  return getAntigravityBridgeStatus();
}
