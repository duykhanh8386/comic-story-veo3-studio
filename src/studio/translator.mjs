import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { detectTextLanguage } from './script-planner.mjs';

const SUPPORTED_LANGS = new Set(['ko', 'ja', 'en', 'vi']);
const MAX_BATCH_SIZE = 15;
const memCache = new Map();

function normLang(lang) {
  const code = String(lang ?? '').trim().toLowerCase().slice(0, 2);
  return SUPPORTED_LANGS.has(code) ? code : 'en';
}

function cacheKeyFor(text, targetLang) {
  return crypto
    .createHash('sha256')
    .update(`${targetLang}\0${String(text ?? '').trim()}`)
    .digest('hex')
    .slice(0, 24);
}

function loadDiskCache(cacheDir) {
  if (!cacheDir) return {};
  const fp = path.join(cacheDir, 'translations_cache.json');
  if (!fs.existsSync(fp)) return {};
  try {
    return JSON.parse(fs.readFileSync(fp, 'utf8'));
  } catch {
    return {};
  }
}

function saveDiskCache(cacheDir, cacheObj) {
  if (!cacheDir) return;
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    const fp = path.join(cacheDir, 'translations_cache.json');
    const tmp = `${fp}.${crypto.randomUUID().slice(0, 6)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cacheObj, null, 2), 'utf8');
    fs.renameSync(tmp, fp);
  } catch {
    // non-fatal
  }
}

function parseClients5Response(data, expectedCount) {
  if (!Array.isArray(data)) {
    throw new Error('Unexpected clients5 translation response');
  }
  // Single q param often returns ["translated"] (or [["translated", "src"]])
  if (expectedCount === 1) {
    const first = data[0];
    if (typeof first === 'string') return [first.trim()];
    if (Array.isArray(first) && typeof first[0] === 'string') return [first[0].trim()];
    throw new Error('Unexpected single-item clients5 response');
  }
  // Multiple q params return [["translated1", "src1"], ["translated2", "src2"], ...] or ["t1", "t2", ...]
  const out = data.map((entry) => {
    if (typeof entry === 'string') return entry.trim();
    if (Array.isArray(entry) && typeof entry[0] === 'string') return entry[0].trim();
    return '';
  });
  if (out.length !== expectedCount) {
    throw new Error(`Translation batch mismatch: expected ${expectedCount}, got ${out.length}`);
  }
  return out;
}

async function translateChunkViaClients5(lines, targetLang, signal) {
  const body = new URLSearchParams();
  for (const t of lines) body.append('q', t);
  const url = `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${encodeURIComponent(targetLang)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'User-Agent': 'Mozilla/5.0',
    },
    body,
    signal,
  });
  if (!res.ok) throw new Error(`clients5 HTTP ${res.status}`);
  const data = await res.json();
  return parseClients5Response(data, lines.length);
}

async function translateLineViaMyMemory(text, targetLang, signal) {
  const srcLang = detectTextLanguage(text);
  const url = new URL('https://api.mymemory.translated.net/get');
  url.searchParams.set('q', text);
  url.searchParams.set('langpair', `${srcLang}|${targetLang}`);
  const res = await fetch(url.toString(), { signal });
  if (!res.ok) throw new Error(`mymemory HTTP ${res.status}`);
  const data = await res.json();
  const translated = String(data?.responseData?.translatedText || '').trim();
  if (!translated || /MYMEMORY WARNING/i.test(translated)) {
    throw new Error('mymemory empty/quota');
  }
  return translated;
}

export async function translateTextsBatch(texts, targetLang, { cacheDir = null, signal } = {}) {
  const list = Array.isArray(texts) ? texts : [];
  if (list.length === 0) return [];
  const lang = normLang(targetLang);

  const diskCache = loadDiskCache(cacheDir);
  let diskDirty = false;
  const results = new Array(list.length);
  const pending = []; // { idx, text, key }

  for (let i = 0; i < list.length; i++) {
    const raw = String(list[i] ?? '').trim();
    if (!raw) {
      results[i] = '';
      continue;
    }
    const srcLang = detectTextLanguage(raw);
    if (srcLang === lang) {
      results[i] = raw;
      continue;
    }
    const key = cacheKeyFor(raw, lang);
    if (memCache.has(key)) {
      results[i] = memCache.get(key);
      continue;
    }
    if (typeof diskCache[key] === 'string' && diskCache[key].trim()) {
      memCache.set(key, diskCache[key]);
      results[i] = diskCache[key];
      continue;
    }
    pending.push({ idx: i, text: raw, key });
  }

  for (let start = 0; start < pending.length; start += MAX_BATCH_SIZE) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const chunk = pending.slice(start, start + MAX_BATCH_SIZE);
    let translatedChunk = null;
    try {
      translatedChunk = await translateChunkViaClients5(
        chunk.map((item) => item.text),
        lang,
        signal,
      );
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      translatedChunk = null;
    }

    if (translatedChunk) {
      for (let j = 0; j < chunk.length; j++) {
        const item = chunk[j];
        const val = translatedChunk[j] || item.text;
        results[item.idx] = val;
        if (val && val !== item.text) {
          memCache.set(item.key, val);
          diskCache[item.key] = val;
          diskDirty = true;
        }
      }
      continue;
    }

    // Per-line fallback via MyMemory, then graceful original text
    for (const item of chunk) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      try {
        const val = await translateLineViaMyMemory(item.text, lang, signal);
        results[item.idx] = val;
        memCache.set(item.key, val);
        diskCache[item.key] = val;
        diskDirty = true;
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        results[item.idx] = item.text;
      }
    }
  }

  if (diskDirty) saveDiskCache(cacheDir, diskCache);
  return results;
}
