import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  FLOW_HOME_URL,
  acquireVeo3Worker,
  isFlowDomain,
  isLoginRedirectUrl,
  updateAccountStatus,
} from '../browser/veo3-browser.mjs';
import { probeMedia } from '../studio/media-tools.mjs';
import {
  FLOW_BATCH_PATH,
  FlowRpcError,
  UUID_RE,
  checkFlowVideoStatus,
  createFlowProject,
  downloadMediaBufferFromFlowPage,
  extractErrorReason,
  extractImageRows,
  extractUuids,
  fetchFlowAssetDetail,
  findBatchRpcError,
  formatFlowError,
  isAuthExpiredError,
  isQuotaError,
  parseBatchExecuteFrames,
  writeBufferAtomically,
} from './flow-rpc.mjs';

const FLOW_PROMPT_BOX = 'flow-prompt-box';
const FLOW_SETTINGS = 'flow-prompt-box-settings';
const FLOW_EDITOR = 'flow-base-prompt-box flow-rich-text-editor .ProseMirror[contenteditable="true"]';
const FLOW_SUBMIT_BTN = 'flow-base-prompt-box flow-generate-icon-button button[type="submit"]';
const FLOW_MODEL_MENU_ITEMS = '[role="menu"].flow-model-picker-panel button[role="menuitem"]';
const VIDEO_SUBMIT_RPCS = ['eb1hJf', 'nprQif', 'MZZa6b', 'YhhmEf'];

function normalizeLabel(text) {
  return String(text ?? '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function labelsMatch(actual, candidates) {
  const norm = normalizeLabel(actual);
  return candidates.some((c) => normalizeLabel(c) === norm);
}

function abortError() {
  return new DOMException('Aborted', 'AbortError');
}

function checkAbort(signal) {
  if (signal?.aborted) throw abortError();
}

async function waitMs(ms, signal) {
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function ensureFlowTabAndProject(browser, existingFlowProjectId, projectTitle, signal, onProgress) {
  const pages = await browser.pages();
  let page =
    pages.find((p) => !p.isClosed() && isFlowDomain(p.url())) ??
    pages.find((p) => !p.isClosed() && p.url() === 'about:blank') ??
    (await browser.newPage());

  checkAbort(signal);
  if (!isFlowDomain(page.url())) {
    onProgress?.({ step: 'navigate', message: 'Đang mở Google Flow...' });
    await page.goto(FLOW_HOME_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    checkAbort(signal);
  }

  if (isLoginRedirectUrl(page.url())) {
    throw Object.assign(
      new Error('Tài khoản Veo 3 chưa đăng nhập Google Flow. Hãy bấm "Tài khoản Veo 3" → "Mở Chrome Đăng Nhập".'),
      { code: 'need_login' },
    );
  }

  let flowProjectId = String(existingFlowProjectId ?? '').trim();
  if (!flowProjectId) {
    onProgress?.({ step: 'project', message: 'Đang tạo workspace Google Flow cho dự án...' });
    flowProjectId = await createFlowProject(page, projectTitle || 'Comic Story Veo 3 Studio', signal);
    checkAbort(signal);
  }

  const targetPath = `/project/${flowProjectId}`;
  let needsNav = true;
  try {
    const parsed = new URL(page.url());
    needsNav = parsed.hostname !== 'flow.google.com' || parsed.pathname !== targetPath;
  } catch {
    needsNav = true;
  }

  if (needsNav) {
    await page.goto(new URL(targetPath, FLOW_HOME_URL).toString(), {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    checkAbort(signal);
  }

  if (isLoginRedirectUrl(page.url())) {
    throw Object.assign(
      new Error('Phiên đăng nhập Google Flow đã hết hạn. Vui lòng đăng nhập lại trong Chrome.'),
      { code: 'need_login' },
    );
  }

  await page.waitForSelector(FLOW_EDITOR, { visible: true, timeout: 35_000 });
  return { page, flowProjectId };
}

export async function withFlowProjectPage(
  { accountId, flowProjectId, projectTitle, signal, onProgress, onFlowProjectId },
  fn,
) {
  onProgress?.({ step: 'account_wait', message: 'Đang kết nối trình duyệt Chrome Google Flow...' });
  const worker = await acquireVeo3Worker(accountId, { signal });
  try {
    const { page, flowProjectId: resolvedId } = await ensureFlowTabAndProject(
      worker.browser,
      flowProjectId,
      projectTitle,
      signal,
      onProgress,
    );
    if (resolvedId && resolvedId !== flowProjectId) {
      onFlowProjectId?.(resolvedId);
    }
    return await fn({ page, flowProjectId: resolvedId, account: worker.account });
  } catch (err) {
    if (err?.code === 'need_login') {
      updateAccountStatus(worker.account.id, 'logged_out');
    }
    throw err;
  } finally {
    await worker.release();
  }
}

async function isToggleRadioVisible(page) {
  const el = await page.$(`${FLOW_SETTINGS} flow-toggles button[role="radio"]`);
  if (!el) return false;
  return el.evaluate((node) => Boolean(node.getClientRects().length));
}

async function openSettingsPopover(page) {
  if (await isToggleRadioVisible(page)) return;
  const trigger = await page.$('flow-base-prompt-box button.settings-trigger-button');
  if (!trigger) throw new Error('Không tìm thấy nút cài đặt (settings) trên Google Flow.');
  await trigger.click();
  await page.waitForSelector(`${FLOW_SETTINGS} flow-toggles button[role="radio"]`, {
    visible: true,
    timeout: 10_000,
  });
}

async function closeSettingsPopover(page) {
  if (!(await isToggleRadioVisible(page))) return;
  await page.keyboard.press('Escape');
  try {
    await page.waitForFunction(
      (sel) => {
        const el = document.querySelector(sel);
        return !el || !el.getClientRects().length;
      },
      { timeout: 1500 },
      `${FLOW_SETTINGS} flow-toggles button[role="radio"]`,
    );
  } catch {
    const trigger = await page.$('flow-base-prompt-box button.settings-trigger-button');
    if (trigger) await trigger.click();
    await waitMs(250);
  }
}

async function readToggleOptions(toggleEl) {
  return toggleEl.evaluate((el) =>
    Array.from(el.querySelectorAll('button[role="radio"]')).map((btn) => ({
      text: btn.querySelector('.toggle-text')?.textContent?.trim() || btn.textContent?.trim() || '',
      checked: btn.getAttribute('aria-checked') === 'true',
    })),
  );
}

async function selectFlowToggle(page, groupLabels, optionLabels, { optional = false } = {}) {
  await openSettingsPopover(page);
  const groups = await page.$$(`${FLOW_SETTINGS} flow-toggles`);
  let matchedGroup = null;
  let matchedIndex = -1;
  let matchedOption = null;

  for (const group of groups) {
    const aria = await group.evaluate((el) => el.getAttribute('aria-label') || '');
    const options = await readToggleOptions(group);
    const groupHit = groupLabels.length > 0 && labelsMatch(aria, groupLabels);
    const idx = options.findIndex((o) => labelsMatch(o.text, optionLabels));
    if (idx >= 0) {
      matchedGroup = group;
      matchedIndex = idx;
      matchedOption = options[idx];
      if (groupHit) break;
    }
  }

  if (!matchedGroup || matchedIndex < 0) {
    if (optional) return false;
    throw new Error(`Không tìm thấy lựa chọn "${optionLabels[0]}" trên giao diện Google Flow.`);
  }
  if (matchedOption?.checked) return true;

  const radios = await matchedGroup.$$('button[role="radio"]');
  await radios[matchedIndex].click();
  await waitMs(200);
  return true;
}

function matchImageModelLabel(text) {
  const norm = normalizeLabel(text);
  if (norm.includes('nano banana 2 lite')) return 'Nano Banana 2 Lite';
  if (norm.includes('nano banana pro')) return 'Nano Banana Pro';
  if (norm.includes('nano banana 2.1')) return 'Nano Banana 2.1';
  if (norm.includes('nano banana 2')) return 'Nano Banana 2';
  return null;
}

function matchVideoModelTier(text, tier) {
  const norm = normalizeLabel(text);
  const isLow = norm.includes('lower priority') || norm.includes('low priority') || norm.includes('ưu tiên thấp');
  if (tier === 'lite_low_priority') return norm.includes('veo 3.1') && norm.includes('lite') && isLow;
  if (tier === 'lite') return norm.includes('veo 3.1') && norm.includes('lite') && !isLow;
  if (tier === 'fast') return norm.includes('veo 3.1') && norm.includes('fast');
  if (tier === 'quality') return norm.includes('veo 3.1') && norm.includes('quality');
  return false;
}

async function selectFlowImageModel(page, modelName) {
  await openSettingsPopover(page);
  const pickerBtn =
    (await page.$(`${FLOW_SETTINGS} button[aria-label="Select model family"]`)) ??
    (await page.$(`${FLOW_SETTINGS} > button[aria-haspopup="menu"]`));
  if (!pickerBtn) throw new Error('Không tìm thấy menu chọn model ảnh trên Google Flow.');

  const desired = matchImageModelLabel(modelName) || 'Nano Banana Pro';
  const current = await pickerBtn.evaluate((el) => el.textContent || '');
  if (matchImageModelLabel(current) === desired) return desired;

  await pickerBtn.click();
  await page.waitForSelector(FLOW_MODEL_MENU_ITEMS, { visible: true, timeout: 10_000 });
  const items = await page.$$(FLOW_MODEL_MENU_ITEMS);
  for (const item of items) {
    const label = await item.evaluate((el) => el.querySelector('.label')?.textContent || el.textContent || '');
    if (matchImageModelLabel(label) === desired) {
      await item.click();
      await waitMs(350);
      return desired;
    }
  }
  await page.keyboard.press('Escape').catch(() => {});
  throw new Error(`Không tìm thấy model ảnh "${desired}" trên Google Flow.`);
}

async function selectFlowVideoModel(page, requestedTier = 'lite_low_priority') {
  await openSettingsPopover(page);
  const pickerBtn =
    (await page.$(`${FLOW_SETTINGS} button[aria-label="Select model family"]`)) ??
    (await page.$(`${FLOW_SETTINGS} > button[aria-haspopup="menu"]`));
  if (!pickerBtn) throw new Error('Không tìm thấy menu chọn model video trên Google Flow.');

  const current = await pickerBtn.evaluate((el) => el.textContent || '');
  if (matchVideoModelTier(current, requestedTier)) {
    return { selectedLabel: current.trim(), fallbackUsed: false };
  }

  await pickerBtn.click();
  await page.waitForSelector(FLOW_MODEL_MENU_ITEMS, { visible: true, timeout: 10_000 });
  const items = await page.$$(FLOW_MODEL_MENU_ITEMS);
  const candidates = [];
  for (const item of items) {
    const label = await item.evaluate((el) => el.querySelector('.label')?.textContent || el.textContent || '');
    candidates.push({ item, label: label.replace(/\s+/g, ' ').trim() });
  }

  let chosen = candidates.find((c) => matchVideoModelTier(c.label, requestedTier));
  let fallbackUsed = false;
  if (!chosen && requestedTier === 'lite_low_priority') {
    chosen = candidates.find((c) => matchVideoModelTier(c.label, 'lite'));
    fallbackUsed = Boolean(chosen);
  }
  if (!chosen) {
    await page.keyboard.press('Escape').catch(() => {});
    throw new Error(`Không tìm thấy model video "${requestedTier}" (có sẵn: ${candidates.map((c) => c.label).join(', ')}).`);
  }
  await chosen.item.click();
  await waitMs(350);
  return { selectedLabel: chosen.label, fallbackUsed };
}

export async function resetFlowComposer(page, flowProjectId, signal) {
  checkAbort(signal);
  await closeSettingsPopover(page).catch(() => {});

  const editor = await page.$(FLOW_EDITOR);
  if (editor) {
    const existing = await editor.evaluate((el) => el.textContent?.trim() || '');
    if (existing) {
      await editor.click();
      await page.keyboard.down('Control');
      await page.keyboard.press('KeyA');
      await page.keyboard.up('Control');
      await page.keyboard.press('Backspace');
      await waitMs(150, signal);
    }
  }

  const countImgs = () => page.$eval(FLOW_PROMPT_BOX, (el) => el.querySelectorAll('img').length).catch(() => 0);
  for (let i = 0; i < 6 && (await countImgs()) > 0; i++) {
    const removed = await page
      .evaluate((boxSel) => {
        const box = document.querySelector(boxSel);
        if (!box) return false;
        const rm = Array.from(box.querySelectorAll('button')).find((b) =>
          /remove|delete|clear|close|xóa|xoá|bỏ|gỡ/.test(
            `${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.textContent || ''}`.toLowerCase(),
          ),
        );
        if (rm) {
          rm.click();
          return true;
        }
        return false;
      }, FLOW_PROMPT_BOX)
      .catch(() => false);
    if (!removed) break;
    await waitMs(200, signal);
  }

  if ((await countImgs()) > 0) {
    await page.goto(new URL(`/project/${flowProjectId}`, FLOW_HOME_URL).toString(), {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    await page.waitForSelector(FLOW_EDITOR, { visible: true, timeout: 30_000 });
  }
}

async function typePromptIntoEditor(page, promptText, signal) {
  checkAbort(signal);
  const editor = await page.waitForSelector(FLOW_EDITOR, { visible: true, timeout: 15_000 });
  await editor.click();
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  await waitMs(100, signal);

  const clean = String(promptText ?? '').replace(/\s+/g, ' ').trim();
  await page.keyboard.insertText(clean);
  await waitMs(200, signal);
  const actual = await editor.evaluate((el) => el.textContent?.trim() || '');
  if (!actual || actual.length < Math.min(10, clean.length)) {
    await editor.click();
    await page.keyboard.type(clean);
    await waitMs(200, signal);
  }
}

function isMaseqResponse(res, flowProjectId) {
  if (res.request().method() !== 'POST') return false;
  try {
    const u = new URL(res.url());
    return (
      u.hostname === 'flow.google.com' &&
      u.pathname.endsWith(FLOW_BATCH_PATH) &&
      u.searchParams.get('rpcids')?.split(',').includes('maseQ') === true &&
      u.searchParams.get('source-path') === `/project/${flowProjectId}`
    );
  } catch {
    return false;
  }
}

async function waitForMaseqUploads(page, flowProjectId, expectedCount, triggerFn, signal, timeoutMs = 120_000) {
  checkAbort(signal);
  let cleanup = () => {};
  const waitPromise = new Promise((resolve, reject) => {
    const seen = new Set();
    const ids = [];
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      cleanup();
      err ? reject(err) : resolve(val);
    };
    const onResponse = (res) => {
      if (!isMaseqResponse(res, flowProjectId) || seen.has(res.request())) return;
      seen.add(res.request());
      res.text().then(
        (text) => {
          if (settled) return;
          const rpcErr = findBatchRpcError(text, 'maseQ');
          if (res.status() >= 400 || rpcErr) {
            return finish(new FlowRpcError('Upload ảnh bị từ chối', res.status() >= 400 ? res.status() : rpcErr?.status ?? 400, text, 'maseQ'));
          }
          const payload = parseBatchExecuteFrames(text).find((c) => c.rpcId === 'maseQ')?.payload;
          const mediaId = Array.isArray(payload) && Array.isArray(payload[0]) ? payload[0][0] : null;
          if (typeof mediaId === 'string' && UUID_RE.test(mediaId) && !ids.includes(mediaId)) {
            ids.push(mediaId);
          }
          if (ids.length >= expectedCount) finish(null, ids);
        },
        (err) => finish(err),
      );
    };
    const onClose = () => finish(new Error('Tab Google Flow đã đóng khi tải ảnh.'));
    const onAbort = () => finish(abortError());
    const timer = setTimeout(() => finish(new Error(`Hết thời gian tải ${expectedCount} ảnh lên Google Flow.`)), timeoutMs);
    cleanup = () => {
      clearTimeout(timer);
      page.off('response', onResponse);
      page.off('close', onClose);
      signal?.removeEventListener('abort', onAbort);
    };
    page.on('response', onResponse);
    page.on('close', onClose);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  waitPromise.catch(() => {});
  try {
    await triggerFn();
    return await waitPromise;
  } finally {
    cleanup();
  }
}

export async function attachImagesToFlowComposer(page, flowProjectId, filePaths, signal) {
  const validPaths = (filePaths || []).filter((p) => p && fs.existsSync(p)).map((p) => path.resolve(p));
  if (validPaths.length === 0) return [];
  checkAbort(signal);

  try {
    return await waitForMaseqUploads(
      page,
      flowProjectId,
      validPaths.length,
      async () => {
        const boxHandle = await page.waitForSelector(FLOW_PROMPT_BOX, { visible: true, timeout: 25_000, signal });
        const box = await boxHandle.boundingBox();
        if (!box) throw new Error('Không tìm thấy vùng thả ảnh Google Flow.');
        const x = Math.round(box.x + box.width / 2);
        const y = Math.round(box.y + box.height / 2);
        const cdp = await page.createCDPSession();
        const data = { items: [], files: validPaths, dragOperationsMask: 1 };
        try {
          await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x, y, data });
          await page.waitForSelector('flow-prompt-box-drop-zone', { timeout: 5000, signal });
          await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x, y, data });
          await cdp.send('Input.dispatchDragEvent', { type: 'drop', x, y, data });
        } finally {
          await cdp.detach().catch(() => {});
        }
      },
      signal,
    );
  } catch (err) {
    if (err?.name === 'AbortError' || err instanceof FlowRpcError) throw err;

    const fileInput = await page.$(`${FLOW_PROMPT_BOX} input[type="file"], flow-base-prompt-box input[type="file"]`);
    if (fileInput) {
      return waitForMaseqUploads(page, flowProjectId, validPaths.length, () => fileInput.uploadFile(...validPaths), signal);
    }

    const frameBtn = await page.$(
      `${FLOW_PROMPT_BOX} button[aria-label*="frame" i], ${FLOW_PROMPT_BOX} button[aria-label*="khung" i], ${FLOW_PROMPT_BOX} button[aria-label*="add" i], ${FLOW_PROMPT_BOX} button[aria-label*="upload" i]`,
    );
    if (frameBtn) {
      return waitForMaseqUploads(
        page,
        flowProjectId,
        validPaths.length,
        async () => {
          const [chooser] = await Promise.all([page.waitForFileChooser({ timeout: 10_000 }), frameBtn.click()]);
          await chooser.accept(validPaths);
        },
        signal,
      );
    }
    throw err;
  }
}

export async function configureFlowSettings(page, opts) {
  await page.waitForSelector(FLOW_EDITOR, { visible: true, timeout: 30_000 });

  if (opts.kind === 'image') {
    await selectFlowToggle(page, ['Mode', 'Chế độ'], ['Image', 'Hình ảnh']);
    await selectFlowToggle(page, ['Aspect ratio', 'Tỉ lệ khung hình', 'Tỷ lệ khung hình'], [opts.aspectRatio || '16:9']);
    const imageModel = await selectFlowImageModel(page, opts.imageModel || 'Nano Banana Pro');
    await selectFlowToggle(page, ['Output count', 'Số lượng ảnh'], [`x${opts.outputCount || 2}`]);
    await closeSettingsPopover(page);
    return { imageModel };
  }

  await selectFlowToggle(page, ['Mode', 'Chế độ'], ['Video']);
  if (opts.videoSubMode === 'ingredients') {
    await selectFlowToggle(page, ['Sub-mode', 'Mode', 'Chế độ'], ['Ingredients', 'Thành phần', 'Ingredients to video'], { optional: true });
  } else {
    await selectFlowToggle(page, ['Sub-mode', 'Mode', 'Chế độ'], ['Frames', 'Khung hình', 'Frames to video'], { optional: true });
  }
  await selectFlowToggle(page, ['Aspect ratio', 'Tỉ lệ khung hình', 'Tỷ lệ khung hình'], [opts.aspectRatio || '16:9']);
  const modelResult = await selectFlowVideoModel(page, opts.videoModelTier || 'lite_low_priority');
  const dur = [4, 6, 8].includes(Number(opts.durationSec)) ? Number(opts.durationSec) : 8;
  await selectFlowToggle(page, ['Duration', 'Thời lượng'], [`${dur} giây`, `${dur}s`, `${dur} sec`, `${dur} seconds`], { optional: true });
  const count = Math.min(4, Math.max(1, Number(opts.outputCount) || 4));
  await selectFlowToggle(page, ['Output count', 'Số lượng'], [`x${count}`], { optional: true });
  await closeSettingsPopover(page);
  return {
    selectedVideoModelLabel: modelResult.selectedLabel,
    videoModelFallbackUsed: modelResult.fallbackUsed,
  };
}

function isPolicyImageRefError(err) {
  if (!(err instanceof FlowRpcError)) return false;
  const reason = extractErrorReason(err.responseBody).toLowerCase();
  return reason.includes('prominent_people') || reason.includes('ip_input_image') || reason.includes('minor_input_image');
}

async function waitForFlowRpcResponse(page, flowProjectId, rpcNames, triggerFn, signal, timeoutMs = 240_000) {
  checkAbort(signal);
  let cleanup = () => {};
  const promise = new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      cleanup();
      err ? reject(err) : resolve(val);
    };
    const onResponse = (res) => {
      if (res.request().method() !== 'POST') return;
      let rpcIds = [];
      try {
        const u = new URL(res.url());
        if (u.hostname !== 'flow.google.com' || !u.pathname.endsWith(FLOW_BATCH_PATH)) return;
        if (u.searchParams.get('source-path') !== `/project/${flowProjectId}`) return;
        rpcIds = (u.searchParams.get('rpcids') || '').split(',').map((s) => s.trim());
      } catch {
        return;
      }
      const matched = rpcNames.find((r) => rpcIds.includes(r));
      if (!matched) return;
      res.text().then(
        (text) => {
          if (settled) return;
          const rpcErr = findBatchRpcError(text, matched);
          if (res.status() >= 400 || rpcErr) {
            return finish(new FlowRpcError(`Google Flow từ chối (${matched})`, res.status() >= 400 ? res.status() : rpcErr?.status ?? 400, text, matched));
          }
          finish(null, { rpcId: matched, status: res.status(), text, calls: parseBatchExecuteFrames(text) });
        },
        (err) => finish(err),
      );
    };
    const onClose = () => finish(new Error('Tab Google Flow đã đóng trước khi nhận phản hồi.'));
    const onAbort = () => finish(abortError());
    const timer = setTimeout(() => finish(new Error('Hết thời gian chờ Google Flow phản hồi.')), timeoutMs);
    cleanup = () => {
      clearTimeout(timer);
      page.off('response', onResponse);
      page.off('close', onClose);
      signal?.removeEventListener('abort', onAbort);
    };
    page.on('response', onResponse);
    page.on('close', onClose);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  promise.catch(() => {});
  try {
    await triggerFn();
    return await promise;
  } finally {
    cleanup();
  }
}

function extractAllVideoGenerations(payload, fallbackProjectId) {
  const out = [];
  const seen = new Set();
  const add = (mediaId, projectId, workflowId) => {
    const clean = String(mediaId ?? '').trim();
    if (!UUID_RE.test(clean.replace(/_upsampled$/, '')) || seen.has(clean)) return;
    seen.add(clean);
    out.push({
      mediaId: clean,
      projectId: UUID_RE.test(String(projectId ?? '')) ? projectId : fallbackProjectId,
      workflowId: UUID_RE.test(String(workflowId ?? '')) ? workflowId : '',
    });
  };
  if (Array.isArray(payload)) {
    for (const slot of [3, 2]) {
      const rows = payload[slot];
      if (Array.isArray(rows) && rows.every(Array.isArray)) {
        for (const row of rows) add(row[0], row[1], row[2]);
      }
    }
  }
  if (out.length === 0) {
    for (const id of extractUuids(payload, { allowUpsampled: true })) {
      if (id !== fallbackProjectId) add(id, fallbackProjectId, '');
    }
  }
  return out;
}

function extractImageUrlsFromPayload(payload) {
  const out = [];
  const seen = new Set();
  const walk = (node) => {
    if (!node) return;
    if (typeof node === 'string') {
      if (/^https?:\/\//.test(node) && !node.includes('batchexecute') && !seen.has(node)) {
        seen.add(node);
        out.push({
          url: node,
          mediaId: node.match(/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i)?.[1],
        });
      }
      return;
    }
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node === 'object') Object.values(node).forEach(walk);
  };
  walk(payload);
  return out;
}

export async function generateKeyframesForScene({
  page,
  flowProjectId,
  scene,
  settings,
  referenceItems,
  outputDir,
  signal,
  onProgress,
}) {
  fs.mkdirSync(outputDir, { recursive: true });
  const activeRefs = (referenceItems || []).filter((r) => r?.path && fs.existsSync(r.path));

  const runAttempt = async (refsToAttach, isRetry) => {
    onProgress?.({
      step: 'prepare',
      message: isRetry
        ? `Cảnh ${scene.order}: Thử lại tạo ảnh (bỏ đính kèm Ảnh 2 do bộ lọc nhân vật, giữ Mascot Ảnh 3)...`
        : `Cảnh ${scene.order}: Đang thiết lập chế độ Hình ảnh trên Google Flow...`,
    });
    await resetFlowComposer(page, flowProjectId, signal);
    await configureFlowSettings(page, {
      kind: 'image',
      aspectRatio: settings.aspectRatio || '16:9',
      imageModel: settings.imageModel || 'Nano Banana Pro',
      outputCount: settings.imageOutputCount || 2,
    });
    if (refsToAttach.length > 0) {
      onProgress?.({ step: 'uploading', message: `Cảnh ${scene.order}: Đang tải lên ${refsToAttach.length} ảnh tham chiếu...` });
      await attachImagesToFlowComposer(page, flowProjectId, refsToAttach.map((r) => r.path), signal);
    }
    onProgress?.({ step: 'typing', message: `Cảnh ${scene.order}: Đang nhập prompt ảnh khung hình...` });
    await typePromptIntoEditor(page, scene.imagePrompt, signal);
    const submitBtn = await page.waitForSelector(`${FLOW_SUBMIT_BTN}:not([disabled])`, { visible: true, timeout: 15_000 });
    onProgress?.({ step: 'generating', message: `Cảnh ${scene.order}: Đang chờ Google Flow tạo ảnh...` });
    return waitForFlowRpcResponse(page, flowProjectId, ['ogiZ0b'], () => submitBtn.click(), signal, 240_000);
  };

  let rpcRes;
  let notice = null;
  try {
    rpcRes = await runAttempt(activeRefs, false);
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    if (activeRefs.some((r) => r.role === 'comic') && isPolicyImageRefError(err)) {
      notice = 'Google Flow từ chối đính kèm Ảnh 2 do bộ lọc nhân vật/bản quyền. Đã tự động giữ Ảnh 3 (Mascot) và mô tả chất liệu truyện tranh bằng prompt.';
      try {
        rpcRes = await runAttempt(activeRefs.filter((r) => r.role !== 'comic'), true);
      } catch (err2) {
        if (err2 instanceof FlowRpcError) {
          throw Object.assign(
            new Error(formatFlowError(err2.status, err2.responseBody, settings.imageModel, false)),
            { code: isAuthExpiredError(err2.status, err2.responseBody) ? 'need_login' : isQuotaError(err2.status, err2.responseBody) ? 'quota' : 'flow_error' },
          );
        }
        throw err2;
      }
    } else if (err instanceof FlowRpcError) {
      throw Object.assign(
        new Error(formatFlowError(err.status, err.responseBody, settings.imageModel, false)),
        { code: isAuthExpiredError(err.status, err.responseBody) ? 'need_login' : isQuotaError(err.status, err.responseBody) ? 'quota' : 'flow_error' },
      );
    } else {
      throw err;
    }
  }

  const payload = rpcRes.calls.find((c) => c.rpcId === 'ogiZ0b')?.payload;
  const rows = extractImageRows(payload);
  if (rows.length === 0) throw new Error('Google Flow không trả về media ID ảnh khung hình.');

  const images = [];
  for (let i = 0; i < rows.length; i++) {
    checkAbort(signal);
    const row = rows[i];
    let targetUrl = row.imageUrl;
    if (!targetUrl) {
      for (let attempt = 1; attempt <= 14; attempt++) {
        await waitMs(2500, signal);
        try {
          const detail = await fetchFlowAssetDetail({ page, projectId: flowProjectId, mediaId: row.mediaId, signal });
          if (detail.imageUrl) {
            targetUrl = detail.imageUrl;
            break;
          }
          const extras = extractImageUrlsFromPayload(detail.payload);
          const hit = extras.find((e) => e.mediaId === row.mediaId) || extras[0];
          if (hit?.url) {
            targetUrl = hit.url;
            break;
          }
        } catch (err) {
          if (err?.name === 'AbortError') throw err;
        }
      }
    }
    if (!targetUrl) continue;
    onProgress?.({ step: 'downloading', message: `Cảnh ${scene.order}: Đang tải ảnh ${i + 1}/${rows.length}...` });
    const buf = await downloadMediaBufferFromFlowPage(page, targetUrl, signal);
    const filename = `scene_${scene.order}_img_${Date.now()}_${i + 1}_${crypto.randomUUID().slice(0, 4)}.jpg`;
    const filePath = path.join(outputDir, filename);
    writeBufferAtomically(filePath, buf);
    images.push({
      id: `img_${crypto.randomUUID().slice(0, 8)}`,
      filename,
      filePath,
      mime: 'image/jpeg',
      mediaId: row.mediaId,
      flowProjectId,
      size: buf.length,
      createdAt: new Date().toISOString(),
    });
  }
  if (images.length === 0) throw new Error('Không tải được ảnh khung hình nào từ Google Flow.');
  return { images, notice };
}

export async function generateVideosForScene({
  page,
  flowProjectId,
  scene,
  keyframeFilePath,
  settings,
  outputDir,
  signal,
  onProgress,
  onVideoReady,
}) {
  fs.mkdirSync(outputDir, { recursive: true });
  const durationSec = [4, 6, 8].includes(Number(settings.clipDurationSec)) ? Number(settings.clipDurationSec) : 8;
  const outputCount = Math.min(4, Math.max(1, Number(settings.videoOutputCount) || 4));
  const subMode = settings.videoSubMode === 'ingredients' ? 'ingredients' : 'frames';

  onProgress?.({
    step: 'prepare',
    message: `Cảnh ${scene.order}: Thiết lập Video → ${subMode === 'ingredients' ? 'Thành phần' : 'Khung hình'} → ${settings.aspectRatio} → Veo 3.1 Lite → ${durationSec}s → x${outputCount}...`,
  });

  await resetFlowComposer(page, flowProjectId, signal);
  const cfg = await configureFlowSettings(page, {
    kind: 'video',
    videoSubMode: subMode,
    aspectRatio: settings.aspectRatio || '16:9',
    videoModelTier: settings.videoModelTier || 'lite_low_priority',
    durationSec,
    outputCount,
  });

  const notice = cfg.videoModelFallbackUsed
    ? `Tài khoản không hiển thị "[Lower Priority]", đã tự dùng "${cfg.selectedVideoModelLabel}".`
    : null;

  if (keyframeFilePath && fs.existsSync(keyframeFilePath)) {
    onProgress?.({ step: 'uploading', message: `Cảnh ${scene.order}: Đang tải ảnh khung hình gốc lên Google Flow...` });
    try {
      await attachImagesToFlowComposer(page, flowProjectId, [keyframeFilePath], signal);
    } catch (err) {
      if (err instanceof FlowRpcError) {
        throw Object.assign(
          new Error(formatFlowError(err.status, err.responseBody, cfg.selectedVideoModelLabel, true)),
          { code: isAuthExpiredError(err.status, err.responseBody) ? 'need_login' : 'flow_error' },
        );
      }
      throw err;
    }
  }

  onProgress?.({ step: 'typing', message: `Cảnh ${scene.order}: Đang tự động nhập prompt video ngắn Veo 3...` });
  await typePromptIntoEditor(page, scene.videoPrompt, signal);
  const submitBtn = await page.waitForSelector(`${FLOW_SUBMIT_BTN}:not([disabled])`, { visible: true, timeout: 15_000 });
  onProgress?.({ step: 'submitting', message: `Cảnh ${scene.order}: Đang gửi lệnh tạo ${outputCount} video (${cfg.selectedVideoModelLabel})...` });

  let rpcRes;
  try {
    rpcRes = await waitForFlowRpcResponse(page, flowProjectId, VIDEO_SUBMIT_RPCS, () => submitBtn.click(), signal, 180_000);
  } catch (err) {
    if (err instanceof FlowRpcError) {
      throw Object.assign(
        new Error(formatFlowError(err.status, err.responseBody, cfg.selectedVideoModelLabel, true)),
        { code: isAuthExpiredError(err.status, err.responseBody) ? 'need_login' : isQuotaError(err.status, err.responseBody) ? 'quota' : 'flow_error' },
      );
    }
    throw err;
  }

  const payload = rpcRes.calls.find((c) => c.rpcId === rpcRes.rpcId)?.payload;
  const generations = extractAllVideoGenerations(payload, flowProjectId);
  if (generations.length === 0) throw new Error(`Không lấy được mã video từ phản hồi ${rpcRes.rpcId}.`);

  const pending = generations.map((g, i) => ({ ...g, variantIndex: i + 1, done: false, failed: false }));
  const completed = [];
  const maxPolls = 45;

  for (let attempt = 1; attempt <= maxPolls; attempt++) {
    const remaining = pending.filter((p) => !p.done && !p.failed);
    if (remaining.length === 0) break;

    onProgress?.({
      step: 'polling',
      message: `Cảnh ${scene.order}: Đang chờ render ${remaining.length}/${pending.length} video (kiểm tra ${attempt}/${maxPolls})...`,
      progress: Math.min(95, Math.round((attempt / maxPolls) * 80) + Math.round((completed.length / pending.length) * 20)),
    });

    await waitMs(8000, signal);

    for (const item of remaining) {
      checkAbort(signal);
      try {
        const status = await checkFlowVideoStatus({ page, projectId: item.projectId, mediaId: item.mediaId, signal });
        if (status.state === 'failed') {
          item.failed = true;
          item.error = status.failureReason
            ? formatFlowError(400, JSON.stringify({ error: { details: [{ reason: status.failureReason }] } }), cfg.selectedVideoModelLabel, true)
            : 'Veo 3 báo render video thất bại.';
          continue;
        }
        if (status.state === 'success') {
          const detail = await fetchFlowAssetDetail({ page, projectId: status.projectId || item.projectId, mediaId: status.mediaId || item.mediaId, signal });
          if (!detail.videoUrl) continue;
          const buf = await downloadMediaBufferFromFlowPage(page, detail.videoUrl, signal);
          const filename = `scene_${scene.order}_v${item.variantIndex}_${Date.now()}_${crypto.randomUUID().slice(0, 4)}.mp4`;
          const destPath = path.join(outputDir, filename);
          writeBufferAtomically(destPath, buf);
          const info = await probeMedia(destPath, signal).catch(() => ({ duration: durationSec, width: 0, height: 0 }));

          const record = {
            id: `vid_${crypto.randomUUID().slice(0, 8)}`,
            filename,
            filePath: destPath,
            mediaId: detail.mediaId || item.mediaId,
            flowProjectId: detail.projectId || item.projectId,
            variantIndex: item.variantIndex,
            modelLabel: cfg.selectedVideoModelLabel,
            durationSec: Math.round((info.duration || durationSec) * 100) / 100,
            width: info.width || 0,
            height: info.height || 0,
            size: buf.length,
            createdAt: new Date().toISOString(),
          };
          item.done = true;
          completed.push(record);
          await onVideoReady?.(record);
        }
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
      }
    }
  }

  if (completed.length === 0) {
    throw new Error(pending.find((p) => p.error)?.error || 'Hết thời gian chờ Google Flow render video ngắn.');
  }
  return { videos: completed, notice };
}
