import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

// Resolve default desktop-app data dir BEFORE importing story-store.mjs so
// Antigravity edits the exact same live projects the user sees in the app.
if (!process.env.COMIC_STUDIO_DATA_DIR) {
  if (process.platform === 'win32' && process.env.APPDATA) {
    const winDefault = path.join(process.env.APPDATA, 'comic-story-veo3-studio', 'data');
    if (fs.existsSync(winDefault)) {
      process.env.COMIC_STUDIO_DATA_DIR = winDefault;
    }
  } else if (process.platform === 'darwin') {
    const macDefault = path.join(os.homedir(), 'Library', 'Application Support', 'comic-story-veo3-studio', 'data');
    if (fs.existsSync(macDefault)) {
      process.env.COMIC_STUDIO_DATA_DIR = macDefault;
    }
  }
}

const APP_ORIGIN = (process.env.COMIC_STUDIO_ORIGIN || 'http://127.0.0.1:3200').replace(/\/+$/, '');

const { listProjects, getProject } = await import('../studio/story-store.mjs');
const { applyAiDirectorPlan, updateAiDirectedScenes } = await import('../studio/ai-director-bridge.mjs');
const { listNarratorVoices, normalizeLanguageCode } = await import('../voice/adam-tts.mjs');

const TOOLS = [
  {
    name: 'list_projects',
    description: 'Liệt kê toàn bộ dự án đang có trong Comic Story Veo 3 Studio (id, tên, số cảnh, số clip đã chọn, trạng thái video lớn).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'get_project',
    description: 'Đọc chi tiết 1 dự án Comic Story Veo 3 Studio (cấu hình, giọng đọc, danh sách phân cảnh). Dùng startScene/endScene khi dự án dài 50–200 cảnh.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'ID dự án cần xem.' },
        startScene: { type: 'number', description: 'Cảnh bắt đầu (1-based, tuỳ chọn).' },
        endScene: { type: 'number', description: 'Cảnh kết thúc (1-based, tuỳ chọn).' },
        includePrompts: { type: 'boolean', description: 'Có trả về imagePrompt/videoPrompt đầy đủ hay không (mặc định false).' },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'list_voices',
    description: 'Lấy danh sách giọng đọc ElevenLabs & CapCut theo ngôn ngữ (ko, ja, en, vi) để AI chọn giọng phù hợp nhất với sắc thái kịch bản.',
    inputSchema: {
      type: 'object',
      properties: {
        language: { type: 'string', enum: ['ko', 'ja', 'en', 'vi'], description: 'Ngôn ngữ kịch bản / giọng đọc.' },
        query: { type: 'string', description: 'Từ khoá lọc theo tên giọng hoặc giới tính (tuỳ chọn).' },
        limit: { type: 'number', description: 'Số giọng tối đa trả về (mặc định 20).' },
      },
      required: ['language'],
    },
  },
  {
    name: 'create_or_update_story_plan',
    description: 'Tạo dự án mới hoặc cập nhật phân cảnh trực tiếp vào Comic Story Veo 3 Studio với khung cảnh, hoạt cảnh, lời thoại khớp nhịp 4s/6s/8s, góc quay, biểu cảm Mascot Mori, sound effect (SFX-only không tiếng nhân vật nói) và giọng đọc đã chọn. App sẽ tự động đồng bộ hiện ra ngay!',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Để trống để tạo dự án mới; truyền ID để cập nhật dự án sẵn có.' },
        name: { type: 'string', description: 'Tên dự án.' },
        scriptText: { type: 'string', description: 'Toàn bộ kịch bản gốc.' },
        language: { type: 'string', enum: ['ko', 'ja', 'en', 'vi'], description: 'Ngôn ngữ lời dẫn & giọng kể.' },
        voiceId: { type: 'string', description: 'ID hoặc tên giọng đọc lấy từ list_voices (vd: Chang wook, Adam, Otani).' },
        voiceReason: { type: 'string', description: 'Lý do ngắn gọn chọn giọng kể này.' },
        preserveCompletedScenes: { type: 'boolean', description: 'Giữ lại ảnh/video đã render của các cảnh cũ (mặc định true).' },
        settings: {
          type: 'object',
          properties: {
            aspectRatio: { type: 'string', enum: ['16:9', '9:16'] },
            clipDurationSec: { type: 'number', enum: [4, 6, 8] },
            outputResolution: { type: 'string', enum: ['1080p', '1440p', '720p'] },
            veoAudioMode: { type: 'string', enum: ['sfx_only', 'mute', 'raw_ambient'] },
            videoOutputCount: { type: 'number', enum: [1, 2, 3, 4] },
            imageOutputCount: { type: 'number', enum: [1, 2, 3, 4] },
            burnSubtitles: { type: 'boolean' },
            syncMode: { type: 'string', enum: ['smart', 'preserve_video'] },
          },
        },
        scenes: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              narrationText: { type: 'string', description: 'Lời thoại sạch khớp thời lượng clip (8s: KO 16-40 ký tự, JA 20-48 ký tự, VI/EN 9-20 từ).' },
              sceneSetting: { type: 'string', description: 'Mô tả chi tiết khung cảnh tĩnh (bối cảnh, ánh sáng, nhân vật, đạo cụ) theo phong cách truyện tranh vẽ tay.' },
              sceneAction: { type: 'string', description: 'Mô tả chuyển động & diễn biến hoạt cảnh 4s/6s/8s (nhân vật ngậm miệng diễn hình thể).' },
              sfxPrompt: { type: 'string', description: 'Sound effect không lời bằng tiếng Anh (vd: soft paper flip, gentle wind whoosh).' },
              shotType: {
                type: 'string',
                enum: ['establishing_wide', 'split_confrontation', 'layered_midground', 'dramatic_closeup', 'analytical_board', 'investigative_detail', 'atmospheric_resolution'],
              },
              cameraMotion: { type: 'string', description: 'Chuyển động máy quay bằng tiếng Anh ngắn gọn.' },
              narratorMode: { type: 'string', enum: ['corner_stand', 'corner_walk', 'story_only', 'mascot_focus'] },
              narratorSide: { type: 'string', enum: ['left', 'right'] },
              narratorExpression: { type: 'string', enum: ['happy', 'curious', 'worried', 'shocked', 'thinking', 'laughing'] },
              imagePrompt: { type: 'string', description: 'Prompt vẽ ảnh khung hình tiếng Anh tuỳ chỉnh (tuỳ chọn).' },
              videoPrompt: { type: 'string', description: 'Prompt video Veo 3 tiếng Anh tuỳ chỉnh (tuỳ chọn; tự chèn luật SFX-only).' },
            },
            required: ['narrationText', 'sceneSetting', 'sceneAction'],
          },
        },
      },
      required: ['scenes'],
    },
  },
  {
    name: 'update_scenes',
    description: 'Chỉnh sửa nhanh 1 hoặc nhiều cảnh cụ thể (theo order hoặc sceneId) và/hoặc đổi giọng đọc, ngôn ngữ, cấu hình của dự án đang có.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        language: { type: 'string', enum: ['ko', 'ja', 'en', 'vi'] },
        voiceId: { type: 'string' },
        settings: { type: 'object' },
        updates: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              sceneId: { type: 'string' },
              order: { type: 'number' },
              narrationText: { type: 'string' },
              sceneSetting: { type: 'string' },
              sceneAction: { type: 'string' },
              sfxPrompt: { type: 'string' },
              shotType: { type: 'string' },
              cameraMotion: { type: 'string' },
              narratorMode: { type: 'string' },
              narratorSide: { type: 'string' },
              narratorExpression: { type: 'string' },
              imagePrompt: { type: 'string' },
              videoPrompt: { type: 'string' },
            },
          },
        },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'trigger_app_action',
    description: 'Gửi lệnh tới app Comic Story Veo 3 Studio đang chạy trên máy (kiểm tra trạng thái, đưa cảnh vào hàng chờ render xoay vòng, hoặc ghép Video Lớn).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'enqueue_render', 'assemble_master'] },
        projectId: { type: 'string' },
        mode: { type: 'string', enum: ['one_shot', 'keyframes', 'videos'], description: 'Dùng cho enqueue_render (mặc định one_shot).' },
        onlyPending: { type: 'boolean', description: 'Chỉ render cảnh chưa có video (mặc định true).' },
        concurrency: { type: 'number', enum: [1, 2, 3, 4], description: 'Số cảnh xoay vòng trên Veo 3 (mặc định 3).' },
      },
      required: ['action'],
    },
  },
];

function sendJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function toolOk(data) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  };
}

function toolErr(message) {
  return {
    isError: true,
    content: [{ type: 'text', text: String(message || 'Unknown error') }],
  };
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'list_projects': {
      const projects = listProjects();
      return toolOk({ dataDir: process.env.COMIC_STUDIO_DATA_DIR || 'default', count: projects.length, projects });
    }
    case 'get_project': {
      const p = getProject(String(args.projectId || ''));
      const total = p.scenes.length;
      const start = Math.max(1, Number(args.startScene) || 1);
      const end = Math.min(total, Number(args.endScene) || total);
      const incPrompts = Boolean(args.includePrompts);
      const scenes = p.scenes.slice(start - 1, end).map((s) => ({
        id: s.id,
        order: s.order,
        narrationText: s.narrationText,
        sceneSetting: s.sceneSetting,
        sceneAction: s.sceneAction,
        sfxPrompt: s.sfxPrompt || '',
        shotType: s.shotType,
        cameraMotion: s.cameraMotion,
        narratorMode: s.narratorMode,
        narratorSide: s.narratorSide,
        narratorExpression: s.narratorExpression,
        estimatedSpeechSec: s.estimatedSpeechSec,
        pacingStatus: s.pacingStatus,
        imageCount: s.keyframeImages?.length || 0,
        videoCount: s.videos?.length || 0,
        selectedVideoCount: s.selectedVideoIds?.length || 0,
        status: s.status,
        ...(incPrompts ? { imagePrompt: s.imagePrompt, videoPrompt: s.videoPrompt } : {}),
      }));
      return toolOk({
        id: p.id,
        name: p.name,
        updatedAt: p.updatedAt,
        settings: p.settings,
        totalScenes: total,
        range: [start, end],
        scenes,
        hasMasterVideo: Boolean(p.masterOutput?.masterVideoFile),
      });
    }
    case 'list_voices': {
      const lang = normalizeLanguageCode(args.language);
      let list = listNarratorVoices(lang);
      const q = String(args.query || '').trim().toLowerCase();
      if (q) {
        list = list.filter((v) => v.name.toLowerCase().includes(q) || v.id.toLowerCase().includes(q) || String(v.gender || '').toLowerCase().includes(q));
      }
      const limit = Math.min(50, Math.max(1, Number(args.limit) || 20));
      return toolOk({
        language: lang,
        totalMatching: list.length,
        voices: list.slice(0, limit).map((v) => ({
          id: v.id,
          name: v.name,
          source: v.source,
          gender: v.gender,
          recommended: Boolean(v.recommended),
        })),
      });
    }
    case 'create_or_update_story_plan': {
      const res = applyAiDirectorPlan(args);
      return toolOk({
        ok: true,
        projectId: res.project.id,
        name: res.project.name,
        language: res.effectiveLang,
        voice: { id: res.chosenVoice.id, name: res.chosenVoice.name },
        sceneCount: res.sceneCount,
        preservedCompletedScenes: res.preservedCount,
        pacingWarnings: res.pacingWarnings,
        updatedAt: res.project.updatedAt,
        note: 'Đã lưu trực tiếp vào Comic Story Veo 3 Studio. Nếu app đang mở, giao diện sẽ tự đồng bộ trong vài giây.',
      });
    }
    case 'update_scenes': {
      const res = updateAiDirectedScenes(args);
      return toolOk({
        ok: true,
        projectId: res.project.id,
        name: res.project.name,
        language: res.effectiveLang,
        voice: res.chosenVoice ? { id: res.chosenVoice.id, name: res.chosenVoice.name } : null,
        updatedCount: res.updatedCount,
        updatedAt: res.project.updatedAt,
      });
    }
    case 'trigger_app_action': {
      const action = String(args.action || 'status');
      const health = await fetch(`${APP_ORIGIN}/api/health`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (!health) {
        return toolOk({
          ok: false,
          appRunning: false,
          origin: APP_ORIGIN,
          message: 'App Comic Story Veo 3 Studio hiện chưa mở. Dự án đã được lưu sẵn trên ổ đĩa — bạn mở app là thấy ngay!',
        });
      }
      if (action === 'status') {
        return toolOk({ ok: true, appRunning: true, origin: APP_ORIGIN, version: health.version, queue: health.queue });
      }
      if (!args.projectId) return toolErr('Thiếu projectId cho hành động ' + action);
      if (action === 'enqueue_render') {
        const resp = await fetch(`${APP_ORIGIN}/api/projects/${encodeURIComponent(args.projectId)}/queue`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            mode: args.mode || 'one_shot',
            onlyPending: args.onlyPending !== false,
            concurrency: Number(args.concurrency) || 3,
          }),
        });
        const data = await resp.json();
        return resp.ok ? toolOk({ ok: true, ...data }) : toolErr(data?.error || `HTTP ${resp.status}`);
      }
      if (action === 'assemble_master') {
        const resp = await fetch(`${APP_ORIGIN}/api/projects/${encodeURIComponent(args.projectId)}/jobs/assemble`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        });
        const data = await resp.json();
        return resp.ok ? toolOk({ ok: true, ...data }) : toolErr(data?.error || `HTTP ${resp.status}`);
      }
      return toolErr(`Hành động không hỗ trợ: ${action}`);
    }
    default:
      return toolErr(`Unknown tool: ${name}`);
  }
}

async function handleRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  const hasId = id !== undefined && id !== null;

  try {
    if (method === 'initialize') {
      sendJson({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: {
            name: 'comic-story-studio',
            version: '1.3.0',
          },
        },
      });
      return;
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return;
    }
    if (method === 'ping') {
      if (hasId) sendJson({ jsonrpc: '2.0', id, result: {} });
      return;
    }
    if (method === 'resources/list') {
      if (hasId) sendJson({ jsonrpc: '2.0', id, result: { resources: [] } });
      return;
    }
    if (method === 'prompts/list') {
      if (hasId) sendJson({ jsonrpc: '2.0', id, result: { prompts: [] } });
      return;
    }
    if (method === 'tools/list') {
      if (hasId) sendJson({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }
    if (method === 'tools/call') {
      const result = await handleToolCall(params?.name, params?.arguments || {});
      if (hasId) sendJson({ jsonrpc: '2.0', id, result });
      return;
    }
    if (hasId) {
      sendJson({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  } catch (err) {
    if (hasId) {
      sendJson({
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: err?.message || String(err) },
      });
    } else {
      process.stderr.write(`[comic-studio-mcp] ${err?.stack || err}\n`);
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch (err) {
    process.stderr.write(`[comic-studio-mcp] Invalid JSON: ${err.message}\n`);
    return;
  }
  handleRpcMessage(msg).catch((err) => {
    process.stderr.write(`[comic-studio-mcp] Unhandled error: ${err?.stack || err}\n`);
  });
});

process.stderr.write('[comic-studio-mcp] Ready on stdio\n');
