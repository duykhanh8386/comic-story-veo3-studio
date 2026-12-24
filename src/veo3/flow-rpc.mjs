import crypto from 'node:crypto';
import fs from 'node:fs';

export const FLOW_HOME_URL = 'https://flow.google.com/';
export const FLOW_BATCH_PATH = '/_/AiSandboxAngularFrontend/data/batchexecute';

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const UUID_RE = new RegExp(`^${UUID_PATTERN}$`, 'i');
const UUID_UPSAMPLED_RE = new RegExp(`^${UUID_PATTERN}(?:_upsampled)?$`, 'i');

let rpcSeq = 0;

function tryParseJson(text) {
  if (typeof text !== 'string') return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function parseBatchExecuteFrames(text) {
  const calls = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line === ")]}'" || /^\d+$/.test(line)) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    for (const entry of parsed) {
      if (Array.isArray(entry) && entry[0] === 'wrb.fr' && typeof entry[1] === 'string') {
        calls.push({
          rpcId: entry[1],
          payload: tryParseJson(entry[2]),
          raw: entry,
        });
      }
    }
  }
  return calls;
}

function findMatchingString(node, regex) {
  if (typeof node === 'string' && regex.test(node)) return node;
  if (!node || typeof node !== 'object') return null;
  const list = Array.isArray(node) ? node : Object.values(node);
  for (const item of list) {
    const hit = findMatchingString(item, regex);
    if (hit) return hit;
  }
  return null;
}

export function extractUuids(node, { allowUpsampled = false } = {}) {
  const out = [];
  const seen = new Set();
  const re = allowUpsampled ? UUID_UPSAMPLED_RE : UUID_RE;
  const walk = (val) => {
    if (typeof val === 'string' && re.test(val.trim())) {
      const clean = val.trim();
      if (!seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
      return;
    }
    if (!val || typeof val !== 'object') return;
    (Array.isArray(val) ? val : Object.values(val)).forEach(walk);
  };
  walk(node);
  return out;
}

export function findBatchRpcError(text, rpcId) {
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line === ")]}'" || /^\d+$/.test(line)) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    const hit = parsed.find(
      (item) => Array.isArray(item) && item[0] === 'wrb.fr' && item[1] === rpcId && item[2] === null && item[5],
    );
    if (!Array.isArray(hit)) continue;
    const reason = findMatchingString(hit[5], /^PUBLIC_ERROR_[A-Z0-9_]+$/i);
    const httpErr = parsed.find(
      (item) => Array.isArray(item) && (item[0] === 'di' || item[0] === 'af.httprm') && typeof item[1] === 'number' && item[1] >= 400,
    );
    return {
      status: Array.isArray(httpErr) ? httpErr[1] : undefined,
      reason: reason || '',
    };
  }
  return null;
}

export class FlowRpcError extends Error {
  constructor(message, status, responseBody = '', rpcId = '') {
    super(message);
    this.status = status;
    this.responseBody = responseBody;
    this.rpcId = rpcId;
  }
}

export function extractErrorReason(responseBody) {
  const str = String(responseBody ?? '');
  try {
    const parsed = JSON.parse(str);
    const details = parsed?.error?.details;
    if (Array.isArray(details)) {
      const r = details.find((d) => typeof d?.reason === 'string')?.reason;
      if (r) return r;
    }
  } catch {
    // ignore
  }
  return str.match(/PUBLIC_ERROR_[A-Z0-9_]+/i)?.[0] || '';
}

export function isAuthExpiredError(status, responseBody) {
  if (status === 401) return true;
  if (status !== 403) return false;
  const lower = `${responseBody ?? ''}`.toLowerCase();
  if (lower.includes('unusual_activity') || lower.includes('quota') || lower.includes('recaptcha')) return false;
  return lower.includes('unauthorized') || lower.includes('login') || lower.includes('session');
}

export function isQuotaError(status, responseBody) {
  const lower = `${responseBody ?? ''}`.toLowerCase();
  return (
    status === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota_reached') ||
    lower.includes('too many requests')
  );
}

export function isAudioFilteredError(err) {
  if (!err) return false;
  if (err?.code === 'audio_filtered' || err?.failureReason === 'PUBLIC_ERROR_AUDIO_FILTERED') return true;
  const text = `${err?.message || ''} ${err?.responseBody || ''}`;
  return /PUBLIC_ERROR_AUDIO_FILTERED/i.test(text);
}

export function isContentSafetyError(err) {
  if (!err) return false;
  if (
    err?.code === 'content_safety' ||
    err?.failureReason === 'PUBLIC_ERROR_UNSAFE_GENERATION' ||
    err?.failureReason === 'PUBLIC_ERROR_DANGER_FILTER'
  ) {
    return true;
  }
  const text = `${err?.message || ''} ${err?.responseBody || ''}`;
  return /PUBLIC_ERROR_UNSAFE_GENERATION|PUBLIC_ERROR_DANGER_FILTER|bộ lọc an toàn nội dung/i.test(text);
}

export function formatFlowError(status, responseBody, modelLabel = '', isVideo = false) {
  const reason = extractErrorReason(responseBody).toUpperCase();
  if (reason === 'PUBLIC_ERROR_PROMINENT_PEOPLE_FILTER_FAILED') {
    return 'Google Flow từ chối vì phát hiện nhân vật nổi tiếng trong ảnh hoặc prompt.';
  }
  if (reason === 'PUBLIC_ERROR_IP_INPUT_IMAGE') {
    return 'Google Flow từ chối ảnh đầu vào do liên quan đến bản quyền / sở hữu trí tuệ.';
  }
  if (reason === 'PUBLIC_ERROR_UNSAFE_GENERATION' || reason === 'PUBLIC_ERROR_DANGER_FILTER') {
    return 'Google Flow từ chối prompt/ảnh do bộ lọc an toàn nội dung. Hãy chỉnh lại mô tả.';
  }
  if (reason === 'PUBLIC_ERROR_MODEL_ACCESS_DENIED') {
    return `Tài khoản hiện tại không có quyền dùng model ${modelLabel || 'đã chọn'}.`;
  }
  if (reason === 'PUBLIC_ERROR_USER_REQUESTS_THROTTLED' || reason === 'PUBLIC_ERROR_UNUSUAL_ACTIVITY_TOO_MUCH_TRAFFIC') {
    return 'Gửi quá nhiều yêu cầu đến Google Flow. Hãy chờ ít phút rồi thử lại.';
  }
  if (reason === 'PUBLIC_ERROR_UNUSUAL_ACTIVITY') {
    return 'Google Flow yêu cầu xác minh trong cửa sổ Chrome. Hãy mở Chrome kiểm tra trực tiếp.';
  }
  if (reason === 'PUBLIC_ERROR_AUDIO_FILTERED') {
    return 'Google Veo 3 chặn âm thanh tự sinh của cảnh này (PUBLIC_ERROR_AUDIO_FILTERED).';
  }
  if (isAuthExpiredError(status, responseBody)) {
    return 'Phiên đăng nhập Google Flow đã hết hạn. Vui lòng đăng nhập lại.';
  }
  if (isQuotaError(status, responseBody)) {
    return isVideo
      ? 'Veo 3 đã hết hạn mức/credit cho model này. Hãy chọn Veo 3.1 - Lite [Lower Priority] hoặc đổi tài khoản.'
      : 'Google Flow tạm giới hạn lượt tạo ảnh. Hãy thử đổi model ảnh hoặc tài khoản.';
  }
  if (reason) return `Google Flow trả về mã lỗi: ${reason}`;
  return `Lỗi Google Flow (HTTP ${status || 'unknown'}).`;
}

export function extractImageRows(payload) {
  const seen = new Set();
  const rows = [];
  if (Array.isArray(payload) && Array.isArray(payload[0])) {
    payload[0].forEach((entry, index) => {
      if (!Array.isArray(entry) || !UUID_RE.test(String(entry[0] ?? ''))) return;
      const mediaId = entry[0];
      if (seen.has(mediaId)) return;
      seen.add(mediaId);
      const meta = entry[6];
      const url = Array.isArray(meta) && Array.isArray(meta[0]) ? meta[0][13] : undefined;
      rows.push({
        index,
        mediaId,
        imageUrl: typeof url === 'string' && /^https?:\/\//.test(url) ? url : undefined,
      });
    });
  }
  if (rows.length > 0) return rows;

  // Fallback for alternate image RPC response shapes (e.g. Z9cAtf / LcEY2c / cz8Z4b)
  const { imageUrls } = extractMediaUrlsFromFlowPayload(payload);
  const uuids = extractUuids(payload);
  uuids.forEach((mediaId, index) => {
    if (seen.has(mediaId)) return;
    seen.add(mediaId);
    const matchedUrl = imageUrls.find((u) => u.toLowerCase().includes(mediaId.toLowerCase()));
    rows.push({
      index,
      mediaId,
      imageUrl: matchedUrl || (uuids.length === 1 ? imageUrls[0] : undefined),
    });
  });
  return rows;
}

function extractResultRows(payload) {
  if (!Array.isArray(payload)) return [];
  if (Array.isArray(payload[3]) && payload[3].every(Array.isArray)) return payload[3];
  if (Array.isArray(payload[2]) && payload[2].every(Array.isArray)) return payload[2];
  return [];
}

async function readFlowWizParams(page) {
  const curUrl = page.url();
  const cached = page._flowWizCache;
  if (cached && cached.url === curUrl && Date.now() - cached.ts < 45_000 && cached.params?.buildLabel) {
    return cached.params;
  }
  const params = await page.evaluate(() => {
    const wiz = window.WIZ_global_data || {};
    const html = document.documentElement.innerHTML;
    const lastBatch = performance
      .getEntriesByType('resource')
      .map((r) => r.name)
      .filter((n) => n.includes('/data/batchexecute'))
      .at(-1);
    const sp = lastBatch ? new URL(lastBatch).searchParams : new URLSearchParams();
    const readKey = (key) => {
      const val = wiz[key];
      if (typeof val === 'string' || typeof val === 'number') return String(val);
      return html.match(new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`))?.[1] || '';
    };
    const findAt = () => {
      const direct = readKey('SNlM0e');
      if (direct) return direct;
      const inputVal = document.querySelector('input[name="at"]')?.value?.trim();
      if (inputVal) return inputVal;
      const metaVal = document.querySelector('meta[name="at"],meta[property="at"]')?.content?.trim();
      if (metaVal) return metaVal;
      return html.match(/AIQ-[A-Za-z0-9._:-]+:\d+/)?.[0] || '';
    };
    return {
      buildLabel: readKey('cfb2h') || sp.get('bl') || '',
      fSid: readKey('FdrFJe') || sp.get('f.sid') || '',
      at: findAt(),
      hl: sp.get('hl') || 'en-GB',
      reqId: Number(sp.get('_reqid')) || Math.floor(Date.now() % 1e8),
    };
  });
  if (params?.buildLabel) {
    page._flowWizCache = { url: curUrl, ts: Date.now(), params };
  }
  return params;
}

export async function callFlowRpcOnPage(page, { rpcId, payload, sourcePath = '/', signal }) {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const wiz = await readFlowWizParams(page);
  if (!wiz.buildLabel) {
    throw new Error('Chưa đọc được thông tin phiên làm việc trên trang Google Flow. Hãy tải lại tab Chrome.');
  }
  const reqId = wiz.reqId + 100_000 + ((rpcSeq += 1) % 10_000);
  const rawRes = await page.evaluate(
    async ({ batchPath, rpcId: id, rpcPayload, sourcePath: sp, wizParams, flowReqId }) => {
      const url = new URL(batchPath, location.origin);
      url.searchParams.set('rpcids', id);
      url.searchParams.set('source-path', sp);
      url.searchParams.set('bl', wizParams.buildLabel);
      if (wizParams.fSid) url.searchParams.set('f.sid', wizParams.fSid);
      url.searchParams.set('hl', wizParams.hl);
      url.searchParams.set('_reqid', String(flowReqId));
      url.searchParams.set('rt', 'c');

      const body = new URLSearchParams();
      body.set('f.req', JSON.stringify([[[id, JSON.stringify(rpcPayload), null, 'generic']]]));
      if (wizParams.at) body.set('at', wizParams.at);

      const res = await fetch(url.toString(), {
        method: 'POST',
        credentials: 'include',
        referrer: new URL(sp, location.origin).toString(),
        headers: {
          'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'x-same-domain': '1',
        },
        body,
      });
      return `${res.status}\n${await res.text()}`;
    },
    { batchPath: FLOW_BATCH_PATH, rpcId, rpcPayload: payload, sourcePath, wizParams: wiz, flowReqId: reqId },
  );

  const nl = rawRes.indexOf('\n');
  const status = Number(rawRes.slice(0, nl)) || 0;
  if (status >= 400) page._flowWizCache = null;
  const text = nl >= 0 ? rawRes.slice(nl + 1) : rawRes;
  const calls = parseBatchExecuteFrames(text);
  return { status, text, calls };
}

export async function createFlowProject(page, title = 'Comic Story Studio', signal) {
  let lastStatus = 0;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await callFlowRpcOnPage(page, {
      rpcId: 'jHPbke',
      payload: ['projects/*', [null, [title]], [null, 22]],
      signal,
    });
    lastStatus = res.status;
    if (res.status >= 400) {
      throw new FlowRpcError(`Không tạo được project trên Google Flow (HTTP ${res.status})`, res.status, res.text, 'jHPbke');
    }
    const payload = res.calls.find((c) => c.rpcId === 'jHPbke')?.payload;
    const projectId = extractUuids(payload)[0];
    if (projectId) return projectId;
    await new Promise((r) => setTimeout(r, attempt * 600));
  }
  throw new Error(`Google Flow không trả về project ID (HTTP ${lastStatus}).`);
}

export async function checkFlowVideoStatus({ page, projectId, mediaId, signal }) {
  const res = await callFlowRpcOnPage(page, {
    rpcId: 'jwpduf',
    sourcePath: `/project/${projectId}`,
    payload: [null, null, [[mediaId]]],
    signal,
  });
  if (res.status >= 400) {
    throw new FlowRpcError(`Không kiểm tra được trạng thái video (HTTP ${res.status})`, res.status, res.text, 'jwpduf');
  }
  const payload = res.calls.find((c) => c.rpcId === 'jwpduf')?.payload;
  const row = extractResultRows(payload)[0];
  const ids = extractUuids(payload, { allowUpsampled: true });
  const resolvedMediaId = (row && UUID_UPSAMPLED_RE.test(String(row[0] ?? '')) ? row[0] : ids[0]) || mediaId;
  const resolvedProjectId = (row && UUID_RE.test(String(row[1] ?? '')) ? row[1] : projectId) || projectId;
  const resolvedWorkflowId = row && UUID_RE.test(String(row[2] ?? '')) ? row[2] : '';

  const statusGroup = row && Array.isArray(row[5]) ? row[5][8] : null;
  const code = Array.isArray(statusGroup) && typeof statusGroup[0] === 'number' ? statusGroup[0] : undefined;
  const state = code === 3 ? 'success' : code === 4 || code === 5 ? 'failed' : 'pending';
  const failReason =
    state === 'failed' && Array.isArray(statusGroup) && Array.isArray(statusGroup[1])
      ? String(statusGroup[1][1] || '')
      : '';

  return {
    state,
    mediaId: resolvedMediaId,
    projectId: resolvedProjectId,
    workflowId: resolvedWorkflowId,
    statusCode: code,
    failureReason: /^PUBLIC_ERROR_[A-Z0-9_]+$/.test(failReason) ? failReason : '',
    payload,
  };
}

const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|gif|bmp)(?:[?#]|$)/i;
const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v)(?:[?#]|$)/i;
const VIDEO_HOST_RE = /(?:flow-content\.google\/video\/|storage\.googleapis\.com|googleusercontent\.com|googlevideo\.com|aisandbox-pa\.googleapis\.com)/i;

export function buildMediaRedirectUrl(mediaId) {
  return `https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=${encodeURIComponent(String(mediaId || '').trim())}`;
}

export function extractMediaUrlsFromFlowPayload(payload, mediaId = '') {
  const videoUrls = [];
  const imageUrls = [];
  const seenVideo = new Set();
  const seenImage = new Set();

  const pushVideo = (url) => {
    if (typeof url !== 'string') return;
    const clean = url.trim();
    if (!/^https?:\/\//i.test(clean) || clean.includes('batchexecute') || IMAGE_EXT_RE.test(clean)) return;
    if (seenVideo.has(clean)) return;
    seenVideo.add(clean);
    videoUrls.push(clean);
  };

  const pushImage = (url) => {
    if (typeof url !== 'string') return;
    const clean = url.trim();
    if (!/^https?:\/\//i.test(clean) || clean.includes('batchexecute') || VIDEO_EXT_RE.test(clean)) return;
    if (seenImage.has(clean)) return;
    seenImage.add(clean);
    imageUrls.push(clean);
  };

  const walk = (node, contextKey = '', inVideoObj = false) => {
    if (!node) return;
    if (typeof node === 'string') {
      const s = node.trim();
      if (!/^https?:\/\//i.test(s) || s.includes('batchexecute')) return;
      const keyLower = String(contextKey || '').toLowerCase();
      if (/flow-content\.google\/video\//i.test(s) || keyLower === 'videouri' || keyLower === 'videourl') {
        pushVideo(s);
        return;
      }
      if (/flow-content\.google\/image\//i.test(s) || keyLower === 'imageuri' || keyLower === 'imageurl') {
        pushImage(s);
        return;
      }
      if (VIDEO_EXT_RE.test(s) || (inVideoObj && VIDEO_HOST_RE.test(s) && !IMAGE_EXT_RE.test(s))) {
        pushVideo(s);
        return;
      }
      if ((keyLower === 'downloadurl' || keyLower === 'signeduri' || keyLower === 'fifeurl' || keyLower === 'uri') && s.length > 16) {
        if (inVideoObj || keyLower.includes('video')) pushVideo(s);
        else if (VIDEO_HOST_RE.test(s) && !IMAGE_EXT_RE.test(s)) pushVideo(s);
        else pushImage(s);
        return;
      }
      if (VIDEO_HOST_RE.test(s) && !IMAGE_EXT_RE.test(s)) {
        if (s.includes('/video/') || s.includes('video') || s.includes('mime=video') || s.includes('mp4')) {
          pushVideo(s);
        }
      }
      if (IMAGE_EXT_RE.test(s) || /flow-content\.google\/image\//i.test(s)) {
        pushImage(s);
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item) => walk(item, contextKey, inVideoObj));
      return;
    }
    if (typeof node === 'object') {
      const obj = node;
      const looksVideo =
        inVideoObj ||
        Boolean(obj.video || obj.generatedVideo || obj.videoUri || obj.videoUrl || String(obj.mimeType || '').startsWith('video/'));
      for (const [k, v] of Object.entries(obj)) {
        const kLower = k.toLowerCase();
        walk(v, k, looksVideo || kLower.includes('video'));
      }
    }
  };

  walk(payload);

  // Prefer URLs matching exact mediaId first
  const cleanId = String(mediaId || '').replace(/_upsampled$/, '').toLowerCase();
  if (cleanId) {
    videoUrls.sort((a, b) => Number(b.toLowerCase().includes(cleanId)) - Number(a.toLowerCase().includes(cleanId)));
    imageUrls.sort((a, b) => Number(b.toLowerCase().includes(cleanId)) - Number(a.toLowerCase().includes(cleanId)));
  }

  return { videoUrls, imageUrls };
}

async function findVideoUrlInDom(page, mediaId) {
  if (!page || !mediaId) return null;
  const cleanId = String(mediaId).replace(/_upsampled$/, '');
  return page
    .evaluate((id) => {
      const videos = Array.from(document.querySelectorAll('video'));
      for (const v of videos) {
        const src = v.currentSrc || v.src || v.querySelector('source')?.src || '';
        if (!/^https?:\/\//i.test(src)) continue;
        if (src.includes(id)) return src;
        let el = v.parentElement;
        for (let depth = 0; depth < 6 && el; depth++) {
          const htmlAttr = `${el.getAttribute('data-media-id') || ''} ${el.getAttribute('data-id') || ''} ${el.getAttribute('href') || ''}`;
          if (htmlAttr.includes(id)) return src;
          el = el.parentElement;
        }
      }
      return null;
    }, cleanId)
    .catch(() => null);
}

export async function fetchFlowAssetDetail({ page, projectId, mediaId, signal, isVideo = false, allowDomFallback = true }) {
  const res = await callFlowRpcOnPage(page, {
    rpcId: 'as29s',
    sourcePath: `/project/${projectId}`,
    payload: [mediaId],
    signal,
  });
  if (res.status >= 400) {
    throw new FlowRpcError(`Không lấy được chi tiết media (HTTP ${res.status})`, res.status, res.text, 'as29s');
  }
  const payload = res.calls.find((c) => c.rpcId === 'as29s')?.payload;
  const strictVideoUrl = findMatchingString(
    payload,
    new RegExp(`^https?:\\/\\/flow-content\\.google\\/video\\/${UUID_PATTERN}(?:_upsampled)?`, 'i'),
  );
  const strictImageUrl = findMatchingString(
    payload,
    new RegExp(`^https?:\\/\\/flow-content\\.google\\/image\\/${UUID_PATTERN}(?:_upsampled)?`, 'i'),
  );
  const extracted = extractMediaUrlsFromFlowPayload(payload, mediaId);

  let videoUrl = strictVideoUrl || extracted.videoUrls[0] || undefined;
  const imageUrl = strictImageUrl || extracted.imageUrls[0] || undefined;

  if (!videoUrl && isVideo && allowDomFallback) {
    const domUrl = await findVideoUrlInDom(page, mediaId);
    if (domUrl) videoUrl = domUrl;
  }

  const row = extractResultRows(payload)[0];
  const resolvedMediaId = (row && UUID_UPSAMPLED_RE.test(String(row[0] ?? '')) ? row[0] : mediaId) || mediaId;

  return {
    mediaId: resolvedMediaId,
    projectId: (row && UUID_RE.test(String(row[1] ?? '')) ? row[1] : projectId) || projectId,
    workflowId: row && UUID_RE.test(String(row[2] ?? '')) ? row[2] : '',
    imageUrl,
    videoUrl,
    redirectVideoUrl: buildMediaRedirectUrl(resolvedMediaId),
    candidateVideoUrls: extracted.videoUrls,
    candidateImageUrls: extracted.imageUrls,
    payload,
  };
}

function isValidMediaBuffer(buf, contentType = '', minBytes = 4096) {
  if (!buf || buf.length < minBytes) return false;
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/json')) return false;
  const head = buf.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html') || head.startsWith('{"error"')) {
    return false;
  }
  return true;
}

export async function downloadMediaBufferFromFlowPage(page, mediaUrl, signal, { minBytes = 4096 } = {}) {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const ua = await page.evaluate(() => navigator.userAgent).catch(() => '');
  const direct = await fetch(mediaUrl, {
    headers: { Referer: FLOW_HOME_URL, ...(ua ? { 'User-Agent': ua } : {}) },
    redirect: 'follow',
    signal,
  }).catch(() => null);
  if (direct?.ok) {
    const buf = Buffer.from(await direct.arrayBuffer());
    if (isValidMediaBuffer(buf, direct.headers.get('content-type'), minBytes)) {
      return buf;
    }
  }

  const pageFetch = await page.evaluate(async (url) => {
    const r = await fetch(url, { credentials: 'include', redirect: 'follow' });
    if (!r.ok) return { ok: false, status: r.status, contentType: '' };
    const contentType = r.headers.get('content-type') || '';
    const blob = await r.blob();
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
      reader.readAsDataURL(blob);
    });
    return { ok: true, status: r.status, contentType, dataUrl };
  }, mediaUrl);

  if (!pageFetch?.ok || !pageFetch.dataUrl) {
    throw new Error(`Tải media thất bại (HTTP ${pageFetch?.status || 'unknown'}).`);
  }
  const idx = pageFetch.dataUrl.indexOf(',');
  const buf = Buffer.from(idx >= 0 ? pageFetch.dataUrl.slice(idx + 1) : pageFetch.dataUrl, 'base64');
  if (!isValidMediaBuffer(buf, pageFetch.contentType, minBytes)) {
    throw new Error(`Dữ liệu media tải về không hợp lệ hoặc quá nhỏ (${buf.length} bytes, type=${pageFetch.contentType || 'unknown'}).`);
  }
  return buf;
}

export function writeBufferAtomically(destPath, buffer) {
  const tmp = `${destPath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, buffer);
    fs.renameSync(tmp, destPath);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}
