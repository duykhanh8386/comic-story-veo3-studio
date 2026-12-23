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

export const SUPPORTED_VOICE_LANGUAGES = [
  {
    id: 'ko',
    name: 'Tiếng Hàn (한국어)',
    badge: '🇰🇷 한국어',
    sampleText: '여러분 안녕하세요! 오늘의 특별한 만화 뉴스 이야기를 시작합니다.',
  },
  {
    id: 'ja',
    name: 'Tiếng Nhật (日本語)',
    badge: '🇯🇵 日本語',
    sampleText: 'みなさんこんにちは！本日の特別なコミックニュースをお届けします。',
  },
  {
    id: 'en',
    name: 'Tiếng Anh (English)',
    badge: '🇺🇸 English',
    sampleText: "Welcome back! Today's special comic news story is about to begin.",
  },
  {
    id: 'vi',
    name: 'Tiếng Việt',
    badge: '🇻🇳 Tiếng Việt',
    sampleText: 'Xin chào các bạn, chào mừng quay lại với bản tin truyện tranh đặc biệt hôm nay.',
  },
];

const SUPPORTED_LANG_IDS = new Set(SUPPORTED_VOICE_LANGUAGES.map((l) => l.id));

export function normalizeLanguageCode(lang) {
  const clean = String(lang ?? '').trim().toLowerCase().slice(0, 2);
  return SUPPORTED_LANG_IDS.has(clean) ? clean : 'en';
}

export function getSampleTextForLanguage(lang) {
  const code = normalizeLanguageCode(lang);
  return SUPPORTED_VOICE_LANGUAGES.find((l) => l.id === code)?.sampleText || SUPPORTED_VOICE_LANGUAGES[2].sampleText;
}

export const DEFAULT_ADAM_VOICE = {
  id: 'elevenlabs:adam:pNInz6obpgDQGcFmaJgB',
  name: 'Adam · Kể chuyện Mỹ chuẩn (ElevenLabs EN - Khuyên dùng)',
  providerVoiceId: 'pNInz6obpgDQGcFmaJgB',
  resourceId: '7369525170723099153',
  platform: '11labs',
  source: 'elevenlabs',
  language: 'en',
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

let _cachedVoices = null;

function buildAllNarratorVoices() {
  if (_cachedVoices) return _cachedVoices;
  const voices = [DEFAULT_ADAM_VOICE];
  const seenKey = new Set([`en:${DEFAULT_ADAM_VOICE.providerVoiceId}`]);

  const pushUnique = (entry) => {
    const key = `${entry.language}:${entry.providerVoiceId}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    voices.push(entry);
  };

  // --- EN: Adam variants + top readable English ElevenLabs voices ---
  const enEleven = Array.isArray(elevenVoices.en) ? elevenVoices.en : [];
  for (const [vid, label, gender] of enEleven) {
    if (!label || !/adam/i.test(label)) continue;
    pushUnique({
      id: `elevenlabs:adam:${vid}`,
      name: `${label} (ElevenLabs EN)`,
      providerVoiceId: vid,
      resourceId: '7369525170723099153',
      platform: '11labs',
      source: 'elevenlabs',
      language: 'en',
      gender: gender || 'male',
      recommended: vid === 'IRHApOXLvnW57QJPQH2P' || vid === 'auq43ws1oslv0tO4BDa7',
    });
  }
  let enExtra = 0;
  for (const [vid, label, gender] of enEleven) {
    if (enExtra >= 25) break;
    const cleanLabel = String(label || '').trim();
    if (!cleanLabel || cleanLabel.toLowerCase() === String(vid).slice(0, 8).toLowerCase()) continue;
    if (/adam/i.test(cleanLabel)) continue;
    pushUnique({
      id: `elevenlabs:en:${vid}`,
      name: `${cleanLabel} (ElevenLabs EN)`,
      providerVoiceId: vid,
      resourceId: '7369525170723099153',
      platform: '11labs',
      source: 'elevenlabs',
      language: 'en',
      gender: gender || 'unknown',
      recommended: false,
    });
    enExtra++;
  }

  // --- KO: Native Korean ElevenLabs voices + Adam Multilingual + CapCut KO ---
  const koEleven = Array.isArray(elevenVoices.ko) ? elevenVoices.ko : [];
  const koPriority = new Map([
    ['ZJCNdZEjYwkOElxugmW2', 0],
    ['v1jVu1Ky28piIPEJqRrm', 1],
    ['s07IwTCOrCDCaETjUVjx', 2],
    ['uyVNoMrnUku1dZyVEXwD', 3],
  ]);
  const koTopSlice = koEleven.slice(0, 30);
  koTopSlice.sort((a, b) => {
    const ra = koPriority.has(a[0]) ? koPriority.get(a[0]) : 99;
    const rb = koPriority.has(b[0]) ? koPriority.get(b[0]) : 99;
    return ra - rb;
  });
  koTopSlice.forEach(([vid, label, gender], idx) => {
    const isChangWook = vid === 'ZJCNdZEjYwkOElxugmW2' || (idx === 0 && !koPriority.has(vid));
    const isRadio = vid === 'v1jVu1Ky28piIPEJqRrm';
    const displayName = isRadio
      ? `${label} · Bản tin Radio (ElevenLabs Hàn - Khuyên dùng)`
      : isChangWook
        ? `${label} (ElevenLabs Hàn - Khuyên dùng)`
        : `${label} (ElevenLabs Hàn)`;
    pushUnique({
      id: `elevenlabs:ko:${vid}`,
      name: displayName,
      providerVoiceId: vid,
      resourceId: '7369525170723099153',
      platform: '11labs',
      source: 'elevenlabs',
      language: 'ko',
      gender: gender || 'unknown',
      recommended: isChangWook || isRadio || vid === 'uyVNoMrnUku1dZyVEXwD' || vid === 's07IwTCOrCDCaETjUVjx',
    });
  });
  pushUnique({
    id: 'elevenlabs:ko:pNInz6obpgDQGcFmaJgB',
    name: 'Adam Multilingual · Đọc Tiếng Hàn (ElevenLabs)',
    providerVoiceId: 'pNInz6obpgDQGcFmaJgB',
    resourceId: '7369525170723099153',
    platform: '11labs',
    source: 'elevenlabs',
    language: 'ko',
    gender: 'male',
    recommended: false,
  });
  const koCapcut = Array.isArray(capcutVoices?.GIONG?.ko) ? capcutVoices.GIONG.ko : [];
  for (const [vid, label, resourceId] of koCapcut) {
    pushUnique({
      id: `capcut:ko:${vid}`,
      name: `${label} (CapCut Hàn)`,
      providerVoiceId: vid,
      resourceId: String(resourceId),
      platform: 'sami',
      source: 'capcut',
      language: 'ko',
      gender: 'unknown',
      recommended: false,
    });
  }

  // --- JA: Native Japanese ElevenLabs voices + Adam Multilingual + CapCut JA ---
  const jaEleven = Array.isArray(elevenVoices.ja) ? elevenVoices.ja : [];
  jaEleven.slice(0, 30).forEach(([vid, label, gender], idx) => {
    const isTop = vid === '3JDquces8E8bkmvbh6Bc' || idx === 0;
    pushUnique({
      id: `elevenlabs:ja:${vid}`,
      name: isTop ? `${label} (ElevenLabs Nhật - Khuyên dùng)` : `${label} (ElevenLabs Nhật)`,
      providerVoiceId: vid,
      resourceId: '7369525170723099153',
      platform: '11labs',
      source: 'elevenlabs',
      language: 'ja',
      gender: gender || 'unknown',
      recommended: isTop || vid === 'Mv8AjrYZCBkdsmDHNwcB' || vid === 'B8gJV1IhpuegLxdpXFOE',
    });
  });
  pushUnique({
    id: 'elevenlabs:ja:pNInz6obpgDQGcFmaJgB',
    name: 'Adam Multilingual · Đọc Tiếng Nhật (ElevenLabs)',
    providerVoiceId: 'pNInz6obpgDQGcFmaJgB',
    resourceId: '7369525170723099153',
    platform: '11labs',
    source: 'elevenlabs',
    language: 'ja',
    gender: 'male',
    recommended: false,
  });
  const jaCapcut = Array.isArray(capcutVoices?.GIONG?.ja) ? capcutVoices.GIONG.ja : [];
  for (const [vid, label, resourceId] of jaCapcut.slice(0, 15)) {
    pushUnique({
      id: `capcut:ja:${vid}`,
      name: `${label} (CapCut Nhật)`,
      providerVoiceId: vid,
      resourceId: String(resourceId),
      platform: 'sami',
      source: 'capcut',
      language: 'ja',
      gender: 'unknown',
      recommended: false,
    });
  }

  // --- VI: Native CapCut Vietnamese voices (prioritized for pure Vietnamese) + Adam Multilingual ---
  const viCapcut = Array.isArray(capcutVoices?.GIONG?.vi) ? capcutVoices.GIONG.vi : [];
  const viSorted = [...viCapcut].sort((a, b) => {
    const rank = (id) => (id === 'BV075_streaming' ? 0 : id === 'BV074_streaming' ? 1 : 2);
    return rank(a[0]) - rank(b[0]);
  });
  for (const [vid, label, resourceId] of viSorted) {
    const isNam = vid === 'BV075_streaming';
    const isNu = vid === 'BV074_streaming';
    pushUnique({
      id: `capcut:vi:${vid}`,
      name: isNam
        ? `${label} · Nam chuẩn (Tiếng Việt - Khuyên dùng)`
        : isNu
          ? `${label} · Nữ chuẩn (Tiếng Việt)`
          : `${label} (CapCut Tiếng Việt)`,
      providerVoiceId: vid,
      resourceId: String(resourceId),
      platform: 'sami',
      source: 'capcut',
      language: 'vi',
      gender: isNam ? 'male' : isNu ? 'female' : 'unknown',
      recommended: isNam || isNu,
    });
  }
  pushUnique({
    id: 'elevenlabs:vi:pNInz6obpgDQGcFmaJgB',
    name: 'Adam Multilingual (ElevenLabs · Giọng gốc Anh đọc đa ngữ)',
    providerVoiceId: 'pNInz6obpgDQGcFmaJgB',
    resourceId: '7369525170723099153',
    platform: '11labs',
    source: 'elevenlabs',
    language: 'vi',
    gender: 'male',
    recommended: false,
  });

  _cachedVoices = voices;
  return _cachedVoices;
}

export function listNarratorVoices(languageFilter = null) {
  const all = buildAllNarratorVoices();
  if (languageFilter && SUPPORTED_LANG_IDS.has(String(languageFilter).toLowerCase())) {
    const code = String(languageFilter).toLowerCase();
    return all.filter((v) => v.language === code);
  }
  return all;
}

export function getDefaultVoiceForLanguage(lang) {
  const code = normalizeLanguageCode(lang);
  const filtered = listNarratorVoices(code);
  return filtered.find((v) => v.recommended) || filtered[0] || DEFAULT_ADAM_VOICE;
}

export function resolveVoiceConfig(voiceId) {
  const list = buildAllNarratorVoices();
  return list.find((v) => v.id === voiceId) || list.find((v) => v.providerVoiceId === voiceId) || DEFAULT_ADAM_VOICE;
}

export function resolveVoiceForLanguage(voiceId, language) {
  if (!language || !SUPPORTED_LANG_IDS.has(String(language).toLowerCase())) {
    return resolveVoiceConfig(voiceId);
  }
  const lang = String(language).toLowerCase();
  const list = listNarratorVoices(lang);
  const exact = list.find((v) => v.id === voiceId);
  if (exact) return exact;
  return getDefaultVoiceForLanguage(lang);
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
      const subParts = piece.match(/[^,、，;；]+[,、，;；]*/g) ?? [piece];
      let subBuf = '';
      for (const sp of subParts) {
        const subPiece = sp.trim();
        if (!subPiece) continue;
        if (subPiece.length > limit) {
          if (subBuf) {
            chunks.push(subBuf.trim());
            subBuf = '';
          }
          for (let i = 0; i < subPiece.length; i += limit) {
            const slice = subPiece.slice(i, i + limit).trim();
            if (slice) chunks.push(slice);
          }
        } else if (subBuf && subBuf.length + 1 + subPiece.length > limit) {
          chunks.push(subBuf.trim());
          subBuf = subPiece;
        } else {
          subBuf = subBuf ? `${subBuf} ${subPiece}` : subPiece;
        }
      }
      if (subBuf.trim()) chunks.push(subBuf.trim());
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

const RATE_LIMIT_MSG_RE = /shark\s*block|rate\s*limit|too\s*many|frequency|throttl|busy|overload|try\s*again|giới hạn|tạm bận/i;
const TRANSIENT_NET_MSG_RE = /fetch failed|network|econnreset|etimedout|socket hang up|\b(?:500|502|503|504)\b/i;

const MIN_CREATE_INTERVAL_MS = 1800;
const PROACTIVE_BREATHER_EVERY = 50;
const PROACTIVE_BREATHER_MS = 16_000;
const BURST_RESET_IDLE_MS = 45_000;
const RATE_LIMIT_BACKOFFS_MS = [18_000, 30_000, 45_000, 65_000, 90_000];
const TRANSIENT_BACKOFFS_MS = [3_000, 6_000, 12_000];

let pacerChain = Promise.resolve();
let lastCreateAt = 0;
let uncachedBurstCount = 0;
let sharedCooldownUntil = 0;
const inFlightSynthesis = new Map();

export function classifyTtsError(errOrMessage, { httpStatus = 0, retCode = '' } = {}) {
  const msg = typeof errOrMessage === 'string' ? errOrMessage : String(errOrMessage?.message || '');
  const ret = String(retCode || '').trim();
  const isRateLimit =
    httpStatus === 429 ||
    ['40200011', '429', '10008'].includes(ret) ||
    RATE_LIMIT_MSG_RE.test(msg);
  if (isRateLimit) return { retryable: true, isRateLimit: true, rawReason: msg || ret };
  const isTransient =
    httpStatus === 500 ||
    httpStatus === 502 ||
    httpStatus === 503 ||
    httpStatus === 504 ||
    TRANSIENT_NET_MSG_RE.test(msg);
  if (isTransient) return { retryable: true, isRateLimit: false, rawReason: msg || `HTTP ${httpStatus}` };
  return { retryable: false, isRateLimit: false, rawReason: msg || ret };
}

function triggerSharedCooldown(waitMs) {
  const target = Date.now() + Math.max(0, Number(waitMs) || 0);
  if (target > sharedCooldownUntil) {
    sharedCooldownUntil = target;
  }
  uncachedBurstCount = 0;
}

async function acquireCreateTaskSlot(signal, onRetry) {
  const prev = pacerChain;
  let release;
  pacerChain = new Promise((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const now = Date.now();
    if (sharedCooldownUntil > now) {
      const waitMs = sharedCooldownUntil - now;
      onRetry?.({
        attempt: 0,
        maxAttempts: RATE_LIMIT_BACKOFFS_MS.length,
        waitSec: Math.max(1, Math.ceil(waitMs / 1000)),
        isRateLimit: true,
        proactive: false,
        rawReason: 'cooldown',
      });
      await sleep(waitMs, signal);
    }
    const afterCooldown = Date.now();
    if (lastCreateAt > 0 && afterCooldown - lastCreateAt > BURST_RESET_IDLE_MS) {
      uncachedBurstCount = 0;
    }
    if (uncachedBurstCount >= PROACTIVE_BREATHER_EVERY) {
      uncachedBurstCount = 0;
      onRetry?.({
        attempt: 0,
        maxAttempts: RATE_LIMIT_BACKOFFS_MS.length,
        waitSec: Math.round(PROACTIVE_BREATHER_MS / 1000),
        isRateLimit: false,
        proactive: true,
        rawReason: 'proactive_breather',
      });
      await sleep(PROACTIVE_BREATHER_MS, signal);
    }
    const elapsed = Date.now() - lastCreateAt;
    if (lastCreateAt > 0 && elapsed < MIN_CREATE_INTERVAL_MS) {
      await sleep(MIN_CREATE_INTERVAL_MS - elapsed, signal);
    }
    lastCreateAt = Date.now();
    uncachedBurstCount += 1;
  } finally {
    release();
  }
}

async function postJson({ url, headers, body }, signal) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers, body, signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    const classified = classifyTtsError(err);
    const wrapped = new Error(`Lỗi kết nối máy chủ TTS: ${err?.message || 'network error'}`);
    wrapped.retryable = classified.retryable || true;
    wrapped.isRateLimit = classified.isRateLimit;
    wrapped.rawReason = classified.rawReason;
    throw wrapped;
  }
  if (res.status === 429) {
    const err = new Error('CapCut/ElevenLabs đang giới hạn lượt tạo (HTTP 429).');
    err.retryable = true;
    err.isRateLimit = true;
    err.rawReason = 'HTTP 429';
    throw err;
  }
  if (!res.ok) {
    const classified = classifyTtsError(`HTTP ${res.status}`, { httpStatus: res.status });
    const err = new Error(`Dịch vụ TTS trả về HTTP ${res.status}.`);
    err.retryable = classified.retryable;
    err.isRateLimit = classified.isRateLimit;
    err.rawReason = classified.rawReason;
    throw err;
  }
  const data = await res.json();
  const ret = String(data?.ret ?? '');
  const errmsg = String(data?.errmsg ?? '');
  if (ret && ret !== '0') {
    const classified = classifyTtsError(errmsg, { retCode: ret });
    if (classified.isRateLimit) {
      const err = new Error(errmsg || `CapCut/ElevenLabs đang giới hạn lượt tạo (code ${ret}).`);
      err.retryable = true;
      err.isRateLimit = true;
      err.rawReason = errmsg || ret;
      throw err;
    }
  }
  return data;
}

async function synthesizeChunkOnce({ text, voiceConfig, rate, signal, onRetry }) {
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

  await acquireCreateTaskSlot(signal, onRetry);
  const created = await postJson(request, signal);
  const task = created?.data?.tasks?.[0];
  if (String(created?.ret) !== '0' || !task) {
    const reason = String(created?.errmsg || 'không rõ lý do');
    const classified = classifyTtsError(reason, { retCode: String(created?.ret ?? '') });
    const err = new Error(`Không tạo được giọng đọc ${voiceConfig.name}: ${reason}`);
    err.retryable = classified.retryable;
    err.isRateLimit = classified.isRateLimit;
    err.rawReason = reason;
    throw err;
  }

  let deadline = Date.now() + TASK_TIMEOUT_MS;
  let queryRetries = 0;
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
    let statusRes;
    try {
      statusRes = await postJson(statusReq, signal);
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      if (err?.retryable && queryRetries < 4) {
        queryRetries += 1;
        deadline += 4000;
        await sleep(4000, signal);
        continue;
      }
      throw err;
    }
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
  throw new Error('Hết thời gian chờ tạo giọng đọc ElevenLabs.');
}

export async function runWithTtsRetry(worker, { signal, onRetry, rateLimitBackoffs = RATE_LIMIT_BACKOFFS_MS, transientBackoffs = TRANSIENT_BACKOFFS_MS } = {}) {
  let rlAttempts = 0;
  let trAttempts = 0;
  while (true) {
    try {
      return await worker();
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      const classified = classifyTtsError(err);
      const isRl = Boolean(err?.isRateLimit || classified.isRateLimit);
      const isRetryable = Boolean(err?.retryable || classified.retryable);
      if (isRl && rlAttempts < rateLimitBackoffs.length) {
        const waitMs = rateLimitBackoffs[rlAttempts++];
        triggerSharedCooldown(waitMs);
        onRetry?.({
          attempt: rlAttempts,
          maxAttempts: rateLimitBackoffs.length,
          waitSec: Math.round(waitMs / 1000),
          isRateLimit: true,
          proactive: false,
          rawReason: err?.rawReason || err?.message || 'rate_limit',
        });
        await sleep(waitMs, signal);
        continue;
      }
      if (!isRl && isRetryable && trAttempts < transientBackoffs.length) {
        const waitMs = transientBackoffs[trAttempts++];
        onRetry?.({
          attempt: trAttempts,
          maxAttempts: transientBackoffs.length,
          waitSec: Math.round(waitMs / 1000),
          isRateLimit: false,
          proactive: false,
          rawReason: err?.rawReason || err?.message || 'transient',
        });
        await sleep(waitMs, signal);
        continue;
      }
      throw err;
    }
  }
}

async function synthesizeChunkWithRetry(params) {
  return runWithTtsRetry(() => synthesizeChunkOnce(params), {
    signal: params.signal,
    onRetry: params.onRetry,
  });
}

export async function synthesizeSpeechToFile({
  text,
  voiceConfig = DEFAULT_ADAM_VOICE,
  rate = 1.0,
  cacheDir,
  trimSilence = true,
  signal,
  onRetry,
}) {
  const cleanText = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!cleanText) {
    return { path: null, duration: 0, cached: false, voiceName: voiceConfig.name };
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  const key = crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        'v2',
        voiceConfig.language || 'en',
        voiceConfig.providerVoiceId,
        voiceConfig.platform,
        Number(rate).toFixed(2),
        trimSilence,
        cleanText,
      ]),
    )
    .digest('hex')
    .slice(0, 20);

  const finalPath = path.join(cacheDir, `tts_${key}.mp3`);
  if (fs.existsSync(finalPath) && fs.statSync(finalPath).size > 512) {
    const info = await probeMedia(finalPath, signal).catch(() => null);
    if (info?.hasAudio && info.duration > 0.1) {
      return { path: finalPath, duration: info.duration, cached: true, voiceName: voiceConfig.name };
    }
  }

  // Deduplicate identical concurrent synthesis requests (bypass when caller already aborted)
  if (!signal?.aborted && inFlightSynthesis.has(finalPath)) {
    return inFlightSynthesis.get(finalPath);
  }

  const jobPromise = (async () => {
    const chunks = splitTextForTts(cleanText);
    const buffers = [];
    for (const chunk of chunks) {
      buffers.push(await synthesizeChunkWithRetry({ text: chunk, voiceConfig, rate, signal, onRetry }));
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
  })();

  inFlightSynthesis.set(finalPath, jobPromise);
  try {
    return await jobPromise;
  } finally {
    if (inFlightSynthesis.get(finalPath) === jobPromise) {
      inFlightSynthesis.delete(finalPath);
    }
  }
}
