const state = {
  health: null,
  projects: [],
  project: null,
  voices: [],
  accounts: [],
  activeTab: 'script',
  activeJobId: null,
  jobTimer: null,
  saveTimer: null,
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
  document.body.addEventListener('click', (e) => {
    const zoom = e.target.closest('.zoomable');
    if (zoom && zoom.src) {
      $('mediaPreviewImg').src = zoom.src;
      $('mediaPreviewTitle').textContent = zoom.dataset.caption || zoom.alt || 'Xem ảnh';
      $('mediaPreviewDialog').showModal();
    }
  });
}

// ---- Project Sync ----
function collectSettingsFromUI() {
  return {
    aspectRatio: getSegmentedValue('segAspectRatio') || '16:9',
    videoSubMode: getSegmentedValue('segVideoSubMode') || 'frames',
    videoModelTier: $('videoModelSelect').value || 'lite_low_priority',
    clipDurationSec: Number(getSegmentedValue('segDuration')) || 8,
    videoOutputCount: Number(getSegmentedValue('segVideoCount')) || 4,
    imageModel: $('imageModelSelect').value || 'Nano Banana Pro',
    imageOutputCount: Number(getSegmentedValue('segImageCount')) || 2,
    attachComicRef: $('chkAttachComicRef').checked,
    attachMascotRef: $('chkAttachMascotRef').checked,
    defaultNarratorMode: $('defaultNarratorMode').value || 'alternate',
    defaultNarratorSide: $('defaultNarratorSide').value || 'left',
    comicWorldStyle: $('comicStyleTextarea').value.trim(),
    mascotNarratorStyle: $('mascotStyleTextarea').value.trim(),
    voiceId: $('voiceSelect').value || state.health?.adamVoice?.id,
    syncMode: $('syncModeSelect').value || 'smart',
    keepAmbientAudio: $('chkKeepAmbient').checked,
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
  $('imageModelSelect').value = s.imageModel || 'Nano Banana Pro';
  setSegmentedValue('segImageCount', s.imageOutputCount || 2);

  $('chkAttachComicRef').checked = s.attachComicRef !== false;
  $('chkAttachMascotRef').checked = s.attachMascotRef !== false;
  $('defaultNarratorMode').value = s.defaultNarratorMode || 'alternate';
  $('defaultNarratorSide').value = s.defaultNarratorSide || 'left';
  $('comicStyleTextarea').value = s.comicWorldStyle || state.health?.defaults?.comicWorldStyle || '';
  $('mascotStyleTextarea').value = s.mascotNarratorStyle || state.health?.defaults?.mascotNarratorStyle || '';

  if (s.voiceId && $('voiceSelect').querySelector(`option[value="${CSS.escape(s.voiceId)}"]`)) {
    $('voiceSelect').value = s.voiceId;
  }
  $('syncModeSelect').value = s.syncMode || 'smart';
  $('chkKeepAmbient').checked = Boolean(s.keepAmbientAudio);
  $('chkBurnSubs').checked = Boolean(s.burnSubtitles);

  renderCustomRefs();
  renderScenes();
  renderGalleryAndTimeline();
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

  container.innerHTML = scenes
    .map((scene) => {
      const imagesHtml = (scene.keyframeImages || [])
        .map((img) => {
          const isSel = img.id === scene.selectedImageId;
          const url = projectFileUrl(state.project.id, 'images', img.filename);
          return `
            <div class="media-tile ${isSel ? 'selected' : ''}">
              <img src="${url}" alt="Khung hình cảnh ${scene.order}" class="zoomable" data-caption="Cảnh ${scene.order} · Ảnh khung hình" />
              <div class="media-tile-foot">
                <button type="button" class="btn btn-sm ${isSel ? 'btn-primary' : 'btn-secondary'}" data-select-img="${scene.id}|${img.id}">
                  ${isSel ? '✓ Khung gốc' : 'Chọn'}
                </button>
              </div>
            </div>`;
        })
        .join('');

      const videosHtml = (scene.videos || [])
        .map((v) => {
          const isSel = (scene.selectedVideoIds || []).includes(v.id);
          const url = projectFileUrl(state.project.id, 'videos', v.filename);
          return `
            <div class="media-tile ${isSel ? 'selected-video' : ''}">
              <video src="${url}" controls preload="metadata"></video>
              <div class="media-tile-foot">
                <span>#${v.variantIndex || 1} · ${fmtSec(v.durationSec)}</span>
                <button type="button" class="btn btn-sm ${isSel ? 'btn-primary' : 'btn-secondary'}" data-toggle-vid="${scene.id}|${v.id}">
                  ${isSel ? '✓ Ghép' : 'Chọn ghép'}
                </button>
              </div>
            </div>`;
        })
        .join('');

      return `
        <article class="scene-card" data-scene-id="${escapeHtml(scene.id)}">
          <div class="scene-head">
            <div class="scene-title">
              <span class="scene-num">Cảnh ${scene.order}</span>
              ${statusBadgeHtml(scene)}
              ${pacingBadgeHtml(scene)}
            </div>
            <div class="row-gap">
              <button type="button" class="btn btn-secondary btn-sm" data-gen-scene-img="${scene.id}">Tạo ảnh</button>
              <button type="button" class="btn btn-primary btn-sm" data-gen-scene-vid="${scene.id}">Tạo video ngắn</button>
              <button type="button" class="btn btn-ghost btn-sm" data-del-scene="${scene.id}" title="Xóa cảnh">🗑</button>
            </div>
          </div>

          <div class="scene-body">
            <div class="stack">
              <div>
                <label>Lời dẫn kịch bản (đọc bằng giọng Adam ElevenLabs)</label>
                <textarea class="textarea textarea-sm" data-field="narrationText" data-scene="${scene.id}">${escapeHtml(scene.narrationText)}</textarea>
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

              <div class="row-gap">
                <button type="button" class="btn btn-ghost btn-sm" data-rebuild-prompt="${scene.id}">↻ Cập nhật lại Prompt theo lời dẫn &amp; tư thế</button>
              </div>

              <details class="prompt-box">
                <summary>Prompt Ảnh Khung Hình (Ảnh 2 + Ảnh 3)</summary>
                <textarea class="textarea textarea-sm" data-field="imagePrompt" data-scene="${scene.id}">${escapeHtml(scene.imagePrompt)}</textarea>
              </details>
              <details class="prompt-box">
                <summary>Prompt Video Ngắn Veo 3 (tự động lên từ ảnh khung hình)</summary>
                <textarea class="textarea textarea-sm" data-field="videoPrompt" data-scene="${scene.id}">${escapeHtml(scene.videoPrompt)}</textarea>
              </details>

              ${scene.notice ? `<div class="scene-notice">ℹ️ ${escapeHtml(scene.notice)}</div>` : ''}
              ${scene.lastError ? `<div class="scene-error">⚠ ${escapeHtml(scene.lastError)}</div>` : ''}
            </div>

            <div class="stack">
              <div class="media-section">
                <div class="media-head">
                  <strong>1) Ảnh khung hình (${scene.keyframeImages?.length || 0})</strong>
                  <label class="btn btn-ghost btn-sm file-btn">
                    ↑ Tải ảnh lên
                    <input type="file" accept="image/*" hidden data-upload-img="${scene.id}" />
                  </label>
                </div>
                <div class="media-strip">
                  ${imagesHtml || '<span class="muted">Chưa có ảnh khung hình. Bấm "Tạo ảnh" hoặc tải ảnh có sẵn lên.</span>'}
                </div>
              </div>

              <div class="media-section">
                <div class="media-head">
                  <strong>2) Video ngắn Veo 3 (${scene.videos?.length || 0})</strong>
                  <label class="btn btn-ghost btn-sm file-btn">
                    ↑ Tải video MP4
                    <input type="file" accept="video/mp4,video/webm,video/quicktime" hidden data-upload-vid="${scene.id}" />
                  </label>
                </div>
                <div class="media-strip">
                  ${videosHtml || '<span class="muted">Chưa có video ngắn. Sau khi có ảnh khung hình, bấm "Tạo video ngắn".</span>'}
                </div>
              </div>
            </div>
          </div>
        </article>`;
    })
    .join('');

  bindSceneEvents(container);
}

function bindSceneEvents(container) {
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
        if (['narrationText', 'narratorMode', 'narratorSide', 'narratorExpression'].includes(field)) {
          renderGalleryAndTimeline();
          updateTabCounters();
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  container.querySelectorAll('[data-rebuild-prompt]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/scenes/${btn.dataset.rebuildPrompt}`, {
          method: 'PATCH',
          body: JSON.stringify({ rebuildPrompts: true }),
        });
        state.project = res.project;
        renderScenes();
        showToast('Đã cập nhật lại prompt ảnh và prompt video ngắn.', 'ok');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });

  container.querySelectorAll('[data-select-img]').forEach((btn) => {
    btn.onclick = async () => {
      const [sceneId, imgId] = btn.dataset.selectImg.split('|');
      const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/scenes/${sceneId}`, {
        method: 'PATCH',
        body: JSON.stringify({ selectedImageId: imgId }),
      });
      state.project = res.project;
      renderScenes();
    };
  });

  container.querySelectorAll('[data-toggle-vid]').forEach((btn) => {
    btn.onclick = () => toggleSceneVideoSelection(...btn.dataset.toggleVid.split('|'));
  });

  container.querySelectorAll('[data-gen-scene-img]').forEach((btn) => {
    btn.onclick = () => startJob(`/api/projects/${encodeURIComponent(state.project.id)}/jobs/keyframes`, { sceneIds: [btn.dataset.genSceneImg] });
  });

  container.querySelectorAll('[data-gen-scene-vid]').forEach((btn) => {
    btn.onclick = () => startJob(`/api/projects/${encodeURIComponent(state.project.id)}/jobs/videos`, { sceneIds: [btn.dataset.genSceneVid] });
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
  renderScenes();
  renderGalleryAndTimeline();
  updateTabCounters();
}

function renderGalleryAndTimeline() {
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
      const grid = vids.length
        ? vids
            .map((v) => {
              const isSel = (scene.selectedVideoIds || []).includes(v.id);
              const url = projectFileUrl(state.project.id, 'videos', v.filename);
              return `
                <div class="media-tile ${isSel ? 'selected-video' : ''}">
                  <video src="${url}" controls preload="metadata"></video>
                  <div class="media-tile-foot">
                    <span>Clip #${v.variantIndex || 1} · ${fmtSec(v.durationSec)}</span>
                    <button type="button" class="btn btn-sm ${isSel ? 'btn-primary' : 'btn-secondary'}" data-gallery-toggle="${scene.id}|${v.id}">
                      ${isSel ? '✓ Đã chọn' : 'Chọn'}
                    </button>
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
  $('masterOutputBadge').textContent = `${fmtSec(out.totalDurationSec)} · ${out.width}×${out.height}`;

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

// ---- Jobs Polling ----
async function startJob(url, body = {}) {
  try {
    const res = await api(url, { method: 'POST', body: JSON.stringify(body) });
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
  $('jobBanner').hidden = true;
  state.activeJobId = null;
  clearTimeout(state.jobTimer);
}

async function pollJob() {
  if (!state.activeJobId) return;
  try {
    const { job } = await api(`/api/jobs/${encodeURIComponent(state.activeJobId)}`);
    showJobBanner(job);
    // Refresh live scenes during long runs
    if (state.project) {
      const pRes = await api(`/api/projects/${encodeURIComponent(state.project.id)}`);
      state.project = pRes.project;
      if (state.activeTab === 'storyboard') renderScenes();
      if (state.activeTab === 'assemble') {
        renderGalleryAndTimeline();
        renderMasterOutput();
      }
      updateTabCounters();
    }

    if (job.status === 'running') {
      state.jobTimer = setTimeout(pollJob, 1500);
      return;
    }

    if (job.status === 'done') {
      showToast(job.message || 'Tác vụ hoàn tất!', 'ok', 6000);
      renderScenes();
      renderGalleryAndTimeline();
      renderMasterOutput();
      updateTabCounters();
    } else if (job.status === 'failed') {
      showToast(job.error || job.message || 'Tác vụ thất bại.', 'error', 7000);
    } else {
      showToast('Đã dừng tác vụ.', 'info');
    }
    setTimeout(hideJobBanner, 1200);
  } catch (err) {
    showToast(err.message, 'error');
    hideJobBanner();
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

// ---- Boot ----
async function init() {
  setupDialogs();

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
    'chkKeepAmbient',
    'chkBurnSubs',
  ]) {
    $(id).addEventListener('input', () => {
      if (id === 'scriptTextarea') $('scriptStats').textContent = `${countWords($('scriptTextarea').value)} từ`;
      scheduleProjectSave();
    });
    $(id).addEventListener('change', scheduleProjectSave);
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

  $('btnLoadSample').onclick = () => {
    $('scriptTextarea').value = state.health?.defaults?.sampleScript || '';
    $('scriptStats').textContent = `${countWords($('scriptTextarea').value)} từ`;
    scheduleProjectSave();
  };

  $('btnPlanScript').onclick = async () => {
    if (!state.project) return;
    try {
      const settings = collectSettingsFromUI();
      const res = await api(`/api/projects/${encodeURIComponent(state.project.id)}/plan-script`, {
        method: 'POST',
        body: JSON.stringify({ scriptText: $('scriptTextarea').value, settings }),
      });
      state.project = res.project;
      renderScenes();
      renderGalleryAndTimeline();
      updateTabCounters();
      switchTab('storyboard');
      showToast(`Đã phân tách thành ${state.project.scenes.length} phân cảnh và tự tạo prompt kép (Ảnh 2 + Ảnh 3)!`, 'ok');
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

  $('btnGenAllKeyframes').onclick = () =>
    startJob(`/api/projects/${encodeURIComponent(state.project.id)}/jobs/keyframes`);
  $('btnGenAllVideos').onclick = () =>
    startJob(`/api/projects/${encodeURIComponent(state.project.id)}/jobs/videos`);
  $('btnAutoPipeline').onclick = () =>
    startJob(`/api/projects/${encodeURIComponent(state.project.id)}/jobs/auto-pipeline`);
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
        body: JSON.stringify({ voiceId: $('voiceSelect').value }),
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

  $('btnAssembleMaster').onclick = () =>
    startJob(`/api/projects/${encodeURIComponent(state.project.id)}/jobs/assemble`, {
      voiceId: $('voiceSelect').value,
      syncMode: $('syncModeSelect').value,
      keepAmbientAudio: $('chkKeepAmbient').checked,
      burnSubtitles: $('chkBurnSubs').checked,
    });

  $('btnCancelJob').onclick = async () => {
    if (!state.activeJobId) return;
    await api(`/api/jobs/${encodeURIComponent(state.activeJobId)}/cancel`, { method: 'POST' }).catch(() => {});
  };

  // Load initial data
  try {
    state.health = await api('/api/health');
    if (!state.health.ffmpeg?.ok) {
      showToast('Cảnh báo: Chưa tìm thấy FFmpeg trên máy. Chức năng ghép video cần FFmpeg.', 'error', 9000);
    }
    const voiceData = await api('/api/voices');
    state.voices = voiceData.voices || [];
    $('voiceSelect').innerHTML = state.voices
      .map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.name)}</option>`)
      .join('');
    $('voiceSelect').value = voiceData.defaultVoice?.id || state.voices[0]?.id || '';

    await refreshAccounts();
    await loadProjects();
  } catch (err) {
    showToast(`Lỗi khởi tạo: ${err.message}`, 'error', 9000);
  }
}

init();
