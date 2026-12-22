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

export function computeSceneSyncPlan({
  originalVideoSec,
  rawAudioSec,
  syncMode = 'smart',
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

  let voiceRate = 1.0;
  let finalSceneSec = V;
  let videoStretch = 1.0;
  let status = 'natural_fit';

  if (A + margin <= V) {
    if (syncMode === 'smart') {
      // Natural voice speed (keep very short lines slightly relaxed without dragging)
      voiceRate = A < 2.6 ? Math.max(minVoiceRate, 0.96) : 1.0;
      const adjusted = A / voiceRate;
      // Cut cleanly right after narration finishes (+0.26s margin) so ZERO dead air remains
      finalSceneSec = Math.min(V, Math.max(1.8, adjusted + margin));
      // Speed up video gently (at most maxVideoSpeedup, e.g. 1.25x) and trim any extra tail cleanly
      const idealStretch = finalSceneSec / V;
      videoStretch = Math.max(minStretch, idealStretch);
      status = idealStretch < minStretch ? 'trimmed_and_paced' : 'tightened_video';
    } else {
      voiceRate = 1.0;
      finalSceneSec = V;
      videoStretch = 1.0;
      status = 'padded_silence';
    }
  } else if (syncMode === 'preserve_video') {
    voiceRate = Math.min(1.45, A / windowSec);
    finalSceneSec = V;
    videoStretch = 1.0;
    status = voiceRate > maxVoiceRate ? 'voice_accelerated_fixed_video' : 'voice_matched_fixed_video';
  } else {
    voiceRate = Math.max(1.0, Math.min(maxVoiceRate, A / windowSec));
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
  const base = [
    buildAtempoChain(stretchRatio),
    'aformat=sample_rates=44100:channel_layouts=stereo',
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
  base.push('apad', `atrim=0:${targetSec.toFixed(3)}`, 'asetpts=PTS-STARTPTS');
  return base.join(',');
}

async function concatRawSceneClips(clipPaths, outPath, width, height, signal, { keepAudio = false, sharpen = false, crf = '17' } = {}) {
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
    await runCommandBin(ffmpeg, args, { signal });
    normFiles.push(segOut);
  }
  const listFile = path.join(tmpDir, 'pre_concat.txt');
  fs.writeFileSync(listFile, normFiles.map((f) => `file '${escapeConcatPath(f)}'`).join('\n'), 'utf8');
  await runCommandBin(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', outPath], { signal });
  return outPath;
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
        .filter((v) => v && v.filePath && fs.existsSync(v.filePath)),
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
  const workDir = fs.mkdtempSync(path.join(paths.exports, '.assemble-'));

  const syncMode = syncOptions.syncMode || project.settings?.syncMode || 'smart';
  const minVoiceRate = Number(syncOptions.minVoiceRate ?? project.settings?.minVoiceRate ?? 0.92);
  const maxVoiceRate = Number(syncOptions.maxVoiceRate ?? project.settings?.maxVoiceRate ?? 1.2);
  const maxVideoSpeedup = Number(syncOptions.maxVideoSpeedup ?? project.settings?.maxVideoSpeedup ?? 1.25);
  const veoAudioMode = resolveVeoAudioMode(syncOptions, project.settings || {});
  const keepAmbientAudio = veoAudioMode !== 'mute';
  const burnSubtitles = Boolean(syncOptions.burnSubtitles ?? project.settings?.burnSubtitles ?? false);
  const autoTranslate = syncOptions.autoTranslate !== false;
  const leadIn = 0.08;
  const tailPad = 0.18;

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
      const rawSceneVideo = await concatRawSceneClips(
        selectedClips.map((c) => c.filePath),
        path.join(sceneDir, 'raw_scene.mp4'),
        width,
        height,
        signal,
        { keepAudio: keepAmbientAudio, sharpen: resSpec.sharpen, crf: resSpec.crf },
      );
      const videoInfo = await probeMedia(rawSceneVideo, signal);
      const syncPlan = computeSceneSyncPlan({
        originalVideoSec: videoInfo.duration,
        rawAudioSec: tts.duration,
        syncMode,
        minVoiceRate,
        maxVoiceRate,
        maxVideoSpeedup,
        leadIn,
        tailPad,
      });

      const segPath = path.join(workDir, `segment_${String(i + 1).padStart(4, '0')}.mp4`);
      const vf = buildComicVideoFilter({
        width,
        height,
        sharpen: resSpec.sharpen,
        videoStretch: syncPlan.videoStretch,
        includeFps: true,
      });

      const args = ['-v', 'error', '-nostdin', '-y', '-i', rawSceneVideo];
      const delayMs = Math.round(leadIn * 1000);
      const fadeOutStart = Math.max(0.1, syncPlan.finalSceneSec - 0.045).toFixed(3);

      if (tts.path && tts.duration > 0.05) {
        args.push('-i', tts.path);
        const voiceFilters = [];
        if (Math.abs(syncPlan.voiceRate - 1.0) > 0.005) voiceFilters.push(buildAtempoChain(syncPlan.voiceRate));
        voiceFilters.push(`adelay=${delayMs}|${delayMs}`);
        voiceFilters.push('aformat=sample_rates=44100:channel_layouts=stereo');
        voiceFilters.push('apad');

        if (keepAmbientAudio && videoInfo.hasAudio) {
          const sfxChain = buildVeoSfxFilterChain(1 / syncPlan.videoStretch, veoAudioMode, syncPlan.finalSceneSec);
          const fc =
            `[0:v]${vf}[v];` +
            `[1:a]${voiceFilters.join(',')},atrim=0:${syncPlan.finalSceneSec.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.025,afade=t=out:st=${fadeOutStart}:d=0.045,asplit=2[vo_main][vo_sc];` +
            `[0:a]${sfxChain}[sfx_raw];` +
            `[sfx_raw][vo_sc]sidechaincompress=threshold=0.022:ratio=7:attack=12:release=260[sfx_duck];` +
            `[vo_main][sfx_duck]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]`;
          args.push('-filter_complex', fc, '-map', '[v]', '-map', '[a]');
        } else {
          // Pure TTS narration track: completely discard Veo 3's [0:a] audio stream!
          const fc =
            `[0:v]${vf}[v];` +
            `[1:a]${voiceFilters.join(',')},atrim=0:${syncPlan.finalSceneSec.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.025,afade=t=out:st=${fadeOutStart}:d=0.045[a]`;
          args.push('-filter_complex', fc, '-map', '[v]', '-map', '[a]');
        }
      } else if (keepAmbientAudio && videoInfo.hasAudio) {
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

      await runCommandBin(ffmpeg, args, { signal });
      const segInfo = await probeMedia(segPath, signal);
      const actualSec = segInfo.duration || syncPlan.finalSceneSec;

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
      };
    });

    const segmentFiles = [];
    const sceneTimings = [];
    const srtBlocks = [];
    let runningStartSec = 0;

    for (let i = 0; i < renderedSegments.length; i++) {
      const { segPath, actualSec, scene, tts, selectedClips, syncPlan } = renderedSegments[i];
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
        status: syncPlan.status,
      });

      if (tts.text) {
        srtBlocks.push(
          `${srtBlocks.length + 1}\n` +
            `${formatSrtTime(startSec + leadIn)} --> ${formatSrtTime(Math.max(startSec + leadIn + 0.5, endSec - 0.08))}\n` +
            `${tts.text}\n`,
        );
      }
    }

    onProgress?.({ step: 'concat', progress: 88, message: 'Đang ghép nối thành 1 video lớn hoàn chỉnh...' });
    const ts = Date.now();
    const listFile = path.join(workDir, 'master_concat.txt');
    fs.writeFileSync(listFile, segmentFiles.map((f) => `file '${escapeConcatPath(f)}'`).join('\n'), 'utf8');

    const rawMasterPath = path.join(workDir, `story_master_raw_${ts}.mp4`);
    await runCommandBin(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', rawMasterPath], { signal });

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
        { cwd: workDir, signal, timeoutMs: 1_800_000 },
      );
    } else {
      fs.copyFileSync(rawMasterPath, masterVideoPath);
    }

    const masterAudioFile = `narration_adam_${ts}.mp3`;
    const masterAudioPath = path.join(paths.exports, masterAudioFile);
    onProgress?.({ step: 'audio_export', progress: 97, message: 'Đang xuất file âm thanh giọng đọc Adam (.mp3)...' });
    await runCommandBin(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-i', masterVideoPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', masterAudioPath], { signal, timeoutMs: 1_200_000 });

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
      veoAudioMode,
      outputResolution: resSpec.tier,
      comicSharpened: resSpec.sharpen,
      enhancerVersion: resSpec.sharpen ? 'cas_v1.2' : 'standard',
      width: masterInfo.width || width,
      height: masterInfo.height || height,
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
  const candidate = prev?.masterVideoPath
    ? prev.masterVideoPath
    : prev?.masterVideoFile
      ? path.join(paths.exports, path.basename(prev.masterVideoFile))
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
    { signal, timeoutMs: 1_200_000 },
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
