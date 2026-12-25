import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_ADAM_VOICE,
  normalizeLanguageCode,
  resolveVoiceForLanguage,
  synthesizeSpeechToFile,
} from '../voice/adam-tts.mjs';
import { detectTextLanguage } from './script-planner.mjs';
import { translateTextsBatch } from './translator.mjs';
import { probeMedia, resolveMediaBinaries, runCommandBin } from './media-tools.mjs';
import { getDriveFreeInfo, getMediaStorageRoot, resolveProjectFilePath, resolveSceneMediaPath } from './story-store.mjs';

export function buildAtempoChain(tempo) {
  let t = Number(tempo);
  if (!Number.isFinite(t) || t <= 0) return 'atempo=1.0';
  const filters = [];
  while (t > 2.0) {
    filters.push('atempo=2.0');
    t /= 2.0;
  }
  while (t < 0.5) {
    filters.push('atempo=0.5');
    t /= 0.5;
  }
  filters.push(`atempo=${t.toFixed(6)}`);
  return filters.join(',');
}

function formatSrtTime(totalSeconds) {
  const msTotal = Math.round(Math.max(0, totalSeconds) * 1000);
  const hours = Math.floor(msTotal / 3_600_000);
  const minutes = Math.floor((msTotal % 3_600_000) / 60_000);
  const seconds = Math.floor((msTotal % 60_000) / 1000);
  const ms = msTotal % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

const escapeConcatPath = (fp) => fp.replace(/\\/g, '/').replace(/'/g, "'\\''");
const escapeSubtitlesPath = (fp) => fp.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");

export const NARRATION_STYLES = {
  news_broadcast: {
    id: 'news_broadcast',
    label: 'Bản tin Thời sự / Điều tra cuốn hút',
    baseRate: 1.10,
    hookRate: 1.07,
    emphasisRate: 1.06,
    fastRate: 1.14,
    closingRate: 1.04,
    leadIn: 0.035,
    fastLeadIn: 0.025,
    emphasisLeadIn: 0.05,
    tailPad: 0.095,
    fastTailPad: 0.07,
    emphasisTailPad: 0.20,
    hookTailPad: 0.16,
    closingTailPad: 0.18,
    trimInternalSilence: { stopDuration: 0.26, stopSilence: 0.13, thresholdDb: -38 },
    broadcastMaster: { lufs: -15, tp: -1.5, lra: 7, chestGainDb: 2.0, presenceGainDb: 2.6, compRatio: 3.0, compMakeup: 2.5 },
  },
  fast_viral: {
    id: 'fast_viral',
    label: 'Nhịp nhanh Viral / Reels / Shorts',
    baseRate: 1.16,
    hookRate: 1.13,
    emphasisRate: 1.12,
    fastRate: 1.20,
    closingRate: 1.10,
    leadIn: 0.02,
    fastLeadIn: 0.015,
    emphasisLeadIn: 0.035,
    tailPad: 0.06,
    fastTailPad: 0.045,
    emphasisTailPad: 0.14,
    hookTailPad: 0.12,
    closingTailPad: 0.14,
    trimInternalSilence: { stopDuration: 0.20, stopSilence: 0.09, thresholdDb: -38 },
    broadcastMaster: { lufs: -14, tp: -1.5, lra: 6, chestGainDb: 1.8, presenceGainDb: 3.0, compRatio: 3.4, compMakeup: 3.0 },
  },
  calm_story: {
    id: 'calm_story',
    label: 'Kể chuyện trầm ấm / Tài liệu',
    baseRate: 1.01,
    hookRate: 1.00,
    emphasisRate: 0.99,
    fastRate: 1.04,
    closingRate: 0.98,
    leadIn: 0.06,
    fastLeadIn: 0.05,
    emphasisLeadIn: 0.07,
    tailPad: 0.17,
    fastTailPad: 0.14,
    emphasisTailPad: 0.24,
    hookTailPad: 0.20,
    closingTailPad: 0.22,
    trimInternalSilence: { stopDuration: 0.45, stopSilence: 0.24, thresholdDb: -40 },
    broadcastMaster: { lufs: -16, tp: -1.5, lra: 8, chestGainDb: 2.2, presenceGainDb: 1.8, compRatio: 2.4, compMakeup: 2.0 },
  },
  raw_standard: {
    id: 'raw_standard',
    label: 'Nguyên bản TTS',
    baseRate: 1.0,
    hookRate: 1.0,
    emphasisRate: 1.0,
    fastRate: 1.0,
    closingRate: 1.0,
    leadIn: 0.06,
    fastLeadIn: 0.06,
    emphasisLeadIn: 0.06,
    tailPad: 0.14,
    fastTailPad: 0.14,
    emphasisTailPad: 0.14,
    hookTailPad: 0.14,
    closingTailPad: 0.14,
    trimInternalSilence: null,
    broadcastMaster: null,
  },
};

export function resolveNarrationProfile(styleId) {
  const key = String(styleId || 'news_broadcast').trim().toLowerCase();
  return NARRATION_STYLES[key] || NARRATION_STYLES.news_broadcast;
}

const TWIST_START_RE = /^(?:하지만|그런데|그러나|사실|충격|그런데도|하지만요|Nhưng|Hóa ra|Thế nhưng|Tuy nhiên|However|But|Yet|Suddenly)/iu;
const EMPHASIS_END_RE = /[?!？！…]\s*$|\.\.\.\s*$/;

export function analyzeSceneRhythm({ text = '', sceneIndex = 0, totalScenes = 1, profile = NARRATION_STYLES.news_broadcast }) {
  const clean = String(text || '').trim();
  if (sceneIndex <= 1) {
    return { targetVoiceRate: profile.hookRate, leadIn: profile.leadIn, tailPad: profile.hookTailPad, beatType: 'hook' };
  }
  if (totalScenes > 2 && sceneIndex === totalScenes - 1) {
    return { targetVoiceRate: profile.closingRate, leadIn: profile.leadIn, tailPad: profile.closingTailPad, beatType: 'closing' };
  }
  if (EMPHASIS_END_RE.test(clean) || TWIST_START_RE.test(clean)) {
    return { targetVoiceRate: profile.emphasisRate, leadIn: profile.emphasisLeadIn, tailPad: profile.emphasisTailPad, beatType: 'emphasis' };
  }
  const clauseCount = clean.split(/[,、，;；.!?。！？]+/).filter((part) => part.trim()).length;
  if (clean.length > 0 && clean.length <= 42 && (clauseCount >= 2 || clean.length <= 32)) {
    return { targetVoiceRate: profile.fastRate, leadIn: profile.fastLeadIn, tailPad: profile.fastTailPad, beatType: 'fast_drive' };
  }
  return { targetVoiceRate: profile.baseRate, leadIn: profile.leadIn, tailPad: profile.tailPad, beatType: 'flow' };
}

export function computeSceneSyncPlan({
  originalVideoSec,
  rawAudioSec,
  syncMode = 'smart',
  targetVoiceRate = 1.0,
  minVoiceRate = 0.92,
  maxVoiceRate = 1.2,
  maxVideoSpeedup = 1.25,
  leadIn = 0.08,
  tailPad = 0.18,
}) {
  const V = Math.max(0.5, Number(originalVideoSec) || 0);
  const A = Math.max(0, Number(rawAudioSec) || 0);
  const margin = leadIn + tailPad;

  if (A <= 0.05) {
    return {
      originalVideoSec: V,
      rawAudioSec: 0,
      voiceRate: 1.0,
      adjustedAudioSec: 0,
      finalSceneSec: V,
      videoStretch: 1.0,
      leadIn,
      tailPad,
      status: 'silent',
    };
  }

  const windowSec = Math.max(0.4, V - margin);
  const minStretch = 1 / Math.max(1.0, Number(maxVideoSpeedup) || 1.25);
  const effectiveBaseRate = Math.max(minVoiceRate, Math.min(1.25, Number(targetVoiceRate) || 1.0));
  const effectiveMaxRate = Math.max(maxVoiceRate, Math.min(1.32, effectiveBaseRate + 0.14));
  const targetAdjusted = A / effectiveBaseRate;

  let voiceRate = effectiveBaseRate;
  let finalSceneSec = V;
  let videoStretch = 1.0;
  let status = 'natural_fit';

  if (targetAdjusted + margin <= V) {
    if (syncMode === 'smart') {
      // Natural dynamic voice speed (keep very short lines slightly relaxed without dragging)
      voiceRate = A < 2.2 && effectiveBaseRate <= 1.02 ? Math.max(minVoiceRate, 0.96) : effectiveBaseRate;
      const adjusted = A / voiceRate;
      // Cut cleanly right after narration finishes (+leadIn/+tailPad margin) so ZERO dead air remains
      finalSceneSec = Math.min(V, Math.max(1.6, adjusted + margin));
      // Speed up video gently (at most maxVideoSpeedup, e.g. 1.25x) and trim any extra tail cleanly
      const idealStretch = finalSceneSec / V;
      videoStretch = Math.max(minStretch, idealStretch);
      status = idealStretch < minStretch ? 'trimmed_and_paced' : 'tightened_video';
    } else {
      voiceRate = effectiveBaseRate;
      finalSceneSec = V;
      videoStretch = 1.0;
      status = 'padded_silence';
    }
  } else if (syncMode === 'preserve_video') {
    voiceRate = Math.min(1.45, Math.max(effectiveBaseRate, A / windowSec));
    finalSceneSec = V;
    videoStretch = 1.0;
    status = voiceRate > effectiveMaxRate ? 'voice_accelerated_fixed_video' : 'voice_matched_fixed_video';
  } else {
    voiceRate = Math.max(effectiveBaseRate, Math.min(effectiveMaxRate, A / windowSec));
    const adjusted = A / voiceRate;
    finalSceneSec = Math.max(V, adjusted + margin);
    videoStretch = finalSceneSec / V;
    status = finalSceneSec > V ? 'video_stretched_smooth' : 'voice_matched';
  }

  return {
    originalVideoSec: Math.round(V * 1000) / 1000,
    rawAudioSec: Math.round(A * 1000) / 1000,
    voiceRate: Math.round(voiceRate * 1000) / 1000,
    adjustedAudioSec: Math.round((A / voiceRate) * 1000) / 1000,
    finalSceneSec: Math.round(finalSceneSec * 1000) / 1000,
    videoStretch: Math.round(videoStretch * 1000) / 1000,
    leadIn,
    tailPad,
    status,
  };
}

async function prepareSceneNarrationAudio({ inputPath, outWavPath, profile, signal, tempDir }) {
  if (!inputPath || !fs.existsSync(inputPath)) return null;
  if (!profile?.trimInternalSilence && !profile?.broadcastMaster) {
    return null;
  }
  const { ffmpeg } = resolveMediaBinaries();
  const filters = [
    'aformat=sample_rates=44100:channel_layouts=stereo',
    'asetpts=N/SR/TB',
  ];
  if (profile.trimInternalSilence) {
    const { stopDuration, stopSilence, thresholdDb } = profile.trimInternalSilence;
    filters.push(
      `silenceremove=stop_periods=-1:stop_duration=${stopDuration}:stop_threshold=${thresholdDb}dB:stop_silence=${stopSilence}`,
      'asetpts=N/SR/TB',
    );
  }
  if (profile.broadcastMaster) {
    const { lufs, tp, lra, chestGainDb, presenceGainDb, compRatio, compMakeup } = profile.broadcastMaster;
    filters.push(
      'highpass=f=85',
      `equalizer=f=185:t=q:w=1.2:g=${chestGainDb}`,
      `equalizer=f=3200:t=q:w=1.1:g=${presenceGainDb}`,
      `acompressor=threshold=-20dB:ratio=${compRatio}:attack=8:release=110:makeup=${compMakeup}`,
      `loudnorm=I=${lufs}:TP=${tp}:LRA=${lra}`,
      'aresample=44100',
      'asetpts=N/SR/TB',
    );
  }
  try {
    await runCommandBin(
      ffmpeg,
      [
        '-v', 'error', '-nostdin', '-y',
        '-i', inputPath,
        '-af', filters.join(','),
        '-ar', '44100', '-ac', '2',
        '-c:a', 'pcm_s16le',
        outWavPath,
      ],
      { signal, timeoutMs: 60_000, tempDir },
    );
    const info = await probeMedia(outWavPath, signal);
    if (info.hasAudio && info.duration >= 0.2) {
      return { path: outWavPath, duration: info.duration };
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }
  return null;
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await worker(items[idx], idx);
      }
    }),
  );
  return results;
}

export function resolveOutputDimensions(aspectRatio = '16:9', resolutionTier = '1080p') {
  const isVertical = aspectRatio === '9:16';
  const raw = String(resolutionTier || '1080p').toLowerCase().trim();
  if (raw === '1440p' || raw === '2k') {
    return {
      tier: '1440p',
      label: '2K 1440p',
      width: isVertical ? 1440 : 2560,
      height: isVertical ? 2560 : 1440,
      sharpen: true,
      crf: '17',
    };
  }
  if (raw === '720p' || raw === 'hd') {
    return {
      tier: '720p',
      label: 'HD 720p',
      width: isVertical ? 720 : 1280,
      height: isVertical ? 1280 : 720,
      sharpen: false,
      crf: '20',
    };
  }
  return {
    tier: '1080p',
    label: 'Full HD 1080p',
    width: isVertical ? 1080 : 1920,
    height: isVertical ? 1920 : 1080,
    sharpen: true,
    crf: '17',
  };
}

export function buildComicVideoFilter({ width, height, sharpen = true, videoStretch = null, includeFps = true }) {
  const filters = [];
  if (sharpen) {
    // Remove 720p H.264 mosquito noise around black comic ink outlines before scaling
    filters.push('hqdn3d=1.2:1.0:2.0:1.5');
    filters.push(`scale=${width}:${height}:flags=lanczos+accurate_rnd+full_chroma_int:force_original_aspect_ratio=decrease`);
    filters.push(`pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`);
    // AMD FidelityFX Contrast Adaptive Sharpening + tight 3x3 micro-stroke sharpen for crisp hand-drawn linework
    filters.push('cas=0.65');
    filters.push('unsharp=3:3:0.45:3:3:0.0');
  } else {
    filters.push(`scale=${width}:${height}:flags=lanczos:force_original_aspect_ratio=decrease`);
    filters.push(`pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`);
  }
  filters.push('setsar=1');
  if (videoStretch !== null && Number.isFinite(Number(videoStretch))) {
    filters.push(`setpts=${Number(videoStretch).toFixed(6)}*PTS`);
  }
  if (includeFps) filters.push('fps=30');
  filters.push('format=yuv420p');
  return filters.join(',');
}

export function resolveVeoAudioMode(syncOptions = {}, projectSettings = {}) {
  const explicit = String(syncOptions.veoAudioMode || '').toLowerCase().trim();
  if (['sfx_only', 'mute', 'raw_ambient'].includes(explicit)) return explicit;
  if (typeof syncOptions.keepAmbientAudio === 'boolean') {
    return syncOptions.keepAmbientAudio ? 'sfx_only' : 'mute';
  }
  const projExplicit = String(projectSettings.veoAudioMode || '').toLowerCase().trim();
  if (['sfx_only', 'mute', 'raw_ambient'].includes(projExplicit)) return projExplicit;
  if (typeof projectSettings.keepAmbientAudio === 'boolean') {
    return projectSettings.keepAmbientAudio ? 'sfx_only' : 'mute';
  }
  return 'sfx_only';
}

function buildVeoSfxFilterChain(stretchRatio, veoAudioMode, targetSec) {
  const ratio = Number(stretchRatio) || 1;
  const base = [
    'aformat=sample_rates=44100:channel_layouts=stereo',
    'asetpts=N/SR/TB',
    ...(Math.abs(ratio - 1) > 0.005 ? [buildAtempoChain(ratio), 'asetpts=N/SR/TB'] : []),
  ];
  if (veoAudioMode === 'sfx_only') {
    // Suppress center-panned human speech (Mid) while preserving stereo SFX/foley (Side),
    // carve out vocal formant frequencies (520–2550 Hz), keep crisp transient sparkle
    base.push(
      'stereotools=mlev=0.22:slev=1.18',
      'highpass=f=85',
      'equalizer=f=520:t=q:w=1.0:g=-11',
      'equalizer=f=1380:t=q:w=1.05:g=-13',
      'equalizer=f=2550:t=q:w=1.15:g=-11',
      'treble=g=3.5:f=4200',
      'volume=0.28',
    );
  } else {
    base.push('volume=0.12');
  }
  base.push('apad', `atrim=0:${targetSec.toFixed(3)}`, 'asetpts=N/SR/TB');
  return base.join(',');
}

async function concatRawSceneClips(clipPaths, outPath, width, height, signal, { keepAudio = false, sharpen = false, crf = '17', tempDir } = {}) {
  if (clipPaths.length === 1) return clipPaths[0];
  const { ffmpeg } = resolveMediaBinaries();
  const tmpDir = path.dirname(outPath);
  const normFiles = [];
  const scaleFilters = buildComicVideoFilter({ width, height, sharpen, includeFps: true });
  for (let i = 0; i < clipPaths.length; i++) {
    const info = await probeMedia(clipPaths[i], signal);
    const segOut = path.join(tmpDir, `pre_norm_${i}.mp4`);
    const useSourceAudio = Boolean(keepAudio && info.hasAudio);
    const args = ['-v', 'error', '-nostdin', '-y', '-i', clipPaths[i]];
    if (!useSourceAudio) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
    args.push(
      '-vf',
      scaleFilters,
      '-map', '0:v:0',
      '-map', useSourceAudio ? '0:a:0' : '1:a:0',
      '-shortest',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', crf,
      '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
      segOut,
    );
    await runCommandBin(ffmpeg, args, { signal, tempDir });
    normFiles.push(segOut);
  }
  const listFile = path.join(tmpDir, 'pre_concat.txt');
  fs.writeFileSync(listFile, normFiles.map((f) => `file '${escapeConcatPath(f)}'`).join('\n'), 'utf8');
  await runCommandBin(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', outPath], { signal, tempDir });
  return outPath;
}

function moveFileSafe(srcPath, dstPath) {
  try {
    fs.renameSync(srcPath, dstPath);
  } catch (err) {
    if (err?.code === 'EXDEV') {
      fs.copyFileSync(srcPath, dstPath);
      fs.unlinkSync(srcPath);
    } else {
      throw err;
    }
  }
}

export async function assembleStoryMasterVideo({
  project,
  paths,
  voiceConfig = DEFAULT_ADAM_VOICE,
  syncOptions = {},
  onProgress,
  signal,
}) {
  const { ffmpeg } = resolveMediaBinaries();
  const aspectRatio = project.settings?.aspectRatio === '9:16' ? '9:16' : '16:9';
  const resSpec = resolveOutputDimensions(
    aspectRatio,
    syncOptions.outputResolution || project.settings?.outputResolution || '1080p',
  );
  const { width, height } = resSpec;

  const selectedScenes = (project.scenes || [])
    .slice()
    .sort((a, b) => (a.order || 0) - (b.order || 0))
    .map((scene) => ({
      scene,
      selectedClips: (scene.selectedVideoIds || [])
        .map((vid) => (scene.videos || []).find((v) => v.id === vid))
        .map((v) => {
          if (!v) return null;
          const resolvedPath = resolveSceneMediaPath(project.id, 'videos', v);
          return resolvedPath ? { ...v, filePath: resolvedPath } : null;
        })
        .filter(Boolean),
    }))
    .filter((entry) => entry.selectedClips.length > 0);

  if (selectedScenes.length === 0) {
    throw new Error('Bạn chưa chọn video con nào để ghép.');
  }

  const rawLines = selectedScenes.map(({ scene }) => String(scene.narrationText || '').trim());
  const combinedNarration = rawLines.join(' ').trim();
  const detectedLang = combinedNarration ? detectTextLanguage(combinedNarration) : null;
  // ALWAYS honor the user's selected target language (never override back to script source language!)
  const effectiveLang = normalizeLanguageCode(syncOptions.language || project.settings?.language || detectedLang || 'vi');
  const chosenVoice = resolveVoiceForLanguage(voiceConfig?.id || project.settings?.voiceId, effectiveLang);

  fs.mkdirSync(paths.audio, { recursive: true });
  fs.mkdirSync(paths.exports, { recursive: true });
  const tempBase = paths.tempAssembleRoot || path.join(getMediaStorageRoot(), 'temp_assemble');
  fs.mkdirSync(tempBase, { recursive: true });
  const freeCheck = getDriveFreeInfo(tempBase);
  if (freeCheck.freeBytes !== null && freeCheck.freeBytes < 500 * 1024 * 1024) {
    const freeMb = Math.round(freeCheck.freeBytes / (1024 * 1024));
    throw new Error(`Ổ đĩa ghép video tạm (${tempBase}) chỉ còn ${freeMb} MB trống (cần tối thiểu 500 MB). Hãy chuyển sang ổ D hoặc dọn dung lượng.`);
  }
  const workDir = fs.mkdtempSync(path.join(tempBase, 'assemble-'));

  const syncMode = syncOptions.syncMode || project.settings?.syncMode || 'smart';
  const profile = resolveNarrationProfile(syncOptions.narrationStyle || project.settings?.narrationStyle || 'news_broadcast');
  const minVoiceRate = Number(syncOptions.minVoiceRate ?? project.settings?.minVoiceRate ?? 0.92);
  const maxVoiceRate = Number(syncOptions.maxVoiceRate ?? project.settings?.maxVoiceRate ?? 1.2);
  const maxVideoSpeedup = Number(syncOptions.maxVideoSpeedup ?? project.settings?.maxVideoSpeedup ?? 1.25);
  const veoAudioMode = resolveVeoAudioMode(syncOptions, project.settings || {});
  const keepAmbientAudio = veoAudioMode !== 'mute';
  const burnSubtitles = Boolean(syncOptions.burnSubtitles ?? project.settings?.burnSubtitles ?? false);
  const autoTranslate = syncOptions.autoTranslate !== false;

  try {
    let spokenLines = rawLines;
    const needsTranslation = autoTranslate && rawLines.some((line) => line && detectTextLanguage(line) !== effectiveLang);
    if (needsTranslation) {
      onProgress?.({
        step: 'translate',
        progress: 4,
        message: `Đang tự động dịch lời dẫn & phụ đề sang ${effectiveLang.toUpperCase()}...`,
      });
      spokenLines = await translateTextsBatch(rawLines, effectiveLang, { cacheDir: paths.audio, signal });
    }

    let ttsDone = 0;
    const ttsResults = await runWithConcurrency(selectedScenes, 2, async ({ scene }, idx) => {
      const text = String(spokenLines[idx] || '').trim();
      if (!text) {
        ttsDone++;
        return { path: null, duration: 0, text: '' };
      }
      onProgress?.({
        step: 'tts',
        progress: 5 + Math.round((ttsDone / selectedScenes.length) * 30),
        message: `Đang tạo giọng đọc ${chosenVoice.name} cho Cảnh ${scene.order} (${ttsDone + 1}/${selectedScenes.length})...`,
      });
      const res = await synthesizeSpeechToFile({
        text,
        voiceConfig: chosenVoice,
        rate: 1.0,
        cacheDir: paths.audio,
        trimSilence: true,
        signal,
        onRetry: ({ waitSec, proactive, attempt, maxAttempts }) => {
          const msg = proactive
            ? `Đang tạm nghỉ ${waitSec}s giải nhiệt luồng ElevenLabs sau 50 cảnh liên tiếp (đã xong ${ttsDone}/${selectedScenes.length} cảnh)...`
            : `Máy chủ giọng đọc ElevenLabs tạm giới hạn tốc độ (shark block) — tự nghỉ ${waitSec}s rồi tạo tiếp Cảnh ${scene.order} (thử lại ${attempt}/${maxAttempts}, đã lưu ${ttsDone}/${selectedScenes.length} cảnh)...`;
          onProgress?.({
            step: 'tts_cooldown',
            progress: 5 + Math.round((ttsDone / selectedScenes.length) * 30),
            message: msg,
          });
        },
      });
      ttsDone++;
      onProgress?.({
        step: 'tts',
        progress: 5 + Math.round((ttsDone / selectedScenes.length) * 30),
        message: `Đã xong giọng đọc Cảnh ${scene.order} (${ttsDone}/${selectedScenes.length}) — ${res.duration.toFixed(1)}s`,
      });
      return { ...res, text };
    });

    const encodeConcurrency = Math.min(3, Math.max(1, Math.floor((os.cpus()?.length || 4) / 4)));
    let alignDone = 0;
    const renderedSegments = await runWithConcurrency(selectedScenes, encodeConcurrency, async ({ scene, selectedClips }, i) => {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const tts = ttsResults[i];

      onProgress?.({
        step: 'align',
        progress: 35 + Math.round(((alignDone + 0.15) / selectedScenes.length) * 50),
        message: `Đang căn nhịp & dựng ${resSpec.label} Cảnh ${scene.order} (${alignDone + 1}/${selectedScenes.length} · ${encodeConcurrency} luồng)...`,
      });

      const sceneDir = path.join(workDir, `scene_${String(i + 1).padStart(4, '0')}`);
      fs.mkdirSync(sceneDir, { recursive: true });
      try {
        const rawSceneVideo = await concatRawSceneClips(
          selectedClips.map((c) => c.filePath),
          path.join(sceneDir, 'raw_scene.mp4'),
          width,
          height,
          signal,
          { keepAudio: keepAmbientAudio, sharpen: resSpec.sharpen, crf: resSpec.crf, tempDir: workDir },
        );
        const videoInfo = await probeMedia(rawSceneVideo, signal);
        const rhythm = analyzeSceneRhythm({
          text: tts.text,
          sceneIndex: i,
          totalScenes: selectedScenes.length,
          profile,
        });

        let voiceInputPath = tts.path;
        let voiceRawDuration = tts.duration;
        if (tts.path && tts.duration > 0.05) {
          const prepared = await prepareSceneNarrationAudio({
            inputPath: tts.path,
            outWavPath: path.join(sceneDir, 'vo_ready.wav'),
            profile,
            signal,
            tempDir: workDir,
          });
          if (prepared) {
            voiceInputPath = prepared.path;
            voiceRawDuration = prepared.duration;
          }
        }

        const syncPlan = computeSceneSyncPlan({
          originalVideoSec: videoInfo.duration,
          rawAudioSec: voiceRawDuration,
          syncMode,
          targetVoiceRate: rhythm.targetVoiceRate,
          minVoiceRate,
          maxVoiceRate,
          maxVideoSpeedup,
          leadIn: rhythm.leadIn,
          tailPad: rhythm.tailPad,
        });

        const segPath = path.join(workDir, `segment_${String(i + 1).padStart(4, '0')}.mp4`);
        const vf = buildComicVideoFilter({
          width,
          height,
          sharpen: resSpec.sharpen,
          videoStretch: syncPlan.videoStretch,
          includeFps: true,
        });

        const delayMs = Math.round(syncPlan.leadIn * 1000);
        const fadeOutStart = Math.max(0.05, syncPlan.finalSceneSec - 0.025).toFixed(3);
        const encodeSegment = async (useAmbient) => {
          const args = ['-v', 'error', '-nostdin', '-y', '-i', rawSceneVideo];
          if (voiceInputPath && voiceRawDuration > 0.05) {
            args.push('-i', voiceInputPath);
            const voiceFilters = [
              'aformat=sample_rates=44100:channel_layouts=stereo',
              'asetpts=N/SR/TB',
            ];
            if (Math.abs(syncPlan.voiceRate - 1.0) > 0.005) {
              voiceFilters.push(buildAtempoChain(syncPlan.voiceRate), 'asetpts=N/SR/TB');
            }
            if (delayMs > 0) voiceFilters.push(`adelay=${delayMs}|${delayMs}`);
            voiceFilters.push('apad', `atrim=0:${syncPlan.finalSceneSec.toFixed(3)}`, 'asetpts=N/SR/TB');

            if (useAmbient && videoInfo.hasAudio) {
              const sfxChain = buildVeoSfxFilterChain(1 / syncPlan.videoStretch, veoAudioMode, syncPlan.finalSceneSec);
              const fc =
                `[0:v]${vf}[v];` +
                `[1:a]${voiceFilters.join(',')},afade=t=in:st=0:d=0.012,afade=t=out:st=${fadeOutStart}:d=0.025,asplit=2[vo_main][vo_sc];` +
                `[0:a]${sfxChain}[sfx_raw];` +
                `[sfx_raw][vo_sc]sidechaincompress=threshold=0.022:ratio=7:attack=12:release=260[sfx_duck];` +
                `[vo_main][sfx_duck]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,atrim=0:${syncPlan.finalSceneSec.toFixed(3)},asetpts=N/SR/TB[a]`;
              args.push('-filter_complex', fc, '-map', '[v]', '-map', '[a]');
            } else {
              // Pure TTS narration track: completely discard Veo 3's [0:a] audio stream!
              const fc =
                `[0:v]${vf}[v];` +
                `[1:a]${voiceFilters.join(',')},afade=t=in:st=0:d=0.012,afade=t=out:st=${fadeOutStart}:d=0.025[a]`;
              args.push('-filter_complex', fc, '-map', '[v]', '-map', '[a]');
            }
          } else if (useAmbient && videoInfo.hasAudio) {
            const sfxChain = buildVeoSfxFilterChain(1 / syncPlan.videoStretch, veoAudioMode, syncPlan.finalSceneSec);
            const fc = `[0:v]${vf}[v];[0:a]${sfxChain}[a]`;
            args.push('-filter_complex', fc, '-map', '[v]', '-map', '[a]');
          } else {
            args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
            args.push('-vf', vf, '-map', '0:v:0', '-map', '1:a:0');
          }

          args.push(
            '-t', syncPlan.finalSceneSec.toFixed(3),
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', resSpec.crf,
            '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2',
            '-movflags', '+faststart',
            segPath,
          );
          await runCommandBin(ffmpeg, args, { signal, tempDir: workDir });
        };

        await encodeSegment(keepAmbientAudio);
        let segInfo = await probeMedia(segPath, signal);
        let actualSec = segInfo.videoDuration || segInfo.duration || syncPlan.finalSceneSec;

        // Per-segment audio integrity guard: never accept a dropped/silent audio stream
        if (voiceInputPath && voiceRawDuration > 0.05 && (!segInfo.hasAudio || segInfo.audioDuration < Math.max(0.4, actualSec - 0.8))) {
          await encodeSegment(false);
          segInfo = await probeMedia(segPath, signal);
          actualSec = segInfo.videoDuration || segInfo.duration || syncPlan.finalSceneSec;
        }

        alignDone += 1;
        onProgress?.({
          step: 'align',
          progress: 35 + Math.round((alignDone / selectedScenes.length) * 50),
          message: `Đã dựng xong ${alignDone}/${selectedScenes.length} cảnh ${resSpec.label}...`,
        });

        return {
          segPath,
          actualSec,
          scene,
          tts,
          selectedClips,
          syncPlan,
          beatType: rhythm.beatType,
        };
      } finally {
        try {
          fs.rmSync(sceneDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    });

    const segmentFiles = [];
    const sceneTimings = [];
    const srtBlocks = [];
    let runningStartSec = 0;

    for (let i = 0; i < renderedSegments.length; i++) {
      const { segPath, actualSec, scene, tts, selectedClips, syncPlan, beatType } = renderedSegments[i];
      segmentFiles.push(segPath);
      const startSec = Math.round(runningStartSec * 1000) / 1000;
      const endSec = Math.round((runningStartSec + actualSec) * 1000) / 1000;
      runningStartSec += actualSec;

      sceneTimings.push({
        sceneId: scene.id,
        order: scene.order,
        narrationText: tts.text || '',
        clipCount: selectedClips.length,
        originalVideoSec: syncPlan.originalVideoSec,
        rawAudioSec: syncPlan.rawAudioSec,
        appliedVoiceRate: syncPlan.voiceRate,
        adjustedAudioSec: syncPlan.adjustedAudioSec,
        videoStretch: syncPlan.videoStretch,
        finalSceneSec: Math.round(actualSec * 1000) / 1000,
        startSec,
        endSec,
        beatType,
        status: syncPlan.status,
      });

      if (tts.text) {
        srtBlocks.push(
          `${srtBlocks.length + 1}\n` +
            `${formatSrtTime(startSec + syncPlan.leadIn)} --> ${formatSrtTime(Math.max(startSec + syncPlan.leadIn + 0.5, endSec - 0.08))}\n` +
            `${tts.text}\n`,
        );
      }
    }

    onProgress?.({ step: 'concat', progress: 88, message: 'Đang ghép nối thành 1 video lớn hoàn chỉnh...' });
    const ts = Date.now();
    const listFile = path.join(workDir, 'master_concat.txt');
    fs.writeFileSync(listFile, segmentFiles.map((f) => `file '${escapeConcatPath(f)}'`).join('\n'), 'utf8');

    const rawMasterPath = path.join(workDir, `story_master_raw_${ts}.mp4`);
    await runCommandBin(
      ffmpeg,
      [
        '-v', 'error', '-nostdin', '-y',
        '-f', 'concat', '-safe', '0', '-i', listFile,
        '-c:v', 'copy',
        '-af', 'aresample=async=1:first_pts=0',
        '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2',
        '-movflags', '+faststart',
        rawMasterPath,
      ],
      { signal, timeoutMs: 1_200_000, tempDir: workDir },
    );

    const srtFile = `subtitles_${ts}.srt`;
    const srtPath = path.join(paths.exports, srtFile);
    fs.writeFileSync(srtPath, srtBlocks.join('\n'), 'utf8');

    const masterVideoFile = `story_master_${ts}.mp4`;
    const masterVideoPath = path.join(paths.exports, masterVideoFile);

    if (burnSubtitles && srtBlocks.length > 0) {
      onProgress?.({ step: 'subtitles', progress: 93, message: 'Đang chèn phụ đề vào video lớn...' });
      const localSrtName = 'burn_subs.srt';
      fs.copyFileSync(srtPath, path.join(workDir, localSrtName));
      const subFont =
        effectiveLang === 'ko'
          ? 'Malgun Gothic'
          : effectiveLang === 'ja'
            ? 'Yu Gothic UI'
            : 'Arial';
      await runCommandBin(
        ffmpeg,
        [
          '-v', 'error', '-nostdin', '-y', '-i', rawMasterPath,
          '-vf', `subtitles=${localSrtName}:charenc=UTF-8:force_style='FontName=${subFont},FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=1,MarginV=28'`,
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', resSpec.crf,
          '-c:a', 'copy', '-movflags', '+faststart',
          masterVideoPath,
        ],
        { cwd: workDir, signal, timeoutMs: 1_800_000, tempDir: workDir },
      );
    } else {
      moveFileSafe(rawMasterPath, masterVideoPath);
    }

    const masterAudioFile = `narration_adam_${ts}.mp3`;
    const masterAudioPath = path.join(paths.exports, masterAudioFile);
    onProgress?.({ step: 'audio_export', progress: 97, message: 'Đang xuất file âm thanh giọng đọc Adam (.mp3)...' });
    await runCommandBin(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-i', masterVideoPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', masterAudioPath], { signal, timeoutMs: 1_200_000, tempDir: workDir });

    const masterInfo = await probeMedia(masterVideoPath, signal);
    return {
      masterVideoFile,
      masterVideoPath,
      masterAudioFile,
      masterAudioPath,
      srtFile,
      srtPath,
      voiceId: chosenVoice.id,
      voiceName: chosenVoice.name,
      syncMode,
      narrationStyle: profile.id,
      narrationStyleLabel: profile.label,
      veoAudioMode,
      outputResolution: resSpec.tier,
      comicSharpened: resSpec.sharpen,
      enhancerVersion: resSpec.sharpen ? 'cas_v1.2' : 'standard',
      width: masterInfo.width || width,
      height: masterInfo.height || height,
      audioDurationSec: Math.round((masterInfo.audioDuration || 0) * 1000) / 1000,
      totalDurationSec: Math.round((masterInfo.duration || runningStartSec) * 1000) / 1000,
      sceneTimings,
      createdAt: new Date().toISOString(),
    };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

export async function upscaleExistingMasterVideo({
  project,
  paths,
  outputResolution = '1080p',
  onProgress,
  signal,
}) {
  const { ffmpeg } = resolveMediaBinaries();
  const prev = project?.masterOutput;
  const candidate = prev?.masterVideoPath && fs.existsSync(prev.masterVideoPath)
    ? prev.masterVideoPath
    : prev?.masterVideoFile
      ? resolveProjectFilePath(project.id, 'exports', path.basename(prev.masterVideoFile))
      : '';
  if (!candidate || !fs.existsSync(candidate)) {
    throw new Error('Không tìm thấy file Video Lớn hiện có để nâng cấp độ phân giải.');
  }

  const srcInfo = await probeMedia(candidate, signal);
  const aspectRatio =
    srcInfo.height > srcInfo.width
      ? '9:16'
      : project?.settings?.aspectRatio === '9:16' && !srcInfo.width
        ? '9:16'
        : '16:9';
  const resSpec = resolveOutputDimensions(aspectRatio, outputResolution);

  fs.mkdirSync(paths.exports, { recursive: true });
  const tempBase = paths.tempAssembleRoot || path.join(getMediaStorageRoot(), 'temp_assemble');
  fs.mkdirSync(tempBase, { recursive: true });
  const ts = Date.now();
  const masterVideoFile = `story_master_${resSpec.tier}_${ts}.mp4`;
  const masterVideoPath = path.join(paths.exports, masterVideoFile);

  onProgress?.({
    step: 'upscale',
    progress: 15,
    message: `Đang nâng cấp & làm nét Video Lớn lên ${resSpec.label} (${resSpec.width}×${resSpec.height}) với bộ lọc CAS Pro...`,
  });

  const vf = buildComicVideoFilter({
    width: resSpec.width,
    height: resSpec.height,
    sharpen: resSpec.sharpen,
    includeFps: false,
  });

  await runCommandBin(
    ffmpeg,
    [
      '-v', 'error', '-nostdin', '-y', '-i', candidate,
      '-vf', vf,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', resSpec.crf,
      '-c:a', 'copy',
      '-movflags', '+faststart',
      masterVideoPath,
    ],
    { signal, timeoutMs: 1_200_000, tempDir: tempBase },
  );

  onProgress?.({
    step: 'probe',
    progress: 92,
    message: 'Đang kiểm tra chất lượng video đầu ra...',
  });

  const info = await probeMedia(masterVideoPath, signal);
  return {
    ...prev,
    masterVideoFile,
    masterVideoPath,
    outputResolution: resSpec.tier,
    comicSharpened: resSpec.sharpen,
    enhancerVersion: resSpec.sharpen ? 'cas_v1.2' : 'standard',
    width: info.width || resSpec.width,
    height: info.height || resSpec.height,
    totalDurationSec: Math.round((info.duration || prev?.totalDurationSec || 0) * 1000) / 1000,
    upscaledAt: new Date().toISOString(),
  };
}
