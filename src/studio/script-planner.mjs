import crypto from 'node:crypto';

export const DEFAULT_COMIC_WORLD_STYLE =
  '2D hand-drawn colorful comic book and editorial cartoon illustration style (matching Reference Image 1 / comic strip style): bold expressive black ink outlines, vibrant cel and watercolor-marker shading, expressive stylized comic characters, detailed storytelling props and environment elements, crisp linework, no speech-bubble text, no subtitles, no watermarks.';

export const DEFAULT_MASCOT_NARRATOR_STYLE =
  "Cute 3D-layered paper-cut craft chibi mascot narrator 'Mori' (matching Reference Image 2 / mascot character sheet): small friendly chibi character with spiky navy-blue hair and a bright red ribbon accent on the top-right, cream paper-layered face with large expressive dark oval eyes and rosy cheeks, wearing a dark navy cape with a round gold clasp button, a small red press badge on chest, and a cream crossbody messenger bag.";

export const NARRATOR_MODES = {
  corner_stand: {
    id: 'corner_stand',
    label: 'Mascot đứng góc kể chuyện',
    imageDesc: (side, exprDesc) =>
      `In the foreground bottom-${side} corner (about 22% of frame height), the cute layered paper-cut blue chibi mascot 'Mori' stands firmly in a 3/4 view facing the audience, holding a small wooden presenter pointer, ${exprDesc}, clearly separated with soft drop shadow from the hand-drawn comic story scene behind it.`,
    videoDesc: (side, exprDesc) =>
      `In the foreground bottom-${side} corner, the paper-cut chibi mascot 'Mori' stands silently presenting the visual scene with expressive hand and wooden pointer gestures while keeping its mouth closed (silent pantomime, zero talking), ${exprDesc}, blinking naturally with subtle cape sway.`,
  },
  corner_walk: {
    id: 'corner_walk',
    label: 'Mascot đi bộ góc kể chuyện',
    imageDesc: (side, exprDesc) =>
      `In the foreground bottom-${side} corner (about 24% of frame height), the cute layered paper-cut blue chibi mascot 'Mori' is captured mid-stride walking along the bottom edge toward the viewer-side in a lively 3/4 pose, holding a compact illustrated storyboard notepad, ${exprDesc}, visually presenting the hand-drawn comic story unfolding across the main canvas.`,
    videoDesc: (side, exprDesc) =>
      `In the foreground bottom-${side} corner, the paper-cut chibi mascot 'Mori' performs a cute bouncy walking stroll along the bottom foreground path, turning its head 3/4 toward the camera while gesturing cheerfully in silent pantomime with its mouth closed (zero talking), ${exprDesc}, cape and ribbon bouncing softly.`,
  },
  story_only: {
    id: 'story_only',
    label: 'Chỉ cảnh truyện tranh (không Mascot)',
    imageDesc: () =>
      'Full-frame comic story panel focusing 100% on the hand-drawn comic characters, expressive silent reactions, and environment storytelling details. No corner mascot narrator in this shot.',
    videoDesc: () =>
      'Focus purely on lively 2D hand-drawn comic animation of the story characters, focal props, and background atmosphere in silent pantomime.',
  },
  mascot_focus: {
    id: 'mascot_focus',
    label: 'Tập trung Mascot thuyết minh',
    imageDesc: (_side, exprDesc) =>
      `In the center-foreground (about 52% of frame height), the cute layered paper-cut blue chibi mascot 'Mori' stands beside a hand-drawn comic visual panel illustrating the key subject, pointing toward it, ${exprDesc}, framed against a clean hand-drawn comic backdrop.`,
    videoDesc: (_side, exprDesc) =>
      `The paper-cut chibi mascot 'Mori' in the center-foreground steps closer, points enthusiastically to the illustrated comic visual panel behind it, nods and reacts with closed-lip expressive pantomime (mouth closed, without speaking), ${exprDesc}.`,
  },
};

export const NARRATOR_EXPRESSIONS = {
  happy: { id: 'happy', label: 'Vui vẻ', desc: 'with a cheerful closed-lip smile and bright sparkling eyes (mouth closed)' },
  curious: { id: 'curious', label: 'Tò mò (?)', desc: 'with a curious tilted head, raised brow, and finger near chin (mouth closed, silent)' },
  worried: { id: 'worried', label: 'Lo lắng', desc: 'with slightly furrowed brows and a concerned expressive look (mouth closed, silent)' },
  shocked: { id: 'shocked', label: 'Bất ngờ (!!)', desc: 'with wide surprised eyes, raised brows, and startled posture (mouth closed, silent reaction)' },
  thinking: { id: 'thinking', label: 'Suy nghĩ', desc: 'with thoughtful eyes closed and one hand resting under chin (mouth closed, silent)' },
  laughing: { id: 'laughing', label: 'Cười tít', desc: 'with joyful curved laughing eyes, warm rosy cheeks, and a soft closed-lip grin (mouth closed)' },
};

export const SHOT_STYLES = {
  establishing_wide: {
    id: 'establishing_wide',
    label: 'Toàn cảnh thiết lập',
    viDesc: 'Toàn cảnh rộng giới thiệu trọn không gian và bối cảnh chính',
    enDesc: 'wide establishing shot showing the full comic environment, spatial depth, and main focal area',
    cameraMotion: 'smooth 2.5D parallax push-in establishing spatial depth',
  },
  split_confrontation: {
    id: 'split_confrontation',
    label: 'Trung cảnh đối đầu',
    viDesc: 'Trung cảnh bố cục chia đôi nhấn mạnh sự đối lập giữa hai phía',
    enDesc: 'dynamic split-frame medium shot highlighting stark contrast and tension between opposing sides',
    cameraMotion: 'dynamic lateral tension pan across opposing sides',
  },
  layered_midground: {
    id: 'layered_midground',
    label: 'Trung cảnh chiều sâu nhiều lớp',
    viDesc: 'Trung cảnh nhiều lớp tiền cảnh – hậu cảnh tạo chiều sâu kể chuyện',
    enDesc: 'layered medium shot with distinct foreground, midground, and background comic storytelling depth',
    cameraMotion: 'gradual dolly-in shifting focus from foreground into midground story elements',
  },
  dramatic_closeup: {
    id: 'dramatic_closeup',
    label: 'Cận cảnh đặc tả kịch tính',
    viDesc: 'Cận cảnh xoáy mạnh vào vật thể trọng tâm và biểu cảm cao trào',
    enDesc: 'dramatic close-up shot framing the focal prop and exaggerated comic character reaction',
    cameraMotion: 'focused dramatic push-in zoom toward the key focal prop and reaction',
  },
  analytical_board: {
    id: 'analytical_board',
    label: 'Trung cảnh bảng phân tích trực quan',
    viDesc: 'Trung cảnh trực quan làm nổi bật dữ liệu, sơ đồ hoặc manh mối chính',
    enDesc: 'clear visual medium shot showcasing illustrated diagrams, clues, or explanatory display elements',
    cameraMotion: 'steady tracking glide across illustrated visual data points',
  },
  investigative_detail: {
    id: 'investigative_detail',
    label: 'Cận cảnh bóc tách chi tiết',
    viDesc: 'Cận cảnh nghiêng soi rõ chi tiết ẩn và mối liên hệ then chốt',
    enDesc: 'angled investigative close-up isolating hidden clues and subtle visual connections',
    cameraMotion: 'exploratory close-up pan revealing connected visual clues',
  },
  atmospheric_resolution: {
    id: 'atmospheric_resolution',
    label: 'Trung-toàn cảnh chuyển bước ngoặt',
    viDesc: 'Trung-toàn cảnh lắng đọng với ánh sáng chuyển sắc mở ra bước ngoặt',
    enDesc: 'balanced medium-wide shot with softening dramatic lighting revealing an emotional turning point',
    cameraMotion: 'contemplative slow pull-back as lighting softens across the scene',
  },
};

const SHOT_ROTATION_ORDER = [
  'establishing_wide',
  'split_confrontation',
  'layered_midground',
  'dramatic_closeup',
  'analytical_board',
  'investigative_detail',
  'atmospheric_resolution',
];

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildUnicodeClusterRegex({ latin = [], cjkPrefixes = [], cjkExact = [] }) {
  const branches = [];
  if (latin.length > 0) {
    const alts = latin.map(escapeRegex).join('|');
    branches.push(`(?<![\\p{L}\\p{N}])(?:${alts})(?![\\p{L}\\p{N}])`);
  }
  if (cjkPrefixes.length > 0) {
    const alts = cjkPrefixes.map(escapeRegex).join('|');
    branches.push(`(?<![\\p{L}\\p{N}])(?:${alts})`);
  }
  if (cjkExact.length > 0) {
    const alts = cjkExact.map(escapeRegex).join('|');
    branches.push(`(?<![\\p{L}\\p{N}])(?:${alts})(?=(?:[은는이가을를에의도과와로으로만]|$|[^\\p{L}\\p{N}]))`);
  }
  return new RegExp(branches.join('|'), 'giu');
}

const VISUAL_CONCEPT_CLUSTERS = [
  {
    id: 'news_studio',
    regex: buildUnicodeClusterRegex({
      latin: ['bản tin', 'tin tức', 'studio', 'phòng thu', 'truyền hình', 'mc', 'phát thanh', 'ống kính', 'máy quay phim', 'bàn tin', 'news', 'broadcast', 'newsroom', 'anchor', 'camera lens', 'press', 'reporter'],
      cjkPrefixes: ['뉴스', '방송', '스튜디오', '카메라', '뉴스룸', '앵커', '보도', 'ニュース', '放送', 'スタジオ', 'カメラ', '報道'],
    }),
    settingVi: 'phòng thu bản tin truyện tranh rực rỡ với bàn dẫn tin, đèn rọi sân khấu và hậu cảnh màn hình minh họa',
    charactersVi: 'các nhân vật biên tập viên và khách mời vẽ tay biểu cảm sinh động',
    propsVi: 'bàn dẫn tin, bảng tin minh họa, máy quay ống kính lớn và thẻ trình bày',
    actionVi: 'đèn studio quét nhẹ, ống kính máy quay hướng vào trung tâm và các nhân vật cử chỉ trình bày dứt khoát',
    settingEn: 'vibrant hand-drawn comic newsroom studio with a curved anchor desk, stage spotlights, and stylized backdrop monitors',
    charactersEn: 'expressive comic news anchors and studio guests in dynamic silent poses (mouths closed)',
    propsEn: 'broadcast desk, editorial briefing boards, presenter pointers, studio cameras, and illustrated newsroom panels',
    lightingEn: 'bright editorial studio key lighting with vivid rim highlights',
    actionEn: 'Studio spotlights sweep gently while camera lenses glide toward the briefing board and characters gesture expressively with mouths closed.',
    comicFxEn: 'Subtle crisp comic emphasis lines and lively broadcast energy accents.',
    sfxEn: 'subtle studio light hum, gentle camera shutter clicks, and soft broadcast swoosh transitions',
    preferredShot: 'establishing_wide',
  },
  {
    id: 'diplomacy_security',
    regex: buildUnicodeClusterRegex({
      latin: ['ngoại giao', 'đàm phán', 'quốc tế', 'an ninh', 'chính phủ', 'hội đàm', 'không phận', 'máy bay không người lái', 'trinh sát', 'biên cương', 'quân sự', 'diplomacy', 'diplomatic', 'summit', 'international', 'security', 'airspace', 'drone', 'government', 'authorities'],
      cjkPrefixes: ['외교', '국제사회', '국제', '안보', '영공', '무인기', '회담', '협상', '정부', '당국', '국방', '안보리', '북한', '한국', '남북', '군사', '外交', '国際', '安全保障', '会談', '政府', '領空', '無人機'],
    }),
    settingVi: 'không gian ngoại giao & an ninh quốc tế vẽ tay trang nghiêm với bàn hội đàm, cờ hiệu trơn và màn hình bản đồ chiến lược',
    charactersVi: 'các nhân vật đại diện và nhà phân tích vẽ tay vẻ mặt nghiêm túc, cử chỉ dứt khoát',
    propsVi: 'bàn hội đàm, tập hồ sơ chiến lược, bảng theo dõi bản đồ và biểu tượng khiên/đường bay minh họa không chữ',
    actionVi: 'đèn chiếu dịu trên bàn hội đàm, các đường quỹ đạo minh họa di chuyển êm trên màn hình hậu cảnh, nhân vật quan sát đầy tập trung',
    settingEn: 'editorial hand-drawn comic diplomatic briefing hall with a sleek conference table, blank symbolic pennants, and strategic map display panels',
    charactersEn: 'composed stylized comic diplomats and analysts gesturing thoughtfully with mouths closed',
    propsEn: 'conference table, thick briefing dossiers, symbolic shield and radar-arc graphics, and illustrated world map panels with zero text',
    lightingEn: 'crisp cool-and-warm balanced editorial lighting conveying serious international focus',
    actionEn: 'Subtle radar-style graphic arcs sweep softly across the backdrop display while characters exchange calm silent glances and gesture toward dossiers.',
    comicFxEn: 'Clean restrained editorial focus lines and calm balanced framing.',
    sfxEn: 'soft conference-room ambience, gentle dossier page flip, and subtle low radar ping whoosh',
    preferredShot: 'layered_midground',
  },
  {
    id: 'debate_conflict',
    regex: buildUnicodeClusterRegex({
      latin: ['tranh luận', 'đối lập', 'đối đầu', 'cãi vã', 'ồn ào', 'kịch tính', 'phản đối', 'xung đột', 'căng thẳng', 'debate', 'argue', 'conflict', 'opposing', 'clash', 'dispute', 'tension'],
      cjkPrefixes: ['토론', '대립', '논쟁', '충돌', '격렬', '반대', '갈등', '긴장', '討論', '対立', '論争', '衝突', '激論', '緊張'],
    }),
    settingVi: 'không gian đối xứng chia đôi hai mảng màu nóng – lạnh thể hiện hai lập trường đối lập căng thẳng',
    charactersVi: 'hai nhân vật truyện tranh đối lập đứng ở hai phía với biểu cảm nghiêm nghị, tay vung dứt khoát',
    propsVi: 'bục trình bày, xấp hồ sơ phản biện và đường phân cách tia chớp mảnh giữa khung hình',
    actionVi: 'hai phía liên tục chỉ tay về bảng minh họa, nghiêng người đối diện đầy kịch tính với vạch nhấn cảm xúc gọn gàng',
    settingEn: 'split-contrast comic arena divided by bold opposing warm and cool color palettes',
    charactersEn: 'two opposing stylized comic characters leaning forward in tense silent postures (mouths closed)',
    propsEn: 'briefing lecterns, stacked dossiers, dramatic pointing gestures, and clean stylized comic divider line',
    lightingEn: 'high-contrast split dramatic lighting emphasizing tension between both sides',
    actionEn: 'Both opposing characters thrust their dossiers forward and recoil in exaggerated silent comic tension with clean motion streaks.',
    comicFxEn: 'Crisp subtle zigzag tension lines and dynamic comic speed streaks.',
    sfxEn: 'crisp comic swoosh whooshes, subtle tense low drum thump, and brisk paper rustling',
    preferredShot: 'split_confrontation',
  },
  {
    id: 'map_strategy',
    regex: buildUnicodeClusterRegex({
      latin: ['bản đồ', 'mũi tên', 'lãnh thổ', 'địa điểm', 'biên giới', 'chiến lược', 'tuyến đường', 'định vị', 'map', 'arrow', 'border', 'route', 'geography', 'strategy', 'peninsula'],
      cjkPrefixes: ['지도', '화살표', '국경', '경로', '전략', '한반도', '영토', '地図', '矢印', '国境', 'ルート', '戦略', '半島'],
    }),
    settingVi: 'hậu cảnh tấm bản đồ minh họa khổ lớn nhiều lớp màu sắc cùng mạng lưới tuyến đường trực quan',
    charactersVi: 'nhân vật đứng cạnh bản đồ quan sát hoặc lần theo hướng di chuyển',
    propsVi: 'bản đồ vẽ tay, các mũi tên chỉ hướng nổi khối, ghim đánh dấu vị trí và vạch đứt quãng nối điểm',
    actionVi: 'các mũi tên minh họa vẽ dần và trượt dọc tuyến đường trên bản đồ, ghim đánh dấu bật nảy lần lượt tạo cảm giác chuyển động liên tục',
    settingEn: 'large illustrated wall map background layered with stylized regions, route lines, and tactile comic paper depth',
    charactersEn: 'expressive comic figures observing and tracking movement across the map with mouths closed',
    propsEn: 'bold hand-drawn directional arrows, pin markers, dashed route trails, and subtle glowing focal markers',
    lightingEn: 'focused warm overhead spotlight illuminating the central map routes',
    actionEn: 'Animated curved arrows sweep along the illustrated routes while pin markers pop gently into place in continuous visual flow.',
    comicFxEn: 'Clean dotted motion trails and crisp comic accent ticks.',
    sfxEn: 'soft marker drawing strokes, light map pin pop clicks, and gentle paper glide swoosh',
    preferredShot: 'layered_midground',
  },
  {
    id: 'phone_call',
    regex: buildUnicodeClusterRegex({
      latin: ['điện thoại', 'cuộc gọi', 'nhấc máy', 'chuông điện thoại', 'bàn phím điện thoại', 'telephone', 'phone call', 'ringing phone', 'smartphone', 'desk phone'],
      cjkPrefixes: ['전화기', '전화벨', '수화기', '통화', '휴대전화', '스마트폰', '電話', '受話器', '着信', 'スマホ'],
    }),
    settingVi: 'góc bàn làm việc vẽ tay rõ nét với chiếc điện thoại đặt ở trung tâm khung hình trong ánh sáng tự nhiên',
    charactersVi: 'nhân vật hướng ánh mắt chú ý về chiếc điện thoại trên bàn',
    propsVi: 'chiếc điện thoại bàn hoặc điện thoại thông minh vẽ tay rõ nét cùng vài nét rung comic tinh gọn',
    actionVi: 'chiếc điện thoại rung nhẹ một nhịp ngắn và nhân vật vươn tay chú ý tới tín hiệu cuộc gọi',
    settingEn: 'clean illustrated tabletop foreground centered on a stylized comic desk telephone under balanced natural lighting',
    charactersEn: 'attentive comic character turning calmly toward the desk phone (mouth closed)',
    propsEn: 'clean hand-drawn telephone with minimal subtle ink ring ticks',
    lightingEn: 'balanced editorial daylight with soft tabletop shadows',
    actionEn: 'The phone gives a brief subtle tap-ring wiggle while minimal black ink tick lines appear beside it and the character leans in silently.',
    comicFxEn: 'Minimal subtle comic ink vibration ticks only.',
    sfxEn: 'brief gentle classic phone ring chime and light wooden desk tap',
    preferredShot: 'dramatic_closeup',
  },
  {
    id: 'charts_finance',
    regex: buildUnicodeClusterRegex({
      latin: ['biểu đồ', 'tăng giảm', 'con số', 'tài chính', 'kinh tế', 'thị trường', 'cổ phiếu', 'tiền', 'giá cả', 'doanh thu', 'ngân sách', 'chart', 'graph', 'finance', 'economy', 'stock', 'money', 'price', 'trend'],
      cjkPrefixes: ['차트', '그래프', '증감', '경제', '주식', '금융', '가격', '수치', '예산', 'グラフ', 'チャート', '増減', '経済', '株価', '金融'],
    }),
    settingVi: 'bối cảnh phân tích trực quan sáng rõ với bảng biểu đồ cột và đường xu hướng vẽ tay nổi bật',
    charactersVi: 'nhân vật hoặc người dẫn đang quan sát, chỉ vào đỉnh và đáy của đường biểu đồ',
    propsVi: 'biểu đồ cột màu sắc, đường xu hướng mũi tên lên xuống, đồng xu minh họa và cân so sánh',
    actionVi: 'các cột biểu đồ nhô lên hạ xuống nhịp nhàng, đường xu hướng vẽ chạy mượt và ánh sáng nhấn đúng điểm biến động trọng tâm',
    settingEn: 'clean illustrated analytical backdrop featuring an oversized hand-drawn visual chart board',
    charactersEn: 'observant comic character reacting silently to rising and falling trend indicators (mouth closed)',
    propsEn: 'colorful rising-and-falling bar charts, curving arrow trend lines, stylized coins, and visual scale markers with zero text',
    lightingEn: 'crisp balanced studio daylight with subtle highlight glow on peak bars',
    actionEn: 'Illustrated bars rise and dip smoothly while the trend arrow traces forward across the chart board.',
    comicFxEn: 'Minimal sparkling accent ticks highlighting key peaks without any letters or numbers.',
    sfxEn: 'light rising chime ticks, subtle wooden board tap, and soft whoosh as bars animate',
    preferredShot: 'analytical_board',
  },
  {
    id: 'clues_investigation',
    regex: buildUnicodeClusterRegex({
      latin: ['nguyên nhân', 'ẩn sau', 'chi tiết nhỏ', 'bí mật', 'kính lúp', 'manh mối', 'sự thật', 'bóc tách', 'giải thích', 'phân tích', 'điều tra', 'tàn tích', 'mảnh vỡ', 'cause', 'hidden', 'detail', 'secret', 'clue', 'magnifying', 'truth', 'explain', 'reveal', 'debris', 'investigate', 'analyze'],
      cjkPrefixes: ['원인', '비밀', '단서', '돋보기', '진실', '설명', '분석', '이유', '잔해', '조사', '검증', '기록', '原因', '秘密', '手がかり', '虫眼鏡', '真実', '解説', '分析', '調査'],
    }),
    settingVi: 'không gian bóc tách manh mối với phông nền dịu và các lớp chi tiết nổi rõ ở trung tâm',
    charactersVi: 'nhân vật chăm chú nghiêng người quan sát hoặc rọi đèn vào chi tiết trọng yếu',
    propsVi: 'kính lúp vẽ tay, dây nối manh mối, bóng đèn ý tưởng và khung nổi phóng to chi tiết',
    actionVi: 'kính lúp rê chậm qua từng lớp chi tiết ẩn, tia sáng nhấn lần lượt bừng lên làm lộ mối liên hệ cốt lõi',
    settingEn: 'intimate illustrated investigation desk and layered clue canvas with clean visual hierarchy',
    charactersEn: 'curious thoughtful comic character leaning in silently to inspect fine visual details (mouth closed)',
    propsEn: 'hand-drawn magnifying glass, subtle connecting threads, lightbulb spark icon, and magnified circular inset frame',
    lightingEn: 'warm focused spotlight slicing through cool muted background tones',
    actionEn: 'A magnifying glass glides gently over the hidden elements as subtle golden highlights reveal how each clue connects.',
    comicFxEn: 'Clean dotted sightlines and soft comic discovery glints.',
    sfxEn: 'soft magnifying-glass whoosh, light paper slide, and gentle crystalline chime glint',
    preferredShot: 'investigative_detail',
  },
  {
    id: 'stage_resolution',
    regex: buildUnicodeClusterRegex({
      latin: ['đèn sân khấu', 'dịu lại', 'bước ngoặt', 'suy ngẫm', 'kết thúc', 'hạ màn', 'tĩnh lặng', 'im lặng', 'thức tỉnh', 'nhận ra', 'stage light', 'dim', 'quiet', 'turning point', 'reflect', 'ending', 'conclusion', 'pause'],
      cjkPrefixes: ['조명', '무대', '내려놓', '반전', '생각', '침묵', '마무리', '잦아', '결론', '照明', '舞台', '転換点', '静か', '考える', '結末', '余韻'],
    }),
    settingVi: 'sân khấu hoặc phòng chính khi ánh đèn dịu xuống thành tông vàng ấm trầm lắng, chiều sâu thoáng đãng',
    charactersVi: 'các nhân vật hạ nhịp, đặt vật đang cầm xuống và nhìn nhau hoặc nhìn xa trầm ngâm',
    propsVi: 'chùm đèn rọi mềm, vật dụng đã đặt yên trên bàn, bóng đổ dài nghệ thuật và hạt sáng lơ lửng',
    actionVi: 'ánh đèn sân khấu mờ dần sang tông ấm dịu, nhân vật từ tốn hạ tay đặt đạo cụ xuống bàn, bầu không khí lắng sâu mở ra dư âm',
    settingEn: 'dramatic comic stage transitioning into serene warm-amber dim lighting with soft elongated shadows',
    charactersEn: 'reflective comic characters easing their posture and pausing calmly in quiet silence (mouths closed)',
    propsEn: 'softly glowing overhead spotlights, gentle drifting dust motes, and resting foreground props on the table',
    lightingEn: 'dimmed golden-hour theatrical backlighting with cool calm ambient fill',
    actionEn: 'Stage spotlights soften gradually to a warm reflective glow as characters lower their arms calmly and pause in contemplation.',
    comicFxEn: 'Soft floating dust motes and gentle breathing stillness matching the turning point.',
    sfxEn: 'warm soft room tone fading gently, subtle light cloth rustle, and calm soft wind chime',
    preferredShot: 'atmospheric_resolution',
  },
  {
    id: 'office_documents',
    regex: buildUnicodeClusterRegex({
      latin: ['tài liệu', 'hồ sơ', 'giấy tờ', 'văn phòng', 'hợp đồng', 'báo cáo', 'chữ ký', 'bàn làm việc', 'document', 'paper', 'file', 'office', 'contract', 'report', 'desk', 'dossier'],
      cjkPrefixes: ['서류', '문서', '사무실', '계약', '책상', '보고서', '자료', '書類', '資料', 'オフィス', '契約', '報告書'],
    }),
    settingVi: 'bối cảnh văn phòng làm việc truyện tranh với chồng hồ sơ dày, kệ sách và ánh đèn bàn ấm',
    charactersVi: 'nhân vật công sở hoặc chuyên gia vẽ tay mang cặp/cầm tập tài liệu',
    propsVi: 'xấp tài liệu dày, kẹp hồ sơ màu, bút máy và dấu đóng minh họa không chữ',
    actionVi: 'các tờ giấy khẽ bay xào xạc hoặc lật trang mượt mà, nhân vật mở tập hồ sơ và nhấn mạnh điểm quan trọng',
    settingEn: 'stylized hand-drawn comic office filled with neatly stacked folders, shelving, and warm desk lamp glow',
    charactersEn: 'expressive office or expert comic characters examining thick dossiers silently (mouths closed)',
    propsEn: 'thick stacks of blank illustrated folders, paper sheets, fountain pen, and stylized ink stamp without readable text',
    lightingEn: 'warm desk-lamp accent paired with crisp daylight office windows',
    actionEn: 'Loose illustrated paper sheets flutter slightly as the character flips a dossier open with crisp expressive motion.',
    comicFxEn: 'Light paper flutter arcs and subtle comic focus ticks.',
    sfxEn: 'crisp paper page turning, soft folder placement thud, and subtle fountain-pen scratch',
    preferredShot: 'layered_midground',
  },
  {
    id: 'street_city',
    regex: buildUnicodeClusterRegex({
      latin: ['đường phố', 'thành phố', 'phố phường', 'xe cộ', 'đám đông', 'ngã tư', 'khu phố', 'vỉa hè', 'mưa', 'bầu trời', 'street', 'city', 'crowd', 'traffic', 'alley', 'rain', 'sidewalk', 'urban', 'town'],
      cjkPrefixes: ['거리', '도시', '군중', '골목', '도심', '都市', '通り', '群衆'],
      cjkExact: ['비', '街', '雨'],
    }),
    settingVi: 'khung cảnh đường phố truyện tranh sinh động với dãy nhà vẽ tay, đèn đường, biển hiệu trơn và chiều sâu phố xá',
    charactersVi: 'nhân vật chính giữa dòng người hoặc sải bước trên vỉa hè phố',
    propsVi: 'dãy nhà phố, đèn đường vàng ấm, xe cộ hoạt hình và chi tiết thời tiết đường phố',
    actionVi: 'ánh đèn phố lung linh, bóng người và xe cộ phía xa chuyển động nhẹ nhàng tạo nhịp sống đô thị sống động',
    settingEn: 'lively hand-drawn comic city street lined with illustrated shopfronts, glowing streetlamps, and deep urban perspective',
    charactersEn: 'stylized comic pedestrians and central story character navigating the street silently (mouths closed)',
    propsEn: 'illustrated buildings, warm streetlamps, stylized vehicles, and atmospheric weather cues without readable signs',
    lightingEn: 'rich atmospheric street lighting with warm shopfront spill and crisp ink shadows',
    actionEn: 'Street lamps cast gentle warm reflections while distant pedestrians and comic vehicles drift smoothly along the avenue.',
    comicFxEn: 'Subtle wind streaks, falling droplets if rainy, and gentle urban parallax.',
    sfxEn: 'soft distant city breeze, faint vehicle pass-by whoosh, and light footsteps on pavement',
    preferredShot: 'establishing_wide',
  },
  {
    id: 'bakery_cafe_shop',
    regex: buildUnicodeClusterRegex({
      latin: ['tiệm bánh', 'bánh mì', 'bánh ngọt', 'quán cà phê', 'cà phê', 'cửa hàng', 'quầy bar', 'bếp', 'món ăn', 'nấu ăn', 'lò nướng', 'bakery', 'bread', 'cake', 'cafe', 'coffee', 'shop', 'kitchen', 'cook', 'oven', 'restaurant'],
      cjkPrefixes: ['빵집', '베이커리', '카페', '커피', '요리', '주방', 'パン屋', 'カフェ', 'コーヒー', '料理', 'キッチン'],
    }),
    settingVi: 'tiệm bánh/quán nhỏ ấm cúng vẽ tay với quầy gỗ, tủ kính trưng bày, đèn thả vàng ấm và mùi thơm bốc khói minh họa',
    charactersVi: 'người thợ/chủ quán mang tạp dề tươi tắn hoặc khách hàng cầm ly nước, ổ bánh nóng',
    propsVi: 'khay bánh mì vàng giòn, lò nướng rực ấm, tách cà phê bốc khói, tạp dề vải và kệ gỗ',
    actionVi: 'làn khói thơm lượn sóng mềm mại bay lên từ bánh/cốc nóng, ánh đèn vàng đung đưa nhẹ và nhân vật chăm chút bày biện đầy ấm áp',
    settingEn: 'cozy hand-drawn comic bakery and cafe interior with warm wooden counters, display shelves, pendant lamps, and tiled walls',
    charactersEn: 'friendly aproned baker or cafe owner and smiling comic customers (mouths closed)',
    propsEn: 'golden crusty loaves on wooden trays, warm oven glow, steaming ceramic coffee cups, pastry tongs, and chalkboard shapes without text',
    lightingEn: 'cozy golden amber interior lighting with soft morning window sunbeams',
    actionEn: 'Gentle curls of warm steam rise from fresh bread and coffee cups while the character arranges the tray with lively joyful gestures.',
    comicFxEn: 'Delicate hand-drawn aroma swirls and cozy sunlit dust motes.',
    sfxEn: 'warm gentle oven crackle, soft wooden tray clink, and delicate ceramic cup clack',
    preferredShot: 'establishing_wide',
  },
  {
    id: 'home_daily',
    regex: buildUnicodeClusterRegex({
      latin: ['nhà', 'phòng khách', 'phòng ngủ', 'gia đình', 'cửa sổ', 'bàn ăn', 'bạn bè', 'home', 'house', 'living room', 'bedroom', 'family', 'window', 'kitchen table', 'friends'],
      cjkPrefixes: ['가족', '창문', '거실', '친구', '家族', 'リビング', '友達'],
      cjkExact: ['집', '家', '窓'],
    }),
    settingVi: 'không gian gia đình gần gũi vẽ tay với cửa sổ đón nắng, đồ nội thất ấm áp và chi tiết sinh hoạt đời thường',
    charactersVi: 'các thành viên gia đình hoặc bạn bè với nét vẽ thân thiện, giàu cảm xúc',
    propsVi: 'ghế sofa, cửa sổ có rèm, khung ảnh trơn, bàn gỗ và đồ vật sinh hoạt ấm cúng',
    actionVi: 'rèm cửa lay nhẹ theo gió, tia nắng ấm dịch chuyển chậm và nhân vật tương tác tự nhiên, biểu cảm giàu tình cảm',
    settingEn: 'warm hand-drawn comic home interior with sunlit windows, cozy furniture, curtains, and charming lived-in details',
    charactersEn: 'warm expressive comic family members or close friends interacting naturally (mouths closed)',
    propsEn: 'wooden table, soft couch, fluttering curtains, potted plants, and framed blank illustrations',
    lightingEn: 'soft golden natural window light casting gentle inviting shadows',
    actionEn: 'Curtains sway softly in the breeze as warm window sunbeams drift across the room and characters exchange expressive gestures.',
    comicFxEn: 'Gentle warm sparkles and subtle storybook ink motion accents.',
    sfxEn: 'soft curtain breeze rustle, light wooden creak, and gentle cozy room ambience',
    preferredShot: 'layered_midground',
  },
  {
    id: 'tech_ai',
    regex: buildUnicodeClusterRegex({
      latin: ['công nghệ', 'ai', 'máy tính', 'laptop', 'màn hình', 'phần mềm', 'robot', 'dữ liệu', 'tương lai', 'technology', 'computer', 'screen', 'software', 'robot', 'digital', 'data', 'cyber', 'code'],
      cjkPrefixes: ['기술', '컴퓨터', '화면', '로봇', '데이터', '인공지능', '技術', 'パソコン', 'ロボット', 'データ'],
    }),
    settingVi: 'không gian công nghệ hiện đại phong cách truyện tranh với màn hình giao diện trực quan và vầng sáng xanh lam',
    charactersVi: 'nhân vật thao tác trước thiết bị số hoặc tương tác với trợ lý robot dễ thương',
    propsVi: 'laptop, màn hình bảng điều khiển trừu tượng, dây dẫn phát sáng và biểu tượng bánh răng/mạng lưới không chữ',
    actionVi: 'các biểu tượng hình học và luồng sáng dữ liệu chạy mượt trên màn hình, nhân vật gõ phím hoặc vuốt chạm đầy hứng khởi',
    settingEn: 'stylized hand-drawn comic tech workspace featuring glowing abstract interfaces and cool cyan-blue accents',
    charactersEn: 'focused modern comic characters interacting silently with sleek digital devices (mouths closed)',
    propsEn: 'illustrated laptop, floating abstract holographic UI cards without text, stylized gears, and subtle circuit glow lines',
    lightingEn: 'cool crisp monitor glow balanced against warm ambient rim light',
    actionEn: 'Glowing abstract interface icons glide gently across screens while the character taps and reacts with energetic precision.',
    comicFxEn: 'Clean luminous pulse rings and minimal digital sparkle ticks.',
    sfxEn: 'soft keyboard taps, subtle clean UI chime blips, and gentle digital hum',
    preferredShot: 'analytical_board',
  },
  {
    id: 'law_court',
    regex: buildUnicodeClusterRegex({
      latin: ['tòa án', 'luật', 'thẩm phán', 'búa', 'công lý', 'kiện', 'xét xử', 'tội phạm', 'cảnh sát', 'court', 'law', 'judge', 'gavel', 'justice', 'trial', 'police'],
      cjkPrefixes: ['법원', '판사', '재판', '경찰', '裁判', '法廷', '弁護士', '警察'],
      cjkExact: ['법'],
    }),
    settingVi: 'khung cảnh phòng xử án / cơ quan pháp lý vẽ tay uy nghiêm với bục gỗ cao và biểu tượng cán cân công lý',
    charactersVi: 'thẩm phán, luật sư hoặc nhân vật đối chất với tư thế dứt khoát',
    propsVi: 'búa gỗ, cán cân công lý, bục phát biểu và dải đèn chiếu từ trên cao',
    actionVi: 'búa gỗ giáng nhịp uy lực, cán cân dao động rồi thăng bằng, ánh sáng nhấn tạo bầu không khí trang nghiêm',
    settingEn: 'classic hand-drawn comic courtroom interior with carved wooden benches, high podium, and grand pillars',
    charactersEn: 'dramatic comic judge, attorneys, and expressive courtroom participants in silent focus (mouths closed)',
    propsEn: 'wooden gavel, brass balance scales of justice, lectern, and heavy velvet drapery',
    lightingEn: 'authoritative top-down dramatic shafts of light contrasting with deep wood shadows',
    actionEn: 'The wooden gavel strikes decisively and the balance scales sway slightly before settling under steady courtroom beams.',
    comicFxEn: 'Sharp comic impact bursts around the gavel and crisp emphasis arcs.',
    sfxEn: 'single resonant wooden gavel tap, subtle brass scale clink, and calm hall reverb',
    preferredShot: 'split_confrontation',
  },
  {
    id: 'history_battle',
    regex: buildUnicodeClusterRegex({
      latin: ['lịch sử', 'chiến trường', 'quân đội', 'cổ đại', 'thế chiến', 'tên lửa', 'vũ khí', 'tướng', 'history', 'ancient', 'army', 'war', 'battle', 'rocket', 'king', 'castle', 'general'],
      cjkPrefixes: ['역사', '전쟁', '군대', '미사일', '병력', '歴史', '戦場', '軍隊', 'ミサイル'],
      cjkExact: ['왕', '성', '王', '城'],
    }),
    settingVi: 'bối cảnh sử thi truyện tranh rộng lớn với thành quách, đồi núi hoặc thao trường nhiều lớp khói bụi minh họa',
    charactersVi: 'các nhân vật lịch sử/chỉ huy vẽ tay trong trang phục đặc trưng với tư thế oai vệ',
    propsVi: 'cờ phướn bay phần phật, thành lũy, mây khói hoạt hình và biểu tượng chiến dịch',
    actionVi: 'cờ phướn tung bay mạnh, khói bụi cuộn nhẹ ở hậu cảnh và máy quay lướt chậm tạo cảm giác sử thi hùng tráng',
    settingEn: 'sweeping hand-drawn editorial comic historical panorama with layered architecture, banners, and stylized smoke clouds',
    charactersEn: 'stylized expressive historical or military comic figures in iconic attire (mouths closed)',
    propsEn: 'rippling flags, fortresses, dramatic stylized dust clouds, and comic burst emblems',
    lightingEn: 'cinematic golden-dusk epic sky lighting with bold ink contrast',
    actionEn: 'Banners billow vigorously in the wind while stylized smoke clouds drift slowly across the dramatic backdrop.',
    comicFxEn: 'Bold ink wind lines and classic comic dynamic framing streaks.',
    sfxEn: 'billowing cloth banner wind whoosh and soft distant low rumble ambience',
    preferredShot: 'establishing_wide',
  },
  {
    id: 'travel_sea_nature',
    regex: buildUnicodeClusterRegex({
      latin: ['biển', 'tàu', 'thuyền', 'rừng', 'núi', 'đảo', 'làng', 'du lịch', 'chuyến đi', 'máy bay', 'xe lửa', 'sea', 'ocean', 'ship', 'boat', 'forest', 'mountain', 'village', 'travel', 'airplane', 'train', 'nature'],
      cjkPrefixes: ['바다', '마을', '여행', '기차', '비행기', '旅行', '電車'],
      cjkExact: ['배', '숲', '산', '海', '船', '森', '山', '村'],
    }),
    settingVi: 'phong cảnh thiên nhiên/hành trình vẽ tay tươi sáng nhiều tầng núi, sông nước hoặc con tàu rẽ sóng giữa trời rộng',
    charactersVi: 'nhân vật lữ hành phóng tầm mắt về phía chân trời đầy háo hức',
    propsVi: 'con thuyền/phương tiện vẽ tay, mây cuộn, hàng cây và va-li/ba-lô hành trình',
    actionVi: 'sóng nước lấp lánh, mây trôi êm, hàng cây rung nhẹ theo gió khi phương tiện lướt tới mượt mà',
    settingEn: 'scenic hand-drawn comic landscape panorama with layered hills, open skies, water reflections, and charming storybook foliage',
    charactersEn: 'adventurous comic travelers looking excitedly toward the horizon (mouths closed)',
    propsEn: 'stylized boat, train or backpack gear, billowing clouds, and fluttering foliage details',
    lightingEn: 'bright crisp sunlit sky with warm golden horizon glow',
    actionEn: 'Stylized clouds drift smoothly overhead while water ripples shimmer and trees sway gently as the journey progresses.',
    comicFxEn: 'Breezy hand-drawn wind curls and gentle environmental parallax.',
    sfxEn: 'soft outdoor breeze, gentle rustling leaves, and calm distant water ripples',
    preferredShot: 'establishing_wide',
  },
  {
    id: 'health_hospital',
    regex: buildUnicodeClusterRegex({
      latin: ['bệnh viện', 'bác sĩ', 'y tế', 'sức khỏe', 'thuốc', 'bệnh', 'phòng khám', 'hospital', 'doctor', 'medical', 'health', 'medicine', 'clinic'],
      cjkPrefixes: ['병원', '의사', '건강', '병원', '病院', '医者', '健康'],
      cjkExact: ['약', '薬'],
    }),
    settingVi: 'không gian y tế sáng sạch vẽ tay với tủ thuốc, rèm xanh dịu và biểu tượng chữ thập xanh nhẹ nhàng',
    charactersVi: 'bác sĩ áo blouse ân cần và bệnh nhân biểu cảm tự nhiên',
    propsVi: 'ống nghe, cặp hồ sơ bệnh án không chữ, nhiệt kế và bình nước ấm',
    actionVi: 'nhân vật bác sĩ gật đầu trấn an, cử chỉ ân cần trong ánh sáng dịu sạch mang lại cảm giác an tâm',
    settingEn: 'clean welcoming hand-drawn comic medical clinic with soft mint walls, tidy shelving, and gentle lighting',
    charactersEn: 'kind reassuring comic doctor in a white coat and attentive patient (mouths closed)',
    propsEn: 'stethoscope, clipboard without text, medicine bottle icons, and gentle health symbol accents',
    lightingEn: 'soft airy clinical daylight with warm comforting highlights',
    actionEn: 'The doctor nods reassuringly with gentle hand gestures while soft light fills the clean clinic.',
    comicFxEn: 'Calm subtle highlight sparkles conveying reassurance and clarity.',
    sfxEn: 'calm soft clinic ambience, light clipboard tap, and gentle reassuring chime',
    preferredShot: 'layered_midground',
  },
  {
    id: 'school_education',
    regex: buildUnicodeClusterRegex({
      latin: ['trường học', 'học sinh', 'giáo viên', 'lớp học', 'sách', 'bài học', 'kiến thức', 'thi cử', 'school', 'student', 'teacher', 'classroom', 'book', 'lesson', 'study'],
      cjkPrefixes: ['학교', '학생', '선생님', '교실', '学校', '生徒', '先生', '教室'],
      cjkExact: ['책', '本'],
    }),
    settingVi: 'lớp học hoặc thư viện truyện tranh đầy màu sắc với kệ sách gỗ, bảng xanh và ánh nắng qua ô cửa',
    charactersVi: 'giáo viên và học sinh chăm chú tương tác, ghi chép hăng say',
    propsVi: 'sách mở, bút chì màu, quả địa cầu nhỏ và chồng vở xếp gọn',
    actionVi: 'trang sách khẽ lật, ánh sáng rọi qua cửa sổ và biểu cảm bừng sáng khi nhân vật hiểu ra vấn đề',
    settingEn: 'bright hand-drawn comic classroom or cozy library lined with wooden bookshelves, desks, and sunny windows',
    charactersEn: 'engaged comic teacher and expressive curious students (mouths closed)',
    propsEn: 'open illustrated books, colorful pencils, desk globe, and blank chalkboard panel with simple visual doodles',
    lightingEn: 'cheerful natural afternoon sunlight streaming across desks',
    actionEn: 'Book pages flutter gently while students lean in attentively and a bright lightbulb-style spark glows above an idea.',
    comicFxEn: 'Playful tiny star sparks and light storybook motion lines.',
    sfxEn: 'soft book page flip, light chalk tap, and playful gentle bell sparkle',
    preferredShot: 'layered_midground',
  },
  {
    id: 'storm_crisis',
    regex: buildUnicodeClusterRegex({
      latin: ['khủng hoảng', 'sự cố', 'bão', 'mất mát', 'sụp đổ', 'thất bại', 'sợ hãi', 'áp lực', 'khó khăn', 'nguy hiểm', 'crisis', 'storm', 'collapse', 'danger', 'fear', 'pressure', 'failure', 'disaster'],
      cjkPrefixes: ['위기', '폭풍', '붕괴', '위험', '압박', '危機', '崩壊', '危険', 'プレッシャー'],
      cjkExact: ['嵐'],
    }),
    settingVi: 'không khí truyện tranh đầy áp lực với bầu trời mây xoáy xám xanh, tia chớp xé ngang và độ tương phản mạnh',
    charactersVi: 'nhân vật lo âu bám chặt đồ vật hoặc gồng mình trước đợt sóng áp lực',
    propsVi: 'mây giông hoạt hình, tia sét chớp sáng, cơn gió thổi xiêu vẹo và giọt mồ hôi biểu cảm',
    actionVi: 'mây đen cuộn mạnh, tia chớp lóe ngắn tạo kịch tính và nhân vật chao đảo nhẹ theo luồng gió dữ',
    settingEn: 'dramatic stormy hand-drawn comic scene with swirling indigo storm clouds, bold rain slashes, and high-contrast silhouettes',
    charactersEn: 'tense worried comic characters bracing silently against fierce pressure (mouths closed)',
    propsEn: 'swirling cartoon storm clouds, jagged lightning accents, blowing debris, and dramatic sweat-drop cues',
    lightingEn: 'moody cool overcast darkness punctuated by sharp electric flashes',
    actionEn: 'Storm clouds churn overhead as brief lightning accents flash and strong wind gusts whip clothing and background elements.',
    comicFxEn: 'Bold diagonal ink wind streaks and tense dramatic shock lines.',
    sfxEn: 'gusty wind whoosh, soft rain patter, and distant muted thunder roll',
    preferredShot: 'dramatic_closeup',
  },
  {
    id: 'victory_celebration',
    regex: buildUnicodeClusterRegex({
      latin: ['chiến thắng', 'thành công', 'chúc mừng', 'vui mừng', 'hạnh phúc', 'bùng nổ', 'vươn lên', 'cười vang', 'tuyệt vời', 'victory', 'success', 'celebrate', 'joy', 'happy', 'cheer', 'confetti', 'triumph'],
      cjkPrefixes: ['승리', '성공', '축하', '기쁨', '환호', '勝利', '成功', '祝福', '喜び', '歓声'],
    }),
    settingVi: 'khung cảnh hân hoan rực rỡ với pháo giấy sắc màu, ánh nắng tỏa tia vàng ấm và bầu không khí tràn năng lượng',
    charactersVi: 'các nhân vật tươi cười rạng rỡ, giơ tay ăn mừng đầy phấn khởi',
    propsVi: 'pháo giấy, ngôi sao lấp lánh, ruy-băng sắc màu và tia hào quang mặt trời kiểu truyện tranh',
    actionVi: 'pháo giấy tung bay lấp lánh, nhân vật nhún nhảy vỗ tay ăn mừng trong ánh sáng bừng nở rực rỡ',
    settingEn: 'bright celebratory hand-drawn comic scene bursting with radial warm starburst rays and joyful color tones',
    charactersEn: 'beaming jubilant comic characters raising arms cheerfully in silent triumph (mouths closed)',
    propsEn: 'colorful falling confetti, ribbon streamers, twinkling star icons, and cheerful radial sunburst lines',
    lightingEn: 'radiant warm sunlit celebration glow with vibrant highlights',
    actionEn: 'Confetti and ribbons cascade joyfully through the air as characters bounce and celebrate silently.',
    comicFxEn: 'Crisp sparkling starburst accents and celebratory comic bounce lines.',
    sfxEn: 'light confetti pop, bright sparkle chimes, and gentle rhythmic clapping without voices',
    preferredShot: 'atmospheric_resolution',
  },
];

const DEFAULT_CLUSTER = {
  id: 'general_story',
  settingVi: 'bối cảnh truyện tranh vẽ tay giàu chi tiết, thể hiện trực tiếp không gian và sự việc được nhắc trong lời thoại',
  charactersVi: 'các nhân vật truyện tranh vẽ tay với biểu cảm rõ nét phù hợp tình huống kể',
  propsVi: 'các đạo cụ và hình ảnh biểu tượng gắn trực tiếp với nội dung câu chuyện',
  actionVi: 'nhân vật chuyển động biểu cảm tự nhiên, chi tiết hậu cảnh có độ sâu lay động mượt mà theo nhịp kể',
  settingEn: 'vivid hand-drawn comic storytelling environment directly illustrating the exact setting implied by the beat',
  charactersEn: 'expressive stylized 2D comic characters acting out the story moment silently (mouths closed)',
  propsEn: 'relevant hand-drawn storytelling props and symbolic visual cues faithful to the scene',
  lightingEn: 'balanced cohesive comic studio lighting with warm key tones and crisp readable silhouettes',
  actionEn: 'Story characters move with lively silent 2D cartoon timing while focal props and background elements animate smoothly with cohesive depth.',
  comicFxEn: 'Subtle crisp comic emphasis accents enhancing emotional clarity.',
  sfxEn: 'gentle comic motion whooshes, soft paper/cloth movement, and subtle neutral ambient foley',
  preferredShot: 'layered_midground',
};

const CONTINUATION_START_RE = /^(?:liên tục|kéo theo|nhẹ nhàng|mở ra|từ đó|đồng thời|sau đó|tiếp theo|tiếp tục|nhưng|tuy nhiên|nhờ vậy|vì vậy|khiến|mà còn|cũng như|and then|meanwhile|leading to|causing|opening|revealing|continuing|한편|그러면서|이어서|동시에|결국|하지만|그리고|一方|そして|しかし|その後)/i;

export const SAMPLE_VIETNAMESE_SCRIPT = `Chào mừng các bạn quay lại với bản tin đặc biệt hôm nay, nơi những câu chuyện nóng hổi được kể bằng nét vẽ truyện tranh sống động.
Ngay giữa bàn tin tức chia đôi, hai nhân vật đối lập cầm loa phóng thanh và xấp tài liệu dày, liên tục tranh luận đầy kịch tính trước hàng loạt ống kính máy quay.
Đằng sau sự ồn ào đó là tấm bản đồ với những mũi tên di chuyển liên tục, kéo theo chiếc điện thoại rung chuông báo động đỏ rực trên mặt bàn.
Người dẫn chuyện nhỏ bé đứng ở góc khung hình chỉ tay vào biểu đồ tăng giảm, nhẹ nhàng giải thích nguyên nhân thực sự ẩn sau từng chi tiết nhỏ.
Và khi mọi ánh đèn sân khấu dịu lại, cả hai phía đặt micro xuống bàn, mở ra một bước ngoặt bất ngờ khiến khán giả phải suy ngẫm.`;

export const SAMPLE_SCRIPTS = {
  vi: SAMPLE_VIETNAMESE_SCRIPT,
  ko: `여러분 안녕하세요! 오늘의 특별한 만화 뉴스 브리핑에 오신 것을 환영합니다. 뜨거운 이슈를 생동감 있는 그림으로 전해드립니다.
두 개로 나뉜 뉴스 데스크 사이에서 대립하는 두 인물이 확성기와 두꺼운 서류를 들고 수많은 카메라 앞에서 격렬하게 토론을 이어갑니다.
그 소란 뒤에는 화살표가 쉴 새 없이 움직이는 커다란 지도가 있고, 책상 위 붉은 경고 전화가 비상 벨을 울립니다.
화면 구석의 작은 마스코트 해설자는 오르내리는 그래프 차트를 가리키며 사건 뒤에 숨은 진짜 원인을 차분하게 설명합니다.
그리고 무대 조명이 서서히 잦아들자 양쪽 모두 마이크를 내려놓으며 모두를 놀라게 할 뜻밖의 반전을 열어보입니다.`,
  ja: `みなさんこんにちは！本日の特別なコミックニュースへようこそ。熱い話題を手描きの漫画でわかりやすくお届けします。
真っ二つに分かれたニュースデスクの間で、対立する二人の人物がメガホンと分厚い書類を手に、カメラの前で激しく論争を続けています。
その騒ぎの背後には矢印が次々と動く大きな地図が広がり、机の上では赤い警報の電話が緊急のベルを鳴らしています。
画面の隅にいる小さなマスコット案内役は上下するグラフを指さしながら、出来事の裏に隠れた本当の原因を丁寧に解説します。
やがて舞台の照明が静かにやわらぐと、双方がマイクを机に置き、誰もが驚く意外な転換点が幕を開けます。`,
  en: `Welcome back to today's special comic news report, where breaking stories come alive in bold hand-drawn ink.
Across a split newsroom desk, two opposing figures raise megaphones and thick dossiers, debating dramatically in front of flashing cameras.
Behind the heated clash stretches a giant strategy map with moving arrows, while a bright red alarm phone rings urgently on the table.
From the corner of the frame, our tiny mascot narrator points to a rising and falling chart, calmly explaining the hidden cause behind every small detail.
Then as the stage spotlights soften to a warm glow, both sides set their microphones down, revealing an unexpected turning point for the audience.`,
};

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

export function countSpokenChars(text) {
  return String(text ?? '').replace(/[\s.,!?;:'"()\[\]{}…—–\-。！？、，「」『』・]/g, '').length;
}

export function detectIsVietnamese(text) {
  return /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(String(text ?? ''));
}

export function detectTextLanguage(text) {
  const s = String(text ?? '');
  if (/[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/.test(s)) return 'ko';
  if (/[\u3040-\u30FF]/.test(s)) return 'ja';
  if (detectIsVietnamese(s)) return 'vi';
  return 'en';
}

function measureSpeechUnits(text, lang) {
  if (lang === 'ko' || lang === 'ja') return countSpokenChars(text);
  return countWords(text);
}

export function getPacingBudget(clipDurationSec = 8, lang = 'vi') {
  const dur = [4, 6, 8].includes(Number(clipDurationSec)) ? Number(clipDurationSec) : 8;
  let b;
  if (lang === 'ko') {
    b = dur === 4
      ? { durationSec: 4, minUnits: 8, targetUnits: 15, maxUnits: 21 }
      : dur === 6
        ? { durationSec: 6, minUnits: 12, targetUnits: 22, maxUnits: 32 }
        : { durationSec: 8, minUnits: 16, targetUnits: 30, maxUnits: 43 };
  } else if (lang === 'ja') {
    b = dur === 4
      ? { durationSec: 4, minUnits: 10, targetUnits: 18, maxUnits: 25 }
      : dur === 6
        ? { durationSec: 6, minUnits: 15, targetUnits: 27, maxUnits: 37 }
        : { durationSec: 8, minUnits: 20, targetUnits: 36, maxUnits: 50 };
  } else if (lang === 'en') {
    b = dur === 4
      ? { durationSec: 4, minUnits: 5, targetUnits: 8, maxUnits: 10 }
      : dur === 6
        ? { durationSec: 6, minUnits: 7, targetUnits: 11, maxUnits: 15 }
        : { durationSec: 8, minUnits: 9, targetUnits: 15, maxUnits: 20 };
  } else {
    b = dur === 4
      ? { durationSec: 4, minUnits: 5, targetUnits: 8, maxUnits: 11 }
      : dur === 6
        ? { durationSec: 6, minUnits: 7, targetUnits: 12, maxUnits: 16 }
        : { durationSec: 8, minUnits: 9, targetUnits: 16, maxUnits: 22 };
  }
  return { ...b, lang, minWords: b.minUnits, targetWords: b.targetUnits, maxWords: b.maxUnits };
}

export function estimateSpeechSeconds(text, clipDurationSec = 8, langHint = null) {
  const spokenChars = countSpokenChars(text);
  const words = countWords(text);
  if (spokenChars === 0 && words === 0) {
    return {
      estimatedSpeechSec: 0,
      wordCount: 0,
      unitType: langHint === 'ko' || langHint === 'ja' ? 'chars' : 'words',
      spokenChars: 0,
      language: langHint || 'vi',
      pacingStatus: 'empty',
    };
  }
  const hasLetters = /[A-Za-zÀ-ỹ\uAC00-\uD7AF\u3040-\u30FF\u4E00-\u9FFF]/.test(String(text ?? ''));
  const lang = hasLetters ? detectTextLanguage(text) : (langHint || 'en');
  const units = measureSpeechUnits(text, lang);
  const rate = lang === 'ko' ? 5.6 : lang === 'ja' ? 6.8 : lang === 'vi' ? 2.85 : 2.6;
  const raw = Math.max(1.2, units / rate);
  const rounded = Math.round(raw * 10) / 10;
  const dur = Number(clipDurationSec) || 8;
  let pacingStatus = 'fit';
  if (rounded > dur * 1.08) pacingStatus = 'long';
  else if (rounded < dur * 0.40) pacingStatus = 'short';
  return {
    estimatedSpeechSec: rounded,
    wordCount: lang === 'ja' ? units : words,
    unitType: lang === 'ja' || lang === 'ko' ? 'chars' : 'words',
    spokenChars,
    language: lang,
    pacingStatus,
  };
}

function cleanSpokenText(raw, lang = 'vi') {
  let s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  s = s.replace(/^[,;:\u2013\u2014、，；\-\s]+/, '');
  s = s.replace(/[,;:\u2013\u2014、，；\-\s]+$/, '');
  s = s.trim();
  if (!s) return '';
  if (lang !== 'ko' && lang !== 'ja') {
    s = s.charAt(0).toUpperCase() + s.slice(1);
  }
  if (!/[.!?…。！？]$/.test(s)) {
    s += lang === 'ja' ? '。' : '.';
  }
  return s;
}

function splitSentenceIntoClauses(sentence, lang = 'vi') {
  const clean = normalizeSpaces(sentence);
  if (!clean) return [];

  // Step 1: Split on natural punctuation boundaries (incl. CJK comma/semicolon)
  let parts = clean
    .split(/(?<=[,;:\u2014\u2013、，；])\s*|\s+[\u2014\u2013]\s+/)
    .map((p) => p.trim())
    .filter(Boolean);

  // Step 2: Further split long clauses at language-specific connectors
  const refined = [];
  const viEnConnectorRe =
    /\s+(?=(?:nhưng|tuy nhiên|trong khi|kéo theo|mở ra|nơi\b|khiến|để\b|vì vậy|cho thấy|đồng thời|rồi\b|và khi|meanwhile|however|which|while|where|causing|revealing)\s)/i;
  const koConnectorRe = /\s+(?=(?:하지만|그러나|한편|그러면서|이어서|동시에|결국|그리고|반면)\s)/;
  const jaConnectorRe = /(?<=から|けれど|ながら|そして|しかし|ため)/;

  const threshold = lang === 'ko' ? 20 : lang === 'ja' ? 24 : 12;
  for (const part of parts) {
    if (measureSpeechUnits(part, lang) > threshold) {
      const re = lang === 'ko' ? koConnectorRe : lang === 'ja' ? jaConnectorRe : viEnConnectorRe;
      const sub = part.split(re).map((s) => s.trim()).filter(Boolean);
      if (sub.length > 1) {
        refined.push(...sub);
        continue;
      }
    }
    refined.push(part);
  }
  return refined;
}

function joinClauseGroup(items, lang) {
  return items
    .join(lang === 'ja' ? '' : ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitSingleOversizedClause(clause, { targetUnits, maxUnits }, lang) {
  const u = measureSpeechUnits(clause, lang);
  if (u <= maxUnits) return [clause];
  if (lang === 'ja') {
    const out = [];
    const chars = Array.from(clause);
    const subK = Math.ceil(u / targetUnits);
    const chunkLen = Math.ceil(chars.length / subK);
    for (let i = 0; i < chars.length; i += chunkLen) {
      const s = chars.slice(i, i + chunkLen).join('').trim();
      if (s) out.push(s);
    }
    return out;
  }
  const words = clause.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return [clause];
  const subK = Math.ceil(u / targetUnits);
  const subTarget = Math.ceil(u / subK);
  const out = [];
  let buf = [];
  let bufUnits = 0;
  for (const w of words) {
    const wu = measureSpeechUnits(w, lang);
    if (buf.length > 0 && bufUnits + wu > maxUnits) {
      out.push(buf.join(' '));
      buf = [w];
      bufUnits = wu;
    } else if (buf.length > 0 && bufUnits >= subTarget && out.length < subK - 1) {
      out.push(buf.join(' '));
      buf = [w];
      bufUnits = wu;
    } else {
      buf.push(w);
      bufUnits += wu;
    }
  }
  if (buf.length > 0) out.push(buf.join(' '));
  return out;
}

function partitionClausesBalanced(clauses, budget) {
  const lang = budget.lang || 'vi';
  const { targetUnits, maxUnits, minUnits } = budget;
  const totalUnits = clauses.reduce((sum, c) => sum + measureSpeechUnits(c, lang), 0);
  if (totalUnits <= maxUnits) return [joinClauseGroup(clauses, lang)];

  const expanded = [];
  for (const c of clauses) {
    expanded.push(...splitSingleOversizedClause(c, budget, lang));
  }

  const n = expanded.length;
  const lens = expanded.map((c) => measureSpeechUnits(c, lang));
  const prefix = [0];
  for (let i = 0; i < n; i++) prefix.push(prefix[i] + lens[i]);

  const minK = Math.max(1, Math.ceil(prefix[n] / maxUnits));
  const targetK = Math.max(minK, Math.ceil(prefix[n] / targetUnits));

  const solveForK = (k) => {
    const INF = 1e9;
    const dp = Array.from({ length: k + 1 }, () => new Array(n + 1).fill(INF));
    const prev = Array.from({ length: k + 1 }, () => new Array(n + 1).fill(-1));
    dp[0][0] = 0;
    for (let g = 1; g <= k; g++) {
      for (let i = g; i <= n; i++) {
        for (let j = g - 1; j < i; j++) {
          if (dp[g - 1][j] >= INF) continue;
          const u = prefix[i] - prefix[j];
          if (u > maxUnits) continue;
          const diff = u - targetUnits;
          const shortPenalty = u < minUnits ? 24 : 0;
          const cost = dp[g - 1][j] + diff * diff + shortPenalty;
          if (cost < dp[g][i]) {
            dp[g][i] = cost;
            prev[g][i] = j;
          }
        }
      }
    }
    if (dp[k][n] >= INF) return null;
    const groups = [];
    let cur = n;
    for (let g = k; g >= 1; g--) {
      const start = prev[g][cur];
      groups.unshift(joinClauseGroup(expanded.slice(start, cur), lang));
      cur = start;
    }
    return { groups, cost: dp[k][n] };
  };

  for (let k = minK; k <= Math.min(n, targetK + 2); k++) {
    const solved = solveForK(k);
    if (solved) return solved.groups;
  }

  const groups = [];
  let buf = '';
  for (const part of expanded) {
    const candidate = buf ? joinClauseGroup([buf, part], lang) : part;
    if (buf && measureSpeechUnits(candidate, lang) > maxUnits) {
      groups.push(buf);
      buf = part;
    } else {
      buf = candidate;
    }
  }
  if (buf) groups.push(buf);
  return groups;
}

function splitTextBalancedByPacing(text, budget) {
  const lang = budget.lang || detectTextLanguage(text);
  const clean = normalizeSpaces(text);
  if (!clean) return [];
  if (measureSpeechUnits(clean, lang) <= budget.maxUnits) {
    const single = cleanSpokenText(clean, lang);
    return single ? [single] : [];
  }

  const sentences = clean
    .split(/(?<=[.!?…。！？])\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const mergedSentences = [];
  for (const sent of sentences) {
    const last = mergedSentences[mergedSentences.length - 1];
    const combined = last ? joinClauseGroup([last, sent], lang) : sent;
    if (
      last &&
      measureSpeechUnits(last, lang) < budget.minUnits &&
      measureSpeechUnits(combined, lang) <= budget.maxUnits
    ) {
      mergedSentences[mergedSentences.length - 1] = combined;
    } else {
      mergedSentences.push(sent);
    }
  }

  const output = [];
  for (const sent of mergedSentences) {
    if (measureSpeechUnits(sent, lang) <= budget.maxUnits) {
      const c = cleanSpokenText(sent, lang);
      if (c) output.push(c);
      continue;
    }
    const clauses = splitSentenceIntoClauses(sent, lang);
    const groups = partitionClausesBalanced(clauses, budget);
    for (const grp of groups) {
      const c = cleanSpokenText(grp, lang);
      if (c) output.push(c);
    }
  }
  return output;
}

function extractInlineStageDirections(line) {
  let explicitSetting = '';
  let explicitAction = '';
  let remainder = String(line ?? '');

  const bracketRe = /\[([^\]]+)\]/g;
  remainder = remainder.replace(bracketRe, (_full, inner) => {
    const content = inner.trim();
    const settingMatch = /^(?:khung cảnh|bối cảnh|không gian|setting|scene|배경|장소|무대|背景|舞台)\s*[:\-–：]\s*(.+)$/i.exec(content);
    if (settingMatch) {
      explicitSetting = explicitSetting ? `${explicitSetting}; ${settingMatch[1].trim()}` : settingMatch[1].trim();
      return ' ';
    }
    const actionMatch = /^(?:hoạt cảnh|hành động|diễn biến|chuyển động|action|motion|연출|동작|액션|화면|演出|動き|アクション)\s*[:\-–：]\s*(.+)$/i.exec(content);
    if (actionMatch) {
      explicitAction = explicitAction ? `${explicitAction}; ${actionMatch[1].trim()}` : actionMatch[1].trim();
      return ' ';
    }
    return ' ';
  });

  const parenRe = /\(([^)]+)\)/g;
  remainder = remainder.replace(parenRe, (full, inner) => {
    const content = inner.trim();
    const settingMatch = /^(?:khung cảnh|bối cảnh|không gian|setting|배경|장소|무대|背景|舞台)\s*[:\-–：]\s*(.+)$/i.exec(content);
    if (settingMatch) {
      explicitSetting = explicitSetting ? `${explicitSetting}; ${settingMatch[1].trim()}` : settingMatch[1].trim();
      return ' ';
    }
    const actionMatch = /^(?:hoạt cảnh|hành động|diễn biến|chuyển động|action|motion|연출|동작|액션|화면|演出|動き|アクション)\s*[:\-–：]\s*(.+)$/i.exec(content);
    if (actionMatch) {
      explicitAction = explicitAction ? `${explicitAction}; ${actionMatch[1].trim()}` : actionMatch[1].trim();
      return ' ';
    }
    return full;
  });

  return {
    text: remainder.replace(/\s+/g, ' ').trim(),
    explicitSetting,
    explicitAction,
  };
}

export function parseScriptIntoRawBeats(scriptText, clipDurationSec = 8, langOverride = null) {
  const raw = normalizeSpaces(scriptText);
  if (!raw) return [];

  const detectedLang = langOverride || detectTextLanguage(raw);
  const budget = getPacingBudget(clipDurationSec, detectedLang);
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);

  const sceneHeaderRe = /^(?:\[\s*)?(?:cảnh|canh|scene|shot|phân cảnh|장면|씬|シーン|場面)\s*\d+\s*(?:\]\s*[:.\-\u2013：]?|[:.\-\u2013：])\s*(.*)$/i;
  const numberedLineRe = /^\d+\s*[.)]\s+(.*)$/;
  const settingLineRe = /^(?:khung cảnh|bối cảnh|không gian|setting|배경|장소|무대|背景|舞台)\s*[:\-–：]\s*(.+)$/i;
  const actionLineRe = /^(?:hoạt cảnh|hành động|diễn biến|chuyển động|action|motion|연출|동작|액션|화면|演出|動き|アクション)\s*[:\-–：]\s*(.+)$/i;
  const dialogueLineRe = /^(?:lời thoại|lời dẫn|thoại|voice|narration|adam|대사|내레이션|나레이션|해설|セリフ|ナレーション)\s*[:\-–：]\s*(.+)$/i;

  const hasStructuredSyntax = lines.some(
    (l) =>
      sceneHeaderRe.test(l) ||
      numberedLineRe.test(l) ||
      settingLineRe.test(l) ||
      actionLineRe.test(l) ||
      dialogueLineRe.test(l),
  );

  const rawBlocks = [];
  if (hasStructuredSyntax) {
    let cur = null;
    const ensureCur = () => {
      if (!cur) cur = { narrationParts: [], explicitSetting: '', explicitAction: '' };
      return cur;
    };
    const pushCur = () => {
      if (!cur) return;
      const joined = cur.narrationParts.join(' ').trim();
      if (joined || cur.explicitSetting || cur.explicitAction) {
        rawBlocks.push({
          text: joined,
          explicitSetting: cur.explicitSetting,
          explicitAction: cur.explicitAction,
        });
      }
      cur = null;
    };

    for (const line of lines) {
      const hdr = sceneHeaderRe.exec(line) || numberedLineRe.exec(line);
      if (hdr) {
        pushCur();
        cur = { narrationParts: [], explicitSetting: '', explicitAction: '' };
        const tail = (hdr[1] || '').trim();
        if (tail) {
          const sHit = settingLineRe.exec(tail);
          const aHit = actionLineRe.exec(tail);
          const dHit = dialogueLineRe.exec(tail);
          if (sHit) cur.explicitSetting = sHit[1].trim();
          else if (aHit) cur.explicitAction = aHit[1].trim();
          else if (dHit) cur.narrationParts.push(dHit[1].trim());
          else {
            const ex = extractInlineStageDirections(tail);
            if (ex.explicitSetting) cur.explicitSetting = ex.explicitSetting;
            if (ex.explicitAction) cur.explicitAction = ex.explicitAction;
            if (ex.text) cur.narrationParts.push(ex.text);
          }
        }
        continue;
      }

      const sHit = settingLineRe.exec(line);
      if (sHit) {
        const b = ensureCur();
        b.explicitSetting = b.explicitSetting ? `${b.explicitSetting}; ${sHit[1].trim()}` : sHit[1].trim();
        continue;
      }
      const aHit = actionLineRe.exec(line);
      if (aHit) {
        const b = ensureCur();
        b.explicitAction = b.explicitAction ? `${b.explicitAction}; ${aHit[1].trim()}` : aHit[1].trim();
        continue;
      }
      const dHit = dialogueLineRe.exec(line);
      if (dHit) {
        const b = ensureCur();
        const ex = extractInlineStageDirections(dHit[1].trim());
        if (ex.explicitSetting) b.explicitSetting = b.explicitSetting ? `${b.explicitSetting}; ${ex.explicitSetting}` : ex.explicitSetting;
        if (ex.explicitAction) b.explicitAction = b.explicitAction ? `${b.explicitAction}; ${ex.explicitAction}` : ex.explicitAction;
        if (ex.text) b.narrationParts.push(ex.text);
        continue;
      }

      const b = ensureCur();
      const ex = extractInlineStageDirections(line);
      if (ex.explicitSetting) b.explicitSetting = b.explicitSetting ? `${b.explicitSetting}; ${ex.explicitSetting}` : ex.explicitSetting;
      if (ex.explicitAction) b.explicitAction = b.explicitAction ? `${b.explicitAction}; ${ex.explicitAction}` : ex.explicitAction;
      if (ex.text) b.narrationParts.push(ex.text);
    }
    pushCur();
  } else {
    for (const line of lines) {
      const ex = extractInlineStageDirections(line);
      if (ex.text || ex.explicitSetting || ex.explicitAction) {
        rawBlocks.push(ex);
      }
    }
  }

  const beats = [];
  for (const block of rawBlocks) {
    const chunks = splitTextBalancedByPacing(block.text, budget);
    if (chunks.length === 0) {
      if (block.explicitSetting || block.explicitAction) {
        beats.push({
          narrationText: '',
          explicitSetting: block.explicitSetting,
          explicitAction: block.explicitAction,
          isContinuation: false,
        });
      }
      continue;
    }
    chunks.forEach((chunk, subIdx) => {
      beats.push({
        narrationText: chunk,
        explicitSetting: block.explicitSetting,
        explicitAction: block.explicitAction,
        isContinuation: subIdx > 0,
      });
    });
  }
  return beats;
}

export function splitScriptIntoScenes(scriptText, clipDurationSec = 8) {
  return parseScriptIntoRawBeats(scriptText, clipDurationSec)
    .map((b) => b.narrationText)
    .filter(Boolean);
}

function guessExpressionFromText(text) {
  const lower = String(text ?? '').toLowerCase();
  if (/[!?]{2}|bất ngờ|sốc|khẩn cấp|chấn động|kinh ngạc|báo động|nóng hổi|đỏ rực|놀라|반전|긴급|경보|衝撃|驚|緊急|警報/i.test(lower)) return 'shocked';
  if (/tại sao|vì sao|liệu|nguyên nhân|có phải|\?|？|왜\b|이유|원인|原因|なぜ|どうして/i.test(lower)) return 'curious';
  if (/lo lắng|nguy hiểm|căng thẳng|tranh luận|ồn ào|khủng hoảng|sự cố|thách thức|bão|토론|대립|논쟁|위기|걱정|議論|対立|危機|心配/i.test(lower)) return 'worried';
  if (/suy ngẫm|bí mật|ẩn sau|phân tích|giải thích|chiến lược|dịu lại|설명|분석|비밀|생각|解説|分析|秘密|静か/i.test(lower)) return 'thinking';
  if (/cười|hài hước|vui vẻ|tuyệt vời|thú vị|ăn mừng|chiến thắng|축하|기쁨|웃음|행복|嬉し|祝|笑|勝利/i.test(lower)) return 'laughing';
  return 'happy';
}

function resolveAutoNarratorMode(defaultMode, index, narrationText = '') {
  const lower = String(narrationText || '').toLowerCase();
  if (/người dẫn chuyện nhỏ bé|mascot|đứng ở góc khung hình|마스코트|구석|マスコット|隅/i.test(lower)) {
    return 'corner_stand';
  }
  if (defaultMode === 'alternate') {
    return index % 2 === 0 ? 'corner_stand' : 'corner_walk';
  }
  if (NARRATOR_MODES[defaultMode]) return defaultMode;
  return index % 2 === 0 ? 'corner_stand' : 'corner_walk';
}

function stripGeneratedDirectorBoilerplate(text) {
  return String(text || '')
    .replace(/(?:Toàn cảnh thiết lập|Trung cảnh[^:.]*|Cận cảnh[^:.]*|Trung-toàn cảnh[^:.]*)\s*:/gi, ' ')
    .replace(/Nhân vật\s*&\s*đạo cụ chính\s*:[^.]*\./gi, ' ')
    .replace(/Làm nổi bật nội dung\s*:/gi, ' ')
    .replace(/(?:chuyển động\s*)?(?:máy quay|góc quay)\s*:[^.]*\.?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchConceptClusters(text, { primaryText = '' } = {}) {
  const cleanText = stripGeneratedDirectorBoilerplate(text);
  const cleanPrimary = stripGeneratedDirectorBoilerplate(primaryText);
  const scored = [];
  for (const c of VISUAL_CONCEPT_CLUSTERS) {
    const globalRe = new RegExp(c.regex.source, 'giu');
    const hits = new Set((cleanText.match(globalRe) || []).map((m) => m.toLowerCase()));
    if (hits.size === 0) continue;
    let score = hits.size;
    if (cleanPrimary) {
      const pRe = new RegExp(c.regex.source, 'giu');
      const pHits = new Set((cleanPrimary.match(pRe) || []).map((m) => m.toLowerCase()));
      score += pHits.size * 2;
    }
    scored.push({ cluster: c, score, hitCount: hits.size });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

function pickShotStyle(primaryCluster, prevShotType, index, totalCount, isResolutionBeat) {
  if (isResolutionBeat && SHOT_STYLES.atmospheric_resolution.id !== prevShotType) {
    return SHOT_STYLES.atmospheric_resolution;
  }
  if (index === 0 && primaryCluster.preferredShot) {
    return SHOT_STYLES[primaryCluster.preferredShot] || SHOT_STYLES.establishing_wide;
  }
  if (primaryCluster.preferredShot && primaryCluster.preferredShot !== prevShotType) {
    return SHOT_STYLES[primaryCluster.preferredShot];
  }
  if (totalCount > 2 && index === totalCount - 1 && prevShotType !== 'atmospheric_resolution') {
    return SHOT_STYLES.atmospheric_resolution;
  }
  const candidateId = SHOT_ROTATION_ORDER.find((id) => id !== prevShotType) || 'layered_midground';
  return SHOT_STYLES[candidateId] || SHOT_STYLES.layered_midground;
}

function dedupeJoin(items, sep = '; ') {
  const seen = new Set();
  const out = [];
  for (const raw of items) {
    const clean = String(raw ?? '').trim().replace(/[.,;]+$/, '');
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.join(sep);
}

function extractVisualBriefFromText(combinedText, fallbackClusters = [], { primaryText = '' } = {}) {
  let scored = matchConceptClusters(combinedText, { primaryText });
  if (scored.length === 0 && fallbackClusters.length > 0) {
    scored = fallbackClusters.map((c) => ({ cluster: c, score: 1, hitCount: 1 }));
  }
  if (scored.length === 0) {
    scored = [{ cluster: DEFAULT_CLUSTER, score: 1, hitCount: 0 }];
  }
  const primary = scored[0].cluster;
  // Only blend a secondary cluster when it genuinely has strong multi-keyword support (>=2 distinct hits)
  const secondary = scored[1] && scored[1].hitCount >= 2 ? scored[1].cluster : null;
  const settingEn = secondary ? `${primary.settingEn}, seamlessly connected with ${secondary.settingEn}` : primary.settingEn;
  const charactersEn = dedupeJoin([primary.charactersEn, secondary?.charactersEn]);
  const propsEn = dedupeJoin([primary.propsEn, secondary?.propsEn]);
  const lightingEn = primary.lightingEn;
  const actionEn = secondary ? `${primary.actionEn} ${secondary.actionEn}` : primary.actionEn;
  const comicFxEn = primary.comicFxEn;
  const sfxEn = secondary ? `${primary.sfxEn}, ${secondary.sfxEn}` : primary.sfxEn;
  return {
    matched: scored.map((x) => x.cluster),
    primary,
    secondary,
    settingEn,
    charactersEn,
    propsEn,
    lightingEn,
    actionEn,
    comicFxEn,
    sfxEn,
  };
}

export function directSceneVisuals(beat, { index = 0, totalCount = 1, prevContext = null, settings = {} } = {}) {
  const narration = String(beat.narrationText ?? '').trim();
  const explicitSetting = String(beat.explicitSetting ?? '').trim();
  const explicitAction = String(beat.explicitAction ?? '').trim();

  const startsWithContinuation = CONTINUATION_START_RE.test(narration);
  const directHits = matchConceptClusters(`${explicitSetting} ${explicitAction} ${narration}`, { primaryText: narration });
  const isContinuation = Boolean(prevContext && (beat.isContinuation || startsWithContinuation) && directHits.length <= 1);

  const brief = extractVisualBriefFromText(
    `${explicitSetting} ${explicitAction} ${narration}`,
    isContinuation ? prevContext.matchedClusters : [],
    { primaryText: narration },
  );

  const isResolutionBeat = /bước ngoặt|dịu lại|suy ngẫm|kết thúc|hạ màn|turning point|dim|conclusion/i.test(narration);
  const shot = pickShotStyle(brief.primary, prevContext?.shotType || null, index, totalCount, isResolutionBeat);

  // Build concise, vivid Vietnamese Khung cảnh (sceneSetting)
  let sceneSetting;
  if (explicitSetting) {
    sceneSetting = explicitSetting;
  } else {
    const inheritSetting =
      isContinuation && prevContext?.settingCore && brief.primary.id === 'general_story'
        ? prevContext.settingCore
        : brief.primary.settingVi;
    const secondaryProp = brief.secondary ? ` kết hợp ${brief.secondary.propsVi}` : '';
    const settingSubject = narration ? ` Làm nổi bật nội dung: "${narration.replace(/[.!?]+$/, '')}".` : '';
    sceneSetting = `${shot.label}: ${inheritSetting}. Nhân vật & đạo cụ chính: ${brief.primary.charactersVi}; ${brief.primary.propsVi}${secondaryProp}.${settingSubject}`;
  }

  // Build concise, dynamic Vietnamese Hoạt cảnh (sceneAction)
  let sceneAction;
  if (explicitAction) {
    sceneAction = explicitAction;
  } else {
    const actionCore = brief.secondary
      ? `${brief.primary.actionVi}; đồng thời ${brief.secondary.actionVi}`
      : brief.primary.actionVi;
    sceneAction = `${actionCore.charAt(0).toUpperCase() + actionCore.slice(1)}. Góc quay: ${shot.viDesc.toLowerCase()}.`;
  }

  const narratorMode = beat.narratorMode || resolveAutoNarratorMode(settings.defaultNarratorMode || 'alternate', index, narration);
  const narratorExpression = beat.narratorExpression || guessExpressionFromText(`${narration} ${explicitAction}`);

  return {
    shotType: shot.id,
    shotLabel: shot.label,
    cameraMotion: shot.cameraMotion,
    sceneSetting,
    sceneAction,
    visualNote: sceneAction,
    narratorMode,
    narratorExpression,
    visualBriefEn: {
      shotEn: shot.enDesc,
      settingEn: brief.settingEn,
      charactersEn: brief.charactersEn,
      propsEn: brief.propsEn,
      lightingEn: brief.lightingEn,
      actionEn: brief.actionEn,
      comicFxEn: brief.comicFxEn,
    },
    nextContext: {
      shotType: shot.id,
      settingCore: brief.primary.settingVi,
      matchedClusters: brief.matched,
    },
  };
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
  const sceneSetting = String(scene.sceneSetting || '').trim() || narration;
  const sceneAction = String(scene.sceneAction || scene.visualNote || '').trim() || narration;

  // Dynamically re-derive English visual cues from cleaned user/narration text so template boilerplate never pollutes
  const brief = extractVisualBriefFromText(`${sceneSetting} ${sceneAction} ${narration}`, [], { primaryText: narration });
  const shotMeta = SHOT_STYLES[scene.shotType] || SHOT_STYLES[brief.primary.preferredShot] || SHOT_STYLES.layered_midground;
  const cameraMoveEn = scene.cameraMotion || shotMeta.cameraMotion;

  const timing = estimateSpeechSeconds(narration, durationSec);
  const speechSec = Math.min(durationSec, Math.max(1.5, timing.estimatedSpeechSec || durationSec * 0.75));
  const speechWindowSec = Math.min(durationSec - 0.3, Math.max(1.8, speechSec)).toFixed(1);

  const framingLabel =
    aspectRatio === '9:16'
      ? `Vertical 9:16 comic frame composition, ${shotMeta.enDesc}.`
      : `Widescreen 16:9 comic frame composition, ${shotMeta.enDesc}.`;

  const includeMascot = modeKey !== 'story_only';

  const imagePromptParts = [
    framingLabel,
    comicStyle,
    `Static keyframe scene composition & environment: ${brief.settingEn}. Characters & props in frame: ${brief.charactersEn}; ${brief.propsEn}. Lighting & mood: ${brief.lightingEn}. Detailed scene staging: "${stripGeneratedDirectorBoilerplate(sceneSetting) || sceneSetting}".`,
  ];

  if (includeMascot) {
    imagePromptParts.push(mascotStyle);
    imagePromptParts.push(modeMeta.imageDesc(side, exprMeta.desc));
  } else {
    imagePromptParts.push(modeMeta.imageDesc(side, exprMeta.desc));
  }

  imagePromptParts.push(
    'Sharp static comic keyframe illustration, clear silhouettes and readable visual props, cohesive depth separation between foreground mascot and hand-drawn comic world, zero embedded readable text, no letters in speech bubbles, no subtitles, no logos, no watermarks.',
  );

  const imagePrompt = imagePromptParts.join(' ');

  const videoPromptParts = [
    `Animate directly from this exact starting comic keyframe for ${durationSec} seconds in lively 2D hand-drawn comic-book animation, strictly maintaining identical character faces, outfits, props, crisp black ink outlines, and paper-cut mascot craft textures from first frame to last frame.`,
    `Timed ${durationSec}-second visual story beat (active visual motion paced across 0.0s–${speechWindowSec}s, settling smoothly through ${durationSec}.0s): "${stripGeneratedDirectorBoilerplate(sceneAction) || sceneAction}". ${brief.actionEn} ${brief.comicFxEn}`,
    `Camera motion: ${cameraMoveEn}.`,
  ];

  if (includeMascot) {
    videoPromptParts.push(
      `${modeMeta.videoDesc(side, exprMeta.desc)} Mascot gestures in silent rhythm across the ${speechSec.toFixed(1)}s visual story beat and holds an attentive silent closed-lip pose at the end of the clip.`,
    );
  } else {
    videoPromptParts.push(modeMeta.videoDesc(side, exprMeta.desc));
  }

  videoPromptParts.push(
    `AUDIO TRACK (FOLEY SOUND EFFECTS ONLY — MUTE ALL VOICES): Generate ONLY clean non-vocal sound effects (${brief.sfxEn}). STRICTLY NO human speech, NO character voices, NO dialogue, NO announcer or narrator voice, NO mumbling, NO crowd chatter, and NO vocalizations. All characters and the corner mascot keep their mouths closed in silent expressive pantomime (zero lip-sync talking).`,
    'Smooth 2D cartoon physics and secondary motion, no character morphing, no text overlays or subtitles appearing, no watermarks, no abrupt scene cuts.',
  );

  const videoPrompt = videoPromptParts.join(' ');

  return { imagePrompt, videoPrompt };
}

export function planStoryFromScript({ scriptText, settings = {} }) {
  const durationSec = [4, 6, 8].includes(Number(settings.clipDurationSec)) ? Number(settings.clipDurationSec) : 8;
  const defaultMode = settings.defaultNarratorMode || 'alternate';
  const defaultSide = settings.defaultNarratorSide || 'left';
  const beats = parseScriptIntoRawBeats(scriptText, durationSec);

  let prevContext = null;
  return beats.map((beat, idx) => {
    const narratorMode = resolveAutoNarratorMode(defaultMode, idx, beat.narrationText);
    const narratorSide = defaultSide === 'alternate' ? (idx % 2 === 0 ? 'left' : 'right') : defaultSide;
    const timing = estimateSpeechSeconds(beat.narrationText, durationSec);
    const directed = directSceneVisuals(
      { ...beat, narratorMode },
      { index: idx, totalCount: beats.length, prevContext, settings },
    );
    prevContext = directed.nextContext;

    const scene = {
      id: `scene_${crypto.randomUUID().slice(0, 8)}`,
      order: idx + 1,
      narrationText: beat.narrationText,
      sceneSetting: directed.sceneSetting,
      sceneAction: directed.sceneAction,
      visualNote: directed.sceneAction,
      shotType: directed.shotType,
      shotLabel: directed.shotLabel,
      cameraMotion: directed.cameraMotion,
      narratorMode: directed.narratorMode,
      narratorSide,
      narratorExpression: directed.narratorExpression,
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

const LEGACY_PROMPT_SIG_RE = /ZERO spoken dialogue or voiceover audio in the video clip|No lip-sync gibberish speech/i;
const LEGACY_PHONE_POLLUTION_RE = /điện thoại đang rung mạnh|sóng âm báo động|vòng sóng âm đỏ|concentric red shockwave rings|phone rattles energetically|buzzing illustrated phone|red siren beacon/i;
const PHONE_CALL_CLUSTER = VISUAL_CONCEPT_CLUSTERS.find((c) => c.id === 'phone_call');

export function isLegacyAutoPrompt(scene) {
  const vp = String(scene?.videoPrompt || '');
  return LEGACY_PROMPT_SIG_RE.test(vp) || LEGACY_PHONE_POLLUTION_RE.test(vp);
}

export function healLegacyScenePrompts(scenes, settings = {}) {
  if (!Array.isArray(scenes) || scenes.length === 0) return 0;
  let healedCount = 0;
  let prevContext = null;
  scenes.forEach((scene, idx) => {
    const narration = String(scene.narrationText || '').trim();
    const isPhoneNarr = PHONE_CALL_CLUSTER ? new RegExp(PHONE_CALL_CLUSTER.regex.source, 'iu').test(narration) : false;
    const blob = `${scene.sceneSetting || ''} ${scene.sceneAction || ''} ${scene.videoPrompt || ''}`;
    const hasPhonePollution = !isPhoneNarr && LEGACY_PHONE_POLLUTION_RE.test(blob);
    const hasLegacySig = isLegacyAutoPrompt(scene);

    if (hasPhonePollution) {
      const directed = directSceneVisuals(
        {
          narrationText: narration,
          explicitSetting: '',
          explicitAction: '',
          narratorMode: scene.narratorMode,
          narratorExpression: scene.narratorExpression,
        },
        { index: idx, totalCount: scenes.length, prevContext, settings },
      );
      prevContext = directed.nextContext;
      scene.sceneSetting = directed.sceneSetting;
      scene.sceneAction = directed.sceneAction;
      scene.visualNote = directed.sceneAction;
      scene.shotType = directed.shotType;
      scene.shotLabel = directed.shotLabel;
      scene.cameraMotion = directed.cameraMotion;
      const prompts = buildScenePrompts(scene, settings);
      scene.imagePrompt = prompts.imagePrompt;
      scene.videoPrompt = prompts.videoPrompt;
      healedCount += 1;
      return;
    }

    if (hasLegacySig) {
      const prompts = buildScenePrompts(scene, settings);
      scene.imagePrompt = prompts.imagePrompt;
      scene.videoPrompt = prompts.videoPrompt;
      healedCount += 1;
    }

    prevContext = {
      shotType: scene.shotType || null,
      settingCore: scene.sceneSetting || '',
      matchedClusters: matchConceptClusters(narration).map((x) => x.cluster),
    };
  });
  return healedCount;
}

export function ensureSceneDirectorFields(scenes, settings = {}) {
  if (!Array.isArray(scenes) || scenes.length === 0) return scenes;
  let prevContext = null;
  scenes.forEach((scene, idx) => {
    const needsSetting = !String(scene.sceneSetting || '').trim();
    const needsAction = !String(scene.sceneAction || '').trim();
    const needsShot = !String(scene.shotType || '').trim() || !String(scene.shotLabel || '').trim();
    const needsCam = !String(scene.cameraMotion || '').trim();

    const directed = directSceneVisuals(
      {
        narrationText: scene.narrationText || '',
        explicitSetting: needsSetting ? '' : scene.sceneSetting,
        explicitAction: needsAction ? '' : scene.sceneAction,
        narratorMode: scene.narratorMode,
        narratorExpression: scene.narratorExpression,
      },
      { index: idx, totalCount: scenes.length, prevContext, settings },
    );
    prevContext = directed.nextContext;

    if (needsSetting) scene.sceneSetting = directed.sceneSetting;
    if (needsAction) scene.sceneAction = directed.sceneAction;
    if (!String(scene.visualNote || '').trim()) scene.visualNote = scene.sceneAction;
    if (needsShot) {
      scene.shotType = directed.shotType;
      scene.shotLabel = directed.shotLabel;
    }
    if (needsCam) scene.cameraMotion = directed.cameraMotion;
  });
  healLegacyScenePrompts(scenes, settings);
  return scenes;
}

export function reimagineSingleScene(scene, allScenes = [], settings = {}) {
  const idx = Math.max(0, allScenes.findIndex((s) => s.id === scene.id));
  let prevContext = null;
  if (idx > 0) {
    const prev = allScenes[idx - 1];
    prevContext = {
      shotType: prev.shotType || null,
      settingCore: prev.sceneSetting || '',
      matchedClusters: matchConceptClusters(`${prev.sceneSetting || ''} ${prev.narrationText || ''}`, { primaryText: prev.narrationText || '' }).map((x) => x.cluster),
    };
  }
  const directed = directSceneVisuals(
    {
      narrationText: scene.narrationText || '',
      explicitSetting: '',
      explicitAction: '',
      narratorMode: scene.narratorMode,
    },
    { index: idx, totalCount: Math.max(1, allScenes.length), prevContext, settings },
  );
  scene.sceneSetting = directed.sceneSetting;
  scene.sceneAction = directed.sceneAction;
  scene.visualNote = directed.sceneAction;
  scene.shotType = directed.shotType;
  scene.shotLabel = directed.shotLabel;
  scene.cameraMotion = directed.cameraMotion;
  scene.narratorExpression = directed.narratorExpression;
  Object.assign(scene, estimateSpeechSeconds(scene.narrationText, settings.clipDurationSec));
  const prompts = buildScenePrompts(scene, settings);
  scene.imagePrompt = prompts.imagePrompt;
  scene.videoPrompt = prompts.videoPrompt;
  return scene;
}

export function reimagineProjectScenes(project, { onlyPending = true } = {}) {
  const settings = project.settings || {};
  const scenes = project.scenes || [];
  let prevContext = null;
  let updatedCount = 0;

  scenes.forEach((scene, idx) => {
    const hasVideos = Array.isArray(scene.videos) && scene.videos.length > 0;
    const directed = directSceneVisuals(
      {
        narrationText: scene.narrationText || '',
        explicitSetting: '',
        explicitAction: '',
        narratorMode: scene.narratorMode,
      },
      { index: idx, totalCount: scenes.length, prevContext, settings },
    );
    prevContext = directed.nextContext;

    if (onlyPending && hasVideos) {
      // Preserve completed scene's prompts/videos, only fill missing metadata if empty
      if (!String(scene.sceneSetting || '').trim()) scene.sceneSetting = directed.sceneSetting;
      if (!String(scene.sceneAction || '').trim()) scene.sceneAction = directed.sceneAction;
      if (!String(scene.shotType || '').trim()) {
        scene.shotType = directed.shotType;
        scene.shotLabel = directed.shotLabel;
      }
      if (!String(scene.cameraMotion || '').trim()) scene.cameraMotion = directed.cameraMotion;
      return;
    }

    scene.sceneSetting = directed.sceneSetting;
    scene.sceneAction = directed.sceneAction;
    scene.visualNote = directed.sceneAction;
    scene.shotType = directed.shotType;
    scene.shotLabel = directed.shotLabel;
    scene.cameraMotion = directed.cameraMotion;
    scene.narratorExpression = directed.narratorExpression;
    Object.assign(scene, estimateSpeechSeconds(scene.narrationText, settings.clipDurationSec));
    const prompts = buildScenePrompts(scene, settings);
    scene.imagePrompt = prompts.imagePrompt;
    scene.videoPrompt = prompts.videoPrompt;
    updatedCount += 1;
  });

  return updatedCount;
}
