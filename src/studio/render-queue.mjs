import crypto from 'node:crypto';
import fs from 'node:fs';
import { acquirePersistentVeo3Session, updateAccountStatus } from '../browser/veo3-browser.mjs';
import {
  ensureFlowTabAndProject,
  generateKeyframesForScene,
  pollVideoGenerationsForScene,
  submitVideoForScene,
} from '../veo3/flow-dom-runner.mjs';
import { getProject, getProjectPaths, updateProject } from './story-store.mjs';

const MAX_INFLIGHT_VIDEO_POLLS = 2;
const SUBMIT_BREATHER_MS = 2500;
const MAX_HISTORY_ITEMS = 40;

const ACTIVE_STATUSES = new Set(['queued', 'submitting', 'rendering_video']);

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

export function createRenderQueue({ resolveReferenceItems }) {
  const tasks = [];
  const inFlightPolls = new Map(); // taskId -> Promise<void>
  let loopRunning = false;
  let globalNotice = '';
  let lastProgress = 0;

  // Persistent Flow session held only while queue has active work
  let sessionWorker = null;
  let sessionAccountId = null;
  let sessionFlowProjectId = null;
  let sessionPage = null;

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
    Object.assign(task, patch, { updatedAt: new Date().toISOString() });
    if (patch.message) globalNotice = patch.message;
  }

  function getSnapshot() {
    const queued = tasks.filter((t) => t.status === 'queued');
    const submitting = tasks.filter((t) => t.status === 'submitting');
    const rendering = tasks.filter((t) => t.status === 'rendering_video');
    const activeCount = queued.length + submitting.length + rendering.length;

    const doneCount = tasks.filter((t) => t.status === 'done').length;
    const failedCount = tasks.filter((t) => t.status === 'failed').length;
    const totalTracked = Math.max(1, activeCount + doneCount);

    let overallProgress = lastProgress;
    if (activeCount === 0) {
      overallProgress = doneCount > 0 ? 100 : 0;
    } else {
      const runningSum = [...submitting, ...rendering].reduce((sum, t) => sum + (Number(t.progress) || 0), 0);
      overallProgress = Math.min(99, Math.round(((doneCount * 100) + runningSum) / totalTracked));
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

    const activeHeadline =
      submitting[0]?.message ||
      rendering[0]?.message ||
      (queued[0] ? `Đang chờ xử lý Cảnh ${queued[0].sceneOrder}...` : '') ||
      globalNotice ||
      '';

    return {
      running: activeCount > 0,
      activeCount,
      queuedCount: queued.length,
      submittingCount: submitting.length,
      renderingCount: rendering.length,
      doneCount,
      failedCount,
      progress: overallProgress,
      message: activeHeadline,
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

  function enqueue({ projectId, sceneIds = null, mode = 'one_shot' }) {
    const project = getProject(projectId);
    const validMode = ['one_shot', 'keyframes', 'videos'].includes(mode) ? mode : 'one_shot';
    const targetScenes = project.scenes.filter((s) => !sceneIds?.length || sceneIds.includes(s.id));
    if (targetScenes.length === 0) {
      throw Object.assign(new Error('Không có phân cảnh nào để đưa vào hàng chờ.'), { status: 400 });
    }

    const added = [];
    const skipped = [];

    for (const scene of targetScenes) {
      const existing = tasks.find(
        (t) => t.projectId === projectId && t.sceneId === scene.id && ACTIVE_STATUSES.has(t.status),
      );
      if (existing) {
        if (existing.status === 'queued' && modeRank(validMode) > modeRank(existing.mode)) {
          existing.mode = validMode;
          existing.message = `Nâng cấp thành Render 1 thể (Ảnh → Video) cho Cảnh ${scene.order}`;
          existing.updatedAt = new Date().toISOString();
          added.push(publicTask(existing));
        } else {
          skipped.push({ sceneId: scene.id, sceneOrder: scene.order, reason: 'already_active', task: publicTask(existing) });
        }
        continue;
      }

      const task = {
        id: `q_${crypto.randomUUID().slice(0, 8)}`,
        projectId,
        sceneId: scene.id,
        sceneOrder: scene.order,
        mode: validMode,
        status: 'queued',
        progress: 0,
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
      queue: getSnapshot(),
    };
  }

  function cancelTask(taskId) {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return { ok: false, error: 'Không tìm thấy tác vụ trong hàng chờ.' };
    if (!ACTIVE_STATUSES.has(task.status)) return { ok: true, task: publicTask(task), queue: getSnapshot() };
    task._controller.abort();
    setTaskState(task, { status: 'cancelled', message: `Cảnh ${task.sceneOrder}: Đã hủy.`, error: null });
    updateProject(task.projectId, (proj) => {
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
      setTaskState(task, { status: 'cancelled', message: `Cảnh ${task.sceneOrder}: Đã dừng.`, error: null });
      count += 1;
      try {
        updateProject(task.projectId, (proj) => {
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

  async function ensureSessionForProject(project, signal, onProgress) {
    const desiredAccountId = String(project.settings?.accountId || '');
    if (sessionWorker && sessionAccountId !== desiredAccountId && desiredAccountId) {
      // Wait for active video polls on the current session before switching accounts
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
      project.flowProjectId || '',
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

    updateProject(task.projectId, (proj) => {
      const s = proj.scenes.find((x) => x.id === liveScene.id);
      if (s) {
        s.status = 'generating_image';
        s.lastError = null;
      }
    });

    const result = await generateKeyframesForScene({
      page,
      flowProjectId,
      scene: liveScene,
      settings: liveProj.settings,
      referenceItems: refs,
      outputDir: paths.images,
      signal,
      onProgress: ({ message }) => setTaskState(task, { message, progress: Math.max(task.progress, 22) }),
    });

    const primaryImg = result.images[0] || null;
    updateProject(task.projectId, (proj) => {
      const s = proj.scenes.find((x) => x.id === liveScene.id);
      if (!s) return;
      s.keyframeImages.push(...result.images);
      if (primaryImg && (forceSelectNew || !s.selectedImageId)) {
        s.selectedImageId = primaryImg.id;
      }
      s.status = 'image_ready';
      if (result.notice) s.notice = result.notice;
    });

    return primaryImg;
  }

  function startBackgroundVideoPoll({ task, page, liveScene, submitted, outputDir }) {
    const promise = (async () => {
      try {
        setTaskState(task, {
          status: 'rendering_video',
          progress: Math.max(task.progress, 50),
          message: `Cảnh ${liveScene.order}: Flow đang render ${submitted.generations.length} video MP4...`,
        });

        await pollVideoGenerationsForScene({
          page,
          scene: liveScene,
          generations: submitted.generations,
          selectedVideoModelLabel: submitted.selectedVideoModelLabel,
          durationSec: submitted.durationSec,
          outputDir,
          signal: task._controller.signal,
          onProgress: ({ message, progress }) => {
            setTaskState(task, {
              message,
              progress: typeof progress === 'number' ? Math.max(task.progress, Math.min(98, 50 + Math.round(progress * 0.48))) : task.progress,
            });
          },
          onVideoReady: (vid) => {
            updateProject(task.projectId, (proj) => {
              const s = proj.scenes.find((x) => x.id === liveScene.id);
              if (!s) return;
              s.videos.push(vid);
              if (s.selectedVideoIds.length === 0) s.selectedVideoIds = [vid.id];
            });
            setTaskState(task, { message: `Cảnh ${liveScene.order}: Đã tải xong video #${vid.variantIndex} (${vid.durationSec}s)!` });
          },
        });

        updateProject(task.projectId, (proj) => {
          const s = proj.scenes.find((x) => x.id === liveScene.id);
          if (!s) return;
          s.status = 'video_ready';
          if (submitted.notice) s.notice = submitted.notice;
        });
        setTaskState(task, {
          status: 'done',
          progress: 100,
          message: `Cảnh ${liveScene.order}: Hoàn tất video ngắn MP4!`,
        });
      } catch (err) {
        if (err?.name === 'AbortError' || task.status === 'cancelled') {
          setTaskState(task, { status: 'cancelled', message: `Cảnh ${liveScene.order}: Đã hủy.` });
          return;
        }
        updateProject(task.projectId, (proj) => {
          const s = proj.scenes.find((x) => x.id === liveScene.id);
          if (s) {
            s.status = s.videos?.length ? 'video_ready' : 'error';
            s.lastError = err.message;
          }
        });
        setTaskState(task, {
          status: 'failed',
          error: err.message,
          message: `Lỗi video Cảnh ${liveScene.order}: ${err.message}`,
        });
      } finally {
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
      progress: 8,
      message: `Cảnh ${liveScene.order}: Đang chuẩn bị trên tab Flow dùng chung...`,
    });

    const { page, flowProjectId, account } = await ensureSessionForProject(project, signal, ({ message }) => {
      setTaskState(task, { message });
    });

    try {
      // Step 1: Keyframes (always for 'keyframes' or 'one_shot', OR automatic fallback for 'videos' when no keyframe exists!)
      let chosenImg = null;
      const freshProj = getProject(task.projectId);
      const freshScene = freshProj.scenes.find((s) => s.id === task.sceneId);
      if (!freshScene) throw new Error('Phân cảnh đã bị xóa.');

      const existingImg =
        freshScene.keyframeImages.find((x) => x.id === freshScene.selectedImageId) ||
        freshScene.keyframeImages[0];
      const hasValidExistingImg = Boolean(existingImg?.filePath && fs.existsSync(existingImg.filePath));

      if (task.mode === 'keyframes') {
        await runKeyframeStep({ task, page, flowProjectId, signal, forceSelectNew: false });
        setTaskState(task, {
          status: 'done',
          progress: 100,
          message: `Cảnh ${freshScene.order}: Đã tạo xong ảnh khung hình!`,
        });
        return;
      }

      if (task.mode === 'one_shot') {
        setTaskState(task, {
          progress: 15,
          message: `Cảnh ${freshScene.order} (Render 1 thể): Bước 1/2 — Tạo ảnh khung hình...`,
        });
        chosenImg = await runKeyframeStep({ task, page, flowProjectId, signal, forceSelectNew: true });
      } else if (!hasValidExistingImg) {
        setTaskState(task, {
          progress: 15,
          message: `Cảnh ${freshScene.order}: Chưa có ảnh gốc → Tự tạo ảnh khung hình trước rồi lên video...`,
        });
        chosenImg = await runKeyframeStep({ task, page, flowProjectId, signal, forceSelectNew: true });
      } else {
        chosenImg = existingImg;
      }

      if (!chosenImg?.filePath || !fs.existsSync(chosenImg.filePath)) {
        throw new Error('Không tạo được ảnh khung hình gốc để làm tham chiếu video.');
      }

      // Wait briefly if max concurrent video polls on Flow are already busy
      while (inFlightPolls.size >= MAX_INFLIGHT_VIDEO_POLLS) {
        setTaskState(task, {
          status: 'queued',
          message: `Cảnh ${freshScene.order}: Chờ 1 trong ${inFlightPolls.size} cảnh đang render xong trên Flow...`,
        });
        await Promise.race([...inFlightPolls.values(), waitMs(2500, signal).catch(() => {})]);
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      }

      // Step 2: Submit video with the generated image automatically attached as start frame / reference
      setTaskState(task, {
        status: 'submitting',
        progress: 40,
        message: `Cảnh ${freshScene.order}: Bước 2/2 — Tự động gắn ảnh vừa tạo & gửi prompt Veo 3...`,
      });
      const submitProj = getProject(task.projectId);
      const submitScene = submitProj.scenes.find((s) => s.id === task.sceneId);
      if (!submitScene) throw new Error('Phân cảnh đã bị xóa.');

      updateProject(task.projectId, (proj) => {
        const s = proj.scenes.find((x) => x.id === submitScene.id);
        if (s) {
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
        onProgress: ({ message }) => setTaskState(task, { message, progress: Math.max(task.progress, 44) }),
      });

      const paths = getProjectPaths(task.projectId);
      startBackgroundVideoPoll({
        task,
        page,
        liveScene: submitScene,
        submitted,
        outputDir: paths.videos,
      });

      // Small breather before submitting the next queued scene on the shared Flow tab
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

          // If this is a video-only task and poll slots are full, wait for a poll slot
          if (next.mode === 'videos' && inFlightPolls.size >= MAX_INFLIGHT_VIDEO_POLLS) {
            const p = getProject(next.projectId);
            const sc = p.scenes.find((s) => s.id === next.sceneId);
            const hasImg = sc?.keyframeImages?.some((im) => im.filePath && fs.existsSync(im.filePath));
            if (hasImg) {
              await Promise.race([...inFlightPolls.values()]);
              continue;
            }
          }

          try {
            await processTask(next);
          } catch (err) {
            if (err?.name === 'AbortError' || next.status === 'cancelled') {
              setTaskState(next, { status: 'cancelled', message: `Cảnh ${next.sceneOrder}: Đã hủy.` });
            } else {
              updateProject(next.projectId, (proj) => {
                const s = proj.scenes.find((x) => x.id === next.sceneId);
                if (s) {
                  s.status = 'error';
                  s.lastError = err.message;
                }
              });
              setTaskState(next, {
                status: 'failed',
                error: err.message,
                message: `Lỗi Cảnh ${next.sceneOrder}: ${err.message}`,
              });
              if (err?.code === 'need_login') {
                // Pause remaining queued tasks with clear login message instead of spamming
                for (const rem of tasks) {
                  if (rem.status === 'queued') {
                    setTaskState(rem, {
                      status: 'failed',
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
        // Re-check in case a user clicked right as the loop exited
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
    hasActiveWork: () => tasks.some((t) => ACTIVE_STATUSES.has(t.status)) || inFlightPolls.size > 0,
  };
}
