import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..', '..');

const exeName = (tool) => (process.platform === 'win32' ? `${tool}.exe` : tool);

const binaryCheckCache = new Map();

export function isWorkingMediaBinary(filePath) {
  if (!filePath) return false;
  let stat;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size <= 0) return false;
  } catch {
    return false;
  }
  const cacheKey = `${filePath}|${stat.size}|${stat.mtimeMs}`;
  if (binaryCheckCache.has(cacheKey)) {
    return binaryCheckCache.get(cacheKey);
  }
  let ok = false;
  try {
    const res = spawnSync(filePath, ['-version'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 6000,
      encoding: 'utf8',
    });
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
    ok = res.status === 0 && /ff(?:mpeg|probe)\s+version/i.test(combined);
  } catch {
    ok = false;
  }
  binaryCheckCache.set(cacheKey, ok);
  return ok;
}

function searchWingetFfmpeg(tool) {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) return null;
  const pkgsDir = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
  try {
    if (!fs.existsSync(pkgsDir)) return null;
    for (const entry of fs.readdirSync(pkgsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.toLowerCase().includes('ffmpeg')) continue;
      const pkgRoot = path.join(pkgsDir, entry.name);
      for (const sub of fs.readdirSync(pkgRoot, { withFileTypes: true })) {
        if (!sub.isDirectory()) continue;
        const candidate = path.join(pkgRoot, sub.name, 'bin', exeName(tool));
        if (isWorkingMediaBinary(candidate)) return candidate;
      }
      const directBin = path.join(pkgRoot, 'bin', exeName(tool));
      if (isWorkingMediaBinary(directBin)) return directBin;
    }
  } catch {
    // ignore scan errors
  }
  return null;
}

function findOnPath(tool) {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, exeName(tool));
    if (isWorkingMediaBinary(candidate)) return candidate;
  }
  return null;
}

let cachedBinaries = null;

const COMMON_WIN_FFMPEG_DIRS = [
  'C:\\ProgramData\\chocolatey\\lib\\ffmpeg\\tools\\ffmpeg\\bin',
  'C:\\ProgramData\\chocolatey\\lib\\ffmpeg-full\\tools\\ffmpeg\\bin',
  'C:\\tools\\ffmpeg\\bin',
  'C:\\ffmpeg\\bin',
];

export function resolveMediaBinaries({ forceRefresh = false } = {}) {
  if (!forceRefresh && cachedBinaries && isWorkingMediaBinary(cachedBinaries.ffmpeg) && isWorkingMediaBinary(cachedBinaries.ffprobe)) {
    return cachedBinaries;
  }

  const resolveOne = (tool, envKey) => {
    const candidates = [];
    const envVal = process.env[envKey]?.trim();
    if (envVal) candidates.push(envVal);
    const envBinDir = process.env.COMIC_STUDIO_BIN_DIR?.trim();
    if (envBinDir) candidates.push(path.join(envBinDir, exeName(tool)));
    if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'bin', exeName(tool)));
    candidates.push(path.join(APP_ROOT, 'bin', exeName(tool)));
    const bundledRoot = process.env.COMIC_STUDIO_BUNDLED_ROOT?.trim();
    if (bundledRoot) candidates.push(path.join(bundledRoot, 'bin', exeName(tool)));
    if (process.platform === 'win32') {
      for (const dir of COMMON_WIN_FFMPEG_DIRS) {
        candidates.push(path.join(dir, exeName(tool)));
      }
    }

    for (const candidate of candidates) {
      if (isWorkingMediaBinary(candidate)) return candidate;
    }
    const winget = searchWingetFfmpeg(tool);
    if (winget) return winget;
    const onPath = findOnPath(tool);
    if (onPath) return onPath;
    return null;
  };

  const ffmpeg = resolveOne('ffmpeg', 'FFMPEG_PATH');
  const ffprobe = resolveOne('ffprobe', 'FFPROBE_PATH');
  if (!ffmpeg || !ffprobe) {
    throw new Error('Không tìm thấy ffmpeg/ffprobe. Hãy cài Gyan.FFmpeg hoặc đặt FFMPEG_PATH / FFPROBE_PATH.');
  }
  cachedBinaries = { ffmpeg, ffprobe };
  return cachedBinaries;
}

export function checkMediaBinaries() {
  try {
    return { ok: true, ...resolveMediaBinaries() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function runCommandBin(bin, args, { cwd, signal, timeoutMs = 600_000, tempDir } = {}) {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const combinedSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);

  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      ...(cwd ? { cwd } : {}),
      ...(tempDir
        ? { env: { ...process.env, TEMP: tempDir, TMP: tempDir, TMPDIR: tempDir } }
        : {}),
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      signal: combinedSignal,
    });

    let stdout = '';
    let stderr = '';
    let spawnError = null;
    let killTimer = null;

    const onAbort = () => {
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // already exited
        }
      }, 2000);
      killTimer.unref?.();
    };
    combinedSignal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 2 * 1024 * 1024) stdout = stdout.slice(-2 * 1024 * 1024);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 1024 * 1024) stderr = stderr.slice(-1024 * 1024);
    });
    child.on('error', (err) => {
      spawnError = err;
    });
    child.once('close', (code) => {
      combinedSignal.removeEventListener('abort', onAbort);
      if (killTimer) clearTimeout(killTimer);
      if (combinedSignal.aborted) {
        if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
        return reject(new Error(`Quá thời gian xử lý media (${Math.round(timeoutMs / 1000)}s).`));
      }
      if (spawnError) return reject(spawnError);
      if (code !== 0) {
        const detail = (stderr.trim() || stdout.trim()).slice(-900);
        return reject(new Error(`Lỗi FFmpeg (exit ${code}): ${detail}`));
      }
      resolve({ stdout, stderr });
    });
  });
}

export async function probeMedia(filePath, signal) {
  const { ffprobe } = resolveMediaBinaries();
  const { stdout } = await runCommandBin(
    ffprobe,
    ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,duration,width,height,r_frame_rate', '-of', 'json', filePath],
    { signal, timeoutMs: 30_000 },
  );
  const parsed = JSON.parse(stdout || '{}');
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const formatDuration = Number(parsed.format?.duration);
  const duration = Number.isFinite(formatDuration) && formatDuration > 0 ? formatDuration : 0;
  const rawVideoDur = Number(videoStream?.duration);
  const rawAudioDur = Number(audioStream?.duration);
  const hasVideo = Boolean(videoStream);
  const hasAudio = Boolean(audioStream);
  const videoDuration = hasVideo
    ? Number.isFinite(rawVideoDur) && rawVideoDur > 0 ? rawVideoDur : duration
    : 0;
  const audioDuration = hasAudio
    ? Number.isFinite(rawAudioDur) && rawAudioDur > 0 ? rawAudioDur : duration
    : 0;
  return {
    duration,
    videoDuration,
    audioDuration,
    width: Number(videoStream?.width) || 0,
    height: Number(videoStream?.height) || 0,
    hasVideo,
    hasAudio,
    frameRate: videoStream?.r_frame_rate || null,
  };
}

export async function trimAudioSilence(inputPath, outputPath, signal) {
  const { ffmpeg } = resolveMediaBinaries();
  const filter =
    'silenceremove=start_periods=1:start_silence=0.05:start_threshold=-42dB,' +
    'areverse,' +
    'silenceremove=start_periods=1:start_silence=0.05:start_threshold=-42dB,' +
    'areverse';

  try {
    await runCommandBin(
      ffmpeg,
      [
        '-v', 'error', '-nostdin', '-y',
        '-i', inputPath,
        '-af', filter,
        '-ar', '44100', '-ac', '2',
        '-c:a', 'libmp3lame', '-b:a', '128k',
        outputPath,
      ],
      { signal, timeoutMs: 60_000 },
    );
    const info = await probeMedia(outputPath, signal);
    if (info.hasAudio && info.duration >= 0.25) {
      return { path: outputPath, duration: info.duration, trimmed: true };
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  fs.copyFileSync(inputPath, outputPath);
  const rawInfo = await probeMedia(outputPath, signal);
  return { path: outputPath, duration: rawInfo.duration, trimmed: false };
}
