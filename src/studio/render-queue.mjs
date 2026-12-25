import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  acquirePersistentVeo3Session,
  closeAccountBrowser,
  closeAllBrowsers,
  updateAccountStatus,
} from '../browser/veo3-browser.mjs';
import {
  buildSafeEditorialVideoPrompt,
  buildSilentFallbackVideoPrompt,
  ensureFlowTabAndProject,
  generateKeyframesForScene,
  pollVideoGenerationsForScene,
  submitVideoForScene,
} from '../veo3/flow-dom-runner.mjs';
import { isAudioFilteredError, isContentSafetyError } from '../veo3/flow-rpc.mjs';
import { getProject, getProjectPaths, resolveSceneMediaPath, updateProject } from './story-store.mjs';

const DEFAULT_MAX_CONCURRENT_SCENES = 3;
const SUBMIT_BREATHER_MS = 1500;
const MAX_HISTORY_ITEMS = 60;

const ACTIVE_STATUSES = new Set(['queued', 'submitting', 'rendering_video']);

export function isVerificationRequiredError(err) {
  if (!err) return false;
  if (err?.code === 'verification_required') return true;
  const text = `${err?.message || ''} ${err?.responseBody || ''}`;
  return /PUBLIC_ERROR_UNUSUAL_ACTIVITY|yêu cầu xác minh trong cửa sổ Chrome|recaptcha|verify you are human/i.test(text);
}

function sceneHasValidVideos(scene) {
  return (
    Array.isArray(scene?.videos) &&
    scene.videos.length > 0 &&
    scene.videos.some((v) => !v.filePath || fs.existsSync(v.filePath))
  );
}

function sceneHasValidImages(scene) {
  return (
    Array.isArray(scene?.keyframeImages) &&
    scene.keyframeImages.length > 0 &&
    scene.keyframeImages.some((im) => !im.filePath || fs.existsSync(im.filePath))
  );
}

function waitMs(ms, signal) {
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function modeRank(mode) {
  if (mode === 'one_shot') return 3;
  if (mode === 'videos') return 2;
  return 1;
}

function mapImageStepToProgress(step, mode, { imagesDone = 0, imagesTotal = 0 } = {}) {
  const isOneShot = mode === 'one_shot' || mode === 'videos';
  if (!isOneShot) {
    if (step === 'prepare') return { phase: 'image_prepare', progress: 12, target: 12 };
    if (step === 'uploading') return { phase: 'image_upload_refs', progress: 25, target: 25 };
    if (step === 'typing') return { phase: 'image_generating', progress: 30, target: 30 };
    if (step === 'generating') return { phase: 'image_generating', progress: 34, target: 84 };
    if (step === 'downloading') {
      const frac = imagesTotal > 0 ? imagesDone / imagesTotal : 0.3;
      const pct = Math.min(98, 86 + Math.round(frac * 12));
      return { phase: 'image_downloading', progress: pct, target: pct };
    }
    return { phase: 'image_prepare', progress: 12, target: 12 };
  }
  // one_shot / auto-keyframe fallback inside videos (stage 1 = 0%..45%)
  if (step === 'prepare') return { phase: 'image_prepare', progress: 8, target: 8 };
  if (step === 'uploading') return { phase: 'image_upload_refs', progress: 15, target: 15 };
  if (step === 'typing') return { phase: 'image_generating', progress: 20, target: 20 };
  if (step === 'generating') return { phase: 'image_generating', progress: 22, target: 40 };
  if (step === 'downloading') {
    const frac = imagesTotal > 0 ? imagesDone / imagesTotal : 0.5;
    const pct = Math.min(45, 41 + Math.round(frac * 4));
    return { phase: 'image_downloading', progress: pct, target: pct };
  }
  return { phase: 'image_prepare', progress: 8, target: 8 };
}

function mapVideoSubmitStepToProgress(step, hasStage1) {
  if (hasStage1) {
    if (step === 'prepare') return { phase: 'video_prepare', progress: 50 };
    if (step === 'uploading') return { phase: 'video_attach_frame', progress: 56 };
    if (step === 'typing') return { phase: 'video_submitting', progress: 61 };
    if (step === 'submitting') return { phase: 'video_submitting', progress: 64 };
    return { phase: 'video_prepare', progress: 50 };
  }
  if (step === 'prepare') return { phase: 'video_prepare', progress: 10 };
  if (step === 'uploading') return { phase: 'video_attach_frame', progress: 22 };
  if (step === 'typing') return { phase: 'video_submitting', progress: 30 };
  if (step === 'submitting') return { phase: 'video_submitting', progress: 35 };
  return { phase: 'video_prepare', progress: 10 };
}

export function createRenderQueue({ resolveReferenceItems }) {
  const tasks = [];
  const inFlightPolls = new Map(); // taskId -> Promise<void>
  const progressTimers = new Map(); // taskId -> interval
  let maxConcurrentScenes = DEFAULT_MAX_CONCURRENT_SCENES;
  let projectMutationSeq = 0;
  let loopRunning = false;
  let globalNotice = '';
  let lastProgress = 0;
  let currentBatchId = 0;
  let haltedAlert = null;
  let haltingPromise = null;

  function setConcurrency(n) {
    const parsed = Number(n);
    if (Number.isFinite(parsed)) {
      maxConcurrentScenes = Math.min(4, Math.max(1, Math.round(parsed)));
    }
    return maxConcurrentScenes;
  }

  function mutateProject(projectId, mutator) {
    const res = updateProject(projectId, mutator);
    projectMutationSeq += 1;
    return res;
  }

  // Persistent Flow session held only while queue has active work
  let sessionWorker = null;
  let sessionAccountId = null;
  let sessionFlowProjectId = null;
  let sessionPage = null;

  function stopProgressTicker(taskId) {
    const timer = progressTimers.get(taskId);
    if (timer) {
      clearInterval(timer);
      progressTimers.delete(taskId);
    }
  }

  function startProgressTicker(task, maxPct) {
    stopProgressTicker(task.id);
    const timer = setInterval(() => {
      if (!ACTIVE_STATUSES.has(task.status) || task.progress >= maxPct) {
        stopProgressTicker(task.id);
        return;
      }
      task.progress = Math.min(maxPct, task.progress + 1);
      task.updatedAt = new Date().toISOString();
    }, 1000);
    timer.unref?.();
    progressTimers.set(task.id, timer);
  }

  function publicTask(t) {
    const { _controller, ...rest } = t;
    return rest;
  }

  function pruneHistory() {
    const finished = tasks.filter((t) => !ACTIVE_STATUSES.has(t.status));
    if (finished.length <= MAX_HISTORY_ITEMS) return;
    const toDrop = new Set(finished.slice(0, finished.length - MAX_HISTORY_ITEMS).map((t) => t.id));
    for (let i = tasks.length - 1; i >= 0; i--) {
      if (toDrop.has(tasks[i].id)) tasks.splice(i, 1);
    }
  }

  function setTaskState(task, patch) {
    if (patch.status && !ACTIVE_STATUSES.has(patch.status)) {
      stopProgressTicker(task.id);
      if (!task.finishedAt && !patch.finishedAt) {
        patch = { ...patch, finishedAt: new Date().toISOString() };
      }
    }
    Object.assign(task, patch, { updatedAt: new Date().toISOString() });
    if (patch.message) globalNotice = patch.message;
  }

  function getSnapshot() {
    const queued = tasks.filter((t) => t.status === 'queued');
    const submitting = tasks.filter((t) => t.status === 'submitting');
    const rendering = tasks.filter((t) => t.status === 'rendering_video');
    const activeCount = queued.length + submitting.length + rendering.length;

    const batchTasks = currentBatchId > 0 ? tasks.filter((t) => t.batchId === currentBatchId) : tasks;
    const batchDone = batchTasks.filter((t) => t.status === 'done').length;
    const batchFailed = batchTasks.filter((t) => t.status === 'failed').length;
    const batchCancelled = batchTasks.filter((t) => t.status === 'cancelled').length;
    const batchActive = batchTasks.filter((t) => ACTIVE_STATUSES.has(t.status)).length;
    const batchTotal = Math.max(activeCount, batchDone + batchFailed + batchActive);
    const denom = Math.max(1, batchTasks.length - batchCancelled);

    let overallProgress = lastProgress;
    if (activeCount === 0) {
      overallProgress = batchDone > 0 ? 100 : 0;
    } else {
      const runningSum = [...submitting, ...rendering].reduce((sum, t) => sum + (Number(t.progress) || 0), 0);
      const completedCount = batchDone + batchFailed;
      overallProgress = Math.min(99, Math.round(((completedCount * 100) + runningSum) / denom));
    }
    lastProgress = overallProgress;

    const byScene = {};
    for (const t of tasks) {
      if (!byScene[t.sceneId] || ACTIVE_STATUSES.has(t.status) || !ACTIVE_STATUSES.has(byScene[t.sceneId].status)) {
        const qIdx = t.status === 'queued' ? queued.findIndex((q) => q.id === t.id) + 1 : 0;
        byScene[t.sceneId] = {
          ...publicTask(t),
          queuePosition: qIdx || null,
        };
      }
    }

    const currentSceneOrder = submitting[0]?.sceneOrder || rendering[0]?.sceneOrder || null;
    const activeHeadline =
      submitting[0]?.message ||
      rendering[0]?.message ||
      (queued[0] ? `Đang chờ xử lý Cảnh ${queued[0].sceneOrder}...` : '') ||
      globalNotice ||
      '';

    return {
      running: activeCount > 0,
      concurrency: maxConcurrentScenes,
      inFlightVideoCount: inFlightPolls.size,
      projectMutationSeq,
      activeCount,
      queuedCount: queued.length,
      submittingCount: submitting.length,
      renderingCount: rendering.length,
      doneCount: batchDone,
      failedCount: batchFailed,
      batchId: currentBatchId,
      batchTotal,
      batchDone,
      batchFailed,
      currentSceneOrder,
      progress: overallProgress,
      message: activeHeadline,
      haltedAlert,
      items: tasks.map((t) => ({
        ...publicTask(t),
        queuePosition: t.status === 'queued' ? queued.findIndex((q) => q.id === t.id) + 1 : null,
      })),
      activeItems: [...submitting, ...rendering, ...queued].map((t) => ({
        ...publicTask(t),
        queuePosition: t.status === 'queued' ? queued.findIndex((q) => q.id === t.id) + 1 : null,
      })),
      byScene,
    };
  }

  function enqueue({ projectId, sceneIds = null, mode = 'one_shot', onlyPending = false }) {
    const project = getProject(projectId);
    const validMode = ['one_shot', 'keyframes', 'videos'].includes(mode) ? mode : 'one_shot';
    const candidateScenes = project.scenes.filter((s) => !sceneIds?.length || sceneIds.includes(s.id));
    if (candidateScenes.length === 0) {
      throw Object.assign(new Error('Không có phân cảnh nào để đưa vào hàng chờ.'), { status: 400 });
    }

    let targetScenes = candidateScenes;
    let skippedCompletedCount = 0;
    if (onlyPending) {
      targetScenes = candidateScenes.filter((s) =>
        validMode === 'keyframes' ? !sceneHasValidImages(s) : !sceneHasValidVideos(s),
      );
      skippedCompletedCount = candidateScenes.length - targetScenes.length;
      if (targetScenes.length === 0) {
        return {
          added: [],
          skipped: [],
          skippedCompletedCount,
          allCompleted: true,
          queue: getSnapshot(),
        };
      }
    }

    if (!tasks.some((t) => ACTIVE_STATUSES.has(t.status))) {
      currentBatchId += 1;
    }
    haltedAlert = null;

    const added = [];
    const skipped = [];

    for (const scene of targetScenes) {
      const existing = tasks.find(
        (t) => t.projectId === projectId && t.sceneId === scene.id && ACTIVE_STATUSES.has(t.status),
      );
      if (existing) {
        if (existing.status === 'queued' && modeRank(validMode) > modeRank(existing.mode)) {
          existing.mode = validMode;
          existing.batchId = currentBatchId;
          existing.reuseExistingKeyframes = Boolean(onlyPending && validMode === 'one_shot');
          existing.message = `Nâng cấp thành Render 1 thể (Ảnh → Video) cho Cảnh ${scene.order}`;
          existing.updatedAt = new Date().toISOString();
          added.push(publicTask(existing));
        } else {
          skipped.push({ sceneId: scene.id, sceneOrder: scene.order, reason: 'already_active', task: publicTask(existing) });
        }
        continue;
      }

      const prevAudioFiltered = validMode !== 'keyframes' && isAudioFilteredError({ message: scene.lastError || '' });
      const task = {
        id: `q_${crypto.randomUUID().slice(0, 8)}`,
        batchId: currentBatchId,
        projectId,
        sceneId: scene.id,
        sceneOrder: scene.order,
        mode: validMode,
        reuseExistingKeyframes: Boolean(onlyPending && validMode === 'one_shot'),
        audioFallbackAttempt: prevAudioFiltered ? 1 : 0,
        safetyFallbackAttempt: 0,
        forceNewFlowProject: false,
        videoPromptOverride: prevAudioFiltered ? buildSilentFallbackVideoPrompt(scene.videoPrompt, 1) : '',
        preferAlternateKeyframe: false,
        status: 'queued',
        phase: 'queued',
        stepStage: 1,
        progress: 0,
        imagesDone: 0,
        imagesTotal: project.settings?.imageOutputCount || 2,
        clipsDone: 0,
        clipsTotal: project.settings?.videoOutputCount || 4,
        startedAt: null,
        finishedAt: null,
        message: `Cảnh ${scene.order}: Đang xếp hàng chờ (${validMode === 'one_shot' ? 'Render 1 thể' : validMode === 'keyframes' ? 'Tạo ảnh' : 'Tạo video'})...`,
        error: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        _controller: new AbortController(),
      };
      tasks.push(task);
      added.push(publicTask(task));
    }

    pruneHistory();
    ensureLoop();
    return {
      added,
      skipped,
      skippedCompletedCount,
      allCompleted: false,
      queue: getSnapshot(),
    };
  }

  function cancelTask(taskId) {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return { ok: false, error: 'Không tìm thấy tác vụ trong hàng chờ.' };
    if (!ACTIVE_STATUSES.has(task.status)) return { ok: true, task: publicTask(task), queue: getSnapshot() };
    task._controller.abort();
    setTaskState(task, { status: 'cancelled', phase: 'cancelled', message: `Cảnh ${task.sceneOrder}: Đã hủy.`, error: null });
    mutateProject(task.projectId, (proj) => {
      const s = proj.scenes.find((x) => x.id === task.sceneId);
      if (s && (s.status === 'generating_image' || s.status === 'generating_video')) {
        s.status = s.videos?.length ? 'video_ready' : s.keyframeImages?.length ? 'image_ready' : 'draft';
      }
    });
    return { ok: true, task: publicTask(task), queue: getSnapshot() };
  }

  function cancelAll() {
    let count = 0;
    for (const task of tasks) {
      if (!ACTIVE_STATUSES.has(task.status)) continue;
      task._controller.abort();
      setTaskState(task, { status: 'cancelled', phase: 'cancelled', message: `Cảnh ${task.sceneOrder}: Đã dừng.`, error: null });
      count += 1;
      try {
        mutateProject(task.projectId, (proj) => {
          const s = proj.scenes.find((x) => x.id === task.sceneId);
          if (s && (s.status === 'generating_image' || s.status === 'generating_video')) {
            s.status = s.videos?.length ? 'video_ready' : s.keyframeImages?.length ? 'image_ready' : 'draft';
          }
        });
      } catch {
        // ignore if project deleted
      }
    }
    return { ok: true, cancelledCount: count, queue: getSnapshot() };
  }

  async function releaseSession() {
    if (!sessionWorker) return;
    const w = sessionWorker;
    sessionWorker = null;
    sessionAccountId = null;
    sessionFlowProjectId = null;
    sessionPage = null;
    await w.release().catch(() => {});
  }

  function requeueForSilentVideoFallback(task, sceneOrder, originalVideoPrompt) {
    const nextTier = (Number(task.audioFallbackAttempt) || 0) + 1;
    task.audioFallbackAttempt = nextTier;
    task.mode = 'videos';
    task.videoPromptOverride = buildSilentFallbackVideoPrompt(originalVideoPrompt, nextTier);
    task.preferAlternateKeyframe = nextTier >= 2;
    task._controller = new AbortController();
    const altNote = nextTier >= 2 ? ' + đổi ảnh khung phụ' : '';
    setTaskState(task, {
      status: 'queued',
      phase: 'video_prepare',
      stepStage: 2,
      progress: 12,
      finishedAt: null,
      error: null,
      message: `Cảnh ${sceneOrder}: Veo 3 lọc âm thanh (lần ${nextTier}/2) → Tự động chuyển sang prompt chuyển động hình ảnh thuần (không từ khóa âm thanh${altNote})...`,
    });
    try {
      mutateProject(task.projectId, (proj) => {
        const s = proj.scenes.find((x) => x.id === task.sceneId);
        if (s) {
          s.status = s.videos?.length ? 'video_ready' : s.keyframeImages?.length ? 'image_ready' : 'draft';
          s.lastError = null;
          s.notice = `Veo 3 lọc âm thanh gốc (PUBLIC_ERROR_AUDIO_FILTERED) — Đang tự thử lại mức ${nextTier}/2 (chuyển động hình ảnh thuần${altNote}).`;
        }
      });
    } catch {
      // ignore if project deleted
    }
    queueMicrotask(() => ensureLoop());
  }

  function requeueForSafeVideoFallback(task, sceneOrder, originalVideoPrompt) {
    task.safetyFallbackAttempt = (Number(task.safetyFallbackAttempt) || 0) + 1;
    task.mode = 'videos';
    task.forceNewFlowProject = true;
    task.videoPromptOverride = buildSafeEditorialVideoPrompt(originalVideoPrompt);
    task.preferAlternateKeyframe = true;
    task._controller = new AbortController();
    setTaskState(task, {
      status: 'queued',
      phase: 'video_prepare',
      stepStage: 2,
      progress: 12,
      finishedAt: null,
      error: null,
      message: `Cảnh ${sceneOrder}: Flow lọc an toàn nội dung → Tự động tạo dự án Flow mới & gửi lại bằng prompt tư liệu an toàn...`,
    });
    try {
      mutateProject(task.projectId, (proj) => {
        const s = proj.scenes.find((x) => x.id === task.sceneId);
        if (s) {
          s.status = s.videos?.length ? 'video_ready' : s.keyframeImages?.length ? 'image_ready' : 'draft';
          s.lastError = null;
          s.notice = 'Flow lọc an toàn nội dung — Đang tự động tạo dự án Flow mới & thử lại bằng prompt tư liệu an toàn.';
        }
      });
    } catch {
      // ignore if project deleted
    }
    queueMicrotask(() => ensureLoop());
  }

  async function haltForVerification({ reason, sceneOrder = null, accountId = '', projectId = '', triggerTask = null }) {
    if (haltingPromise) return haltingPromise;
    if (
      haltedAlert?.code === 'verification_required' &&
      !tasks.some((t) => ACTIVE_STATUSES.has(t.status)) &&
      !sessionWorker
    ) {
      return haltedAlert;
    }

    haltingPromise = (async () => {
      const cleanReason =
        String(reason || '').trim() ||
        'Google Flow yêu cầu xác minh trong cửa sổ Chrome. Hãy mở Chrome kiểm tra trực tiếp.';

      let targetAccountId = String(accountId || sessionAccountId || '').trim();
      if (!targetAccountId && projectId) {
        try {
          targetAccountId = String(getProject(projectId)?.settings?.accountId || '').trim();
        } catch {
          // ignore if project missing
        }
      }

      for (const rem of tasks) {
        if (rem.id === triggerTask?.id) continue;
        if (!ACTIVE_STATUSES.has(rem.status)) continue;
        rem._controller.abort();
        setTaskState(rem, {
          status: 'cancelled',
          phase: 'cancelled',
          error: null,
          message: `Cảnh ${rem.sceneOrder}: Đã dừng do Google Flow yêu cầu xác minh.`,
        });
        try {
          mutateProject(rem.projectId, (proj) => {
            const s = proj.scenes.find((x) => x.id === rem.sceneId);
            if (s && (s.status === 'generating_image' || s.status === 'generating_video')) {
              s.status = s.videos?.length ? 'video_ready' : s.keyframeImages?.length ? 'image_ready' : 'draft';
            }
          });
        } catch {
          // ignore if project missing
        }
      }

      await releaseSession();
      const closedSpecific = targetAccountId
        ? await closeAccountBrowser(targetAccountId).catch(() => false)
        : false;
      if (!closedSpecific) {
        await closeAllBrowsers().catch(() => {});
      }

      haltedAlert = {
        code: 'verification_required',
        reason: cleanReason,
        sceneOrder: sceneOrder || null,
        accountId: targetAccountId,
        chromeClosed: true,
        at: new Date().toISOString(),
      };
      globalNotice = `⚠ Đã dừng hàng chờ & đóng Chrome tại Cảnh ${sceneOrder || '?'} do Google Flow yêu cầu xác minh. Hãy tự mở Chrome kiểm tra, sau đó tự bấm nút "🚀 Render 1 Thể" để chạy tiếp các cảnh còn lại.`;
      return haltedAlert;
    })();

    try {
      return await haltingPromise;
    } finally {
      haltingPromise = null;
    }
  }

  async function ensureSessionForProject(project, signal, onProgress, { forceNewFlowProject = false } = {}) {
    const desiredAccountId = String(project.settings?.accountId || '');
    if (sessionWorker && sessionAccountId !== desiredAccountId && desiredAccountId) {
      if (inFlightPolls.size > 0) {
        await Promise.allSettled([...inFlightPolls.values()]);
      }
      await releaseSession();
    }

    if (!sessionWorker || !sessionWorker.browser?.connected) {
      onProgress?.({ message: 'Đang kết nối trình duyệt Chrome Google Flow...' });
      sessionWorker = await acquirePersistentVeo3Session(desiredAccountId || undefined, { signal });
      sessionAccountId = desiredAccountId || sessionWorker.account?.id || '';
    }

    const ensured = await ensureFlowTabAndProject(
      sessionWorker.session || sessionWorker.browser,
      forceNewFlowProject ? '' : (project.flowProjectId || ''),
      project.name,
      signal,
      onProgress,
    );
    sessionPage = ensured.page;
    sessionFlowProjectId = ensured.flowProjectId;

    if (ensured.flowProjectId && ensured.flowProjectId !== project.flowProjectId) {
      updateProject(project.id, (proj) => {
        proj.flowProjectId = ensured.flowProjectId;
      });
    }

    return {
      page: sessionPage,
      flowProjectId: sessionFlowProjectId,
      account: sessionWorker.account,
    };
  }

  async function runKeyframeStep({ task, page, flowProjectId, signal, forceSelectNew = false }) {
    const liveProj = getProject(task.projectId);
    const liveScene = liveProj.scenes.find((s) => s.id === task.sceneId);
    if (!liveScene) throw new Error('Phân cảnh đã bị xóa.');
    const paths = getProjectPaths(task.projectId);
    const refs = resolveReferenceItems(liveProj);

    mutateProject(task.projectId, (proj) => {
      const s = proj.scenes.find((x) => x.id === liveScene.id);
      if (s) {
        s.sceneSetting = liveScene.sceneSetting;
        s.sceneAction = liveScene.sceneAction;
        s.imagePrompt = liveScene.imagePrompt;
        s.videoPrompt = liveScene.videoPrompt;
        s.status = 'generating_image';
        s.lastError = null;
      }
    });

    try {
      const result = await generateKeyframesForScene({
        page,
        flowProjectId,
        scene: liveScene,
        settings: liveProj.settings,
        referenceItems: refs,
        outputDir: paths.images,
        signal,
        hasBackgroundPolls: inFlightPolls.size > 0,
        onProgress: ({ step, message, imagesDone, imagesTotal }) => {
          const mapped = mapImageStepToProgress(step, task.mode, { imagesDone, imagesTotal });
          const nextPatch = {
            phase: mapped.phase,
            stepStage: 1,
            message,
            progress: Math.max(task.progress, mapped.progress),
            ...(typeof imagesDone === 'number' ? { imagesDone } : {}),
            ...(typeof imagesTotal === 'number' ? { imagesTotal } : {}),
          };
          setTaskState(task, nextPatch);
          if (step === 'generating') {
            startProgressTicker(task, mapped.target);
          } else {
            stopProgressTicker(task.id);
          }
        },
      });
      stopProgressTicker(task.id);

      const primaryImg = result.images[0] || null;
      mutateProject(task.projectId, (proj) => {
        const s = proj.scenes.find((x) => x.id === liveScene.id);
        if (!s) return;
        s.keyframeImages.push(...result.images);
        if (primaryImg && (forceSelectNew || !s.selectedImageId)) {
          s.selectedImageId = primaryImg.id;
        }
        s.status = 'image_ready';
        if (result.notice) s.notice = result.notice;
      });
      setTaskState(task, {
        imagesDone: result.images.length,
        imagesTotal: result.images.length,
        progress: Math.max(task.progress, task.mode === 'keyframes' ? 98 : 45),
      });

      return primaryImg;
    } finally {
      stopProgressTicker(task.id);
    }
  }

  function startBackgroundVideoPoll({ task, page, liveScene, submitted, outputDir, hasStage1 = true }) {
    const startPct = hasStage1 ? 66 : 38;
    const spanPct = 98 - startPct;
    const totalClips = submitted.generations.length;

    const promise = (async () => {
      try {
        setTaskState(task, {
          status: 'rendering_video',
          phase: 'video_rendering',
          stepStage: 2,
          clipsDone: 0,
          clipsTotal: totalClips,
          progress: Math.max(task.progress, startPct),
          message: `Cảnh ${liveScene.order}: Flow đang render ${totalClips} video MP4...`,
        });

        let downloadedSoFar = 0;
        await pollVideoGenerationsForScene({
          page,
          scene: liveScene,
          generations: submitted.generations,
          selectedVideoModelLabel: submitted.selectedVideoModelLabel,
          durationSec: submitted.durationSec,
          outputDir,
          signal: task._controller.signal,
          onProgress: ({ message, progress, clipsDone, clipsTotal }) => {
            const pNorm = typeof progress === 'number' ? Math.max(0, Math.min(100, progress)) / 100 : 0;
            const computed = Math.min(98, startPct + Math.round(pNorm * spanPct));
            setTaskState(task, {
              phase: 'video_rendering',
              stepStage: 2,
              message,
              progress: Math.max(task.progress, computed),
              ...(typeof clipsDone === 'number' ? { clipsDone } : {}),
              ...(typeof clipsTotal === 'number' ? { clipsTotal } : {}),
            });
          },
          onVideoReady: (vid) => {
            downloadedSoFar += 1;
            mutateProject(task.projectId, (proj) => {
              const s = proj.scenes.find((x) => x.id === liveScene.id);
              if (!s) return;
              s.videos.push(vid);
              if (s.selectedVideoIds.length === 0) s.selectedVideoIds = [vid.id];
            });
            const clipPct = Math.min(98, startPct + Math.round((downloadedSoFar / Math.max(1, totalClips)) * spanPct));
            setTaskState(task, {
              phase: 'video_rendering',
              clipsDone: downloadedSoFar,
              clipsTotal: totalClips,
              progress: Math.max(task.progress, clipPct),
              message: `Cảnh ${liveScene.order}: Đã tải xong video #${vid.variantIndex} (${downloadedSoFar}/${totalClips} · ${vid.durationSec}s)!`,
            });
          },
        });

        mutateProject(task.projectId, (proj) => {
          const s = proj.scenes.find((x) => x.id === liveScene.id);
          if (!s) return;
          s.status = 'video_ready';
          if ((Number(task.audioFallbackAttempt) || 0) > 0) {
            s.notice = `Đã tự động tạo video không âm thanh (mức ${task.audioFallbackAttempt}/2) do Veo 3 lọc âm thanh gốc (PUBLIC_ERROR_AUDIO_FILTERED).`;
          } else if (submitted.notice) {
            s.notice = submitted.notice;
          }
        });
        setTaskState(task, {
          status: 'done',
          phase: 'done',
          stepStage: 2,
          clipsDone: downloadedSoFar || totalClips,
          clipsTotal: totalClips,
          progress: 100,
          message: `Cảnh ${liveScene.order}: Hoàn tất ${downloadedSoFar || totalClips} video ngắn MP4!`,
        });
      } catch (err) {
        if (
          err?.name === 'AbortError' ||
          task.status === 'cancelled' ||
          haltingPromise ||
          haltedAlert?.code === 'verification_required'
        ) {
          if (task.status !== 'failed') {
            setTaskState(task, { status: 'cancelled', phase: 'cancelled', message: `Cảnh ${liveScene.order}: Đã dừng.` });
          }
          return;
        }
        if (
          isAudioFilteredError(err) &&
          (Number(task.audioFallbackAttempt) || 0) < 2 &&
          task.status !== 'cancelled' &&
          !haltingPromise &&
          haltedAlert?.code !== 'verification_required'
        ) {
          requeueForSilentVideoFallback(task, liveScene.order, liveScene.videoPrompt);
          return;
        }
        if (
          isContentSafetyError(err) &&
          (Number(task.safetyFallbackAttempt) || 0) < 1 &&
          task.status !== 'cancelled' &&
          !haltingPromise &&
          haltedAlert?.code !== 'verification_required'
        ) {
          requeueForSafeVideoFallback(task, liveScene.order, liveScene.videoPrompt);
          return;
        }
        mutateProject(task.projectId, (proj) => {
          const s = proj.scenes.find((x) => x.id === liveScene.id);
          if (s) {
            s.status = s.videos?.length ? 'video_ready' : 'error';
            s.lastError = err.message;
            if (isContentSafetyError(err)) {
              s.notice = 'Ảnh khung hiện tại có thể chứa góc nhìn nhạy cảm với bộ lọc an toàn. Hãy bấm nút "🛡️ Đổi góc máy an toàn & Render lại" ngay bên dưới để vẽ lại ảnh + video mới.';
            }
          }
        });
        setTaskState(task, {
          status: 'failed',
          phase: 'failed',
          error: err.message,
          message: `Lỗi video Cảnh ${liveScene.order}: ${err.message}`,
        });
        if (isVerificationRequiredError(err)) {
          await haltForVerification({
            reason: err.message,
            sceneOrder: liveScene.order,
            accountId: sessionAccountId,
            projectId: task.projectId,
            triggerTask: task,
          });
        }
      } finally {
        stopProgressTicker(task.id);
        inFlightPolls.delete(task.id);
        pruneHistory();
      }
    })();

    inFlightPolls.set(task.id, promise);
  }

  async function processTask(task) {
    const signal = task._controller.signal;
    if (signal.aborted || task.status === 'cancelled') return;

    const project = getProject(task.projectId);
    const liveScene = project.scenes.find((s) => s.id === task.sceneId);
    if (!liveScene) {
      setTaskState(task, { status: 'failed', error: 'Không tìm thấy phân cảnh.', message: 'Phân cảnh đã bị xóa.' });
      return;
    }

    setTaskState(task, {
      status: 'submitting',
      phase: task.mode === 'videos' ? 'video_prepare' : 'image_prepare',
      startedAt: task.startedAt || new Date().toISOString(),
      finishedAt: null,
      progress: 5,
      message: `Cảnh ${liveScene.order}: Đang chuẩn bị trên tab Flow dùng chung...`,
    });

    const shouldCreateNewFlow = Boolean(task.forceNewFlowProject);
    task.forceNewFlowProject = false;
    const { page, flowProjectId, account } = await ensureSessionForProject(
      project,
      signal,
      ({ message }) => {
        setTaskState(task, { message });
      },
      { forceNewFlowProject: shouldCreateNewFlow },
    );

    try {
      // Step 1: Keyframes (always for 'keyframes' or 'one_shot', OR automatic fallback for 'videos' when no keyframe exists!)
      let chosenImg = null;
      const freshProj = getProject(task.projectId);
      const freshScene = freshProj.scenes.find((s) => s.id === task.sceneId);
      if (!freshScene) throw new Error('Phân cảnh đã bị xóa.');

      let existingImg =
        freshScene.keyframeImages.find((x) => x.id === freshScene.selectedImageId) ||
        freshScene.keyframeImages[0];
      if (task.preferAlternateKeyframe && Array.isArray(freshScene.keyframeImages) && freshScene.keyframeImages.length > 1) {
        const altImg = freshScene.keyframeImages.find(
          (x) => x.id !== freshScene.selectedImageId && Boolean(resolveSceneMediaPath(task.projectId, 'images', x)),
        );
        if (altImg) existingImg = altImg;
      }
      const existingImgPath = resolveSceneMediaPath(task.projectId, 'images', existingImg);
      if (existingImg && existingImgPath) {
        existingImg = { ...existingImg, filePath: existingImgPath };
      }
      const hasValidExistingImg = Boolean(existingImgPath);

      let ranStage1 = false;
      if (task.mode === 'keyframes') {
        await runKeyframeStep({ task, page, flowProjectId, signal, forceSelectNew: false });
        setTaskState(task, {
          status: 'done',
          phase: 'done',
          stepStage: 1,
          progress: 100,
          message: `Cảnh ${freshScene.order}: Đã tạo xong ảnh khung hình!`,
        });
        return;
      }

      if (task.mode === 'one_shot') {
        if (task.reuseExistingKeyframes && hasValidExistingImg) {
          chosenImg = existingImg;
          setTaskState(task, {
            phase: 'video_prepare',
            stepStage: 2,
            progress: 12,
            message: `Cảnh ${freshScene.order}: Đã có ảnh khung hình → Dùng luôn làm tham chiếu lên video Veo 3...`,
          });
        } else {
          ranStage1 = true;
          setTaskState(task, {
            phase: 'image_prepare',
            stepStage: 1,
            progress: 8,
            message: `Cảnh ${freshScene.order} (Render 1 thể): Bước 1/2 — Tạo ảnh khung hình...`,
          });
          chosenImg = await runKeyframeStep({ task, page, flowProjectId, signal, forceSelectNew: true });
        }
      } else if (!hasValidExistingImg) {
        ranStage1 = true;
        setTaskState(task, {
          phase: 'image_prepare',
          stepStage: 1,
          progress: 8,
          message: `Cảnh ${freshScene.order}: Chưa có ảnh gốc → Tự tạo ảnh khung hình trước rồi lên video...`,
        });
        chosenImg = await runKeyframeStep({ task, page, flowProjectId, signal, forceSelectNew: true });
      } else {
        chosenImg = existingImg;
      }

      if (!chosenImg?.filePath || !fs.existsSync(chosenImg.filePath)) {
        throw new Error('Không tạo được ảnh khung hình gốc để làm tham chiếu video.');
      }

      // Ensure rolling concurrency slot is free right before submitting video
      while (inFlightPolls.size >= maxConcurrentScenes) {
        setTaskState(task, {
          status: 'queued',
          phase: 'queued',
          message: `Cảnh ${freshScene.order}: Đang đợi 1 trong ${inFlightPolls.size} cảnh trên Veo 3 xong để xoay vòng...`,
        });
        await Promise.race([...inFlightPolls.values(), waitMs(2500, signal).catch(() => {})]);
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      }

      // Step 2: Submit video with the generated/selected image automatically attached as start frame / reference
      setTaskState(task, {
        status: 'submitting',
        phase: 'video_prepare',
        stepStage: 2,
        progress: Math.max(task.progress, ranStage1 ? 48 : 14),
        message: `Cảnh ${freshScene.order}: Bước 2/2 — Tự động gắn ảnh & gửi prompt Veo 3...`,
      });
      const submitProj = getProject(task.projectId);
      const submitScene = submitProj.scenes.find((s) => s.id === task.sceneId);
      if (!submitScene) throw new Error('Phân cảnh đã bị xóa.');

      mutateProject(task.projectId, (proj) => {
        const s = proj.scenes.find((x) => x.id === submitScene.id);
        if (s) {
          s.sceneSetting = submitScene.sceneSetting;
          s.sceneAction = submitScene.sceneAction;
          s.imagePrompt = submitScene.imagePrompt;
          s.videoPrompt = submitScene.videoPrompt;
          s.status = 'generating_video';
          s.lastError = null;
        }
      });

      const submitted = await submitVideoForScene({
        page,
        flowProjectId,
        scene: submitScene,
        keyframeFilePath: chosenImg.filePath,
        keyframeMediaId: chosenImg.flowProjectId === flowProjectId ? (chosenImg.mediaId || '') : '',
        settings: submitProj.settings,
        signal,
        hasBackgroundPolls: inFlightPolls.size > 0,
        videoPromptOverride: task.videoPromptOverride || '',
        onProgress: ({ step, message }) => {
          const mapped = mapVideoSubmitStepToProgress(step, ranStage1);
          setTaskState(task, {
            phase: mapped.phase,
            stepStage: 2,
            message,
            progress: Math.max(task.progress, mapped.progress),
          });
        },
      });

      const paths = getProjectPaths(task.projectId);
      // Rolling pipeline: poll this scene's Veo 3 video in background so the next scene can submit immediately!
      startBackgroundVideoPoll({
        task,
        page,
        liveScene: submitScene,
        submitted,
        outputDir: paths.videos,
        hasStage1: ranStage1,
      });

      // Brief breather before submitting the next rolling scene on the shared Flow tab
      await waitMs(SUBMIT_BREATHER_MS, signal).catch(() => {});
    } catch (err) {
      if (err?.code === 'need_login' && account?.id) {
        updateAccountStatus(account.id, 'logged_out');
      }
      throw err;
    }
  }

  function ensureLoop() {
    if (loopRunning) return;
    loopRunning = true;

    (async () => {
      try {
        while (true) {
          const next = tasks.find((t) => t.status === 'queued');
          if (!next) {
            if (inFlightPolls.size > 0) {
              await Promise.race([...inFlightPolls.values()]);
              continue;
            }
            break;
          }

          // Rolling N-scene slot gate (applies to BOTH one_shot and videos modes!)
          if (next.mode !== 'keyframes' && inFlightPolls.size >= maxConcurrentScenes) {
            setTaskState(next, {
              message: `Cảnh ${next.sceneOrder}: Đang đợi 1 trong ${inFlightPolls.size} cảnh trên Veo 3 hoàn tất để xoay vòng vào ngay...`,
            });
            await Promise.race([...inFlightPolls.values()]);
            continue;
          }

          try {
            await processTask(next);
          } catch (err) {
            if (
              err?.name === 'AbortError' ||
              next.status === 'cancelled' ||
              (haltingPromise && !isVerificationRequiredError(err))
            ) {
              setTaskState(next, { status: 'cancelled', phase: 'cancelled', message: `Cảnh ${next.sceneOrder}: Đã hủy.` });
            } else if (haltedAlert?.code === 'verification_required' && !isVerificationRequiredError(err)) {
              setTaskState(next, { status: 'cancelled', phase: 'cancelled', message: `Cảnh ${next.sceneOrder}: Đã dừng do Google Flow yêu cầu xác minh.` });
              break;
            } else if (isAudioFilteredError(err) && (Number(next.audioFallbackAttempt) || 0) < 2 && next.status !== 'cancelled') {
              let origPrompt = '';
              try {
                origPrompt = getProject(next.projectId)?.scenes?.find((x) => x.id === next.sceneId)?.videoPrompt || '';
              } catch {
                // ignore
              }
              requeueForSilentVideoFallback(next, next.sceneOrder, origPrompt);
              continue;
            } else if (isContentSafetyError(err) && (Number(next.safetyFallbackAttempt) || 0) < 1 && next.status !== 'cancelled') {
              let origPrompt = '';
              try {
                origPrompt = getProject(next.projectId)?.scenes?.find((x) => x.id === next.sceneId)?.videoPrompt || '';
              } catch {
                // ignore
              }
              requeueForSafeVideoFallback(next, next.sceneOrder, origPrompt);
              continue;
            } else {
              mutateProject(next.projectId, (proj) => {
                const s = proj.scenes.find((x) => x.id === next.sceneId);
                if (s) {
                  s.status = s.videos?.length ? 'video_ready' : 'error';
                  s.lastError = err.message;
                  if (isContentSafetyError(err)) {
                    s.notice = 'Ảnh khung hiện tại có thể chứa góc nhìn nhạy cảm với bộ lọc an toàn. Hãy bấm nút "🛡️ Đổi góc máy an toàn & Render lại" ngay bên dưới để vẽ lại ảnh + video mới.';
                  }
                }
              });
              setTaskState(next, {
                status: 'failed',
                phase: 'failed',
                error: err.message,
                message: `Lỗi Cảnh ${next.sceneOrder}: ${err.message}`,
              });
              if (isVerificationRequiredError(err)) {
                await haltForVerification({
                  reason: err.message,
                  sceneOrder: next.sceneOrder,
                  accountId: sessionAccountId,
                  projectId: next.projectId,
                  triggerTask: next,
                });
                break;
              }
              if (err?.code === 'need_login') {
                for (const rem of tasks) {
                  if (rem.status === 'queued') {
                    setTaskState(rem, {
                      status: 'failed',
                      phase: 'failed',
                      error: err.message,
                      message: `Cảnh ${rem.sceneOrder}: Cần đăng nhập Google Flow.`,
                    });
                  }
                }
                break;
              }
            }
          }
          pruneHistory();
        }
      } finally {
        if (inFlightPolls.size > 0) {
          await Promise.allSettled([...inFlightPolls.values()]);
        }
        await releaseSession();
        loopRunning = false;
        if (tasks.some((t) => t.status === 'queued')) {
          ensureLoop();
        }
      }
    })();
  }

  return {
    enqueue,
    getSnapshot,
    cancelTask,
    cancelAll,
    setConcurrency,
    hasActiveWork: () => tasks.some((t) => ACTIVE_STATUSES.has(t.status)) || inFlightPolls.size > 0,
  };
}
