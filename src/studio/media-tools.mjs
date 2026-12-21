import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..', '..');

const exeName = (tool) => (process.platform === 'win32' ? `${tool}.exe` : tool);

function isUsableBinary(filePath) {
  if (!filePath) return false;
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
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
        if (isUsableBinary(candidate)) return candidate;
      }
      const directBin = path.join(pkgRoot, 'bin', exeName(tool));
      if (isUsableBinary(directBin)) return directBin;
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
    if (isUsableBinary(candidate)) return candidate;
  }
  return null;
}

let cachedBinaries = null;

export function resolveMediaBinaries({ forceRefresh = false } = {}) {
  if (!forceRefresh && cachedBinaries && isUsableBinary(cachedBinaries.ffmpeg) && isUsableBinary(cachedBinaries.ffprobe)) {
    return cachedBinaries;
  }

  const resolveOne = (tool, envKey) => {
    const envVal = process.env[envKey]?.trim();
    if (envVal && isUsableBinary(envVal)) return envVal;
    const envBinDir = process.env.COMIC_STUDIO_BIN_DIR?.trim();
    if (envBinDir) {
      const extBin = path.join(envBinDir, exeName(tool));
      if (isUsableBinary(extBin)) return extBin;
    }
    if (process.resourcesPath) {
      const resBin = path.join(process.resourcesPath, 'bin', exeName(tool));
      if (isUsableBinary(resBin)) return resBin;
    }
    const localBin = path.join(APP_ROOT, 'bin', exeName(tool));
    if (isUsableBinary(localBin)) return localBin;
    const bundledRoot = process.env.COMIC_STUDIO_BUNDLED_ROOT?.trim();
    if (bundledRoot) {
      const bundledBin = path.join(bundledRoot, 'bin', exeName(tool));
      if (isUsableBinary(bundledBin)) return bundledBin;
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

export async function runCommandBin(bin, args, { signal, timeoutMs = 600_000 } = {}) {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const combinedSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);

  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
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
      if (code !== 0) return reject(new Error(`Lỗi FFmpeg (exit ${code}): ${stderr.slice(-900)}`));
      resolve({ stdout, stderr });
    });
  });
}

export async function probeMedia(filePath, signal) {
  const { ffprobe } = resolveMediaBinaries();
  const { stdout } = await runCommandBin(
    ffprobe,
    ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,r_frame_rate', '-of', 'json', filePath],
    { signal, timeoutMs: 30_000 },
  );
  const parsed = JSON.parse(stdout || '{}');
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const duration = Number(parsed.format?.duration);
  return {
    duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
    width: Number(videoStream?.width) || 0,
    height: Number(videoStream?.height) || 0,
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    frameRate: videoStream?.r_frame_rate || null,
  };
}

export async function trimAudioSilence(inputPath, outputPath, signal) {
  const { ffmpeg } = resolveMediaBinaries();
  const filter =
    'silenceremove=start_periods=1:start_silence=0.08:start_threshold=-45dB,' +
    'areverse,' +
    'silenceremove=start_periods=1:start_silence=0.08:start_threshold=-45dB,' +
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
