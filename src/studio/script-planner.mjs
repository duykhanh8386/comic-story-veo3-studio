import crypto from 'node:crypto';

export const DEFAULT_COMIC_WORLD_STYLE =
  '2D hand-drawn colorful comic book and editorial cartoon illustration style (matching Reference Image 1 / comic strip style): bold expressive black ink outlines, vibrant cel and watercolor-marker shading, expressive stylized comic characters, detailed storytelling props and items (documents, maps, megaphones, screens, symbolic icons, dynamic comic emphasis lines), rich hand-illustrated background environment, crisp linework, no speech-bubble text, no subtitles, no watermarks.';

export const DEFAULT_MASCOT_NARRATOR_STYLE =
  "Cute 3D-layered paper-cut craft chibi mascot narrator 'Mori' (matching Reference Image 2 / mascot character sheet): small friendly chibi character with spiky navy-blue hair and a bright red ribbon accent on the top-right, cream paper-layered face with large expressive dark oval eyes and rosy cheeks, wearing a dark navy cape with a round gold clasp button, a small red press badge on chest, and a cream crossbody messenger bag.";

export const NARRATOR_MODES = {
  corner_stand: {
    id: 'corner_stand',
    label: 'Mascot đứng góc kể chuyện',
    imageDesc: (side, exprDesc) =>
      `In the foreground bottom-${side} corner (about 22% of frame height), the cute layered paper-cut blue chibi mascot 'Mori' stands firmly in a 3/4 view facing the audience, holding a small presenter pointer or tiny blue microphone, ${exprDesc}, clearly separated with soft drop shadow from the hand-drawn comic story scene behind it.`,
    videoDesc: (side, exprDesc) =>
      `In the foreground bottom-${side} corner, the paper-cut chibi mascot 'Mori' stands gesturing expressively with its free hand and tiny microphone/pointer as if narrating the story to the viewer, ${exprDesc}, blinking naturally with subtle cape sway.`,
  },
  corner_walk: {
    id: 'corner_walk',
    label: 'Mascot đi bộ góc kể chuyện',
    imageDesc: (side, exprDesc) =>
      `In the foreground bottom-${side} corner (about 24% of frame height), the cute layered paper-cut blue chibi mascot 'Mori' is captured mid-stride walking along the bottom edge toward the viewer-side in a lively 3/4 pose, holding a small tablet or mic, ${exprDesc}, visually narrating the hand-drawn comic story unfolding across the main canvas.`,
    videoDesc: (side, exprDesc) =>
      `In the foreground bottom-${side} corner, the paper-cut chibi mascot 'Mori' performs a cute bouncy walking stroll along the bottom foreground path, turning its head 3/4 toward the camera while gesturing cheerfully to narrate the scene, ${exprDesc}, cape and ribbon bouncing softly.`,
  },
  story_only: {
    id: 'story_only',
    label: 'Chỉ cảnh truyện tranh (không Mascot)',
    imageDesc: () =>
      'Full-frame comic story panel focusing 100% on the hand-drawn comic characters, expressive reactions, and storytelling items/props. No corner mascot narrator in this shot.',
    videoDesc: () =>
      'Focus purely on lively 2D hand-drawn comic animation of the story characters, props, and background emphasis lines.',
  },
  mascot_focus: {
    id: 'mascot_focus',
    label: 'Tập trung Mascot thuyết minh',
    imageDesc: (_side, exprDesc) =>
      `In the center-foreground (about 52% of frame height), the cute layered paper-cut blue chibi mascot 'Mori' stands beside a hand-drawn comic display board/map/chart illustrating the key item from the narration, pointing toward it, ${exprDesc}, framed against a clean hand-drawn comic newsroom or storyboard backdrop.`,
    videoDesc: (_side, exprDesc) =>
      `The paper-cut chibi mascot 'Mori' in the center-foreground steps closer, points enthusiastically to the illustrated comic board/chart/props behind it, nods and reacts expressively, ${exprDesc}.`,
  },
};

export const NARRATOR_EXPRESSIONS = {
  happy: { id: 'happy', label: 'Vui vẻ', desc: 'with a cheerful open smile and bright sparkling eyes' },
  curious: { id: 'curious', label: 'Tò mò (?)', desc: 'with a curious tilted head, raised brow, and finger near chin' },
  worried: { id: 'worried', label: 'Lo lắng', desc: 'with slightly furrowed brows and a concerned expressive look' },
  shocked: { id: 'shocked', label: 'Bất ngờ (!!)', desc: 'with wide surprised eyes and an amazed open mouth' },
  thinking: { id: 'thinking', label: 'Suy nghĩ', desc: 'with thoughtful eyes closed and one hand resting under chin' },
  laughing: { id: 'laughing', label: 'Cười tít', desc: 'with joyful curved laughing eyes and warm rosy cheeks' },
};

export const SAMPLE_VIETNAMESE_SCRIPT = `Chào mừng các bạn quay lại với bản tin đặc biệt hôm nay, nơi những câu chuyện nóng hổi được kể bằng nét vẽ truyện tranh sống động.
Ngay giữa bàn tin tức chia đôi, hai nhân vật đối lập cầm loa phóng thanh và xấp tài liệu dày, liên tục tranh luận đầy kịch tính trước hàng loạt ống kính máy quay.
Đằng sau sự ồn ào đó là tấm bản đồ với những mũi tên di chuyển liên tục, kéo theo chiếc điện thoại rung chuông báo động đỏ rực trên mặt bàn.
Người dẫn chuyện nhỏ bé đứng ở góc khung hình chỉ tay vào biểu đồ tăng giảm, nhẹ nhàng giải thích nguyên nhân thực sự ẩn sau từng chi tiết nhỏ.
Và khi mọi ánh đèn sân khấu dịu lại, cả hai phía đặt micro xuống bàn, mở ra một bước ngoặt bất ngờ khiến khán giả phải suy ngẫm.`;

function normalizeSpaces(str) {
  return String(str ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export function countWords(text) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return 0;
  return clean.split(/\s+/).length;
}

export function detectIsVietnamese(text) {
  return /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(String(text ?? ''));
}

export function estimateSpeechSeconds(text, clipDurationSec = 8) {
  const words = countWords(text);
  if (words === 0) return { estimatedSpeechSec: 0, wordCount: 0, pacingStatus: 'empty' };
  const wps = detectIsVietnamese(text) ? 2.85 : 2.6;
  const raw = Math.max(1.2, words / wps);
  const rounded = Math.round(raw * 10) / 10;
  const dur = Number(clipDurationSec) || 8;
  let pacingStatus = 'fit';
  if (rounded > dur * 1.15) pacingStatus = 'long';
  else if (rounded < dur * 0.45) pacingStatus = 'short';
  return {
    estimatedSpeechSec: rounded,
    wordCount: words,
    pacingStatus,
  };
}

function splitLongTextByBudget(text, maxWords) {
  const clean = normalizeSpaces(text);
  if (!clean) return [];
  if (countWords(clean) <= maxWords) return [clean];

  // Try sentence boundaries first
  const sentences = clean
    .split(/(?<=[.!?…;])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const pieces = [];
  let buf = '';

  const flush = () => {
    if (buf.trim()) pieces.push(buf.trim());
    buf = '';
  };

  for (const sentence of sentences) {
    if (countWords(sentence) <= maxWords) {
      if (buf && countWords(`${buf} ${sentence}`) > maxWords) {
        flush();
      }
      buf = buf ? `${buf} ${sentence}` : sentence;
      continue;
    }

    // Sentence alone exceeds budget — split by natural clause punctuation
    flush();
    const clauses = sentence
      .split(/(?<=[,:\u2014\u2013-])\s+/)
      .map((c) => c.trim())
      .filter(Boolean);

    for (const clause of clauses) {
      if (countWords(clause) <= maxWords) {
        if (buf && countWords(`${buf} ${clause}`) > maxWords) flush();
        buf = buf ? `${buf} ${clause}` : clause;
      } else {
        flush();
        const words = clause.split(/\s+/);
        for (let i = 0; i < words.length; i += maxWords) {
          pieces.push(words.slice(i, i + maxWords).join(' '));
        }
      }
    }
    flush();
  }
  flush();
  return pieces;
}

export function splitScriptIntoScenes(scriptText, clipDurationSec = 8) {
  const raw = normalizeSpaces(scriptText);
  if (!raw) return [];

  const dur = [4, 6, 8].includes(Number(clipDurationSec)) ? Number(clipDurationSec) : 8;
  const maxWords = Math.max(8, Math.round(dur * 3.5));

  // Respect explicit scene markers like "Cảnh 1:", "Scene 1:", "1." on separate lines
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  const sceneHeaderRe = /^(?:cảnh|canh|scene|shot|phân cảnh)\s*\d+\s*[:.\-\u2013]\s*/i;
  const numberedLineRe = /^\d+\s*[.)]\s+/;
  const hasExplicitMarkers = lines.some((l) => sceneHeaderRe.test(l) || numberedLineRe.test(l));

  let blocks = [];
  if (hasExplicitMarkers) {
    let current = '';
    for (const line of lines) {
      if (sceneHeaderRe.test(line) || numberedLineRe.test(line)) {
        if (current) blocks.push(current.trim());
        current = line.replace(sceneHeaderRe, '').replace(numberedLineRe, '').trim();
      } else {
        current = current ? `${current} ${line}` : line;
      }
    }
    if (current) blocks.push(current.trim());
  } else {
    // Paragraph/line breaks form natural scene beats
    blocks = lines;
  }

  const results = [];
  for (const block of blocks) {
    const chunks = splitLongTextByBudget(block, maxWords);
    for (const chunk of chunks) {
      if (chunk.trim()) results.push(chunk.trim());
    }
  }
  return results;
}

function guessExpressionFromText(text) {
  const lower = String(text ?? '').toLowerCase();
  if (/[!?]{2}|bất ngờ|sốc|khẩn cấp|chấn động|kinh ngạc|báo động|nóng hổi|đỏ rực/.test(lower)) return 'shocked';
  if (/tại sao|vì sao|liệu|nguyên nhân|có phải|\?/.test(lower)) return 'curious';
  if (/lo lắng|nguy hiểm|căng thẳng|tranh luận|ồn ào|khủng hoảng|sự cố|thách thức/.test(lower)) return 'worried';
  if (/suy ngẫm|bí mật|ẩn sau|phân tích|giải thích|chiến lược/.test(lower)) return 'thinking';
  if (/cười|hài hước|vui vẻ|tuyệt vời|thú vị/.test(lower)) return 'laughing';
  return 'happy';
}

function resolveAutoNarratorMode(defaultMode, index) {
  if (defaultMode === 'alternate') {
    return index % 2 === 0 ? 'corner_stand' : 'corner_walk';
  }
  if (NARRATOR_MODES[defaultMode]) return defaultMode;
  return index % 2 === 0 ? 'corner_stand' : 'corner_walk';
}

export function buildScenePrompts(scene, settings = {}) {
  const aspectRatio = settings.aspectRatio === '9:16' ? '9:16' : '16:9';
  const durationSec = [4, 6, 8].includes(Number(settings.clipDurationSec)) ? Number(settings.clipDurationSec) : 8;
  const comicStyle = (settings.comicWorldStyle || DEFAULT_COMIC_WORLD_STYLE).trim();
  const mascotStyle = (settings.mascotNarratorStyle || DEFAULT_MASCOT_NARRATOR_STYLE).trim();

  const modeKey = NARRATOR_MODES[scene.narratorMode] ? scene.narratorMode : 'corner_stand';
  const modeMeta = NARRATOR_MODES[modeKey];
  const side = scene.narratorSide === 'right' ? 'right' : 'left';
  const exprMeta = NARRATOR_EXPRESSIONS[scene.narratorExpression] || NARRATOR_EXPRESSIONS.happy;
  const narration = String(scene.narrationText || '').trim();
  const visualFocus = String(scene.visualNote || narration).trim();

  const framingLabel =
    aspectRatio === '9:16'
      ? 'Vertical 9:16 illustrated comic frame composition.'
      : 'Widescreen 16:9 illustrated comic frame composition.';

  const includeMascot = modeKey !== 'story_only';

  const imagePromptParts = [
    framingLabel,
    comicStyle,
    `Main story scene depicting: "${visualFocus}". Show expressive hand-drawn comic characters and symbolic storytelling items/props clearly illustrating this beat.`,
  ];

  if (includeMascot) {
    imagePromptParts.push(mascotStyle);
    imagePromptParts.push(modeMeta.imageDesc(side, exprMeta.desc));
  } else {
    imagePromptParts.push(modeMeta.imageDesc(side, exprMeta.desc));
  }

  imagePromptParts.push(
    'Cohesive studio lighting, vivid color separation between the hand-drawn comic background/items and foreground narrator, zero embedded readable text, no letters in speech bubbles, no logos, no subtitles, no watermarks.',
  );

  const imagePrompt = imagePromptParts.join(' ');

  const videoPromptParts = [
    `Animate this exact illustrated frame smoothly for ${durationSec} seconds in a lively 2D hand-drawn comic-book animation style matching the starting image.`,
    `Story action corresponding to: "${visualFocus}". Characters move with expressive cartoon exaggeration, props and storytelling items (maps, papers, microphones, icons, emphasis lines) animate dynamically with crisp comic energy.`,
  ];

  if (includeMascot) {
    videoPromptParts.push(modeMeta.videoDesc(side, exprMeta.desc));
  } else {
    videoPromptParts.push(modeMeta.videoDesc(side, exprMeta.desc));
  }

  videoPromptParts.push(
    'Smooth gentle cinematic parallax push-in camera motion. Maintain identical character designs, paper-cut mascot craft material, and hand-drawn ink comic world textures from the first frame to the last frame. No lip-sync gibberish speech, no text overlays, no watermarks, no abrupt scene cuts.',
  );

  const videoPrompt = videoPromptParts.join(' ');

  return { imagePrompt, videoPrompt };
}

export function planStoryFromScript({ scriptText, settings = {} }) {
  const durationSec = [4, 6, 8].includes(Number(settings.clipDurationSec)) ? Number(settings.clipDurationSec) : 8;
  const defaultMode = settings.defaultNarratorMode || 'alternate';
  const defaultSide = settings.defaultNarratorSide || 'left';
  const beats = splitScriptIntoScenes(scriptText, durationSec);

  return beats.map((narrationText, idx) => {
    const narratorMode = resolveAutoNarratorMode(defaultMode, idx);
    const narratorSide = defaultSide === 'alternate' ? (idx % 2 === 0 ? 'left' : 'right') : defaultSide;
    const narratorExpression = guessExpressionFromText(narrationText);
    const timing = estimateSpeechSeconds(narrationText, durationSec);

    const scene = {
      id: `scene_${crypto.randomUUID().slice(0, 8)}`,
      order: idx + 1,
      narrationText,
      visualNote: '',
      narratorMode,
      narratorSide,
      narratorExpression,
      ...timing,
      imagePrompt: '',
      videoPrompt: '',
      keyframeImages: [],
      selectedImageId: null,
      videos: [],
      selectedVideoIds: [],
      status: 'draft',
      lastError: null,
      notice: null,
    };

    const prompts = buildScenePrompts(scene, settings);
    scene.imagePrompt = prompts.imagePrompt;
    scene.videoPrompt = prompts.videoPrompt;
    return scene;
  });
}
