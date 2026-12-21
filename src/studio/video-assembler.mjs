import fs from 'node:fs';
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

async function concatRawSceneClips(clipPaths, outPath, width, height, signal, { keepAudio = false } = {}) {
  if (clipPaths.length === 1) return clipPaths[0];
  const { ffmpeg } = resolveMediaBinaries();
  const tmpDir = path.dirname(outPath);
  const normFiles = [];
  for (let i = 0; i < clipPaths.length; i++) {
    const info = await probeMedia(clipPaths[i], signal);
    const segOut = path.join(tmpDir, `pre_norm_${i}.mp4`);
    const useSourceAudio = Boolean(keepAudio && info.hasAudio);
    const args = ['-v', 'error', '-nostdin', '-y', '-i', clipPaths[i]];
    if (!useSourceAudio) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
    args.push(
      '-vf',
      `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=30,format=yuv420p`,
      '-map', '0:v:0',
      '-map', useSourceAudio ? '0:a:0' : '1:a:0',
      '-shortest',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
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
  const width = aspectRatio === '9:16' ? 720 : 1280;
  const height = aspectRatio === '9:16' ? 1280 : 720;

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
  const keepAmbientAudio = Boolean(syncOptions.keepAmbientAudio ?? project.settings?.keepAmbientAudio ?? false);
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
      });
      ttsDone++;
      onProgress?.({
        step: 'tts',
        progress: 5 + Math.round((ttsDone / selectedScenes.length) * 30),
        message: `Đã xong giọng đọc Cảnh ${scene.order} (${ttsDone}/${selectedScenes.length}) — ${res.duration.toFixed(1)}s`,
      });
      return { ...res, text };
    });

    const segmentFiles = [];
    const sceneTimings = [];
    const srtBlocks = [];
    let runningStartSec = 0;

    for (let i = 0; i < selectedScenes.length; i++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const { scene, selectedClips } = selectedScenes[i];
      const tts = ttsResults[i];

      onProgress?.({
        step: 'align',
        progress: 35 + Math.round(((i + 0.2) / selectedScenes.length) * 50),
        message: `Đang căn nhịp & dựng Cảnh ${scene.order} (${i + 1}/${selectedScenes.length})...`,
      });

      const sceneDir = path.join(workDir, `scene_${i + 1}`);
      fs.mkdirSync(sceneDir, { recursive: true });
      const rawSceneVideo = await concatRawSceneClips(
        selectedClips.map((c) => c.filePath),
        path.join(sceneDir, 'raw_scene.mp4'),
        width,
        height,
        signal,
        { keepAudio: keepAmbientAudio },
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

      const segPath = path.join(workDir, `segment_${String(i + 1).padStart(3, '0')}.mp4`);
      const vf = [
        `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`,
        'setsar=1',
        `setpts=${syncPlan.videoStretch.toFixed(6)}*PTS`,
        'fps=30',
        'format=yuv420p',
      ].join(',');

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
          const fc =
            `[0:v]${vf}[v];` +
            `[1:a]${voiceFilters.join(',')},atrim=0:${syncPlan.finalSceneSec.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.025,afade=t=out:st=${fadeOutStart}:d=0.045[vo];` +
            `[0:a]${buildAtempoChain(1 / syncPlan.videoStretch)},aformat=sample_rates=44100:channel_layouts=stereo,volume=0.14,apad,atrim=0:${syncPlan.finalSceneSec.toFixed(3)},asetpts=PTS-STARTPTS[bg];` +
            `[vo][bg]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]`;
          args.push('-filter_complex', fc, '-map', '[v]', '-map', '[a]');
        } else {
          // Pure TTS narration track: completely discard Veo 3's [0:a] audio stream!
          const fc =
            `[0:v]${vf}[v];` +
            `[1:a]${voiceFilters.join(',')},atrim=0:${syncPlan.finalSceneSec.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.025,afade=t=out:st=${fadeOutStart}:d=0.045[a]`;
          args.push('-filter_complex', fc, '-map', '[v]', '-map', '[a]');
        }
      } else if (keepAmbientAudio && videoInfo.hasAudio) {
        const fc =
          `[0:v]${vf}[v];` +
          `[0:a]${buildAtempoChain(1 / syncPlan.videoStretch)},aformat=sample_rates=44100:channel_layouts=stereo,apad,atrim=0:${syncPlan.finalSceneSec.toFixed(3)},asetpts=PTS-STARTPTS[a]`;
        args.push('-filter_complex', fc, '-map', '[v]', '-map', '[a]');
      } else {
        args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
        args.push('-vf', vf, '-map', '0:v:0', '-map', '1:a:0');
      }

      args.push(
        '-t', syncPlan.finalSceneSec.toFixed(3),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
        '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2',
        '-movflags', '+faststart',
        segPath,
      );

      await runCommandBin(ffmpeg, args, { signal });
      const segInfo = await probeMedia(segPath, signal);
      const actualSec = segInfo.duration || syncPlan.finalSceneSec;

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
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
          '-c:a', 'copy', '-movflags', '+faststart',
          masterVideoPath,
        ],
        { cwd: workDir, signal },
      );
    } else {
      fs.copyFileSync(rawMasterPath, masterVideoPath);
    }

    const masterAudioFile = `narration_adam_${ts}.mp3`;
    const masterAudioPath = path.join(paths.exports, masterAudioFile);
    onProgress?.({ step: 'audio_export', progress: 97, message: 'Đang xuất file âm thanh giọng đọc Adam (.mp3)...' });
    await runCommandBin(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-i', masterVideoPath, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', masterAudioPath], { signal });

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
