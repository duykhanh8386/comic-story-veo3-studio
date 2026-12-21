import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildCreateTaskRequest,
  buildQueryTaskRequest,
  createSimulatedDevice,
} from './capcut-11labs-protocol.mjs';
import capcutVoices from './data/capcut-voices.json' with { type: 'json' };
import elevenVoices from './data/elevenlabs-voices.json' with { type: 'json' };
import { probeMedia, trimAudioSilence } from '../studio/media-tools.mjs';

export const DEFAULT_ADAM_VOICE = {
  id: 'elevenlabs:adam:pNInz6obpgDQGcFmaJgB',
  name: 'Adam (ElevenLabs · Kể chuyện chuẩn)',
  providerVoiceId: 'pNInz6obpgDQGcFmaJgB',
  resourceId: '7369525170723099153',
  platform: '11labs',
  source: 'elevenlabs',
  gender: 'male',
  recommended: true,
};

const device = createSimulatedDevice(process.platform === 'darwin' ? 'mac' : 'windows');
const CHUNK_CHAR_LIMIT = 380;
const POLL_INTERVAL_MS = 1000;
const TASK_TIMEOUT_MS = 120_000;

function sleep(ms, signal) {
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function listNarratorVoices() {
  const voices = [DEFAULT_ADAM_VOICE];
  const seen = new Set([DEFAULT_ADAM_VOICE.providerVoiceId]);

  const enEleven = Array.isArray(elevenVoices.en) ? elevenVoices.en : [];
  for (const [vid, label, gender] of enEleven) {
    if (!label.toLowerCase().includes('adam') || seen.has(vid)) continue;
    seen.add(vid);
    voices.push({
      id: `elevenlabs:adam:${vid}`,
      name: `${label} (ElevenLabs)`,
      providerVoiceId: vid,
      resourceId: '7369525170723099153',
      platform: '11labs',
      source: 'elevenlabs',
      gender: gender || 'male',
      recommended: vid === 'IRHApOXLvnW57QJPQH2P' || vid === 'lZVeFgX9yKAUcTlzlvYo',
    });
  }

  const viCapcut = Array.isArray(capcutVoices?.GIONG?.vi) ? capcutVoices.GIONG.vi : [];
  for (const [vid, label, resourceId] of viCapcut.slice(0, 12)) {
    if (seen.has(vid)) continue;
    seen.add(vid);
    voices.push({
      id: `capcut:vi:${vid}`,
      name: `${label} (CapCut Tiếng Việt)`,
      providerVoiceId: vid,
      resourceId: String(resourceId),
      platform: 'sami',
      source: 'capcut',
      gender: 'unknown',
      recommended: false,
    });
  }

  return voices;
}

export function resolveVoiceConfig(voiceId) {
  const list = listNarratorVoices();
  return list.find((v) => v.id === voiceId || v.providerVoiceId === voiceId) || DEFAULT_ADAM_VOICE;
}

function splitTextForTts(text, limit = CHUNK_CHAR_LIMIT) {
  const clean = String(text ?? '').replace(/\r/g, '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= limit) return [clean];

  const sentences = clean.match(/[^.!?。！？\n]+[.!?。！？]*/g) ?? [clean];
  const chunks = [];
  let buf = '';

  const flush = () => {
    if (buf.trim()) chunks.push(buf.trim());
    buf = '';
  };

  for (const s of sentences) {
    const piece = s.trim();
    if (!piece) continue;
    if (piece.length > limit) {
      flush();
      for (let i = 0; i < piece.length; i += limit) {
        const sub = piece.slice(i, i + limit).trim();
        if (sub) chunks.push(sub);
      }
    } else {
      if (buf && buf.length + 1 + piece.length > limit) flush();
      buf = buf ? `${buf} ${piece}` : piece;
    }
  }
  flush();
  return chunks;
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function findAudioUrl(node) {
  if (!node || typeof node !== 'object') return null;
  for (const [k, v] of Object.entries(node)) {
    if (typeof v === 'string' && /^(audio_url|audio_url_v2|download_url|voice_url|speech_url)$/.test(k)) {
      return v;
    }
  }
  for (const v of Object.values(node)) {
    const parsed = typeof v === 'string' && (v.startsWith('{') || v.startsWith('[')) ? safeJson(v) : v;
    const hit = findAudioUrl(parsed);
    if (hit) return hit;
  }
  return null;
}

async function postJson({ url, headers, body }, signal) {
  const res = await fetch(url, { method: 'POST', headers, body, signal });
  if (res.status === 429) {
    const err = new Error('CapCut/ElevenLabs đang giới hạn lượt tạo (HTTP 429).');
    err.retryable = true;
    throw err;
  }
  if (!res.ok) {
    throw new Error(`Dịch vụ TTS trả về HTTP ${res.status}.`);
  }
  const data = await res.json();
  if (String(data?.ret) === '40200011' || String(data?.ret) === '429') {
    const err = new Error('CapCut/ElevenLabs đang bận (rate limit).');
    err.retryable = true;
    throw err;
  }
  return data;
}

async function synthesizeChunkOnce({ text, voiceConfig, rate, signal }) {
  const { request, bindId, reqKey } = buildCreateTaskRequest(
    {
      voice: voiceConfig.providerVoiceId,
      resourceId: voiceConfig.resourceId,
      platform: voiceConfig.platform,
      text,
      rate,
      language: 'en-US',
    },
    device,
  );

  const created = await postJson(request, signal);
  const task = created?.data?.tasks?.[0];
  if (String(created?.ret) !== '0' || !task) {
    throw new Error(`Không tạo được giọng đọc ${voiceConfig.name}: ${created?.errmsg || 'không rõ lý do'}`);
  }

  const deadline = Date.now() + TASK_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS, signal);
    const statusReq = buildQueryTaskRequest(
      {
        id: task.id,
        token: task.token,
        bindId,
        deviceId: device.deviceId,
        reqKey,
      },
      device,
    );
    const statusRes = await postJson(statusReq, signal);
    const cur = statusRes?.data?.tasks?.[0];
    const state = String(cur?.status ?? '').toLowerCase();
    if (['failed', 'error', 'cancelled', 'canceled'].includes(state)) {
      throw new Error(`Tác vụ tạo giọng ${voiceConfig.name} bị lỗi từ phía máy chủ.`);
    }
    if (state === 'succeed' || state === 'success') {
      const audioUrl = findAudioUrl(cur);
      if (!audioUrl) throw new Error('Dịch vụ TTS không trả về đường dẫn audio MP3.');
      const audioRes = await fetch(audioUrl, { signal });
      if (!audioRes.ok) throw new Error(`Tải audio MP3 thất bại (HTTP ${audioRes.status}).`);
      return Buffer.from(await audioRes.arrayBuffer());
    }
  }
  throw new Error('Hết thời gian chờ tạo giọng đọc ElevenLabs Adam.');
}

async function synthesizeChunkWithRetry(params) {
  const backoffs = [2500, 5000, 9000];
  let lastErr;
  for (let attempt = 0; attempt <= backoffs.length; attempt++) {
    try {
      return await synthesizeChunkOnce(params);
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      lastErr = err;
      if (attempt < backoffs.length && (err?.retryable || /429|rate limit|giới hạn/i.test(String(err?.message)))) {
        await sleep(backoffs[attempt], params.signal);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export async function synthesizeSpeechToFile({
  text,
  voiceConfig = DEFAULT_ADAM_VOICE,
  rate = 1.0,
  cacheDir,
  trimSilence = true,
  signal,
}) {
  const cleanText = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!cleanText) {
    return { path: null, duration: 0, cached: false, voiceName: voiceConfig.name };
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  const key = crypto
    .createHash('sha256')
    .update(JSON.stringify(['v1', voiceConfig.providerVoiceId, voiceConfig.platform, Number(rate).toFixed(2), trimSilence, cleanText]))
    .digest('hex')
    .slice(0, 20);

  const finalPath = path.join(cacheDir, `tts_${key}.mp3`);
  if (fs.existsSync(finalPath) && fs.statSync(finalPath).size > 512) {
    const info = await probeMedia(finalPath, signal).catch(() => null);
    if (info?.hasAudio && info.duration > 0.1) {
      return { path: finalPath, duration: info.duration, cached: true, voiceName: voiceConfig.name };
    }
  }

  const chunks = splitTextForTts(cleanText);
  const buffers = [];
  for (const chunk of chunks) {
    buffers.push(await synthesizeChunkWithRetry({ text: chunk, voiceConfig, rate, signal }));
  }

  const rawPath = path.join(cacheDir, `tts_${key}_raw.mp3`);
  fs.writeFileSync(rawPath, Buffer.concat(buffers));

  try {
    if (trimSilence) {
      const trimmed = await trimAudioSilence(rawPath, finalPath, signal);
      return { path: finalPath, duration: trimmed.duration, cached: false, voiceName: voiceConfig.name };
    }
    fs.renameSync(rawPath, finalPath);
    const info = await probeMedia(finalPath, signal);
    return { path: finalPath, duration: info.duration, cached: false, voiceName: voiceConfig.name };
  } finally {
    try {
      if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath);
    } catch {
      // ignore
    }
  }
}
