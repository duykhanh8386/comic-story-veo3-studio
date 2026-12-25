const state = {
  health: null,
  projects: [],
  project: null,
  voices: [],
  accounts: [],
  activeTab: 'script',
  activeJobId: null,
  jobTimer: null,
  queue: { running: false, concurrency: 3, inFlightVideoCount: 0, projectMutationSeq: 0, activeCount: 0, items: [], activeItems: [], byScene: {}, progress: 0, message: '', haltedAlert: null },
  queueTimer: null,
  lastShownHaltAt: null,
  galleryDirty: true,
  lastProjectMutationSeq: -1,
  updaterStatus: null,
  saveTimer: null,
  modalVideoCtx: null,
  lastKnownProjectsSnap: {},
  externalSyncTimer: null,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(message, kind = 'info', duration = 4200) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  $('toastContainer').appendChild(el);
  setTimeout(() => el.remove(), duration);
}

async function api(url, options = {}) {
  const isFormData = options.body instanceof FormData;
  const headers = isFormData ? options.headers : { 'content-type': 'application/json', ...(options.headers || {}) };
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Lỗi HTTP ${res.status}`);
  return data;
}

function projectFileUrl(projectId, folder, filename, download = false) {
  return `/api/projects/${encodeURIComponent(projectId)}/files/${folder}/${encodeURIComponent(filename)}${download ? '?download=1' : ''}`;
}

function countWords(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean ? clean.split(/\s+/).length : 0;
}

function countSpokenChars(text) {
  return String(text || '').replace(/[\s.,!?;:'"()\[\]{}…—–\-。！？、，「」『』・]/g, '').length;
}

function detectClientLanguage(text) {
  const s = String(text || '');
  if (/[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/.test(s)) return 'ko';
  if (/[\u3040-\u30FF]/.test(s)) return 'ja';
  if (/[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(s)) return 'vi';
  return 'en';
}

const LANG_NAMES = {
  ko: '🇰🇷 Tiếng Hàn (한국어)',
  ja: '🇯🇵 Tiếng Nhật (日本語)',
  en: '🇺🇸 Tiếng Anh (English)',
  vi: '🇻🇳 Tiếng Việt',
};

function estimateClientSpeech(text, clipDur = 8) {
  const lang = detectClientLanguage(text);
  const chars = countSpokenChars(text);
  const words = countWords(text);
  const units = lang === 'ko' || lang === 'ja' ? chars : words;
  const rate = lang === 'ko' ? 5.6 : lang === 'ja' ? 6.8 : lang === 'vi' ? 2.85 : 2.6;
  const estSec = units > 0 ? Math.round(Math.max(1.2, units / rate) * 10) / 10 : 0;
  const unitLabel = lang === 'ko' || lang === 'ja' ? `${chars} ký tự` : `${words} từ`;
  return { lang, units, chars, words, estSec, unitLabel, text: `${unitLabel} · ~${estSec}s / ${clipDur}s` };
}

function updateVoiceMismatchNotice(selectedLang) {
  const noticeEl = $('voiceLangMismatchNotice');
  const transBtn = $('btnTranslateScenesNow');
  if (!noticeEl) return;
  const sample = (state.project?.scenes || []).map((s) => s.narrationText || '').join(' ').trim();
  if (!sample) {
    noticeEl.hidden = true;
    if (transBtn) transBtn.hidden = true;
    return;
  }
  const detected = detectClientLanguage(sample);
  if (detected !== selectedLang) {
    noticeEl.hidden = false;
    noticeEl.textContent = `🌐 Kịch bản đang là ${LANG_NAMES[detected] || detected} — khi ghép Video Lớn, tool sẽ TỰ ĐỘNG DỊCH lời thoại & chữ Sub sang ${LANG_NAMES[selectedLang] || selectedLang} và đọc bằng giọng đã chọn (hoặc bấm nút Dịch bên dưới để đổi luôn lời thoại các cảnh).`;
    if (transBtn) {
      transBtn.hidden = false;
      transBtn.textContent = `🌐 Dịch toàn bộ lời thoại & sub sang ${LANG_NAMES[selectedLang] || selectedLang}`;
    }
  } else {
    noticeEl.hidden = true;
    if (transBtn) transBtn.hidden = true;
  }
}

function populateVoiceSelectForLanguage(lang, preferredVoiceId = '') {
  const targetLang = ['ko', 'ja', 'en', 'vi'].includes(lang) ? lang : 'en';
  const scriptSel = $('scriptLanguageSelect');
  const voiceSel = $('voiceLanguageSelect');
  if (scriptSel) scriptSel.value = targetLang;
  if (voiceSel) voiceSel.value = targetLang;

  const filtered = (state.voices || []).filter((v) => v.language === targetLang);
  const pool = filtered.length > 0 ? filtered : state.voices || [];
  const select = $('voiceSelect');
  if (!select) return;
  select.innerHTML = pool
    .map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.name)}</option>`)
    .join('');

  if (preferredVoiceId && pool.some((v) => v.id === preferredVoiceId)) {
    select.value = preferredVoiceId;
  } else {
    const rec = pool.find((v) => v.recommended) || pool[0];
    if (rec) select.value = rec.id;
  }
  updateVoiceMismatchNotice(targetLang);
}

function fmtSec(sec) {
  const n = Number(sec) || 0;
  return `${n.toFixed(1)}s`;
}

function fmtTime(sec) {
  const total = Math.max(0, Number(sec) || 0);
  const m = Math.floor(total / 60);
  const s = (total % 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}

function switchTab(tabId) {
  state.activeTab = tabId;
  document.querySelectorAll('.step-tab').forEach((btn) => {
    const active = btn.dataset.tab === tabId;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `panel-${tabId}`);
  });
  if (tabId === 'assemble') {
    if (state.galleryDirty) renderGalleryAndTimeline();
    refreshStorageStatus({ silent: true });
  }
}

function bindSegmented(groupId, onSelect) {
  const group = $(groupId);
  if (!group) return;
  group.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    setSegmentedValue(groupId, btn.dataset.value);
    onSelect?.(btn.dataset.value);
  });
}

function setSegmentedValue(groupId, value) {
  const group = $(groupId);
  if (!group) return;
  group.querySelectorAll('.seg-btn').forEach((b) => {
    b.classList.toggle('active', String(b.dataset.value) === String(value));
  });
}

function getSegmentedValue(groupId) {
  return $(groupId)?.querySelector('.seg-btn.active')?.dataset.value || '';
}

function restoreVideoFacade(wrapper) {
  if (!wrapper || !wrapper.dataset.inlineUrl) return;
  const url = wrapper.dataset.inlineUrl;
  const poster = wrapper.dataset.inlinePoster || '';
  const dur = wrapper.dataset.inlineDur || '';
  const v = wrapper.querySelector('video');
  if (v) {
    v.pause();
    v.removeAttribute('src');
    v.load();
  }
  const facade = document.createElement('div');
  facade.className = 'video-poster-facade';
  facade.dataset.inlineVideo = url;
  facade.dataset.poster = poster;
  facade.dataset.dur = dur;
  facade.innerHTML =
    `${poster ? `<img src="${escapeHtml(poster)}" alt="" loading="lazy" decoding="async" />` : ''}` +
    `<span class="video-play-btn" aria-label="Phát video">▶</span>` +
    `${dur ? `<span class="video-dur-pill">${escapeHtml(dur)}</span>` : ''}`;
  wrapper.replaceWith(facade);
}

function mountInlineVideoPlayer(facade) {
  document.querySelectorAll('.video-inline-active').forEach(restoreVideoFacade);
  const url = facade.dataset.inlineVideo || '';
  const poster = facade.dataset.poster || '';
  const dur = facade.dataset.dur || '';
  const wrap = document.createElement('div');
  wrap.className = 'video-inline-active';
  wrap.dataset.inlineUrl = url;
  wrap.dataset.inlinePoster = poster;
  wrap.dataset.inlineDur = dur;
  const video = document.createElement('video');
  video.src = url;
  if (poster) video.poster = poster;
  video.controls = true;
  video.autoplay = true;
  video.playsInline = true;
  wrap.appendChild(video);
  facade.replaceWith(wrap);
  video.play().catch(() => {});
}

// ---- Dialog backdrop light-dismiss ----
function setupDialogs() {
  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => $(btn.dataset.closeDialog)?.close());
  });
  document.querySelectorAll('dialog.modal').forEach((dlg) => {
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
  });

  $('mediaPreviewDialog').addEventListener('close', () => {
    const vid = $('mediaPreviewVideo');
    if (vid) {
      vid.pause();
      vid.removeAttribute('src');
      vid.load();
    }
    state.modalVideoCtx = null;
  });

  $('btnModalToggleSelectVid').onclick = async () => {
    if (!state.modalVideoCtx) return;
    const { sceneId, vidId } = state.modalVideoCtx;
    await toggleSceneVideoSelection(sceneId, vidId);
    const scene = (state.project?.scenes || []).find((s) => s.id === sceneId);
    const isSel = (scene?.selectedVideoIds || []).includes(vidId);
    $('btnModalToggleSelectVid').textContent = isSel ? '✓ Đã chọn ghép (bấm để bỏ)' : 'Chọn ghép Video Lớn';
    $('btnModalToggleSelectVid').className = `btn btn-sm ${isSel ? 'btn-primary' : 'btn-secondary'}`;
  };

  document.body.addEventListener('click', (e) => {
    const inlineFacade = e.target.closest('[data-inline-video]');
    if (inlineFacade) {
      mountInlineVideoPlayer(inlineFacade);
      return;
    }
    const zoom = e.target.closest('.zoomable');
    if (zoom && zoom.src) {
      openImagePreview(zoom.src, zoom.dataset.caption || zoom.alt || 'Xem ảnh');
      return;
    }
    const vidBtn = e.target.closest('[data-preview-video]');
    if (vidBtn) {
      const [sceneId, vidId] = vidBtn.dataset.previewVideo.split('|');
      openVideoPreview(sceneId, vidId);
    }
  });
}

function openImagePreview(src, title) {
  const vid = $('mediaPreviewVideo');
  vid.pause();
  vid.hidden = true;
  $('mediaPreviewActions').hidden = true;
  const img = $('mediaPreviewImg');
  img.src = src;
  img.hidden = false;
  $('mediaPreviewTitle').textContent = title || 'Xem ảnh';
  $('mediaPreviewDialog').showModal();
}

function openVideoPreview(sceneId, vidId) {
  const scene = (state.project?.scenes || []).find((s) => s.id === sceneId);
  const v = (scene?.videos || []).find((x) => x.id === vidId);
  if (!scene || !v) return;

  const url = projectFileUrl(state.project.id, 'videos', v.filename);
  const dlUrl = projectFileUrl(state.project.id, 'videos', v.filename, true);
  const isSel = (scene.selectedVideoIds || []).includes(vidId);
  const img = scene.keyframeImages.find((x) => x.id === scene.selectedImageId) || scene.keyframeImages[0];

  state.modalVideoCtx = { sceneId, vidId };
  $('mediaPreviewImg').hidden = true;
  const vid = $('mediaPreviewVideo');
  vid.poster = img ? projectFileUrl(state.project.id, 'images', img.filename) : '';
  vid.src = url;
  vid.hidden = false;
  $('mediaPreviewTitle').textContent = `Cảnh ${scene.order} · Video ngắn #${v.variantIndex || 1} (${fmtSec(v.durationSec)})`;
  $('btnModalToggleSelectVid').textContent = isSel ? '✓ Đã chọn ghép (bấm để bỏ)' : 'Chọn ghép Video Lớn';
  $('btnModalToggleSelectVid').className = `btn btn-sm ${isSel ? 'btn-primary' : 'btn-secondary'}`;
  $('btnModalDownloadVid').href = dlUrl;
  $('mediaPreviewActions').hidden = false;
  $('mediaPreviewDialog').showModal();
  vid.play().catch(() => {});
}

// ---- Project Sync ----
function collectSettingsFromUI() {
  return {
    aspectRatio: getSegmentedValue('segAspectRatio') || '16:9',
    videoSubMode: getSegmentedValue('segVideoSubMode') || 'frames',
    videoModelTier: $('videoModelSelect').value || 'lite_low_priority',
    clipDurationSec: Number(getSegmentedValue('segDuration')) || 8,
    videoOutputCount: Number(getSegmentedValue('segVideoCount')) || 4,
    imageModel: $('imageModelSelect').value || 'Nano Banana 3',
    imageOutputCount: Number(getSegmentedValue('segImageCount')) || 2,
    attachComicRef: $('chkAttachComicRef').checked,
    attachMascotRef: $('chkAttachMascotRef').checked,
    defaultNarratorMode: $('defaultNarratorMode').value || 'alternate',
    defaultNarratorSide: $('defaultNarratorSide').value || 'left',
    comicWorldStyle: $('comicStyleTextarea').value.trim(),
    mascotNarratorStyle: $('mascotStyleTextarea').value.trim(),
    language: $('voiceLanguageSelect')?.value || $('scriptLanguageSelect')?.value || 'vi',
    voiceId: $('voiceSelect').value || state.health?.adamVoice?.id,
    syncMode: $('syncModeSelect').value || 'smart',
    narrationStyle: $('narrationStyleSelect')?.value || 'news_broadcast',
    outputResolution: $('outputResolutionSelect')?.value || '1080p',
    veoAudioMode: $('veoAudioModeSelect')?.value || 'sfx_only',
    keepAmbientAudio: ($('veoAudioModeSelect')?.value || 'sfx_only') !== 'mute',
    burnSubtitles: $('chkBurnSubs').checked,
  };
}

function scheduleProjectSave() {
  if (!state.project) return;
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(async () => {
    try {
      const name = $('projectNameInput').value.trim() || state.project.name;
      const scriptText = $('scriptTextarea').value;
      const settings = collectSettingsFromUI();
      const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name, scriptText, settings }),
      });
      state.project = res.project;
      updateProjectSelectLabels();
    } catch {
      // silent background save
    }
  }, 450);
}

function updateProjectSelectLabels() {
  const sel = $('projectSelect');
  if (!state.project) return;
  const opt = Array.from(sel.options).find((o) => o.value === state.project.id);
  if (opt) opt.textContent = state.project.name;
}

async function loadProjects({ selectId } = {}) {
  const data = await api('/api/projects');
  state.projects = data.projects || [];
  if (state.projects.length === 0) {
    const created = await api('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Dự án Truyện Tranh Veo 3 đầu tiên',
        scriptText: state.health?.defaults?.sampleScript || '',
      }),
    });
    state.project = created.project;
    state.projects = [{ id: created.project.id, name: created.project.name }];
  }
  const sel = $('projectSelect');
  sel.innerHTML = '';
  for (const p of state.projects) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    sel.appendChild(opt);
  }
  const targetId = selectId || state.project?.id || state.projects[0].id;
  sel.value = targetId;
  await openProject(targetId);
}

async function openProject(projectId) {
  const data = await api(`/api/projects/${encodeURIComponent(projectId)}`);
  state.project = data.project;
  renderProject();
}

function renderProject() {
  const p = state.project;
  if (!p) return;
  const s = p.settings || {};

  $('projectNameInput').value = p.name || '';
  $('scriptTextarea').value = p.scriptText || '';
  $('scriptStats').textContent = `${countWords(p.scriptText)} từ`;

  setSegmentedValue('segVideoSubMode', s.videoSubMode || 'frames');
  setSegmentedValue('segAspectRatio', s.aspectRatio || '16:9');
  $('videoModelSelect').value = s.videoModelTier || 'lite_low_priority';
  setSegmentedValue('segDuration', s.clipDurationSec || 8);
  setSegmentedValue('segVideoCount', s.videoOutputCount || 4);
  $('imageModelSelect').value = s.imageModel || 'Nano Banana 3';
  setSegmentedValue('segImageCount', s.imageOutputCount || 2);

  $('chkAttachComicRef').checked = s.attachComicRef !== false;
  $('chkAttachMascotRef').checked = s.attachMascotRef !== false;
  $('defaultNarratorMode').value = s.defaultNarratorMode || 'alternate';
  $('defaultNarratorSide').value = s.defaultNarratorSide || 'left';
  $('comicStyleTextarea').value = s.comicWorldStyle || state.health?.defaults?.comicWorldStyle || '';
  $('mascotStyleTextarea').value = s.mascotNarratorStyle || state.health?.defaults?.mascotNarratorStyle || '';

  const projLang = s.language || (p.scriptText ? detectClientLanguage(p.scriptText) : 'vi');
  populateVoiceSelectForLanguage(projLang, s.voiceId);
  $('syncModeSelect').value = s.syncMode || 'smart';
  if ($('narrationStyleSelect')) $('narrationStyleSelect').value = s.narrationStyle || 'news_broadcast';
  if ($('outputResolutionSelect')) $('outputResolutionSelect').value = s.outputResolution || '1080p';
  if ($('veoAudioModeSelect')) $('veoAudioModeSelect').value = s.veoAudioMode || 'sfx_only';
  $('chkBurnSubs').checked = Boolean(s.burnSubtitles);

  renderCustomRefs();
  renderScenes();
  if (state.activeTab === 'assemble') {
    renderGalleryAndTimeline();
  } else {
    state.galleryDirty = true;
  }
  renderMasterOutput();
  updateTabCounters();
}

function updateTabCounters() {
  const scenes = state.project?.scenes || [];
  const totalImgs = scenes.reduce((acc, s) => acc + (s.keyframeImages?.length || 0), 0);
  const totalVids = scenes.reduce((acc, s) => acc + (s.videos?.length || 0), 0);
  const selectedVids = scenes.reduce((acc, s) => acc + (s.selectedVideoIds?.length || 0), 0);

  $('tabStoryboardMeta').textContent = `${scenes.length} cảnh · ${totalImgs} ảnh · ${totalVids} video`;
  $('tabAssembleMeta').textContent = `${selectedVids} clip đã chọn ghép`;
  $('selectionSummaryBadge').textContent = `${selectedVids} clip đã chọn`;
  updateBatchBarUI();
}

function buildQueueChipsHtml(activeItems) {
  return activeItems
    .map((item) => {
      const cls =
        item.status === 'submitting' ? 'is-submitting' : item.status === 'rendering_video' ? 'is-rendering' : 'is-queued';
      const icon =
        item.status === 'submitting' ? '🚀' : item.status === 'rendering_video' ? '🎬' : `⏳#${item.queuePosition || ''}`;
      const label = item.mode === 'one_shot' ? '1 thể' : item.mode === 'keyframes' ? 'Ảnh' : 'Video';
      return `
        <span class="queue-chip ${cls}" title="${escapeHtml(item.message || '')}">
          <span>${icon} Cảnh ${item.sceneOrder} (${label})</span>
          <button type="button" class="queue-chip-cancel" data-cancel-queue-item="${escapeHtml(item.id)}" aria-label="Hủy Cảnh ${item.sceneOrder}">✕</button>
        </span>`;
    })
    .join('');
}

function bindQueueChipCancelButtons(container) {
  container.querySelectorAll('[data-cancel-queue-item]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const res = await api(`/api/queue/${encodeURIComponent(btn.dataset.cancelQueueItem)}/cancel`, { method: 'POST' });
        state.queue = res.queue || state.queue;
        renderQueueBanner();
        syncScenesDOM();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });
}

function updateBatchBarUI() {
  const heroBtn = $('btnRenderAllOneShot');
  const stopBtn = $('btnStopBatchInline');
  const rerunBtn = $('btnRerunAllOneShot');
  const badge = $('batchProgressBadge');
  const queueRow = $('storyboardQueueRow');
  if (!heroBtn || !badge) return;

  const scenes = state.project?.scenes || [];
  const total = scenes.length;
  const doneCount = scenes.filter((s) => (s.videos?.length || 0) > 0).length;
  const pendingCount = total - doneCount;

  badge.textContent = `Đã xong ${doneCount}/${total} cảnh`;
  badge.className = `badge ${total > 0 && pendingCount === 0 ? 'badge-success' : 'badge-free'}`;

  heroBtn.disabled = total === 0;
  if (total === 0) {
    heroBtn.textContent = '🚀 Render 1 Thể Tất Cả Các Cảnh (Chạy lần lượt)';
    heroBtn.dataset.batchMode = 'empty';
  } else if (pendingCount > 0 && doneCount > 0) {
    heroBtn.textContent = `🚀 Render 1 Thể ${pendingCount} Cảnh Chưa Xong (Chạy lần lượt)`;
    heroBtn.dataset.batchMode = 'pending';
  } else if (pendingCount > 0) {
    heroBtn.textContent = `🚀 Render 1 Thể Tất Cả ${total} Cảnh (Chạy lần lượt 1 → ${total})`;
    heroBtn.dataset.batchMode = 'pending';
  } else {
    heroBtn.textContent = `✓ Đã xong đủ ${total}/${total} cảnh · Bấm để chạy lại tất cả`;
    heroBtn.dataset.batchMode = 'all_confirm';
  }

  if (rerunBtn) {
    rerunBtn.hidden = !(total > 0 && doneCount > 0 && pendingCount > 0);
    rerunBtn.textContent = `↻ Chạy lại cả ${total} cảnh`;
  }

  const q = state.queue || { running: false, activeItems: [] };
  if (stopBtn) stopBtn.hidden = !q.running;

  if (queueRow) {
    const halt = !q.running && q.haltedAlert?.code === 'verification_required' ? q.haltedAlert : null;
    queueRow.classList.toggle('verification-halt-box', Boolean(halt));
    if (halt) {
      queueRow.hidden = false;
      const sceneLabel = halt.sceneOrder ? `Cảnh ${escapeHtml(halt.sceneOrder)}` : 'cảnh hiện tại';
      const resumeBtnText =
        pendingCount > 0 ? `🚀 Render 1 Thể ${pendingCount} Cảnh Chưa Xong` : '🚀 Render 1 Thể';
      queueRow.innerHTML = `
        <div class="verification-halt-title">⚠ Đã dừng hàng chờ &amp; đóng Chrome tại ${sceneLabel}: ${escapeHtml(halt.reason)}</div>
        <div class="verification-halt-desc">Tool đã dừng toàn bộ các cảnh còn lại và đóng cửa sổ Chrome chạy ngầm. Hãy tự mở Chrome để kiểm tra / xác minh trực tiếp, sau đó tự bấm nút <strong>"${escapeHtml(resumeBtnText)}"</strong> phía trên để chạy tiếp các cảnh chưa xong.</div>
        <div class="verification-halt-actions">
          <button type="button" class="btn btn-sm btn-primary" data-open-verify-chrome="${escapeHtml(halt.accountId || '')}">🌐 Mở Chrome kiểm tra xác minh</button>
        </div>`;
      const openBtn = queueRow.querySelector('[data-open-verify-chrome]');
      if (openBtn) {
        openBtn.onclick = async () => {
          const targetAccId =
            openBtn.dataset.openVerifyChrome ||
            state.project?.settings?.accountId ||
            state.accounts?.find((a) => a.active)?.id ||
            '';
          if (!targetAccId) {
            await refreshAccounts();
            $('accountDialog')?.showModal();
            return;
          }
          openBtn.disabled = true;
          try {
            const res = await api(`/api/accounts/${encodeURIComponent(targetAccId)}/open-login`, { method: 'POST' });
            showToast(res.message || 'Đã mở Chrome để bạn kiểm tra xác minh trực tiếp.', 'info', 6000);
          } catch (err) {
            showToast(err.message, 'error', 6000);
          } finally {
            openBtn.disabled = false;
          }
        };
      }
    } else if (!q.running) {
      queueRow.hidden = true;
      queueRow.innerHTML = '';
    } else {
      queueRow.hidden = false;
      const pct = Math.min(100, Math.max(0, Number(q.progress) || 0));
      const bDone = Number(q.batchDone) || 0;
      const bTotal = Number(q.batchTotal) || q.activeCount || 1;
      const activeItems = q.activeItems || [];
      queueRow.innerHTML = `
        <div class="storyboard-queue-top">
          <span><strong>Đang chạy lần lượt:</strong> ${escapeHtml(q.message || `Đang xử lý (${q.activeCount} cảnh)...`)}</span>
          <span class="muted">Tiến độ lô: <strong>${bDone}/${bTotal}</strong> cảnh (${pct}%)</span>
        </div>
        <div class="storyboard-queue-track"><div class="storyboard-queue-fill" style="width: ${pct}%"></div></div>
        ${activeItems.length ? `<div class="queue-chips-strip">${buildQueueChipsHtml(activeItems)}</div>` : ''}`;
      bindQueueChipCancelButtons(queueRow);
    }
  }
}

function renderCustomRefs() {
  const container = $('customRefsList');
  const refs = state.project?.customReferences || [];
  if (refs.length === 0) {
    container.innerHTML = '<span class="muted">Chưa có ảnh bổ sung. 2 ảnh tham chiếu mặc định (Ảnh 2 &amp; Ảnh 3) đã sẵn sàng.</span>';
    return;
  }
  container.innerHTML = refs
    .map(
      (r) => `
      <div class="custom-ref-chip">
        <img src="${projectFileUrl(state.project.id, 'references', r.filename)}" alt="" class="zoomable" />
        <label class="switch-label">
          <input type="checkbox" data-toggle-custom-ref="${escapeHtml(r.id)}" ${r.enabled ? 'checked' : ''} />
          <span>${escapeHtml(r.name)}</span>
        </label>
        <button type="button" class="btn btn-ghost btn-sm" data-remove-custom-ref="${escapeHtml(r.id)}">✕</button>
      </div>`,
    )
    .join('');

  container.querySelectorAll('[data-toggle-custom-ref]').forEach((chk) => {
    chk.onchange = async () => {
      const id = chk.dataset.toggleCustomRef;
      const next = (state.project.customReferences || []).map((r) =>
        r.id === id ? { ...r, enabled: chk.checked } : r,
      );
      const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ customReferences: next }),
      });
      state.project = res.project;
    };
  });

  container.querySelectorAll('[data-remove-custom-ref]').forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.removeCustomRef;
      const next = (state.project.customReferences || []).filter((r) => r.id !== id);
      const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ customReferences: next }),
      });
      state.project = res.project;
      renderCustomRefs();
    };
  });
}

function statusBadgeHtml(scene) {
  const map = {
    draft: ['badge', 'Chờ tạo ảnh'],
    generating_image: ['badge badge-mascot', 'Đang tạo ảnh...'],
    image_ready: ['badge badge-success', 'Đã có ảnh khung hình'],
    generating_video: ['badge badge-mascot', 'Đang tạo video Veo 3...'],
    video_ready: ['badge badge-success', 'Đã có video ngắn'],
    error: ['badge badge-danger', 'Cần kiểm tra lỗi'],
  };
  const [cls, label] = map[scene.status] || map.draft;
  return `<span class="${cls}">${label}</span>`;
}

function pacingBadgeHtml(scene) {
  const dur = state.project?.settings?.clipDurationSec || 8;
  const est = scene.estimatedSpeechSec || 0;
  if (scene.pacingStatus === 'long') {
    return `<span class="badge badge-warn">Giọng ~${est}s / ${dur}s (hơi dài → sẽ giãn nhẹ video khi ghép)</span>`;
  }
  if (scene.pacingStatus === 'short') {
    return `<span class="badge badge-mascot">Giọng ~${est}s / ${dur}s (ngắn → sẽ siết nhịp gọn khi ghép)</span>`;
  }
  return `<span class="badge badge-free">Giọng ~${est}s / ${dur}s (Khớp nhịp ✓)</span>`;
}

function fmtElapsed(startIso, endIso = null) {
  if (!startIso) return '';
  const start = Date.parse(startIso);
  if (!Number.isFinite(start)) return '';
  const end = endIso ? Date.parse(endIso) : Date.now();
  const sec = Math.max(0, Math.floor((end - start) / 1000));
  const m = Math.floor(sec / 60);
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function buildSceneProgressHtml(scene) {
  const q = state.queue?.byScene?.[scene.id];
  if (!q) return { cls: 'scene-progress-wrap is-hidden', html: '' };

  if (q.status === 'queued') {
    const pos = q.queuePosition ? ` #${q.queuePosition}` : '';
    return {
      cls: 'scene-progress-wrap is-queued',
      html: `
        <div class="scene-progress-top">
          <div class="scene-progress-steps">
            <span class="step-pill active">⏳ Đang chờ lượt${pos}</span>
            <span class="muted">${escapeHtml(q.message || 'Đang xếp hàng chờ...')}</span>
          </div>
          <div class="scene-progress-meta">
            <button type="button" class="btn btn-ghost btn-sm" data-cancel-scene-task="${escapeHtml(q.id)}">✕ Hủy chờ</button>
          </div>
        </div>
        <div class="scene-progress-track"><div class="scene-progress-fill is-queued" style="width: 6%"></div></div>`,
    };
  }

  if (q.status === 'submitting' || q.status === 'rendering_video') {
    const pct = Math.min(99, Math.max(2, Number(q.progress) || 0));
    const isOneShot = q.mode === 'one_shot' || q.phase?.startsWith('image_') && q.mode === 'videos';
    const stage1Done = q.stepStage >= 2 || q.phase?.startsWith('video_');
    const stage2Active = stage1Done;
    const elapsed = fmtElapsed(q.startedAt || q.createdAt);

    const pills = q.mode === 'keyframes'
      ? `<span class="step-pill active">🖼 Tạo ảnh khung hình (${q.imagesDone || 0}/${q.imagesTotal || '?'})</span>`
      : isOneShot
        ? `
          <span class="step-pill ${stage1Done ? 'done' : 'active'}">${stage1Done ? '✓' : '1.'} Ảnh khung hình</span>
          <span class="muted">→</span>
          <span class="step-pill ${stage2Active ? 'active' : ''}">${stage2Active ? '2.' : '2.'} Tự gắn &amp; Video MP4 (${q.clipsDone || 0}/${q.clipsTotal || '?'})</span>`
        : `<span class="step-pill active">🎬 Video ngắn Veo 3 (${q.clipsDone || 0}/${q.clipsTotal || '?'})</span>`;

    return {
      cls: 'scene-progress-wrap',
      html: `
        <div class="scene-progress-top">
          <div class="scene-progress-steps">${pills}</div>
          <div class="scene-progress-meta">
            <span class="scene-progress-elapsed" data-role="scene-elapsed" data-started="${escapeHtml(q.startedAt || q.createdAt || '')}">⏱ ${elapsed}</span>
            <span class="scene-progress-pct">${pct}%</span>
            <button type="button" class="btn btn-danger btn-sm" data-cancel-scene-task="${escapeHtml(q.id)}">✕ Dừng</button>
          </div>
        </div>
        <div class="scene-progress-track"><div class="scene-progress-fill" style="width: ${pct}%"></div></div>
        <div class="scene-progress-msg">
          <span>${escapeHtml(q.message || 'Đang xử lý...')}</span>
        </div>`,
    };
  }

  if (q.status === 'done') {
    const elapsed = fmtElapsed(q.startedAt || q.createdAt, q.finishedAt);
    return {
      cls: 'scene-progress-wrap is-done',
      html: `
        <div class="scene-progress-top">
          <div class="scene-progress-steps">
            <span class="step-pill done">✓ Hoàn tất 100%</span>
            <span class="muted">${escapeHtml(q.message || '')}</span>
          </div>
          <div class="scene-progress-meta">
            ${elapsed ? `<span class="scene-progress-elapsed">⏱ ${elapsed}</span>` : ''}
            <span class="scene-progress-pct">100%</span>
          </div>
        </div>
        <div class="scene-progress-track"><div class="scene-progress-fill is-done" style="width: 100%"></div></div>`,
    };
  }

  if (q.status === 'failed') {
    return {
      cls: 'scene-progress-wrap is-failed',
      html: `
        <div class="scene-progress-top">
          <div class="scene-progress-steps">
            <span class="badge badge-danger">⚠ Thất bại</span>
            <span class="muted">${escapeHtml(q.error || q.message || 'Đã có lỗi xảy ra.')}</span>
          </div>
          <div class="scene-progress-meta">
            <button type="button" class="btn btn-primary btn-sm" data-retry-oneshot="${escapeHtml(scene.id)}">↻ Thử lại Render 1 thể</button>
          </div>
        </div>
        <div class="scene-progress-track"><div class="scene-progress-fill is-failed" style="width: 100%"></div></div>`,
    };
  }

  return { cls: 'scene-progress-wrap is-hidden', html: '' };
}

function bindProgressEvents(container) {
  container.querySelectorAll('[data-cancel-scene-task]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const res = await api(`/api/queue/${encodeURIComponent(btn.dataset.cancelSceneTask)}/cancel`, { method: 'POST' });
        state.queue = res.queue || state.queue;
        renderQueueBanner();
        syncScenesDOM();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });
  container.querySelectorAll('[data-retry-oneshot]').forEach((btn) => {
    btn.onclick = () => enqueueScenes('one_shot', [btn.dataset.retryOneshot]);
  });
}

function startElapsedTicker() {
  setInterval(() => {
    document.querySelectorAll('[data-role="scene-elapsed"]').forEach((el) => {
      const started = el.dataset.started;
      if (started) el.textContent = `⏱ ${fmtElapsed(started)}`;
    });
  }, 1000);
}

function queueBadgeHtml(sceneId) {
  const q = state.queue?.byScene?.[sceneId];
  if (!q) return '';
  if (q.status === 'queued') {
    const pos = q.queuePosition ? ` #${q.queuePosition}` : '';
    return `<span class="badge badge-warn">⏳ Hàng chờ${pos}</span>`;
  }
  if (q.status === 'submitting') {
    return `<span class="badge badge-mascot">🚀 Đang gửi Flow...</span>`;
  }
  if (q.status === 'rendering_video') {
    return `<span class="badge badge-mascot">🎬 Đang render MP4...</span>`;
  }
  return '';
}

function buildImagesStripHtml(scene) {
  const imgs = scene.keyframeImages || [];
  if (!imgs.length) {
    return '<span class="muted">Chưa có ảnh khung hình. Bấm "⚡ Render 1 thể" để tự tạo ảnh → tự gắn làm tham chiếu → video.</span>';
  }
  return imgs
    .map((img) => {
      const isSel = img.id === scene.selectedImageId;
      const url = projectFileUrl(state.project.id, 'images', img.filename);
      return `
        <div class="media-tile ${isSel ? 'selected' : ''}">
          <img src="${url}" loading="lazy" decoding="async" alt="Khung hình cảnh ${scene.order}" class="zoomable" data-caption="Cảnh ${scene.order} · Ảnh khung hình" />
          <div class="media-tile-foot">
            <button type="button" class="btn btn-sm ${isSel ? 'btn-primary' : 'btn-secondary'}" data-select-img="${scene.id}|${img.id}">
              ${isSel ? '✓ Khung gốc' : 'Chọn'}
            </button>
          </div>
        </div>`;
    })
    .join('');
}

function buildVideosStripHtml(scene) {
  const vids = scene.videos || [];
  if (!vids.length) {
    return '<span class="muted">Chưa có video ngắn. Bấm "⚡ Render 1 thể" hoặc "Tạo video ngắn" (tự tạo ảnh trước nếu chưa có).</span>';
  }
  const posterImg = scene.keyframeImages.find((x) => x.id === scene.selectedImageId) || scene.keyframeImages[0];
  const posterUrl = posterImg ? projectFileUrl(state.project.id, 'images', posterImg.filename) : '';
  return vids
    .map((v) => {
      const isSel = (scene.selectedVideoIds || []).includes(v.id);
      const url = projectFileUrl(state.project.id, 'videos', v.filename);
      const durText = fmtSec(v.durationSec);
      return `
        <div class="media-tile ${isSel ? 'selected-video' : ''}">
          <div class="video-poster-facade" data-inline-video="${escapeHtml(url)}" data-poster="${escapeHtml(posterUrl)}" data-dur="${escapeHtml(durText)}" title="Bấm để phát thử ngay trong khung">
            ${posterUrl ? `<img src="${escapeHtml(posterUrl)}" alt="" loading="lazy" decoding="async" />` : ''}
            <span class="video-play-btn" aria-label="Phát video">▶</span>
            <span class="video-dur-pill">${escapeHtml(durText)}</span>
          </div>
          <div class="media-tile-foot">
            <span>#${v.variantIndex || 1} · ${durText}</span>
            <div class="media-tile-btns">
              <button type="button" class="btn btn-ghost btn-sm" data-preview-video="${scene.id}|${v.id}" title="Phóng to xem thử MP4">🔍 Xem lớn</button>
              <button type="button" class="btn btn-sm ${isSel ? 'btn-primary' : 'btn-secondary'}" data-toggle-vid="${scene.id}|${v.id}">
                ${isSel ? '✓ Ghép' : 'Chọn ghép'}
              </button>
            </div>
          </div>
        </div>`;
    })
    .join('');
}

function imageSig(scene) {
  return `${(scene.keyframeImages || []).map((i) => i.id).join(',')}|${scene.selectedImageId || ''}`;
}

function videoSig(scene) {
  const posterImg = scene.keyframeImages.find((x) => x.id === scene.selectedImageId) || scene.keyframeImages[0];
  return `${(scene.videos || []).map((v) => v.id).join(',')}|${(scene.selectedVideoIds || []).join(',')}|${posterImg?.id || ''}`;
}

function bindImageStripEvents(strip) {
  strip.querySelectorAll('[data-select-img]').forEach((btn) => {
    btn.onclick = async () => {
      const [sceneId, imgId] = btn.dataset.selectImg.split('|');
      const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/scenes/${sceneId}`, {
        method: 'PATCH',
        body: JSON.stringify({ selectedImageId: imgId }),
      });
      state.project = res.project;
      syncScenesDOM();
    };
  });
}

function bindVideoStripEvents(strip) {
  strip.querySelectorAll('[data-toggle-vid]').forEach((btn) => {
    btn.onclick = () => toggleSceneVideoSelection(...btn.dataset.toggleVid.split('|'));
  });
}

function syncScenesDOM() {
  const container = $('scenesContainer');
  const scenes = state.project?.scenes || [];
  $('storyboardEmpty').hidden = scenes.length > 0;
  if (scenes.length === 0) {
    container.innerHTML = '';
    return;
  }

  const existingCards = Array.from(container.querySelectorAll('.scene-card'));
  const sameOrder =
    existingCards.length === scenes.length &&
    existingCards.every((el, idx) => el.dataset.sceneId === scenes[idx].id);

  if (!sameOrder) {
    renderScenes();
    return;
  }

  for (const scene of scenes) {
    const card = container.querySelector(`.scene-card[data-scene-id="${CSS.escape(scene.id)}"]`);
    if (!card) continue;

    const badgesEl = card.querySelector('[data-role="status-badges"]');
    if (badgesEl) {
      badgesEl.innerHTML = `${statusBadgeHtml(scene)} ${queueBadgeHtml(scene.id)} ${pacingBadgeHtml(scene)}`;
    }

    const progEl = card.querySelector('[data-role="scene-progress"]');
    if (progEl) {
      const nextProg = buildSceneProgressHtml(scene);
      const nextSig = `${nextProg.cls}|${nextProg.html}`;
      if (progEl.dataset.sig !== nextSig) {
        progEl.dataset.sig = nextSig;
        progEl.className = nextProg.cls;
        progEl.innerHTML = nextProg.html;
        bindProgressEvents(progEl);
      }
    }

    const alertsEl = card.querySelector('[data-role="scene-alerts"]');
    if (alertsEl) {
      const nextAlertSig = `${scene.notice || ''}|${scene.lastError || ''}`;
      if (alertsEl.dataset.sig !== nextAlertSig) {
        alertsEl.dataset.sig = nextAlertSig;
        alertsEl.innerHTML = buildSceneAlertsHtml(scene);
        bindSafeRewriteButtons(alertsEl);
      }
    }

    const imgCount = card.querySelector('[data-role="img-count"]');
    if (imgCount) imgCount.textContent = String(scene.keyframeImages?.length || 0);
    const vidCount = card.querySelector('[data-role="vid-count"]');
    if (vidCount) vidCount.textContent = String(scene.videos?.length || 0);

    const imgStrip = card.querySelector('[data-role="image-strip"]');
    const newImgSig = imageSig(scene);
    if (imgStrip && imgStrip.dataset.sig !== newImgSig) {
      imgStrip.dataset.sig = newImgSig;
      imgStrip.innerHTML = buildImagesStripHtml(scene);
      bindImageStripEvents(imgStrip);
    }

    const vidStrip = card.querySelector('[data-role="video-strip"]');
    const newVidSig = videoSig(scene);
    if (vidStrip && vidStrip.dataset.sig !== newVidSig) {
      // Never destroy an actively playing video mid-playback
      const isPlaying = Array.from(vidStrip.querySelectorAll('video')).some((v) => !v.paused && !v.ended);
      if (!isPlaying) {
        vidStrip.dataset.sig = newVidSig;
        vidStrip.innerHTML = buildVideosStripHtml(scene);
        bindVideoStripEvents(vidStrip);
      }
    }
  }
  updateBatchBarUI();
}

function renderScenes() {
  const container = $('scenesContainer');
  const scenes = state.project?.scenes || [];
  $('storyboardEmpty').hidden = scenes.length > 0;
  if (scenes.length === 0) {
    container.innerHTML = '';
    return;
  }

  const modeOpts = state.health?.defaults?.narratorModes || [];
  const exprOpts = state.health?.defaults?.narratorExpressions || [];
  const clipDur = state.project?.settings?.clipDurationSec || 8;

  container.innerHTML = scenes
    .map((scene) => {
      const prog = buildSceneProgressHtml(scene);
      return `
        <article class="scene-card" data-scene-id="${escapeHtml(scene.id)}">
          <div class="scene-head">
            <div class="scene-title">
              <span class="scene-num">Cảnh ${scene.order}</span>
              ${scene.shotLabel ? `<span class="badge" data-role="shot-label">${escapeHtml(scene.shotLabel)}</span>` : '<span class="badge" data-role="shot-label" hidden></span>'}
              <span data-role="status-badges" class="row-gap" style="flex-wrap:wrap">
                ${statusBadgeHtml(scene)}
                ${queueBadgeHtml(scene.id)}
                ${pacingBadgeHtml(scene)}
              </span>
            </div>
            <div class="row-gap" style="flex-wrap:wrap">
              <button type="button" class="btn btn-primary btn-sm" data-render-oneshot="${scene.id}" title="Tự tạo ảnh khung hình → tự lấy ảnh đó làm tham chiếu → tạo video ngắn Veo 3">⚡ Render 1 thể</button>
              <button type="button" class="btn btn-secondary btn-sm" data-gen-scene-img="${scene.id}">Tạo ảnh</button>
              <button type="button" class="btn btn-secondary btn-sm" data-gen-scene-vid="${scene.id}">Tạo video ngắn</button>
              <button type="button" class="btn btn-ghost btn-sm" data-del-scene="${scene.id}" title="Xóa cảnh">🗑</button>
            </div>
          </div>

          <div data-role="scene-progress" class="${prog.cls}" data-sig="${escapeHtml(`${prog.cls}|${prog.html}`)}">${prog.html}</div>

          <div class="scene-body">
            <div class="stack">
              <div class="director-field is-setting">
                <div class="director-field-head">
                  <label>🖼 Khung cảnh &amp; Đạo cụ (chia Prompt vẽ Ảnh tĩnh)</label>
                </div>
                <textarea class="textarea textarea-xs" data-field="sceneSetting" data-scene="${scene.id}" placeholder="Mô tả bối cảnh, góc máy, ánh sáng, nhân vật &amp; đạo cụ tĩnh của cảnh...">${escapeHtml(scene.sceneSetting || '')}</textarea>
              </div>

              <div class="director-field is-dialogue">
                <div class="director-field-head">
                  <label>🎙 Lời thoại / Lời dẫn (khớp giọng đọc thống nhất)</label>
                  <span class="muted" data-role="speech-meta">${escapeHtml(estimateClientSpeech(scene.narrationText, clipDur).text)}</span>
                </div>
                <textarea class="textarea textarea-xs" data-field="narrationText" data-scene="${scene.id}">${escapeHtml(scene.narrationText)}</textarea>
              </div>

              <div class="director-field is-action">
                <div class="director-field-head">
                  <label>🎬 Hoạt cảnh hình dung (chia Prompt vẽ Video Veo 3)</label>
                </div>
                <textarea class="textarea textarea-xs" data-field="sceneAction" data-scene="${scene.id}" placeholder="Mô tả hành động chuyển động, biểu cảm nhân vật, hiệu ứng &amp; góc quay của video ngắn...">${escapeHtml(scene.sceneAction || scene.visualNote || '')}</textarea>
              </div>

              <div class="scene-meta-row">
                <div>
                  <label>Nhân vật Mascot Mori (Ảnh 3)</label>
                  <select class="select" data-field="narratorMode" data-scene="${scene.id}">
                    ${modeOpts.map((o) => `<option value="${o.id}" ${scene.narratorMode === o.id ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('')}
                  </select>
                </div>
                <div>
                  <label>Vị trí góc</label>
                  <select class="select" data-field="narratorSide" data-scene="${scene.id}">
                    <option value="left" ${scene.narratorSide === 'left' ? 'selected' : ''}>Góc trái</option>
                    <option value="right" ${scene.narratorSide === 'right' ? 'selected' : ''}>Góc phải</option>
                  </select>
                </div>
                <div>
                  <label>Biểu cảm</label>
                  <select class="select" data-field="narratorExpression" data-scene="${scene.id}">
                    ${exprOpts.map((o) => `<option value="${o.id}" ${scene.narratorExpression === o.id ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('')}
                  </select>
                </div>
              </div>

              <div class="row-gap" style="flex-wrap:wrap">
                <button type="button" class="btn btn-secondary btn-sm" data-reimagine-scene="${scene.id}">✨ Tự hình dung lại từ Lời thoại</button>
                <button type="button" class="btn btn-ghost btn-sm" data-rebuild-prompt="${scene.id}">↻ Đồng bộ lại Prompt Ảnh &amp; Video</button>
              </div>

              <details class="prompt-box">
                <summary>Prompt Vẽ Ảnh Khung Hình (theo Khung cảnh + Ảnh 2 + Ảnh 3)</summary>
                <textarea class="textarea textarea-sm" data-field="imagePrompt" data-scene="${scene.id}">${escapeHtml(scene.imagePrompt)}</textarea>
              </details>
              <details class="prompt-box">
                <summary>Prompt Vẽ Video Ngắn Veo 3 (theo Hoạt cảnh + khớp nhịp lời thoại)</summary>
                <textarea class="textarea textarea-sm" data-field="videoPrompt" data-scene="${scene.id}">${escapeHtml(scene.videoPrompt)}</textarea>
              </details>

              <div data-role="scene-alerts" data-sig="${escapeHtml(`${scene.notice || ''}|${scene.lastError || ''}`)}">
                ${buildSceneAlertsHtml(scene)}
              </div>
            </div>

            <div class="stack">
              <div class="media-section">
                <div class="media-head">
                  <strong>1) Ảnh khung hình (<span data-role="img-count">${scene.keyframeImages?.length || 0}</span>)</strong>
                  <label class="btn btn-ghost btn-sm file-btn">
                    ↑ Tải ảnh lên
                    <input type="file" accept="image/*" hidden data-upload-img="${scene.id}" />
                  </label>
                </div>
                <div class="media-strip" data-role="image-strip" data-sig="${escapeHtml(imageSig(scene))}">
                  ${buildImagesStripHtml(scene)}
                </div>
              </div>

              <div class="media-section">
                <div class="media-head">
                  <strong>2) Video ngắn Veo 3 (<span data-role="vid-count">${scene.videos?.length || 0}</span>)</strong>
                  <label class="btn btn-ghost btn-sm file-btn">
                    ↑ Tải video MP4
                    <input type="file" accept="video/mp4,video/webm,video/quicktime" hidden data-upload-vid="${scene.id}" />
                  </label>
                </div>
                <div class="media-strip" data-role="video-strip" data-sig="${escapeHtml(videoSig(scene))}">
                  ${buildVideosStripHtml(scene)}
                </div>
              </div>
            </div>
          </div>
        </article>`;
    })
    .join('');

  bindSceneEvents(container);
  updateBatchBarUI();
}

function updateSceneCardDirectorDOM(card, scene) {
  if (!card || !scene) return;
  const clipDur = state.project?.settings?.clipDurationSec || 8;
  const shotEl = card.querySelector('[data-role="shot-label"]');
  if (shotEl) {
    if (scene.shotLabel) {
      shotEl.textContent = scene.shotLabel;
      shotEl.hidden = false;
    } else {
      shotEl.hidden = true;
    }
  }
  const badgesEl = card.querySelector('[data-role="status-badges"]');
  if (badgesEl) {
    badgesEl.innerHTML = `${statusBadgeHtml(scene)} ${queueBadgeHtml(scene.id)} ${pacingBadgeHtml(scene)}`;
  }
  const metaEl = card.querySelector('[data-role="speech-meta"]');
  if (metaEl) {
    metaEl.textContent = estimateClientSpeech(scene.narrationText, clipDur).text;
  }
  for (const field of ['sceneSetting', 'sceneAction', 'imagePrompt', 'videoPrompt']) {
    const ta = card.querySelector(`[data-field="${field}"]`);
    if (ta && document.activeElement !== ta && scene[field] !== undefined) {
      ta.value = scene[field];
    }
  }
  const exprSel = card.querySelector('[data-field="narratorExpression"]');
  if (exprSel && document.activeElement !== exprSel && scene.narratorExpression) {
    exprSel.value = scene.narratorExpression;
  }
}

function isSafetyFilterMessage(msg) {
  return /bộ lọc an toàn nội dung|UNSAFE_GENERATION|DANGER_FILTER|PROMINENT_PEOPLE|IP_INPUT_IMAGE/i.test(String(msg || ''));
}

function buildSceneAlertsHtml(scene) {
  const noticeHtml = scene.notice ? `<div class="scene-notice">ℹ️ ${escapeHtml(scene.notice)}</div>` : '';
  if (!scene.lastError) return noticeHtml;
  const actionHtml = isSafetyFilterMessage(scene.lastError)
    ? `<div style="margin-top:6px"><button type="button" class="btn btn-sm btn-primary" data-safe-rewrite-render="${escapeHtml(scene.id)}">🛡️ Đổi góc máy an toàn &amp; Render lại (Ảnh + Video)</button></div>`
    : '';
  return `${noticeHtml}<div class="scene-error">⚠ ${escapeHtml(scene.lastError)}${actionHtml}</div>`;
}

function bindSafeRewriteButtons(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll('[data-safe-rewrite-render]').forEach((btn) => {
    btn.onclick = async () => {
      const sceneId = btn.dataset.safeRewriteRender;
      btn.disabled = true;
      try {
        const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/scenes/${encodeURIComponent(sceneId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ safeRewrite: true }),
        });
        state.project = res.project;
        const updated = (state.project?.scenes || []).find((s) => s.id === sceneId);
        updateSceneCardDirectorDOM(btn.closest('.scene-card'), updated);
        showToast('Đã đổi góc máy an toàn, tách sang dự án Flow mới & xếp hàng render lại Ảnh + Video!', 'ok', 4200);
        await enqueueScenes('one_shot', [sceneId], { onlyPending: false });
      } catch (err) {
        showToast(err.message, 'error');
        btn.disabled = false;
      }
    };
  });
}

function bindSceneEvents(container) {
  bindSafeRewriteButtons(container);
  container.querySelectorAll('textarea[data-field="narrationText"]').forEach((ta) => {
    ta.addEventListener('input', () => {
      const card = ta.closest('.scene-card');
      const metaEl = card?.querySelector('[data-role="speech-meta"]');
      if (!metaEl) return;
      const clipDur = state.project?.settings?.clipDurationSec || 8;
      metaEl.textContent = estimateClientSpeech(ta.value, clipDur).text;
    });
  });

  container.querySelectorAll('[data-field]').forEach((el) => {
    const evt = el.tagName === 'SELECT' ? 'change' : 'change';
    el.addEventListener(evt, async () => {
      const sceneId = el.dataset.scene;
      const field = el.dataset.field;
      try {
        const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/scenes/${sceneId}`, {
          method: 'PATCH',
          body: JSON.stringify({ [field]: el.value }),
        });
        state.project = res.project;
        const updated = (state.project?.scenes || []).find((s) => s.id === sceneId);
        updateSceneCardDirectorDOM(el.closest('.scene-card'), updated);
        if (['narrationText', 'narratorMode', 'narratorSide', 'narratorExpression'].includes(field)) {
          renderGalleryAndTimeline();
          updateTabCounters();
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-reimagine-scene]').forEach((btn) => {
    btn.onclick = async () => {
      const sceneId = btn.dataset.reimagineScene;
      btn.disabled = true;
      try {
        const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/scenes/${sceneId}`, {
          method: 'PATCH',
          body: JSON.stringify({ reimagine: true }),
        });
        state.project = res.project;
        const updated = (state.project?.scenes || []).find((s) => s.id === sceneId);
        updateSceneCardDirectorDOM(btn.closest('.scene-card'), updated);
        showToast('Đã tự hình dung lại Khung cảnh, Hoạt cảnh & đồng bộ Prompt Ảnh/Video!', 'ok');
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    };
  });

  container.querySelectorAll('[data-rebuild-prompt]').forEach((btn) => {
    btn.onclick = async () => {
      const sceneId = btn.dataset.rebuildPrompt;
      try {
        const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/scenes/${sceneId}`, {
          method: 'PATCH',
          body: JSON.stringify({ rebuildPrompts: true }),
        });
        state.project = res.project;
        const updated = (state.project?.scenes || []).find((s) => s.id === sceneId);
        updateSceneCardDirectorDOM(btn.closest('.scene-card'), updated);
        showToast('Đã đồng bộ lại Prompt Vẽ Ảnh & Prompt Video Ngắn.', 'ok');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });

  container.querySelectorAll('[data-role="image-strip"]').forEach(bindImageStripEvents);
  container.querySelectorAll('[data-role="video-strip"]').forEach(bindVideoStripEvents);
  container.querySelectorAll('[data-role="scene-progress"]').forEach(bindProgressEvents);

  container.querySelectorAll('[data-render-oneshot]').forEach((btn) => {
    btn.onclick = () => enqueueScenes('one_shot', [btn.dataset.renderOneshot]);
  });

  container.querySelectorAll('[data-gen-scene-img]').forEach((btn) => {
    btn.onclick = () => enqueueScenes('keyframes', [btn.dataset.genSceneImg]);
  });

  container.querySelectorAll('[data-gen-scene-vid]').forEach((btn) => {
    btn.onclick = () => enqueueScenes('videos', [btn.dataset.genSceneVid]);
  });

  container.querySelectorAll('[data-del-scene]').forEach((btn) => {
    btn.onclick = async () => {
      const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/scenes/${btn.dataset.delScene}`, {
        method: 'DELETE',
      });
      state.project = res.project;
      renderScenes();
      renderGalleryAndTimeline();
      updateTabCounters();
    };
  });

  container.querySelectorAll('[data-upload-img]').forEach((input) => {
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      const fd = new FormData();
      fd.append('file', file);
      try {
        const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/scenes/${input.dataset.uploadImg}/upload-image`, {
          method: 'POST',
          body: fd,
        });
        state.project = res.project;
        renderScenes();
        updateTabCounters();
        showToast('Đã tải ảnh khung hình lên.', 'ok');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });

  container.querySelectorAll('[data-upload-vid]').forEach((input) => {
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      const fd = new FormData();
      fd.append('file', file);
      try {
        const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/scenes/${input.dataset.uploadVid}/upload-video`, {
          method: 'POST',
          body: fd,
        });
        state.project = res.project;
        renderScenes();
        renderGalleryAndTimeline();
        updateTabCounters();
        showToast('Đã tải video MP4 lên.', 'ok');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });
}

async function toggleSceneVideoSelection(sceneId, vidId) {
  const scene = (state.project?.scenes || []).find((s) => s.id === sceneId);
  if (!scene) return;
  const cur = new Set(scene.selectedVideoIds || []);
  if (cur.has(vidId)) cur.delete(vidId);
  else cur.add(vidId);
  const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/scenes/${sceneId}`, {
    method: 'PATCH',
    body: JSON.stringify({ selectedVideoIds: [...cur] }),
  });
  state.project = res.project;
  syncScenesDOM();
  renderGalleryAndTimeline();
  updateTabCounters();
}

function renderGalleryAndTimeline() {
  state.galleryDirty = false;
  const gallery = $('galleryContainer');
  const strip = $('timelineStrip');
  const scenes = state.project?.scenes || [];

  if (scenes.length === 0) {
    gallery.innerHTML = '<span class="muted">Chưa có phân cảnh. Hãy tạo phân cảnh ở Bước 1 &amp; Bước 2 trước.</span>';
    strip.innerHTML = '<span class="muted">Timeline trống.</span>';
    $('timelineTotalEst').textContent = '0.0s';
    return;
  }

  gallery.innerHTML = scenes
    .map((scene) => {
      const vids = scene.videos || [];
      const posterImg = scene.keyframeImages.find((x) => x.id === scene.selectedImageId) || scene.keyframeImages[0];
      const posterUrl = posterImg ? projectFileUrl(state.project.id, 'images', posterImg.filename) : '';
      const grid = vids.length
        ? vids
            .map((v) => {
              const isSel = (scene.selectedVideoIds || []).includes(v.id);
              const url = projectFileUrl(state.project.id, 'videos', v.filename);
              const durText = fmtSec(v.durationSec);
              return `
                <div class="media-tile ${isSel ? 'selected-video' : ''}">
                  <div class="video-poster-facade" data-inline-video="${escapeHtml(url)}" data-poster="${escapeHtml(posterUrl)}" data-dur="${escapeHtml(durText)}" title="Bấm để phát thử ngay">
                    ${posterUrl ? `<img src="${escapeHtml(posterUrl)}" alt="" loading="lazy" decoding="async" />` : ''}
                    <span class="video-play-btn" aria-label="Phát video">▶</span>
                    <span class="video-dur-pill">${escapeHtml(durText)}</span>
                  </div>
                  <div class="media-tile-foot">
                    <span>Clip #${v.variantIndex || 1} · ${durText}</span>
                    <div class="media-tile-btns">
                      <button type="button" class="btn btn-ghost btn-sm" data-preview-video="${scene.id}|${v.id}" title="Xem lớn">🔍</button>
                      <button type="button" class="btn btn-sm ${isSel ? 'btn-primary' : 'btn-secondary'}" data-gallery-toggle="${scene.id}|${v.id}">
                        ${isSel ? '✓ Đã chọn' : 'Chọn'}
                      </button>
                    </div>
                  </div>
                </div>`;
            })
            .join('')
        : '<span class="muted">Chưa có video ngắn nào cho cảnh này.</span>';

      return `
        <div class="gallery-scene-block">
          <div class="gallery-scene-head">
            <div>
              <strong>Cảnh ${scene.order}</strong>
              <p>${escapeHtml(scene.narrationText)}</p>
            </div>
            <span class="badge">${(scene.selectedVideoIds || []).length}/${vids.length} chọn</span>
          </div>
          <div class="gallery-grid">${grid}</div>
        </div>`;
    })
    .join('');

  gallery.querySelectorAll('[data-gallery-toggle]').forEach((btn) => {
    btn.onclick = () => toggleSceneVideoSelection(...btn.dataset.galleryToggle.split('|'));
  });

  const picked = [];
  let totalEst = 0;
  for (const scene of scenes) {
    for (const vidId of scene.selectedVideoIds || []) {
      const v = (scene.videos || []).find((x) => x.id === vidId);
      if (!v) continue;
      picked.push({ order: scene.order, variant: v.variantIndex || 1, dur: v.durationSec || state.project.settings.clipDurationSec || 8 });
      totalEst += v.durationSec || state.project.settings.clipDurationSec || 8;
    }
  }

  if (picked.length === 0) {
    strip.innerHTML = '<span class="muted">Chưa có clip nào được chọn. Hãy bấm "Chọn" trên các video ngắn phía trên.</span>';
  } else {
    strip.innerHTML = picked
      .map((item) => `<div class="timeline-chip"><strong>Cảnh ${item.order} · #${item.variant}</strong><span>${fmtSec(item.dur)}</span></div>`)
      .join('');
  }
  $('timelineTotalEst').textContent = `~${totalEst.toFixed(1)} giây (${picked.length} clip)`;
}

function renderMasterOutput() {
  const out = state.project?.masterOutput;
  const card = $('masterOutputCard');
  if (!out?.masterVideoFile) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  const vidUrl = projectFileUrl(state.project.id, 'exports', out.masterVideoFile);
  const audUrl = projectFileUrl(state.project.id, 'exports', out.masterAudioFile);
  const srtUrl = projectFileUrl(state.project.id, 'exports', out.srtFile);

  $('masterVideoPlayer').src = vidUrl;
  $('masterAudioPlayer').src = audUrl;
  $('dlMasterVideo').href = projectFileUrl(state.project.id, 'exports', out.masterVideoFile, true);
  $('dlMasterAudio').href = projectFileUrl(state.project.id, 'exports', out.masterAudioFile, true);
  $('dlMasterSrt').href = projectFileUrl(state.project.id, 'exports', out.srtFile, true);
  const maxDim = Math.max(Number(out.width) || 0, Number(out.height) || 0);
  const resLabel = maxDim >= 2500 ? '2K QHD' : maxDim >= 1900 ? 'Full HD 1080p' : 'HD 720p';
  $('masterOutputBadge').textContent = `${fmtSec(out.totalDurationSec)} · ${out.width}×${out.height} (${resLabel})`;

  const upBtn = $('btnUpscaleMaster1080p');
  if (upBtn) {
    const selectedRes = $('outputResolutionSelect')?.value || '1080p';
    const targetTier = selectedRes === '1440p' ? '1440p' : '1080p';
    const targetMax = targetTier === '1440p' ? 2560 : 1920;
    const needsUpgrade = maxDim > 0 && maxDim < targetMax;
    const needsCasResharpen = maxDim >= 1900 && out.enhancerVersion !== 'cas_v1.2';
    upBtn.hidden = !(needsUpgrade || needsCasResharpen);
    if (needsUpgrade) {
      upBtn.textContent =
        targetTier === '1440p'
          ? '✨ Nâng nhanh Video này lên 2K 1440p (CAS Pro)'
          : '✨ Nâng nhanh Video này lên 1080p Full HD (CAS Pro)';
    } else {
      upBtn.textContent =
        targetTier === '1440p'
          ? '✨ Làm nét lại nét vẽ 2K 1440p (CAS Pro)'
          : '✨ Làm nét lại nét vẽ 1080p (CAS Pro)';
    }
    upBtn.onclick = () =>
      startJob(`/api/projects/${encodeURIComponent(state.project.id)}/jobs/upscale-master`, {
        outputResolution: targetTier,
      });
  }

  const body = $('syncReportBody');
  body.innerHTML = (out.sceneTimings || [])
    .map(
      (t) => `
      <tr>
        <td><strong>Cảnh ${t.order}</strong></td>
        <td>${fmtSec(t.originalVideoSec)}</td>
        <td>${fmtSec(t.rawAudioSec)}</td>
        <td><span class="badge ${t.appliedVoiceRate > 1.18 ? 'badge-warn' : 'badge-free'}">${t.appliedVoiceRate.toFixed(2)}×</span></td>
        <td>${t.videoStretch.toFixed(2)}×</td>
        <td>${fmtTime(t.startSec)} → ${fmtTime(t.endSec)}</td>
      </tr>`,
    )
    .join('');

  $('btnOpenMasterFolder').onclick = () =>
    api('/api/open-path', { method: 'POST', body: JSON.stringify({ path: out.masterVideoPath }) }).catch((e) =>
      showToast(e.message, 'error'),
    );
}

// ---- FIFO Queue & Background Jobs Polling ----
async function enqueueScenes(mode, sceneIds = null, { onlyPending = false } = {}) {
  if (mode && typeof mode === 'object') {
    onlyPending = Boolean(mode.onlyPending);
    sceneIds = mode.sceneIds ?? null;
    mode = mode.mode || 'one_shot';
  }
  if (!state.project) return;
  try {
    const concurrency = Number($('queueConcurrencySelect')?.value) || 3;
    const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/queue`, {
      method: 'POST',
      body: JSON.stringify({ mode, sceneIds, onlyPending, concurrency }),
    });
    state.queue = res.queue || state.queue;
    renderQueueBanner();
    syncScenesDOM();

    if (res.allCompleted) {
      showToast('Tất cả phân cảnh đều đã hoàn tất! Bấm "↻ Chạy lại tất cả" nếu bạn muốn render lại từ đầu.', 'ok', 4200);
      return;
    }

    const modeLabel =
      mode === 'one_shot' ? 'Render 1 thể (Ảnh → Video)' : mode === 'keyframes' ? 'Tạo ảnh khung hình' : 'Tạo video ngắn';
    const skipNote = res.skippedCompletedCount > 0 ? ` (đã bỏ qua ${res.skippedCompletedCount} cảnh đã xong)` : '';
    if (res.added?.length === 1) {
      showToast(`Đã đưa Cảnh ${res.added[0].sceneOrder} (${modeLabel}) vào hàng chờ${skipNote}!`, 'ok', 3600);
    } else if (res.added?.length > 1) {
      showToast(`Đã đưa ${res.added.length} phân cảnh (${modeLabel}) vào hàng chờ chạy lần lượt${skipNote}!`, 'ok', 4400);
    } else if (res.skipped?.length > 0) {
      showToast('Phân cảnh này đang nằm trong hàng chờ / đang xử lý rồi.', 'info', 3000);
    }
    scheduleQueuePoll(1000);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderQueueBanner() {
  const banner = $('jobBanner');
  const chipsEl = $('queueChipsStrip');
  const q = state.queue || { running: false, activeItems: [] };

  // Prefer displaying Assemble job message if active alongside or alone
  if (state.activeJobId && !q.running) {
    chipsEl.hidden = true;
    updateBatchBarUI();
    return;
  }

  if (!q.running && !state.activeJobId) {
    banner.hidden = true;
    chipsEl.hidden = true;
    updateBatchBarUI();
    return;
  }

  banner.hidden = false;
  if (q.running) {
    $('jobMessage').textContent = q.message || `Đang xử lý hàng chờ (${q.activeCount} cảnh)...`;
    const pct = Math.min(100, Math.max(0, Number(q.progress) || 0));
    $('jobProgressFill').style.width = `${pct}%`;
    $('jobPct').textContent = `${pct}%`;
  }

  const activeItems = q.activeItems || [];
  if (activeItems.length > 0) {
    chipsEl.hidden = false;
    chipsEl.innerHTML = buildQueueChipsHtml(activeItems);
    bindQueueChipCancelButtons(chipsEl);
  } else {
    chipsEl.hidden = true;
    chipsEl.innerHTML = '';
  }
  updateBatchBarUI();
}

function scheduleQueuePoll(delayMs = 1800) {
  clearTimeout(state.queueTimer);
  state.queueTimer = setTimeout(pollQueue, delayMs);
}

async function pollQueue() {
  try {
    const res = await api('/api/queue');
    const wasRunning = Boolean(state.queue?.running);
    const prevDone = state.queue?.doneCount || 0;
    const prevFailed = state.queue?.failedCount || 0;
    state.queue = res.queue || state.queue;
    renderQueueBanner();

    const curSeq = Number(state.queue?.projectMutationSeq ?? -1);
    const projectMutated = curSeq !== state.lastProjectMutationSeq || (wasRunning && !state.queue.running);
    if (state.project && projectMutated) {
      state.lastProjectMutationSeq = curSeq;
      const pRes = await api(`/api/projects/${encodeURIComponent(state.project.id)}`);
      state.project = pRes.project;
      if (state.activeTab === 'storyboard') {
        syncScenesDOM();
      } else if (state.activeTab === 'assemble') {
        const isPlayingGallery = Array.from($('galleryContainer').querySelectorAll('video')).some((v) => !v.paused && !v.ended);
        if (!isPlayingGallery) renderGalleryAndTimeline();
      } else {
        state.galleryDirty = true;
      }
      updateTabCounters();
    } else if (state.project && state.activeTab === 'storyboard' && (state.queue.running || wasRunning)) {
      syncScenesDOM();
    }

    const halt = state.queue?.haltedAlert;
    if (halt?.code === 'verification_required' && halt.at && halt.at !== state.lastShownHaltAt) {
      state.lastShownHaltAt = halt.at;
      const sceneLabel = halt.sceneOrder ? `tại Cảnh ${halt.sceneOrder}` : '';
      showToast(
        `Đã dừng hàng chờ & đóng Chrome ${sceneLabel}: ${halt.reason}`.trim(),
        'error',
        9000,
      );
    } else if (state.queue.doneCount > prevDone && !state.queue.running && wasRunning) {
      showToast('Hàng chờ render đã hoàn tất!', 'ok', 5000);
    } else if (state.queue.failedCount > prevFailed) {
      const latestFail = (state.queue.items || []).filter((t) => t.status === 'failed').at(-1);
      if (latestFail?.error) showToast(`Cảnh ${latestFail.sceneOrder}: ${latestFail.error}`, 'error', 6500);
    }

    if (state.queue.running) {
      scheduleQueuePoll(1200);
    }
  } catch {
    if (state.queue?.running) scheduleQueuePoll(3000);
  }
}

async function startJob(url, body = {}) {
  try {
    const res = await api(url, { method: 'POST', body: JSON.stringify(body) });
    if (!res.job) return;
    state.activeJobId = res.job.id;
    showJobBanner(res.job);
    pollJob();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function showJobBanner(job) {
  $('jobBanner').hidden = false;
  $('jobMessage').textContent = job.message || 'Đang xử lý...';
  const pct = Math.min(100, Math.max(0, Number(job.progress) || 0));
  $('jobProgressFill').style.width = `${pct}%`;
  $('jobPct').textContent = `${pct}%`;
}

function hideJobBanner() {
  state.activeJobId = null;
  clearTimeout(state.jobTimer);
  renderQueueBanner();
}

async function refreshStorageStatus({ silent = false } = {}) {
  const input = $('storageRootInput');
  const badge = $('storageFreeBadge');
  const migrateBtn = $('btnMigrateLegacyToD');
  if (!input || !badge) return;
  try {
    const res = await api('/api/storage');
    const st = res.storage;
    if (!st) return;
    state.storage = st;
    if (document.activeElement !== input) {
      input.value = st.mediaRoot || '';
    }
    const driveLabel = String(st.mediaRoot || '').match(/^([A-Za-z]:)/)?.[1]?.toUpperCase() || '';
    if (typeof st.mediaDriveFreeGb === 'number') {
      badge.textContent = `${driveLabel ? `Ổ ${driveLabel[0]} ` : ''}trống ${st.mediaDriveFreeGb.toFixed(1)} GB`;
      badge.className = `badge ${st.mediaDriveFreeGb < 5 ? 'badge-warn' : 'badge-free'}`;
    } else {
      badge.textContent = driveLabel ? `Ổ ${driveLabel[0]}` : 'Sẵn sàng';
      badge.className = 'badge badge-free';
    }
    if (migrateBtn) {
      if (st.hasLegacyProjectsOnDifferentRoot && st.legacyProjectCount > 0) {
        const legacyFree = typeof st.legacyDriveFreeGb === 'number' ? ` (ổ C còn ${st.legacyDriveFreeGb.toFixed(1)} GB)` : '';
        migrateBtn.hidden = false;
        migrateBtn.textContent = `🚚 Chuyển ${st.legacyProjectCount} dự án cũ từ ổ C sang ${driveLabel || 'ổ đích'}${legacyFree}`;
      } else {
        migrateBtn.hidden = true;
      }
    }
  } catch (err) {
    if (!silent) showToast(err.message, 'error');
  }
}

async function pollJob() {
  if (!state.activeJobId) return;
  try {
    const { job } = await api(`/api/jobs/${encodeURIComponent(state.activeJobId)}`);
    showJobBanner(job);
    if (state.project) {
      const pRes = await api(`/api/projects/${encodeURIComponent(state.project.id)}`);
      state.project = pRes.project;
      if (state.activeTab === 'assemble') {
        renderMasterOutput();
      }
      updateTabCounters();
    }

    if (job.status === 'running') {
      state.jobTimer = setTimeout(pollJob, 1500);
      return;
    }

    if (job.status === 'done') {
      if (job.type === 'ai_direct') {
        renderProject();
        if (state.projects.length) recordProjectsSnapshot(state.projects);
        switchTab('storyboard');
        const info = job.result || {};
        showToast(
          `✨ AI đã phân xong ${info.sceneCount || state.project?.scenes?.length || 0} cảnh${info.voiceName ? ` · giọng ${info.voiceName}` : ''} — sẵn sàng bấm Render 1 Thể!`,
          'ok',
          6500,
        );
      } else if (job.type === 'migrate_storage') {
        await refreshStorageStatus({ silent: true });
        await loadProjects();
        if (state.project) renderProject();
        showToast(job.message || 'Đã chuyển dự án sang ổ D thành công!', 'ok', 6500);
      } else {
        await refreshStorageStatus({ silent: true });
        showToast(job.message || 'Tác vụ hoàn tất!', 'ok', 6000);
        renderMasterOutput();
      }
      updateTabCounters();
    } else if (job.status === 'failed') {
      showToast(job.error || job.message || 'Tác vụ thất bại.', 'error', 7500);
      if (job.errorCode === 'NEED_AGY_LOGIN' || job.errorCode === 'AI_NOT_CONFIGURED') {
        openAntigravityModal({ feedback: `⚠ ${job.error || job.message}` });
      }
    } else {
      showToast('Đã dừng tác vụ.', 'info');
    }
    setTimeout(hideJobBanner, 1200);
  } catch (err) {
    showToast(err.message, 'error');
    hideJobBanner();
  }
}

// ---- GitHub Commit Self-Updater ----
function fmtDateShort(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('vi-VN');
  } catch {
    return String(iso);
  }
}

async function checkUpdates({ silent = false } = {}) {
  if (!silent) {
    $('updRemoteStatus').textContent = 'Đang kết nối GitHub...';
    $('updFeedback').hidden = true;
    $('btnApplyUpdate').disabled = true;
  }
  try {
    const st = await api('/api/updater/check');
    state.updaterStatus = st;
    const dot = $('updateDot');
    const pill = $('btnOpenUpdater');
    if (st.hasUpdate) {
      dot.className = 'dot pulse';
      pill.classList.add('has-update');
      $('updaterPillText').textContent = `🔄 Có bản mới (${st.remoteCommit.shortSha})`;
    } else {
      dot.className = 'dot ok';
      pill.classList.remove('has-update');
      $('updaterPillText').textContent = `v${st.currentVersion} · ${st.localShortSha}`;
    }

    $('updLocalVersion').textContent = `v${st.currentVersion} (${st.updateMode === 'git' ? 'Git' : 'EXE'})`;
    $('updLocalSha').textContent = st.localShortSha || 'unknown';
    $('updLocalMsg').textContent = st.localCommitMessage || (st.localCommitDate ? fmtDateShort(st.localCommitDate) : '');

    $('updRemoteStatus').textContent = st.hasUpdate ? '🎉 Đã có commit mới!' : '✓ Đang ở commit mới nhất';
    $('updRemoteSha').textContent = st.remoteCommit.shortSha || '—';
    $('updRemoteMsg').textContent = `${st.remoteCommit.message || ''} ${st.remoteCommit.date ? `(${fmtDateShort(st.remoteCommit.date)})` : ''}`.trim();

    $('btnApplyUpdate').disabled = !st.hasUpdate;

    const linksEl = $('updReleaseLinks');
    const exeAssets = (st.latestRelease?.assets || []).filter((a) => /\.exe$/i.test(a.name));
    if (exeAssets.length > 0) {
      linksEl.hidden = false;
      linksEl.innerHTML = exeAssets
        .map((a) => `<a class="btn btn-ghost btn-sm" href="${escapeHtml(a.downloadUrl)}" target="_blank" rel="noopener">⬇ ${escapeHtml(a.name)}</a>`)
        .join('');
    } else {
      linksEl.hidden = true;
    }

    if (!silent && !st.hasUpdate) {
      showToast(`Bạn đang dùng phiên bản mới nhất (${st.remoteCommit.shortSha}).`, 'ok', 3500);
    }
    return st;
  } catch (err) {
    if (!silent) {
      $('updRemoteStatus').textContent = 'Không kiểm tra được GitHub';
      $('updFeedback').hidden = false;
      $('updFeedback').textContent = `⚠ ${err.message}`;
    }
    return null;
  }
}

async function pollUntilServerBack(maxTries = 35) {
  for (let i = 0; i < maxTries; i++) {
    await new Promise((r) => setTimeout(r, 900));
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) return true;
    } catch {
      // still restarting
    }
  }
  return false;
}

async function applyUpdateNow() {
  const btn = $('btnApplyUpdate');
  btn.disabled = true;
  const fb = $('updFeedback');
  fb.hidden = false;
  fb.textContent = 'Đang tải & áp dụng commit mới nhất từ GitHub... Vui lòng chờ giây lát.';
  try {
    const force = Boolean(state.queue?.running && confirm('Đang có cảnh trong hàng chờ. Bạn muốn dừng hàng chờ để cập nhật ngay?'));
    if (state.queue?.running && !force) {
      btn.disabled = false;
      fb.hidden = true;
      return;
    }
    const res = await api('/api/updater/apply', {
      method: 'POST',
      body: JSON.stringify({ force }),
    });
    fb.textContent = `✓ ${res.message} Ứng dụng đang tự khởi động lại để nạp bản mới...`;
    const back = await pollUntilServerBack();
    if (back) {
      window.location.reload();
    } else {
      fb.textContent = 'Đã cập nhật xong! Vui lòng tắt và mở lại ứng dụng để sử dụng bản mới.';
    }
  } catch (err) {
    fb.textContent = `⚠ ${err.message}`;
    btn.disabled = false;
  }
}

// ---- Accounts Modal ----
async function refreshAccounts() {
  const data = await api('/api/accounts');
  state.accounts = data.accounts || [];
  const active =
    state.accounts.find((a) => a.active && a.lastLoginStatus === 'logged_in') ||
    state.accounts.find((a) => a.lastLoginStatus === 'logged_in') ||
    state.accounts.find((a) => a.active) ||
    null;

  const dot = $('accountDot');
  dot.className = 'dot ' + (active?.lastLoginStatus === 'logged_in' ? 'ok' : 'err');
  $('accountPillText').textContent = active
    ? `${active.email || active.name} · ${active.lastLoginStatus === 'logged_in' ? 'Sẵn sàng' : 'Chưa đăng nhập'}`
    : 'Chưa có tài khoản Veo 3';

  const list = $('accountsList');
  list.innerHTML = state.accounts
    .map(
      (a) => `
      <div class="account-row ${a.active ? 'active-acc' : ''}">
        <div class="account-meta">
          <strong>${escapeHtml(a.name)} ${a.active ? '<span class="badge badge-free">Đang dùng</span>' : ''}</strong>
          <small>${escapeHtml(a.email || 'Chưa có email')} · ${a.lastLoginStatus === 'logged_in' ? 'Đã đăng nhập Google Flow' : 'Chưa xác nhận đăng nhập'}</small>
        </div>
        <div class="account-actions">
          ${!a.active ? `<button class="btn btn-ghost btn-sm" data-acc-act="activate" data-acc-id="${a.id}">Chọn</button>` : ''}
          <button class="btn btn-secondary btn-sm" data-acc-act="open-login" data-acc-id="${a.id}">Mở Chrome Đăng Nhập</button>
          <button class="btn btn-secondary btn-sm" data-acc-act="check-login" data-acc-id="${a.id}">Kiểm tra</button>
          <button class="btn btn-ghost btn-sm" data-acc-act="show-browser" data-acc-id="${a.id}" title="Hiện cửa sổ Chrome đang chạy ngầm">👁 Hiện</button>
          <button class="btn btn-ghost btn-sm" data-acc-act="hide-browser" data-acc-id="${a.id}" title="Thu nhỏ Chrome chạy ngầm">Chạy ẩn</button>
          <button class="btn btn-ghost btn-sm" data-acc-act="close-browser" data-acc-id="${a.id}">Đóng</button>
        </div>
      </div>`,
    )
    .join('');

  list.querySelectorAll('[data-acc-act]').forEach((btn) => {
    btn.onclick = async () => {
      const act = btn.dataset.accAct;
      const id = btn.dataset.accId;
      btn.disabled = true;
      try {
        const res = await api(`/api/accounts/${encodeURIComponent(id)}/${act}`, { method: 'POST' });
        if (res.message) showToast(res.message, 'info', 6000);
        else if (act === 'check-login') showToast(`Trạng thái: ${res.status}`, res.status === 'logged_in' ? 'ok' : 'error');
        else showToast('Đã cập nhật tài khoản.', 'ok');
        await refreshAccounts();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    };
  });
}

// ---- Antigravity AI Director Bridge & Live External Auto-Sync ----
function buildAntigravityPromptText() {
  const name = ($('projectNameInput')?.value || state.project?.name || '').trim();
  const lang = $('scriptLanguageSelect')?.value || state.project?.settings?.language || 'vi';
  const dur = Number(getSegmentedValue('segDuration')) || state.project?.settings?.clipDurationSec || 8;
  const aspect = getSegmentedValue('segAspectRatio') || state.project?.settings?.aspectRatio || '16:9';
  const script = ($('scriptTextarea')?.value || state.project?.scriptText || '').trim();
  const projNote = state.project?.id ? `Cập nhật vào dự án "${name}" (projectId: ${state.project.id})` : 'Tạo dự án mới';
  const body = script || '[Dán ý tưởng hoặc kịch bản của bạn vào đây]';
  return `Hãy dùng skill comic-story-director và MCP comic-story-studio để tự động phân bố khung cảnh, hoạt cảnh, sound effect (SFX-only không tiếng nhân vật nói) và chọn giọng kể phù hợp nhất cho kịch bản dưới đây.\n- Mục tiêu: ${projNote}\n- Ngôn ngữ ưu tiên: ${lang} | Thời lượng mỗi cảnh: ${dur}s | Tỉ lệ: ${aspect} | Xuất 1080p\n- Sau khi chia xong, đẩy thẳng vào app Comic Story Veo 3 Studio giúp tôi!\n\nKịch bản:\n${body}`;
}

async function refreshAntigravityStatus({ silent = false } = {}) {
  try {
    const st = await api('/api/antigravity/status');
    const dot = $('agDot');
    const headline = $('agStatusHeadline');
    const detail = $('agStatusDetail');
    const ready = Boolean(st.readyForOneClick);
    const agy = st.agy || {};
    const cfg = st.aiConfig || {};

    if (dot) dot.className = `dot ${ready ? 'ok' : 'err'}`;
    if ($('agPillText')) {
      $('agPillText').textContent = ready
        ? cfg.hasGeminiApiKey && cfg.provider !== 'agy'
          ? '✨ AI 1-Click: Gemini'
          : '✨ AI 1-Click: agy'
        : '✨ Cài AI 1-Click';
    }
    if (headline) {
      if (ready) {
        const modeTxt =
          cfg.hasGeminiApiKey && (cfg.provider === 'gemini' || cfg.provider === 'auto')
            ? `Gemini API (${cfg.geminiModel})`
            : `Antigravity CLI (agy ${agy.version || ''})`;
        headline.textContent = `✓ Sẵn sàng chạy tự động 1-Click bằng ${modeTxt}`;
      } else {
        headline.textContent = 'Chưa cấu hình AI 1-Click (chỉ cần cài 1 lần duy nhất)';
      }
    }
    if (detail) {
      const parts = [];
      if (agy.installed) parts.push(`agy: Đã cài (${agy.version || 'OK'})`);
      else parts.push('agy: Chưa cài');
      if (cfg.hasGeminiApiKey) parts.push(`Gemini Key: ${cfg.geminiApiKeyMasked || 'Đã lưu'}`);
      else parts.push('Gemini Key: Chưa nhập');
      detail.textContent = parts.join(' · ');
    }
    if ($('agProviderSelect') && cfg.provider) $('agProviderSelect').value = cfg.provider;
    if ($('agGeminiModelSelect') && cfg.geminiModel) $('agGeminiModelSelect').value = cfg.geminiModel;
    if ($('agGeminiKeyInput')) {
      $('agGeminiKeyInput').placeholder = cfg.hasGeminiApiKey
        ? `Đã lưu (${cfg.geminiApiKeyMasked}) — để trống nếu giữ nguyên`
        : 'AIza... (từ Google AI Studio)';
    }
    if ($('agCliBadge')) {
      $('agCliBadge').textContent = agy.installed ? `Đã cài ${agy.version || ''}`.trim() : 'Chưa cài';
      $('agCliBadge').className = `badge ${agy.installed ? 'badge-success' : 'badge-warn'}`;
    }
    if ($('agCliDetail')) {
      $('agCliDetail').textContent = agy.installed
        ? `Đường dẫn: ${agy.binPath} — bấm "Đăng nhập agy" 1 lần nếu chưa đăng nhập.`
        : 'Bấm "Cài Antigravity CLI (agy)" để dùng tài khoản Antigravity (không cần API key).';
    }
    return st;
  } catch (err) {
    if (!silent && $('agStatusHeadline')) $('agStatusHeadline').textContent = `Không kiểm tra được: ${err.message}`;
    return null;
  }
}

async function saveAntigravityConfigFromUI() {
  const payload = {
    provider: $('agProviderSelect')?.value || 'auto',
    geminiModel: $('agGeminiModelSelect')?.value || 'gemini-helium',
  };
  const keyVal = ($('agGeminiKeyInput')?.value || '').trim();
  if (keyVal) payload.geminiApiKey = keyVal;
  const res = await api('/api/antigravity/config', { method: 'POST', body: JSON.stringify(payload) });
  if ($('agGeminiKeyInput')) $('agGeminiKeyInput').value = '';
  await refreshAntigravityStatus({ silent: true });
  return res;
}

async function runOneClickAiDirect() {
  if (!state.project) return;
  const scriptText = ($('scriptTextarea')?.value || '').trim();
  if (!scriptText) {
    showToast('Hãy dán kịch bản vào ô kịch bản trước khi bấm AI phân cảnh!', 'error', 4200);
    $('scriptTextarea')?.focus();
    return;
  }
  if ((state.project.scenes || []).some((s) => s.videos?.length > 0)) {
    const ok = confirm(
      'Dự án hiện đã có video đã render. AI sẽ phân lại kịch bản và giữ lại ảnh/video của các cảnh trùng thứ tự cũ. Tiếp tục?',
    );
    if (!ok) return;
  }

  const btn = $('btnOpenAntigravityFromScript');
  if (btn) btn.disabled = true;
  try {
    const settings = collectSettingsFromUI();
    const res = await fetch(`/api/projects/${encodeURIComponent(state.project.id)}/jobs/ai-direct`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scriptText, settings }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (data.code === 'AI_NOT_CONFIGURED') {
        await openAntigravityModal({ feedback: `⚠ ${data.error}` });
        return;
      }
      throw new Error(data.error || `Lỗi HTTP ${res.status}`);
    }
    if (data.job) {
      state.activeJobId = data.job.id;
      showJobBanner(data.job);
      pollJob();
      showToast('✨ AI đang tự phân cảnh, viết hoạt cảnh/SFX & chọn giọng kể... Xong sẽ tự mở Bước 2!', 'ok', 5000);
    }
  } catch (err) {
    showToast(err.message, 'error', 6500);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function recordProjectsSnapshot(projectsList) {
  const snap = {};
  for (const p of projectsList || []) {
    snap[p.id] = p.updatedAt || '';
  }
  state.lastKnownProjectsSnap = snap;
}

async function pollExternalProjectSync({ manual = false } = {}) {
  if (!manual) {
    const activeTag = document.activeElement?.tagName;
    const isTyping = activeTag === 'TEXTAREA' || activeTag === 'INPUT';
    if (document.hidden || state.saveTimer || state.queue?.running || state.activeJobId || isTyping) {
      return;
    }
  }
  try {
    const data = await api('/api/projects');
    const list = data.projects || [];
    const prevSnap = state.lastKnownProjectsSnap || {};
    const hadPrev = Object.keys(prevSnap).length > 0;

    let newestCreated = null;
    let activeUpdated = false;
    for (const p of list) {
      if (hadPrev && prevSnap[p.id] === undefined) {
        if (!newestCreated || String(p.updatedAt || '') > String(newestCreated.updatedAt || '')) {
          newestCreated = p;
        }
      } else if (state.project && p.id === state.project.id && prevSnap[p.id] && p.updatedAt !== prevSnap[p.id]) {
        activeUpdated = true;
      }
    }

    recordProjectsSnapshot(list);

    if (newestCreated || activeUpdated || manual) {
      state.projects = list;
      const sel = $('projectSelect');
      if (sel) {
        sel.innerHTML = '';
        for (const p of list) {
          const opt = document.createElement('option');
          opt.value = p.id;
          opt.textContent = p.name;
          sel.appendChild(opt);
        }
      }
      if (newestCreated) {
        if (sel) sel.value = newestCreated.id;
        await openProject(newestCreated.id);
        switchTab('storyboard');
        showToast(`✨ Antigravity AI vừa tạo dự án "${newestCreated.name}" (${newestCreated.sceneCount || 0} cảnh)!`, 'ok', 6000);
      } else if (activeUpdated && state.project) {
        if (sel) sel.value = state.project.id;
        await openProject(state.project.id);
        showToast(`✨ Antigravity AI vừa cập nhật "${state.project.name}"!`, 'ok', 4800);
      } else if (manual && state.project) {
        if (sel) sel.value = state.project.id;
        await openProject(state.project.id);
        showToast('Đã đồng bộ lại dữ liệu dự án mới nhất.', 'ok', 3000);
      }
    }
  } catch {
    // silent polling
  }
}

function startExternalSyncPolling() {
  clearInterval(state.externalSyncTimer);
  state.externalSyncTimer = setInterval(() => pollExternalProjectSync({ manual: false }), 4000);
}

async function openAntigravityModal({ feedback = '' } = {}) {
  if ($('agPromptTemplate')) $('agPromptTemplate').value = buildAntigravityPromptText();
  if ($('agFeedback')) {
    $('agFeedback').hidden = !feedback;
    $('agFeedback').textContent = feedback || '';
  }
  $('antigravityDialog').showModal();
  await refreshAntigravityStatus({ silent: false });
}

// ---- Boot ----
async function init() {
  setupDialogs();
  startElapsedTicker();

  document.querySelectorAll('.step-tab').forEach((btn) => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });

  bindSegmented('segVideoSubMode', scheduleProjectSave);
  bindSegmented('segAspectRatio', scheduleProjectSave);
  bindSegmented('segDuration', scheduleProjectSave);
  bindSegmented('segVideoCount', scheduleProjectSave);
  bindSegmented('segImageCount', scheduleProjectSave);

  for (const id of [
    'projectNameInput',
    'scriptTextarea',
    'videoModelSelect',
    'imageModelSelect',
    'chkAttachComicRef',
    'chkAttachMascotRef',
    'defaultNarratorMode',
    'defaultNarratorSide',
    'comicStyleTextarea',
    'mascotStyleTextarea',
    'voiceSelect',
    'syncModeSelect',
    'narrationStyleSelect',
    'outputResolutionSelect',
    'veoAudioModeSelect',
    'chkBurnSubs',
  ]) {
    $(id).addEventListener('input', () => {
      if (id === 'scriptTextarea') $('scriptStats').textContent = `${countWords($('scriptTextarea').value)} từ`;
      scheduleProjectSave();
    });
    $(id).addEventListener('change', () => {
      if (id === 'outputResolutionSelect') renderMasterOutput();
      scheduleProjectSave();
    });
  }

  $('projectSelect').onchange = () => openProject($('projectSelect').value);
  $('btnNewProject').onclick = () => {
    $('newProjectNameInput').value = '';
    $('newProjectDialog').showModal();
  };
  $('newProjectForm').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('newProjectNameInput').value.trim();
    if (!name) return;
    const res = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name }) });
    $('newProjectDialog').close();
    await loadProjects({ selectId: res.project.id });
    showToast(`Đã tạo dự án "${name}".`, 'ok');
  };
  $('btnDeleteProject').onclick = async () => {
    if (!state.project || !confirm(`Xóa dự án "${state.project.name}"?`)) return;
    await api(`/api/projects/${encodeURIComponent(state.project.id)}`, { method: 'DELETE' });
    state.project = null;
    await loadProjects();
    showToast('Đã xóa dự án.', 'info');
  };

  $('btnOpenUpdater').onclick = async () => {
    $('updaterDialog').showModal();
    await checkUpdates({ silent: false });
  };
  if ($('btnOpenAntigravity')) $('btnOpenAntigravity').onclick = () => openAntigravityModal();
  if ($('btnOpenAntigravityFromScript')) $('btnOpenAntigravityFromScript').onclick = runOneClickAiDirect;
  if ($('btnInstallAgyCli')) {
    $('btnInstallAgyCli').onclick = async () => {
      const btn = $('btnInstallAgyCli');
      const fb = $('agFeedback');
      btn.disabled = true;
      if (fb) {
        fb.hidden = false;
        fb.textContent = '⏳ Đang cài Antigravity CLI (agy) chính thức... vui lòng chờ 20–40 giây.';
      }
      try {
        await api('/api/antigravity/install-agy', { method: 'POST' });
        await refreshAntigravityStatus({ silent: false });
        if (fb) fb.textContent = '✓ Đã cài xong Antigravity CLI (agy)! Bấm "🔑 Đăng nhập agy (1 lần)" để kích hoạt.';
        showToast('Đã cài xong Antigravity CLI (agy)!', 'ok', 4500);
      } catch (err) {
        if (fb) fb.textContent = `⚠ ${err.message}`;
      } finally {
        btn.disabled = false;
      }
    };
  }
  if ($('btnLoginAgyCli')) {
    $('btnLoginAgyCli').onclick = async () => {
      const fb = $('agFeedback');
      try {
        await api('/api/antigravity/login-agy', { method: 'POST' });
        if (fb) {
          fb.hidden = false;
          fb.textContent = 'Đã mở cửa sổ PowerShell đăng nhập agy. Hãy đăng nhập Google/Antigravity xong rồi quay lại bấm "✨ Lưu & Chạy AI Phân Cảnh Ngay"!';
        }
      } catch (err) {
        if (fb) {
          fb.hidden = false;
          fb.textContent = `⚠ ${err.message}`;
        }
      }
    };
  }
  if ($('btnSaveAgConfig')) {
    $('btnSaveAgConfig').onclick = async () => {
      const fb = $('agFeedback');
      try {
        await saveAntigravityConfigFromUI();
        if (fb) {
          fb.hidden = false;
          fb.textContent = '✓ Đã lưu cấu hình AI 1-Click!';
        }
        showToast('Đã lưu cấu hình AI 1-Click!', 'ok', 3000);
      } catch (err) {
        if (fb) {
          fb.hidden = false;
          fb.textContent = `⚠ ${err.message}`;
        }
      }
    };
  }
  if ($('btnSaveAgConfigAndRun')) {
    $('btnSaveAgConfigAndRun').onclick = async () => {
      try {
        await saveAntigravityConfigFromUI();
        $('antigravityDialog').close();
        await runOneClickAiDirect();
      } catch (err) {
        const fb = $('agFeedback');
        if (fb) {
          fb.hidden = false;
          fb.textContent = `⚠ ${err.message}`;
        }
      }
    };
  }
  if ($('btnInstallAntigravityBridge')) {
    $('btnInstallAntigravityBridge').onclick = async () => {
      const btn = $('btnInstallAntigravityBridge');
      const fb = $('agFeedback');
      btn.disabled = true;
      try {
        const res = await api('/api/antigravity/install-bridge', { method: 'POST' });
        await refreshAntigravityStatus({ silent: false });
        if (fb) {
          fb.hidden = false;
          fb.textContent = res.connected
            ? '✓ Đã kết nối xong! Bạn có thể khởi động lại/mở lại Antigravity (nếu chưa hiện MCP) rồi gửi kịch bản trực tiếp trong khung chat.'
            : 'Đã ghi cấu hình nhưng còn thiếu thành phần. Kiểm tra lại đường dẫn.';
        }
        showToast('Đã cài đặt cầu nối Antigravity AI (MCP + Skill)!', 'ok', 5000);
      } catch (err) {
        if (fb) {
          fb.hidden = false;
          fb.textContent = `⚠ ${err.message}`;
        }
      } finally {
        btn.disabled = false;
      }
    };
  }
  if ($('btnCopyAgPrompt')) {
    $('btnCopyAgPrompt').onclick = async () => {
      const text = $('agPromptTemplate')?.value || buildAntigravityPromptText();
      try {
        await navigator.clipboard.writeText(text);
        showToast('Đã copy lệnh! Dán vào khung chat Antigravity để AI tự phân cảnh & chọn giọng kể.', 'ok', 4500);
      } catch {
        $('agPromptTemplate')?.select();
        document.execCommand('copy');
        showToast('Đã chọn & copy lệnh gửi sang Antigravity.', 'ok', 4000);
      }
    };
  }
  if ($('btnSyncFromAntigravity')) {
    $('btnSyncFromAntigravity').onclick = () => pollExternalProjectSync({ manual: true });
  }
  if ($('btnImportAgJson')) {
    $('btnImportAgJson').onclick = async () => {
      const raw = ($('agJsonImportInput')?.value || '').trim();
      const fb = $('agFeedback');
      if (!raw) {
        if (fb) {
          fb.hidden = false;
          fb.textContent = '⚠ Hãy dán JSON phân cảnh từ Antigravity vào ô trên.';
        }
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed.projectId && state.project?.id) {
          const mergeExisting = confirm(`Nhập vào dự án hiện tại "${state.project.name}"?\n(Bấm Hủy để tạo dự án mới)`);
          if (mergeExisting) parsed.projectId = state.project.id;
        }
        const res = await api('/api/ai-director/import', { method: 'POST', body: JSON.stringify(parsed) });
        await loadProjects({ selectId: res.project.id });
        recordProjectsSnapshot(state.projects);
        $('antigravityDialog').close();
        switchTab('storyboard');
        showToast(`✨ Đã nhập ${res.sceneCount} cảnh kèm giọng ${res.chosenVoice?.name || ''}!`, 'ok', 5200);
      } catch (err) {
        if (fb) {
          fb.hidden = false;
          fb.textContent = `⚠ Lỗi JSON / Nhập dự án: ${err.message}`;
        }
      }
    };
  }
  $('btnCheckUpdateAgain').onclick = () => checkUpdates({ silent: false });
  $('btnApplyUpdate').onclick = applyUpdateNow;

  $('btnOpenAccounts').onclick = async () => {
    await refreshAccounts();
    $('accountDialog').showModal();
  };
  $('btnAddAccount').onclick = async () => {
    const name = $('newAccountName').value.trim();
    await api('/api/accounts', { method: 'POST', body: JSON.stringify({ name }) });
    $('newAccountName').value = '';
    await refreshAccounts();
    showToast('Đã thêm tài khoản Veo 3 mới.', 'ok');
  };

  $('scriptLanguageSelect').onchange = () => {
    populateVoiceSelectForLanguage($('scriptLanguageSelect').value);
    scheduleProjectSave();
  };
  $('voiceLanguageSelect').onchange = () => {
    populateVoiceSelectForLanguage($('voiceLanguageSelect').value);
    scheduleProjectSave();
  };

  $('btnLoadSample').onclick = () => {
    const lang = $('scriptLanguageSelect')?.value || 'vi';
    const sample =
      state.health?.defaults?.sampleScripts?.[lang] ||
      state.health?.defaults?.sampleScript ||
      '';
    $('scriptTextarea').value = sample;
    const info = estimateClientSpeech(sample, 8);
    $('scriptStats').textContent = info.unitLabel;
    scheduleProjectSave();
  };

  function confirmReplanIfVideosExist() {
    if ((state.project?.scenes || []).some((s) => s.videos?.length > 0)) {
      return confirm(
        'Dự án hiện đã có video đã render. Phân tích lại toàn bộ kịch bản từ đầu sẽ thay thế danh sách cảnh hiện tại (hoặc bạn có thể qua Bước 2 bấm "✨ Tối ưu Khung cảnh & Prompt" để giữ lại cảnh đã xong). Bạn vẫn muốn tạo lại từ đầu?',
      );
    }
    return true;
  }

  $('btnPlanScript').onclick = async () => {
    if (!state.project || !confirmReplanIfVideosExist()) return;
    try {
      const settings = collectSettingsFromUI();
      const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/plan-script`, {
        method: 'POST',
        body: JSON.stringify({ scriptText: $('scriptTextarea').value, settings }),
      });
      state.project = res.project;
      renderProject();
      switchTab('storyboard');
      const langLabel = LANG_NAMES[res.detectedLanguage] || res.detectedLanguage || '';
      showToast(
        `Đã tự chia ${state.project.scenes.length} cảnh (${langLabel ? `đồng bộ giọng ${langLabel}` : 'đầy đủ'}) gồm Khung cảnh · Lời thoại khớp · Hoạt cảnh & Prompt Ảnh/Video!`,
        'ok',
        4800,
      );
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  $('customRefUpload').onchange = async () => {
    const file = $('customRefUpload').files?.[0];
    if (!file || !state.project) return;
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/upload-reference`, {
        method: 'POST',
        body: fd,
      });
      state.project = res.project;
      renderCustomRefs();
      showToast('Đã thêm ảnh tham chiếu bổ sung.', 'ok');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  if ($('btnResetFlowProject')) {
    $('btnResetFlowProject').onclick = async () => {
      if (!state.project) return;
      const btn = $('btnResetFlowProject');
      btn.disabled = true;
      try {
        const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/reset-flow-project`, {
          method: 'POST',
        });
        state.project = res.project;
        showToast('Đã tách sang dự án Google Flow mới! Lần bấm Render tiếp theo sẽ tự tạo workspace Flow trống (giữ nguyên toàn bộ cảnh đã xong).', 'ok', 5000);
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    };
  }

  $('btnAddScene').onclick = async () => {
    if (!state.project) return;
    const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/scenes`, {
      method: 'POST',
      body: JSON.stringify({ narrationText: 'Lời dẫn mới cho phân cảnh...' }),
    });
    state.project = res.project;
    renderScenes();
    updateTabCounters();
  };

  $('btnPlanAndRenderAll').onclick = async () => {
    if (!state.project || !confirmReplanIfVideosExist()) return;
    try {
      const settings = collectSettingsFromUI();
      const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/plan-script`, {
        method: 'POST',
        body: JSON.stringify({ scriptText: $('scriptTextarea').value, settings }),
      });
      state.project = res.project;
      renderProject();
      switchTab('storyboard');
      await enqueueScenes('one_shot', null, { onlyPending: false });
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  $('btnReimaginePending').onclick = async () => {
    if (!state.project || !(state.project.scenes?.length > 0)) return;
    const btn = $('btnReimaginePending');
    btn.disabled = true;
    try {
      const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/reimagine-scenes`, {
        method: 'POST',
        body: JSON.stringify({ onlyPending: true }),
      });
      state.project = res.project;
      renderScenes();
      showToast(`Đã tự sinh lại Khung cảnh, Hoạt cảnh & Prompt Ảnh/Video cho ${res.updatedCount} cảnh chưa xong (giữ nguyên cảnh đã có video)!`, 'ok', 4500);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  };

  $('btnRenderAllOneShot').onclick = () => {
    const scenes = state.project?.scenes || [];
    const total = scenes.length;
    if (total === 0) return;
    const pendingCount = scenes.filter((s) => !(s.videos?.length > 0)).length;
    if (pendingCount === 0) {
      if (!confirm(`Tất cả ${total} cảnh đã có video. Bạn có muốn chạy Render 1 thể lại từ đầu cho toàn bộ ${total} cảnh không?`)) {
        return;
      }
      enqueueScenes('one_shot', null, { onlyPending: false });
    } else {
      enqueueScenes('one_shot', null, { onlyPending: true });
    }
  };

  $('btnRerunAllOneShot').onclick = () => {
    const total = (state.project?.scenes || []).length;
    if (total === 0) return;
    if (!confirm(`Bạn có muốn chạy Render 1 thể lại từ đầu cho toàn bộ ${total} cảnh không?`)) return;
    enqueueScenes('one_shot', null, { onlyPending: false });
  };

  $('btnGenAllKeyframes').onclick = () => {
    const scenes = state.project?.scenes || [];
    const total = scenes.length;
    if (total === 0) return;
    const missing = scenes.filter((s) => !(s.keyframeImages?.length > 0)).length;
    if (missing === 0) {
      if (!confirm(`Tất cả ${total} cảnh đã có ảnh khung hình. Bạn có muốn tạo lại ảnh cho toàn bộ ${total} cảnh không?`)) return;
      enqueueScenes('keyframes', null, { onlyPending: false });
    } else {
      enqueueScenes('keyframes', null, { onlyPending: true });
    }
  };

  $('btnGenAllVideos').onclick = () => {
    const scenes = state.project?.scenes || [];
    const total = scenes.length;
    if (total === 0) return;
    const missing = scenes.filter((s) => !(s.videos?.length > 0)).length;
    if (missing === 0) {
      if (!confirm(`Tất cả ${total} cảnh đã có video ngắn. Bạn có muốn tạo lại video cho toàn bộ ${total} cảnh không?`)) return;
      enqueueScenes('videos', null, { onlyPending: false });
    } else {
      enqueueScenes('videos', null, { onlyPending: true });
    }
  };

  $('queueConcurrencySelect').onchange = async () => {
    const concurrency = Number($('queueConcurrencySelect').value) || 3;
    try {
      const res = await api('/api/queue/config', { method: 'POST', body: JSON.stringify({ concurrency }) });
      state.queue = res.queue || state.queue;
      showToast(`Đã đặt tốc độ xoay vòng: ${res.concurrency} cảnh / lúc.`, 'ok', 2800);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  $('btnTranslateScenesNow').onclick = async () => {
    if (!state.project) return;
    const btn = $('btnTranslateScenesNow');
    const lang = $('voiceLanguageSelect').value || 'ko';
    btn.disabled = true;
    btn.textContent = '⏳ Đang dịch toàn bộ lời thoại & phụ đề...';
    try {
      const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/translate-narration`, {
        method: 'POST',
        body: JSON.stringify({ language: lang }),
      });
      state.project = res.project;
      renderProject();
      showToast(`Đã dịch xong ${res.translatedCount} phân cảnh sang ${LANG_NAMES[lang] || lang}!`, 'ok', 4500);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
      updateVoiceMismatchNotice($('voiceLanguageSelect').value || 'ko');
    }
  };

  $('btnStopBatchInline').onclick = async () => {
    const res = await api('/api/queue/cancel-all', { method: 'POST' }).catch(() => null);
    if (res?.queue) {
      state.queue = res.queue;
      renderQueueBanner();
      syncScenesDOM();
    }
    showToast('Đã dừng toàn bộ hàng chờ.', 'info');
  };

  $('btnGoToAssemble').onclick = () => switchTab('assemble');

  $('btnAutoPickFirst').onclick = async () => {
    const scenes = state.project?.scenes || [];
    for (const s of scenes) {
      if (s.videos?.length && s.selectedVideoIds.length === 0) {
        const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/scenes/${s.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ selectedVideoIds: [s.videos[0].id] }),
        });
        state.project = res.project;
      }
    }
    renderScenes();
    renderGalleryAndTimeline();
    updateTabCounters();
    showToast('Đã chọn nhanh clip #1 cho các cảnh có video.', 'ok');
  };

  $('btnPreviewVoice').onclick = async () => {
    const btn = $('btnPreviewVoice');
    btn.disabled = true;
    try {
      const res = await api('/api/voices/preview', {
        method: 'POST',
        body: JSON.stringify({
          voiceId: $('voiceSelect').value,
          language: $('voiceLanguageSelect').value,
        }),
      });
      const aud = $('voicePreviewAudio');
      aud.src = res.url;
      aud.hidden = false;
      aud.play().catch(() => {});
      showToast(`Đang phát thử ${res.voice.name} (${res.duration.toFixed(1)}s).`, 'ok');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  };

  if ($('btnPickStorageFolder')) {
    $('btnPickStorageFolder').onclick = async () => {
      const btn = $('btnPickStorageFolder');
      btn.disabled = true;
      try {
        const res = await api('/api/storage/pick-folder', { method: 'POST' });
        if (res.picked) {
          await refreshStorageStatus({ silent: true });
          await loadProjects();
          showToast(`Đã chuyển thư mục ghép & lưu video sang ${res.storage.mediaRoot}`, 'ok', 4500);
        }
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    };
  }

  if ($('btnSaveStorageFolder')) {
    $('btnSaveStorageFolder').onclick = async () => {
      const target = String($('storageRootInput')?.value || '').trim();
      if (!target) return showToast('Hãy nhập đường dẫn thư mục hợp lệ (ví dụ D:\\ComicStoryStudio_Data).', 'error');
      const btn = $('btnSaveStorageFolder');
      btn.disabled = true;
      try {
        const res = await api('/api/storage', {
          method: 'POST',
          body: JSON.stringify({ mediaRoot: target }),
        });
        await refreshStorageStatus({ silent: true });
        await loadProjects();
        showToast(`Đã lưu thư mục ghép & xuất video: ${res.storage.mediaRoot}`, 'ok', 4500);
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    };
  }

  if ($('btnMigrateLegacyToD')) {
    $('btnMigrateLegacyToD').onclick = async () => {
      const st = state.storage;
      const target = st?.mediaRoot || 'D:\\ComicStoryStudio_Data';
      if (!confirm(`Chuyển toàn bộ ${st?.legacyProjectCount || ''} dự án cũ từ ổ C sang "${target}" để giải phóng dung lượng ổ C?\n\nDữ liệu sẽ được chép & kiểm tra kích thước đầy đủ trước khi xóa bản cũ trên ổ C.`)) {
        return;
      }
      await startJob('/api/storage/migrate-legacy', { projectId: state.project?.id || 'storage' });
    };
  }

  $('btnAssembleMaster').onclick = () =>
    startJob(`/api/projects/${encodeURIComponent(state.project.id)}/jobs/assemble`, {
      language: $('voiceLanguageSelect').value,
      voiceId: $('voiceSelect').value,
      syncMode: $('syncModeSelect').value,
      narrationStyle: $('narrationStyleSelect')?.value || 'news_broadcast',
      outputResolution: $('outputResolutionSelect')?.value || '1080p',
      veoAudioMode: $('veoAudioModeSelect')?.value || 'sfx_only',
      keepAmbientAudio: ($('veoAudioModeSelect')?.value || 'sfx_only') !== 'mute',
      burnSubtitles: $('chkBurnSubs').checked,
    });

  $('btnCancelJob').onclick = async () => {
    if (state.queue?.running) {
      const res = await api('/api/queue/cancel-all', { method: 'POST' }).catch(() => null);
      if (res?.queue) {
        state.queue = res.queue;
        renderQueueBanner();
        syncScenesDOM();
      }
      showToast('Đã dừng toàn bộ hàng chờ.', 'info');
    }
    if (state.activeJobId) {
      await api(`/api/jobs/${encodeURIComponent(state.activeJobId)}/cancel`, { method: 'POST' }).catch(() => {});
    }
  };

  // Load initial data
  try {
    state.health = await api('/api/health');
    if (state.health.queue) {
      state.queue = state.health.queue;
      renderQueueBanner();
      if (state.queue.running) scheduleQueuePoll(1200);
    }
    if (!state.health.ffmpeg?.ok) {
      showToast('Cảnh báo: Chưa tìm thấy FFmpeg trên máy. Chức năng ghép video cần FFmpeg.', 'error', 9000);
    }
    const voiceData = await api('/api/voices');
    state.voices = voiceData.voices || [];
    populateVoiceSelectForLanguage('vi');

    await refreshAccounts();
    await loadProjects();
    refreshStorageStatus({ silent: true });
    recordProjectsSnapshot(state.projects);
    startExternalSyncPolling();
    refreshAntigravityStatus({ silent: true });
    // Silent background update check
    checkUpdates({ silent: true });
  } catch (err) {
    showToast(`Lỗi khởi tạo: ${err.message}`, 'error', 9000);
  }
}

init();
