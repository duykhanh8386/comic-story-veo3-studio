import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { applyAiDirectorPlan } from './ai-director-bridge.mjs';
import { detectTextLanguage } from './script-planner.mjs';
import { DATA_ROOT, getProject, getProjectPaths, updateProject } from './story-store.mjs';
import { listNarratorVoices, normalizeLanguageCode } from '../voice/adam-tts.mjs';

const CONFIG_FILE = path.join(DATA_ROOT, 'ai-director-config.json');
const DEFAULT_GEMINI_MODEL = 'gemini-helium';
const ALLOWED_PROVIDERS = new Set(['auto', 'agy', 'gemini']);

const NEED_AGY_LOGIN_RE = /login|not authenticated|unauthenticated|sign in|unauthorized|oauth|credentials|auth required|please run.*login/i;

let _cachedAgy = null; // { binPath, version, checkedAt }

export const DIRECTOR_JSON_SCHEMA = {
  type: 'object',
  properties: {
    language: { type: 'string', enum: ['ko', 'ja', 'en', 'vi'] },
    voiceId: { type: 'string' },
    voiceReason: { type: 'string' },
    scenes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          narrationText: { type: 'string' },
          sceneSetting: { type: 'string' },
          sceneAction: { type: 'string' },
          sfxPrompt: { type: 'string' },
          shotType: {
            type: 'string',
            enum: [
              'establishing_wide',
              'split_confrontation',
              'layered_midground',
              'dramatic_closeup',
              'analytical_board',
              'investigative_detail',
              'atmospheric_resolution',
            ],
          },
          narratorMode: {
            type: 'string',
            enum: ['corner_stand', 'corner_walk', 'story_only', 'mascot_focus'],
          },
          narratorSide: { type: 'string', enum: ['left', 'right'] },
          narratorExpression: {
            type: 'string',
            enum: ['happy', 'curious', 'worried', 'shocked', 'thinking', 'laughing'],
          },
          imagePrompt: { type: 'string' },
          videoPrompt: { type: 'string' },
        },
        required: [
          'narrationText',
          'sceneSetting',
          'sceneAction',
          'sfxPrompt',
          'shotType',
          'narratorMode',
          'narratorSide',
          'narratorExpression',
          'imagePrompt',
          'videoPrompt',
        ],
      },
    },
  },
  required: ['language', 'voiceId', 'voiceReason', 'scenes'],
};

function readRawConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8').replace(/^\uFEFF/, ''));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // ignore corrupt config
  }
  return {};
}

function maskApiKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}...${s.slice(-4)}`;
}

export function getAiDirectorConfig({ maskSecret = true } = {}) {
  const raw = readRawConfig();
  const storedKey = String(raw.geminiApiKey || '').trim();
  const envKey = String(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
  const effectiveKey = storedKey || envKey;
  const provider = ALLOWED_PROVIDERS.has(String(raw.provider || '').toLowerCase())
    ? String(raw.provider).toLowerCase()
    : 'auto';
  const geminiModel = String(raw.geminiModel || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
  const agyModel = String(raw.agyModel || '').trim();

  if (maskSecret) {
    return {
      provider,
      hasGeminiApiKey: Boolean(effectiveKey),
      keySource: storedKey ? 'saved' : envKey ? 'env' : 'none',
      geminiApiKeyMasked: maskApiKey(effectiveKey),
      geminiModel,
      agyModel,
    };
  }
  return {
    provider,
    geminiApiKey: effectiveKey,
    hasGeminiApiKey: Boolean(effectiveKey),
    geminiModel,
    agyModel,
  };
}

export function saveAiDirectorConfig(patch = {}) {
  const cur = readRawConfig();
  const next = { ...cur };
  if (patch.provider !== undefined && ALLOWED_PROVIDERS.has(String(patch.provider).toLowerCase())) {
    next.provider = String(patch.provider).toLowerCase();
  }
  if (typeof patch.geminiApiKey === 'string') {
    const clean = patch.geminiApiKey.trim();
    if (patch.clearGeminiApiKey === true) next.geminiApiKey = '';
    else if (clean && !clean.includes('...')) next.geminiApiKey = clean;
  } else if (patch.clearGeminiApiKey === true) {
    next.geminiApiKey = '';
  }
  if (typeof patch.geminiModel === 'string' && patch.geminiModel.trim()) {
    next.geminiModel = patch.geminiModel.trim();
  }
  if (typeof patch.agyModel === 'string') {
    next.agyModel = patch.agyModel.trim();
  }
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return getAiDirectorConfig({ maskSecret: true });
}

export function findAgyExecutable() {
  const exe = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const candidates = [];
  if (process.env.AGY_PATH?.trim()) candidates.push(process.env.AGY_PATH.trim());
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'agy', 'bin', exe));
    if (process.env.USERPROFILE) candidates.push(path.join(process.env.USERPROFILE, '.local', 'bin', exe));
    if (process.env.USERPROFILE) candidates.push(path.join(process.env.USERPROFILE, 'AppData', 'Local', 'agy', 'bin', exe));
  } else {
    if (process.env.HOME) {
      candidates.push(path.join(process.env.HOME, '.local', 'bin', 'agy'));
      candidates.push(path.join(process.env.HOME, '.agy', 'bin', 'agy'));
    }
    candidates.push('/usr/local/bin/agy', '/opt/homebrew/bin/agy');
  }

  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {
      // ignore
    }
  }

  // Fallback: PATH lookup
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    const c = path.join(d, exe);
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {
      // ignore
    }
  }
  return null;
}

export function getAgyStatus({ forceRefresh = false } = {}) {
  if (!forceRefresh && _cachedAgy && Date.now() - _cachedAgy.checkedAt < 30_000) {
    return { installed: Boolean(_cachedAgy.binPath), binPath: _cachedAgy.binPath, version: _cachedAgy.version };
  }
  const binPath = findAgyExecutable();
  let version = '';
  if (binPath) {
    try {
      const res = spawnSync(binPath, ['--version'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 6000,
        encoding: 'utf8',
      });
      version = String(res.stdout || res.stderr || '').trim().split(/\r?\n/)[0] || '';
    } catch {
      version = '';
    }
  }
  _cachedAgy = { binPath, version, checkedAt: Date.now() };
  return { installed: Boolean(binPath), binPath, version };
}

export async function installAgyCli(signal) {
  if (process.platform === 'win32') {
    await new Promise((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://antigravity.google/cli/install.ps1 | iex'],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal },
      );
      let stderr = '';
      child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
      child.on('error', reject);
      child.once('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Cài đặt Antigravity CLI (agy) thất bại (exit ${code}): ${stderr.slice(-400)}`));
      });
    });
  } else {
    await new Promise((resolve, reject) => {
      const child = spawn('sh', ['-c', 'curl -fsSL https://antigravity.google/cli/install.sh | sh'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        signal,
      });
      let stderr = '';
      child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
      child.on('error', reject);
      child.once('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Cài đặt Antigravity CLI (agy) thất bại (exit ${code}): ${stderr.slice(-400)}`));
      });
    });
  }
  return getAgyStatus({ forceRefresh: true });
}

export function openAgyLoginTerminal() {
  const binPath = findAgyExecutable();
  if (!binPath) {
    throw Object.assign(new Error('Chưa cài Antigravity CLI (agy). Hãy bấm nút "⬇ Cài Antigravity CLI" trước.'), { status: 400 });
  }
  if (process.platform === 'win32') {
    const safePath = binPath.replace(/'/g, "''");
    spawn(
      'cmd.exe',
      ['/c', 'start', '""', 'powershell.exe', '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', `& '${safePath}' login`],
      { detached: true, stdio: 'ignore' },
    ).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', ['-a', 'Terminal', binPath], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('x-terminal-emulator', ['-e', `${binPath} login`], { detached: true, stdio: 'ignore' }).unref();
  }
  return { ok: true, binPath };
}

function parseAgyEnvelope(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;
  const tryParse = (str) => {
    try {
      const parsed = JSON.parse(str);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  };
  const direct = tryParse(text);
  if (direct) return direct;
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (line.startsWith('{') && line.endsWith('}')) {
      const parsed = tryParse(line);
      if (parsed) return parsed;
    }
  }
  return null;
}

export function extractJsonObjectFromText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;

  // 1. Direct JSON parse (also unwrap agy --output-format json envelopes)
  const tryParse = (str) => {
    try {
      return JSON.parse(str);
    } catch {
      return null;
    }
  };

  let parsed = tryParse(text);
  if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.scenes)) return parsed;
    for (const key of ['structured_output', 'response', 'result', 'output_text', 'text', 'content']) {
      const inner = parsed[key];
      if (typeof inner === 'string') {
        const nested = extractJsonObjectFromText(inner);
        if (nested && Array.isArray(nested.scenes)) return nested;
      } else if (inner && typeof inner === 'object' && Array.isArray(inner.scenes)) {
        return inner;
      }
    }
  } else {
    // Handle multi-line stdout where warnings/logs precede or follow a JSON envelope line
    const lines = text.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (line.startsWith('{') && line.endsWith('}')) {
        const lineParsed = tryParse(line);
        if (lineParsed && typeof lineParsed === 'object') {
          const nested = extractJsonObjectFromText(line);
          if (nested && Array.isArray(nested.scenes)) return nested;
        }
      }
    }
  }

  // 2. Markdown code fences ```json ... ```
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    parsed = tryParse(fenceMatch[1].trim());
    if (parsed && Array.isArray(parsed.scenes)) return parsed;
  }

  // 3. First balanced {...} block containing "scenes"
  const scenesIdx = text.indexOf('"scenes"');
  if (scenesIdx >= 0) {
    const startIdx = text.lastIndexOf('{', scenesIdx);
    if (startIdx >= 0) {
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let i = startIdx; i < text.length; i++) {
        const ch = text[i];
        if (esc) { esc = false; continue; }
        if (ch === '\\' && inStr) { esc = true; continue; }
        if (ch === '"') { inStr = !inStr; continue; }
        if (inStr) continue;
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            const candidate = tryParse(text.slice(startIdx, i + 1));
            if (candidate && Array.isArray(candidate.scenes)) return candidate;
            break;
          }
        }
      }
    }
  }
  return null;
}

export function buildDirectorSystemInstruction() {
  return [
    'You are the expert AI Storyboard Director for Comic Story Veo 3 Studio.',
    'Analyze the user script, choose the SINGLE best narrator voice from the provided catalog matching the script tone/genre, and divide the story into timed scenes matching clipDurationSec.',
    'Strict rules:',
    '1. Output ONLY valid JSON matching the requested schema (no markdown prose outside JSON).',
    '2. Keep narrationText in the target language ONLY, clean spoken lines with ZERO [tags] or stage directions, tightly paced for clipDurationSec (for 8s: KO 16-40 chars, JA 20-48 chars, VI 9-20 words, EN 9-19 words; scale proportionally for 4s/6s).',
    '3. Write sceneSetting and sceneAction in concise vivid Vietnamese describing the hand-drawn comic world (matching Reference Image 1: bold black ink outlines, vibrant cel/marker shading) and Mascot Mori (matching Reference Image 2: cute 3D paper-cut blue chibi mascot).',
    '4. Vary shotType across consecutive scenes: establishing_wide, split_confrontation, layered_midground, dramatic_closeup, analytical_board, investigative_detail, atmospheric_resolution.',
    '5. Vary narratorMode thoughtfully: alternate corner_stand/corner_walk (left/right), use story_only for intense dramatic peaks, and mascot_focus for key explanations.',
    '6. Keep ALL characters and Mascot Mori SILENT with mouths closed in imagePrompt and videoPrompt. NEVER mention microphones, megaphones, open mouths, talking, whispering, red sirens, or shockwaves. Only depict a phone when the script genuinely mentions a phone/call.',
    '7. Provide a concrete non-vocal English sfxPrompt for every scene (e.g. "soft dossier page flip, subtle room ambience"). Every videoPrompt must include: "AUDIO TRACK (FOLEY SOUND EFFECTS ONLY — MUTE ALL VOICES): Generate ONLY clean non-vocal sound effects (<sfxPrompt>). STRICTLY NO human speech, NO character voices, NO dialogue, NO announcer or narrator voice, NO mumbling, NO crowd chatter."',
    '8. Keep imagePrompt and videoPrompt free of any readable text, letters, numbers, speech bubbles, subtitles, or watermarks.',
    '9. All required information is provided directly in this prompt. Do NOT read external files, run shell commands, or call tools — return the structured JSON response directly. Keep each imagePrompt and videoPrompt concise (~45-75 words) so even long scripts fit cleanly in one JSON response.',
  ].join('\n');
}

export function buildDirectorUserPrompt({ scriptText, settings = {}, targetLanguage, projectId = '' }) {
  const lang = normalizeLanguageCode(targetLanguage || settings.language || detectTextLanguage(scriptText || ''));
  const dur = [4, 6, 8].includes(Number(settings.clipDurationSec)) ? Number(settings.clipDurationSec) : 8;
  const aspect = settings.aspectRatio === '9:16' ? '9:16' : '16:9';
  const voices = listNarratorVoices(lang)
    .slice(0, 18)
    .map((v) => `- id: "${v.id}" | name: "${v.name}" | gender: ${v.gender || 'unknown'}${v.recommended ? ' [RECOMMENDED]' : ''}`)
    .join('\n');

  const lines = [
    projectId ? `Target projectId: ${projectId}` : 'Create a new storyboard plan.',
    `Target narration language: ${lang}`,
    `Clip duration per scene: ${dur}s`,
    `Aspect ratio: ${aspect}`,
    `Available narrator voices for "${lang}":`,
    voices,
    '',
    'USER SCRIPT:',
    String(scriptText || '').trim(),
  ];
  return lines.join('\n');
}

export async function runGeminiDirect({
  projectId,
  scriptText,
  settings = {},
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  signal,
  onProgress,
  fetchImpl = fetch,
}) {
  const targetLang = normalizeLanguageCode(settings.language || detectTextLanguage(scriptText || ''));
  const systemInstruction = buildDirectorSystemInstruction();
  const userPrompt = buildDirectorUserPrompt({ scriptText, settings, targetLanguage: targetLang, projectId });
  const chosenModel = String(model || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;

  onProgress?.({ progress: 18, message: `Đang gửi kịch bản tới Gemini (${chosenModel}) để phân cảnh & chọn giọng...` });

  // 1. Primary: Official Gemini Interactions API (v1)
  let rawText = '';
  const interRes = await fetchImpl('https://generativelanguage.googleapis.com/v1/interactions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      model: chosenModel,
      system_instruction: { parts: [{ text: systemInstruction }] },
      input: { role: 'user', parts: [{ text: userPrompt }] },
      response_format: {
        type: 'json_object',
        mime_type: 'application/json',
        schema: DIRECTOR_JSON_SCHEMA,
      },
      generation_config: {
        temperature: 0.4,
        max_output_tokens: 32768,
      },
    }),
    signal,
  });

  if (interRes.ok) {
    const data = await interRes.json();
    if (typeof data?.output_text === 'string' && data.output_text.trim()) {
      rawText = data.output_text;
    } else if (Array.isArray(data?.steps)) {
      const modelSteps = data.steps.filter((s) => s?.type === 'model_output');
      const parts = modelSteps.flatMap((s) => (Array.isArray(s.content) ? s.content : []));
      rawText = parts.filter((c) => typeof c?.text === 'string').map((c) => c.text).join('\n');
    }
  } else if (interRes.status === 404 || interRes.status === 400 || interRes.status === 405) {
    // 2. Fallback: generateContent endpoint on v1beta
    const fallbackRes = await fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chosenModel)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: 0.4,
            responseMimeType: 'application/json',
            maxOutputTokens: 32768,
          },
        }),
        signal,
      },
    );
    if (!fallbackRes.ok) {
      const errBody = await fallbackRes.text().catch(() => '');
      throw new Error(`Gemini API lỗi (HTTP ${fallbackRes.status}): ${errBody.slice(0, 300)}`);
    }
    const fData = await fallbackRes.json();
    rawText = (fData?.candidates?.[0]?.content?.parts || [])
      .filter((p) => typeof p?.text === 'string')
      .map((p) => p.text)
      .join('\n');
  } else {
    const errBody = await interRes.text().catch(() => '');
    throw new Error(`Gemini API lỗi (HTTP ${interRes.status}): ${errBody.slice(0, 300)}`);
  }

  onProgress?.({ progress: 78, message: 'Đang kiểm tra nhịp đọc, SFX-only & lưu phân cảnh vào dự án...' });
  const plan = extractJsonObjectFromText(rawText);
  if (!plan || !Array.isArray(plan.scenes) || plan.scenes.length === 0) {
    throw new Error('AI không trả về dữ liệu phân cảnh JSON hợp lệ. Vui lòng thử lại.');
  }

  return applyAiDirectorPlan({
    projectId,
    scriptText,
    language: plan.language || targetLang,
    voiceId: plan.voiceId,
    voiceReason: plan.voiceReason || '',
    settings: { ...settings, language: plan.language || targetLang },
    preserveCompletedScenes: true,
    scenes: plan.scenes,
  });
}

export async function runAgyCliDirect({
  projectId,
  scriptText,
  settings = {},
  agyPath,
  agyModel = '',
  signal,
  onProgress,
}) {
  const exe = agyPath || findAgyExecutable();
  if (!exe) {
    const err = new Error('Chưa tìm thấy Antigravity CLI (agy) trên máy.');
    err.code = 'AI_NOT_CONFIGURED';
    throw err;
  }

  const project = getProject(projectId);
  const paths = getProjectPaths(projectId);
  fs.mkdirSync(paths.root, { recursive: true });
  const schemaPath = path.join(paths.root, 'ai_director_schema.json');
  const targetLang = normalizeLanguageCode(settings.language || project.settings?.language || detectTextLanguage(scriptText || ''));

  const fullPrompt = [
    buildDirectorSystemInstruction(),
    '',
    '---',
    '',
    buildDirectorUserPrompt({ scriptText, settings, targetLanguage: targetLang, projectId }),
  ].join('\n');
  fs.writeFileSync(schemaPath, JSON.stringify(DIRECTOR_JSON_SCHEMA), 'utf8');

  onProgress?.({ progress: 15, message: 'Đang gọi Antigravity CLI (agy) tự động phân cảnh & chọn giọng kể...' });

  const args = [
    '--output-format', 'json',
    '--json-schema', schemaPath,
    '--disable-slash-commands',
  ];
  if (agyModel) args.push('--model', agyModel);

  try {
    const { code, stdout, stderr } = await new Promise((resolve, reject) => {
      const child = spawn(exe, args, {
        windowsHide: true,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
        signal,
      });
      child.stdin.on('error', () => { /* ignore EPIPE if child exits early */ });
      child.stdin.end(fullPrompt, 'utf8');

      let out = '';
      let errText = '';
      let timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        reject(new Error('Antigravity CLI (agy) quá thời gian phản hồi (10 phút).'));
      }, 600_000);
      timer.unref?.();

      child.stdout.on('data', (d) => {
        out += d.toString('utf8');
      });
      child.stderr.on('data', (d) => {
        errText += d.toString('utf8');
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.once('close', (exitCode) => {
        clearTimeout(timer);
        resolve({ code: exitCode, stdout: out, stderr: errText });
      });
    });

    const envelope = parseAgyEnvelope(stdout);
    if (code !== 0 || envelope?.status === 'ERROR') {
      const combined = `${envelope?.error || ''}\n${stderr}\n${stdout}`;
      if (NEED_AGY_LOGIN_RE.test(combined)) {
        const err = new Error('Antigravity CLI (agy) chưa đăng nhập. Hãy bấm nút "🔑 Đăng nhập agy (1 lần)" trong cửa sổ cài đặt AI.');
        err.code = 'NEED_AGY_LOGIN';
        throw err;
      }
      const errDetail = String(envelope?.error || stderr || stdout || '').trim().slice(-400);
      throw new Error(`Antigravity CLI lỗi (exit ${code}): ${errDetail}`);
    }

    onProgress?.({ progress: 80, message: 'Đang nhập phân cảnh từ Antigravity CLI vào dự án...' });
    const plan =
      envelope?.structured_output && Array.isArray(envelope.structured_output.scenes)
        ? envelope.structured_output
        : extractJsonObjectFromText(stdout);
    if (!plan || !Array.isArray(plan.scenes) || plan.scenes.length === 0) {
      const snippet = String(envelope?.error || envelope?.response || stderr || stdout || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 240);
      throw new Error(
        snippet
          ? `Antigravity CLI chưa trả về phân cảnh JSON hợp lệ (${snippet}).`
          : 'Antigravity CLI chưa trả về phân cảnh JSON hợp lệ.',
      );
    }

    const applied = applyAiDirectorPlan({
      projectId,
      scriptText,
      language: plan.language || targetLang,
      voiceId: plan.voiceId,
      voiceReason: plan.voiceReason || '',
      settings: { ...settings, language: plan.language || targetLang },
      preserveCompletedScenes: true,
      scenes: plan.scenes,
    });
    return { ...applied, engine: 'agy_json' };
  } finally {
    try {
      if (fs.existsSync(schemaPath)) fs.unlinkSync(schemaPath);
    } catch {
      // ignore
    }
  }
}

export async function runAutoAiDirector({
  projectId,
  scriptText,
  settings = {},
  onProgress,
  signal,
}) {
  const cleanScript = String(scriptText || '').trim();
  if (!cleanScript) {
    throw Object.assign(new Error('Kịch bản đang trống. Hãy dán kịch bản vào ô trước khi bấm.'), { status: 400 });
  }

  // Persist user's latest script & settings before calling AI
  updateProject(projectId, (p) => {
    p.scriptText = cleanScript;
    if (settings && typeof settings === 'object') p.settings = { ...p.settings, ...settings };
    return p;
  });

  const cfg = getAiDirectorConfig({ maskSecret: false });
  const agyPath = findAgyExecutable();

  let engine = cfg.provider;
  if (engine === 'auto') {
    if (cfg.hasGeminiApiKey) engine = 'gemini';
    else if (agyPath) engine = 'agy';
    else {
      const err = new Error('Chưa cấu hình AI 1-Click. Hãy cài/đăng nhập Antigravity CLI (agy) hoặc nhập Gemini API Key (1 lần duy nhất).');
      err.code = 'AI_NOT_CONFIGURED';
      err.status = 400;
      throw err;
    }
  }

  if (engine === 'gemini') {
    if (!cfg.hasGeminiApiKey) {
      const err = new Error('Bạn đang chọn Gemini API nhưng chưa nhập GEMINI_API_KEY.');
      err.code = 'AI_NOT_CONFIGURED';
      err.status = 400;
      throw err;
    }
    const res = await runGeminiDirect({
      projectId,
      scriptText: cleanScript,
      settings,
      apiKey: cfg.geminiApiKey,
      model: cfg.geminiModel,
      signal,
      onProgress,
    });
    return { ...res, engine: `gemini:${cfg.geminiModel}` };
  }

  return runAgyCliDirect({
    projectId,
    scriptText: cleanScript,
    settings,
    agyPath,
    agyModel: cfg.agyModel,
    signal,
    onProgress,
  });
}
