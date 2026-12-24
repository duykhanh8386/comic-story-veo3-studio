import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  FLOW_HOME_URL,
  acquireVeo3Worker,
  getOrReuseFlowPage,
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
const FLOW_MODEL_MENU_ITEMS = '[role="menu"].flow-model-picker-panel button[role="menuitem"], .cdk-overlay-pane [role="menu"] button[role="menuitem"], .cdk-overlay-pane [role="menu"] [role="menuitemradio"], .cdk-overlay-pane [role="listbox"] [role="option"]';
const FLOW_OVERLAY_MENU_ITEMS = '.cdk-overlay-pane [role="menu"] button[role="menuitem"], .cdk-overlay-pane [role="menu"] [role="menuitemradio"], .cdk-overlay-pane [role="listbox"] [role="option"]';
const IMAGE_SUBMIT_RPCS = ['ogiZ0b', 'Z9cAtf', 'LcEY2c', 'cz8Z4b'];
const VIDEO_SUBMIT_RPCS = ['eb1hJf', 'nprQif', 'MZZa6b', 'YhhmEf', 'fZytfe', 'IJhj9c'];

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

async function domClick(handle) {
  await handle.evaluate((el) => {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    el.click();
  });
}

async function ensureWindowNotMinimized(page) {
  const cdp = await page.createCDPSession();
  try {
    const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget');
    if (bounds?.windowState === 'minimized') {
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { windowState: 'normal', left: -4200, top: 40, width: 1440, height: 960 },
      });
      await waitMs(250);
    }
  } catch {
    // ignore if CDP window bounds unsupported
  } finally {
    await cdp.detach().catch(() => {});
  }
}

function isMatchingBatchRequest(req, targetRpcNames, flowProjectId) {
  if (req.method() !== 'POST') return false;
  try {
    const u = new URL(req.url());
    if (!isFlowDomain(u.toString()) || !u.pathname.endsWith(FLOW_BATCH_PATH)) return false;
    const sourcePath = u.searchParams.get('source-path') || '';
    if (flowProjectId && !sourcePath.includes(flowProjectId)) return false;
    const rpcIds = (u.searchParams.get('rpcids') || '').split(',').map((s) => s.trim());
    return targetRpcNames.some((r) => rpcIds.includes(r));
  } catch {
    return false;
  }
}

async function readSubmitBtnCenter(submitBtn) {
  return submitBtn.evaluate((el) => {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      width: r.width,
      height: r.height,
    };
  });
}

async function trustedSubmitPrompt(page, submitBtn, targetRpcNames, flowProjectId, signal) {
  checkAbort(signal);
  let rect = await readSubmitBtnCenter(submitBtn);
  if (rect.width === 0 || rect.height === 0) {
    await ensureWindowNotMinimized(page);
    rect = await readSubmitBtnCenter(submitBtn);
  }
  if (rect.width === 0 || rect.height === 0) {
    throw new Error('Nút gửi prompt trên Google Flow không có kích thước hiển thị.');
  }

  let matchedRequest = false;
  const onRequest = (req) => {
    if (isMatchingBatchRequest(req, targetRpcNames, flowProjectId)) {
      matchedRequest = true;
    }
  };
  page.on('request', onRequest);

  const hasSubmitted = async () => {
    if (matchedRequest) return true;
    return page
      .evaluate((editorSel) => {
        if (document.querySelector('flow-stop-icon-button')) return true;
        const ed = document.querySelector(editorSel);
        return Boolean(ed && (ed.textContent || '').trim().length === 0);
      }, FLOW_EDITOR)
      .catch(() => false);
  };

  try {
    // Google Flow checks event.isTrusted in flow-base-prompt-box.submit(a);
    // CDP Input.dispatchMouseEvent via page.mouse.click emits isTrusted === true
    // without touching the user's physical OS mouse.
    await page.mouse.click(rect.x, rect.y);

    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      checkAbort(signal);
      if (await hasSubmitted()) return;
      await waitMs(100, signal);
    }

    // Fallback: focus editor and send trusted Enter key via CDP
    const editor = await page.$(FLOW_EDITOR).catch(() => null);
    if (editor) {
      await editor.evaluate((el) => el.focus()).catch(() => {});
      await waitMs(80, signal);
      await page.keyboard.press('Enter');
    }
  } finally {
    page.off('request', onRequest);
  }
}

async function waitForVisibleSelector(page, selector, timeoutMs = 15_000) {
  await page.waitForFunction(
    (sel) => {
      const el = document.querySelector(sel);
      return Boolean(el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0));
    },
    { timeout: timeoutMs, polling: 120 },
    selector,
  );
  return page.$(selector);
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

export async function ensureFlowTabAndProject(browserOrSession, existingFlowProjectId, projectTitle, signal, onProgress) {
  let flowProjectId = String(existingFlowProjectId ?? '').trim();
  const page = await getOrReuseFlowPage(browserOrSession, flowProjectId);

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

  if (!flowProjectId) {
    onProgress?.({ step: 'project', message: 'Đang tạo workspace Google Flow cho dự án...' });
    flowProjectId = await createFlowProject(page, projectTitle || 'Comic Story Veo 3 Studio', signal);
    checkAbort(signal);
  }

  // Only navigate if not already on this Flow project with the live editor present
  const alreadyOnProject = isFlowDomain(page.url()) && page.url().includes(flowProjectId);
  const editorAlreadyReady = alreadyOnProject && Boolean(await page.$(FLOW_EDITOR).catch(() => null));

  if (!alreadyOnProject) {
    await page.goto(new URL(`/project/${flowProjectId}`, FLOW_HOME_URL).toString(), {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    checkAbort(signal);
  } else if (!editorAlreadyReady) {
    // Wait briefly for SPA hydration before deciding whether to reload
    await waitForVisibleSelector(page, FLOW_EDITOR, 10_000).catch(() => null);
  }

  if (isLoginRedirectUrl(page.url())) {
    throw Object.assign(
      new Error('Phiên đăng nhập Google Flow đã hết hạn. Vui lòng đăng nhập lại trong Chrome.'),
      { code: 'need_login' },
    );
  }

  await waitForVisibleSelector(page, FLOW_EDITOR, 35_000);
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
      worker.session || worker.browser,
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

async function isSettingsOpen(page) {
  return page
    .evaluate((sel) => {
      const el = document.querySelector(sel);
      return Boolean(el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0));
    }, `${FLOW_SETTINGS} flow-toggles button[role="radio"]`)
    .catch(() => false);
}

async function openSettingsPopover(page) {
  if (await isSettingsOpen(page)) return;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const trigger = await page.$('flow-base-prompt-box button.settings-trigger-button');
    if (!trigger) throw new Error('Không tìm thấy nút cài đặt (settings) trên Google Flow.');
    await domClick(trigger);
    await waitMs(300);
    if (await isSettingsOpen(page)) return;
    try {
      await waitForVisibleSelector(page, `${FLOW_SETTINGS} flow-toggles button[role="radio"]`, attempt === 1 ? 2500 : 6000);
      return;
    } catch (err) {
      if (attempt === 3) throw err;
      await page.keyboard.press('Escape').catch(() => {});
      await waitMs(400);
    }
  }
}

async function closeSettingsPopover(page) {
  if (!(await isSettingsOpen(page))) return;
  const trigger = await page.$('flow-base-prompt-box button.settings-trigger-button');
  if (trigger) {
    await domClick(trigger);
    await waitMs(250);
  }
  if (await isSettingsOpen(page)) {
    await page.keyboard.press('Escape').catch(() => {});
    await page
      .waitForFunction(
        (sel) => !document.querySelector(sel),
        { timeout: 2000, polling: 120 },
        FLOW_SETTINGS,
      )
      .catch(() => {});
  }
  await waitMs(200);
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
  await domClick(radios[matchedIndex]);
  await waitMs(220);
  return true;
}

async function selectFromMenuButton(page, triggerBtn, optionLabels, { partialMatch = false } = {}) {
  await domClick(triggerBtn);
  await waitForVisibleSelector(page, FLOW_OVERLAY_MENU_ITEMS, 8_000);
  const items = await page.$$(FLOW_OVERLAY_MENU_ITEMS);
  let targetItem = null;
  for (const item of items) {
    const raw = await item.evaluate((el) => el.querySelector('.label, .aspect-ratio-menu-item-label')?.textContent || el.textContent || '');
    const norm = normalizeLabel(raw);
    const hit = optionLabels.some((cand) => {
      const nc = normalizeLabel(cand);
      return partialMatch ? norm.includes(nc) : norm === nc || norm.includes(nc);
    });
    if (hit) {
      targetItem = item;
      break;
    }
  }
  if (!targetItem) {
    await page.keyboard.press('Escape').catch(() => {});
    await waitMs(150);
    return false;
  }
  await domClick(targetItem);
  await waitMs(260);
  return true;
}

async function selectFlowAspectRatio(page, desiredRatio = '16:9') {
  await openSettingsPopover(page);
  const ratio = String(desiredRatio || '16:9').trim();

  // New Google Flow UI uses <flow-aspect-ratio-menu> dropdown button instead of radio toggles
  const ratioTrigger = await page.$(`${FLOW_SETTINGS} button.aspect-ratio-menu-trigger, ${FLOW_SETTINGS} flow-aspect-ratio-menu button`);
  if (ratioTrigger) {
    const isVisible = await ratioTrigger.evaluate((el) => Boolean(el.getClientRects().length)).catch(() => false);
    if (isVisible) {
      const currentMeta = await ratioTrigger.evaluate(
        (el) => `${el.querySelector('.aspect-ratio-menu-trigger-label')?.textContent || ''} ${el.textContent || ''} ${el.getAttribute('aria-label') || ''}`,
      );
      if (currentMeta.includes(ratio)) return true;
      const picked = await selectFromMenuButton(page, ratioTrigger, [ratio], { partialMatch: true });
      if (!picked) {
        throw new Error(`Không tìm thấy tỷ lệ khung hình "${ratio}" trong menu Google Flow.`);
      }
      await openSettingsPopover(page).catch(() => {});
      return true;
    }
  }

  return selectFlowToggle(page, ['Aspect ratio', 'Tỉ lệ khung hình', 'Tỷ lệ khung hình'], [ratio]);
}

async function selectFlowToggleOrMenu(page, groupLabels, optionLabels, { optional = false } = {}) {
  const toggled = await selectFlowToggle(page, groupLabels, optionLabels, { optional: true });
  if (toggled) return true;

  await openSettingsPopover(page);
  const menuTriggers = await page.$$(`${FLOW_SETTINGS} button[aria-haspopup="menu"]`);
  for (const trigger of menuTriggers) {
    const info = await trigger
      .evaluate((el) => ({
        visible: Boolean(el.getClientRects().length),
        isRatio: el.classList.contains('aspect-ratio-menu-trigger'),
        isModel:
          Boolean(el.querySelector('.model-select-trigger-content')) ||
          /select model|chọn nhóm mô hình|mô hình/i.test(el.getAttribute('aria-label') || ''),
        text: `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`,
      }))
      .catch(() => ({ visible: false, isRatio: true, isModel: true, text: '' }));
    if (!info.visible || info.isRatio || info.isModel) continue;

    // Already set to desired option
    if (optionLabels.some((cand) => normalizeLabel(info.text).includes(normalizeLabel(cand)))) {
      return true;
    }

    const picked = await selectFromMenuButton(page, trigger, optionLabels, { partialMatch: true }).catch(() => false);
    if (picked) {
      await openSettingsPopover(page).catch(() => {});
      return true;
    }
  }

  if (optional) return false;
  throw new Error(`Không tìm thấy lựa chọn "${optionLabels[0]}" trên giao diện Google Flow.`);
}

async function findModelPickerButton(page) {
  const directSelectors = [
    `${FLOW_SETTINGS} button:has(.model-select-trigger-content)`,
    `${FLOW_SETTINGS} button[aria-label="Select model family"]`,
    `${FLOW_SETTINGS} button[aria-label="Chọn nhóm mô hình"]`,
  ];
  for (const sel of directSelectors) {
    try {
      const btn = await page.$(sel);
      if (btn && (await btn.evaluate((el) => Boolean(el.getClientRects().length)))) return btn;
    } catch {
      // ignore unsupported selector engine edge case
    }
  }

  const handle = await page
    .evaluateHandle((settingsSel) => {
      const root = document.querySelector(settingsSel);
      if (!root) return null;
      const btns = Array.from(root.querySelectorAll('button[aria-haspopup="menu"]'));
      return (
        btns.find((b) => b.querySelector('.model-select-trigger-content') && b.getClientRects().length) ||
        btns.find((b) => /model|mô hình/i.test(b.getAttribute('aria-label') || '') && b.getClientRects().length) ||
        btns.find((b) => !b.classList.contains('aspect-ratio-menu-trigger') && /nano|banana|veo/i.test(b.textContent || '') && b.getClientRects().length) ||
        btns.find((b) => !b.classList.contains('aspect-ratio-menu-trigger') && b.getClientRects().length) ||
        null
      );
    }, FLOW_SETTINGS)
    .catch(() => null);
  return handle?.asElement?.() || null;
}

const IMAGE_MODEL_PRIORITY = [
  'Nano Banana 3',
  'Nano Banana Pro',
  'Nano Banana 2.1',
  'Nano Banana 2',
  'Nano Banana 2 Lite',
];

function matchImageModelLabel(text) {
  const norm = normalizeLabel(text);
  if (norm.includes('nano banana 3')) return 'Nano Banana 3';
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
  const desired = matchImageModelLabel(modelName) || 'Nano Banana 3';

  // Check current settings trigger summary text first
  const triggerSummary = await page
    .$eval('flow-base-prompt-box button.settings-trigger-button', (el) => el.textContent || '')
    .catch(() => '');
  if (matchImageModelLabel(triggerSummary) === desired) return desired;

  const pickerBtn = await findModelPickerButton(page);
  if (!pickerBtn) {
    return matchImageModelLabel(triggerSummary) || desired;
  }

  const current = await pickerBtn.evaluate((el) => el.textContent || '');
  if (matchImageModelLabel(current) === desired) return desired;

  await domClick(pickerBtn);
  await waitForVisibleSelector(page, FLOW_MODEL_MENU_ITEMS, 10_000);
  const items = await page.$$(FLOW_MODEL_MENU_ITEMS);
  const candidates = [];
  for (const item of items) {
    const label = await item.evaluate((el) => el.querySelector('.label')?.textContent || el.textContent || '');
    const matched = matchImageModelLabel(label);
    candidates.push({ item, label: label.replace(/\s+/g, ' ').trim(), matched });
  }

  let chosen = candidates.find((c) => c.matched === desired);
  if (!chosen) {
    for (const fallbackModel of IMAGE_MODEL_PRIORITY) {
      chosen = candidates.find((c) => c.matched === fallbackModel);
      if (chosen) break;
    }
  }
  if (!chosen) chosen = candidates[0] || null;
  if (!chosen) {
    await page.keyboard.press('Escape').catch(() => {});
    throw new Error(`Không tìm thấy model ảnh "${desired}" trên Google Flow.`);
  }
  await domClick(chosen.item);
  await waitMs(350);
  await openSettingsPopover(page).catch(() => {});
  return chosen.matched || chosen.label;
}

async function selectFlowVideoModel(page, requestedTier = 'lite_low_priority') {
  await openSettingsPopover(page);
  const pickerBtn = await findModelPickerButton(page);
  if (!pickerBtn) throw new Error('Không tìm thấy menu chọn model video trên Google Flow.');

  const current = await pickerBtn.evaluate((el) => el.textContent || '');
  if (matchVideoModelTier(current, requestedTier)) {
    return { selectedLabel: current.replace(/\s+/g, ' ').trim(), fallbackUsed: false };
  }

  await domClick(pickerBtn);
  await waitForVisibleSelector(page, FLOW_MODEL_MENU_ITEMS, 10_000);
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
  await domClick(chosen.item);
  await waitMs(350);
  await openSettingsPopover(page).catch(() => {});
  return { selectedLabel: chosen.label, fallbackUsed };
}

async function dismissUploadConsentIfPresent(page) {
  try {
    await page.evaluate(() => {
      try {
        localStorage.setItem('flow-video-upload-consent-dismissed', 'true');
      } catch {
        // ignore storage restrictions
      }
      const dialogs = Array.from(document.querySelectorAll('mat-dialog-container, [role="dialog"]'));
      for (const dlg of dialogs) {
        const text = (dlg.textContent || '').toLowerCase();
        // Never touch CAPTCHA or sign-in dialogs
        if (/recaptcha|captcha|verify you are human|xác minh/.test(text)) continue;
        if (!/upload|consent|rights|agree|terms|tải lên|quyền|đồng ý|điều khoản/.test(text)) continue;
        const btn = Array.from(dlg.querySelectorAll('button')).find((b) => {
          const label = `${b.getAttribute('aria-label') || ''} ${b.textContent || ''}`.toLowerCase().trim();
          return /\b(agree|accept|confirm|continue|got it)\b|đồng ý|tiếp tục|xác nhận|tôi hiểu/.test(label);
        });
        if (btn && !btn.disabled) btn.click();
      }
    });
  } catch {
    // best-effort only
  }
}

export async function resetFlowComposer(page, flowProjectId, signal, { hasBackgroundPolls = false } = {}) {
  checkAbort(signal);
  await closeSettingsPopover(page).catch(() => {});
  await page.keyboard.press('Escape').catch(() => {});
  await dismissUploadConsentIfPresent(page);

  let editor = await page.$(FLOW_EDITOR).catch(() => null);
  if (!editor && hasBackgroundPolls) {
    // Protect in-flight background polls on the shared tab by waiting before ever reloading
    editor = await waitForVisibleSelector(page, FLOW_EDITOR, 8_000).catch(() => null);
  }
  if (!editor) {
    // Only reload if the editor itself is completely missing/detached
    await page.goto(new URL(`/project/${flowProjectId}`, FLOW_HOME_URL).toString(), {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    editor = await waitForVisibleSelector(page, FLOW_EDITOR, 30_000);
  }

  // Prefer Google Flow's native clear-prompt button first (clears prompt + chips in one click)
  const nativeCleared = await page
    .evaluate((boxSel) => {
      const box = document.querySelector(boxSel);
      if (!box) return false;
      const clearBtn =
        box.querySelector('button.clear-button') ||
        Array.from(box.querySelectorAll('button')).find((b) =>
          /xoá câu lệnh|xóa câu lệnh|clear prompt/i.test(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''}`),
        );
      if (clearBtn && !clearBtn.disabled) {
        clearBtn.click();
        return true;
      }
      return false;
    }, FLOW_PROMPT_BOX)
    .catch(() => false);
  if (nativeCleared) {
    await waitMs(220, signal);
  }

  // Remove any remaining attached image chips (hover .chip-container -> click .hover-icon-overlay / cancel icon)
  for (let i = 0; i < 8 && (await countComposerImgs(page)) > 0; i++) {
    const removed = await page
      .evaluate((boxSel) => {
        const box = document.querySelector(boxSel);
        if (!box) return false;
        const chip = box.querySelector('button.chip-container');
        if (chip) {
          chip.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
          chip.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
          const overlay = chip.querySelector('.hover-icon-overlay, mat-icon.hover-icon');
          if (overlay) {
            overlay.click();
            return true;
          }
          chip.click();
          return true;
        }
        const buttons = Array.from(box.querySelectorAll('button'));
        const rm = buttons.find((b) => {
          if (
            b.disabled ||
            b.classList.contains('settings-trigger-button') ||
            b.classList.contains('add-menu-trigger') ||
            b.classList.contains('generate-icon-button') ||
            b.classList.contains('chip-container')
          ) {
            return false;
          }
          const meta = `${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.className || ''}`.toLowerCase();
          const iconText = Array.from(b.querySelectorAll('mat-icon')).map((m) => (m.textContent || '').trim().toLowerCase()).join(' ');
          const text = (b.textContent || '').trim().toLowerCase();
          if (/remove|delete|clear|close|xóa|xoá|bỏ|gỡ/.test(meta)) return true;
          if (/^(close|cancel|clear|delete|remove_circle|backspace)$/.test(iconText)) return true;
          if (/^(×|✕|x|close|clear)$/.test(text)) return true;
          return false;
        });
        if (rm) {
          rm.click();
          return true;
        }
        return false;
      }, FLOW_PROMPT_BOX)
      .catch(() => false);
    if (!removed) break;
    await waitMs(220, signal);
  }

  editor = await page.$(FLOW_EDITOR).catch(() => null);
  if (editor) {
    const existing = await editor.evaluate((el) => el.textContent?.trim() || '').catch(() => '');
    if (existing) {
      await editor.evaluate((el) => {
        el.focus();
        document.execCommand('selectAll', false);
        document.execCommand('delete', false);
      });
      await waitMs(100, signal);
    }
  }
}

export async function typePromptIntoEditor(page, promptText, signal) {
  checkAbort(signal);
  const editor = await waitForVisibleSelector(page, FLOW_EDITOR, 15_000);
  await editor.evaluate((el) => el.focus());
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  await waitMs(80, signal);

  const leftover = await editor.evaluate((el) => el.textContent?.trim() || '').catch(() => '');
  if (leftover) {
    await editor.evaluate((el) => {
      el.focus();
      document.execCommand('selectAll', false);
      document.execCommand('delete', false);
    });
    await waitMs(80, signal);
  }

  const clean = String(promptText ?? '').replace(/\s+/g, ' ').trim();
  const minLen = Math.min(10, clean.length);
  const isAccepted = async () =>
    page
      .evaluate(
        ({ editorSel, submitSel, expectedMin }) => {
          const el = document.querySelector(editorSel);
          const text = el?.textContent?.trim() || '';
          const submit = document.querySelector(submitSel);
          const submitEnabled = Boolean(submit && !submit.disabled);
          return { ok: text.length >= expectedMin && submitEnabled, len: text.length, submitEnabled };
        },
        { editorSel: FLOW_EDITOR, submitSel: FLOW_SUBMIT_BTN, expectedMin: minLen },
      )
      .catch(() => ({ ok: false, len: 0, submitEnabled: false }));

  // Step A: Puppeteer native CDP Input.insertText wrapper
  await page.keyboard.sendCharacter(clean);
  await waitMs(180, signal);
  if ((await isAccepted()).ok) return;

  // Step B: In-page execCommand('insertText') fallback
  await editor.evaluate((el, txt) => {
    el.focus();
    document.execCommand('selectAll', false);
    document.execCommand('insertText', false, txt);
  }, clean);
  await waitMs(180, signal);
  if ((await isAccepted()).ok) return;

  // Step C: Character-by-character keyboard typing fallback
  await editor.evaluate((el) => {
    el.focus();
    document.execCommand('selectAll', false);
    document.execCommand('delete', false);
  });
  await page.keyboard.type(clean);
  await waitMs(180, signal);
}

function isMaseqResponse(res, flowProjectId) {
  if (res.request().method() !== 'POST') return false;
  try {
    const u = new URL(res.url());
    const sourcePath = u.searchParams.get('source-path') || '';
    return (
      isFlowDomain(u.toString()) &&
      u.pathname.endsWith(FLOW_BATCH_PATH) &&
      u.searchParams.get('rpcids')?.split(',').includes('maseQ') === true &&
      (!flowProjectId || sourcePath.includes(flowProjectId))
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

function mimeFromExt(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

async function countComposerImgs(page) {
  return page.$eval(FLOW_PROMPT_BOX, (el) => el.querySelectorAll('img').length).catch(() => 0);
}

async function trySelectExistingMediaInPicker(page, mediaIds = []) {
  const cleanIds = mediaIds.filter((id) => UUID_RE.test(String(id || '').replace(/_upsampled$/, '')));
  if (cleanIds.length === 0) return null;
  for (const id of cleanIds) {
    const clicked = await page
      .evaluate((targetId) => {
        const scopes = Array.from(document.querySelectorAll('.cdk-overlay-pane, [role="menu"], [role="dialog"], flow-add-menu'));
        for (const scope of scopes) {
          const hit =
            scope.querySelector(`[data-media-id*="${targetId}"]`) ||
            scope.querySelector(`img[src*="${targetId}"]`);
          if (hit) {
            const btn = hit.closest('button, [role="menuitem"], [role="option"]') || hit;
            btn.click();
            return true;
          }
        }
        return false;
      }, id)
      .catch(() => false);
    if (clicked) return id;
  }
  return null;
}

export async function attachImagesToFlowComposer(page, flowProjectId, filePaths, signal, { preferMediaIds = [] } = {}) {
  const validPaths = (filePaths || []).filter((p) => p && fs.existsSync(p)).map((p) => path.resolve(p));
  if (validPaths.length === 0) return [];
  checkAbort(signal);
  await dismissUploadConsentIfPresent(page);
  const beforeImgs = await countComposerImgs(page);

  // Strategy A: CDP Drag-and-Drop onto Flow prompt box
  try {
    return await waitForMaseqUploads(
      page,
      flowProjectId,
      validPaths.length,
      async () => {
        const boxHandle = await waitForVisibleSelector(page, FLOW_PROMPT_BOX, 20_000);
        const box = await boxHandle.boundingBox();
        if (!box) throw new Error('Không tìm thấy vùng thả ảnh Google Flow.');
        const x = Math.round(box.x + box.width / 2);
        const y = Math.round(box.y + box.height / 2);
        const cdp = await page.createCDPSession();
        const data = { items: [], files: validPaths, dragOperationsMask: 1 };
        try {
          await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x, y, data });
          await page.waitForFunction(() => Boolean(document.querySelector('flow-prompt-box-drop-zone')), { timeout: 4000, polling: 120 }).catch(() => {});
          await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x, y, data });
          await cdp.send('Input.dispatchDragEvent', { type: 'drop', x, y, data });
          await dismissUploadConsentIfPresent(page);
        } finally {
          await cdp.detach().catch(() => {});
        }
      },
      signal,
      25_000,
    );
  } catch (err) {
    if (err?.name === 'AbortError' || err instanceof FlowRpcError) throw err;
    if ((await countComposerImgs(page)) >= beforeImgs + validPaths.length) {
      return preferMediaIds.slice(0, validPaths.length);
    }
  }

  // Strategy B: Prefer First/Start Frame slot (never End Frame), then add-menu-trigger / generic button
  try {
    const startFrameHandle = await page
      .evaluateHandle((boxSel) => {
        const box = document.querySelector(boxSel);
        if (!box) return null;
        const btns = Array.from(box.querySelectorAll('button')).filter((b) => !b.disabled && !b.classList.contains('clear-button') && !b.classList.contains('settings-trigger-button') && !b.classList.contains('generate-icon-button'));
        const matchText = (b) => `${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.textContent || ''}`.toLowerCase();
        return (
          btns.find((b) => /first frame|start frame|khung hình đầu|khung đầu|bắt đầu|frame 1/.test(matchText(b)) && !/end frame|last frame|cuối/.test(matchText(b))) ||
          box.querySelector('button.add-menu-trigger') ||
          btns.find((b) => /frame|khung|thành phần|ingredient|upload|\badd\b/.test(matchText(b)) && !/end frame|last frame|cuối/.test(matchText(b))) ||
          null
        );
      }, FLOW_PROMPT_BOX)
      .catch(() => null);
    const pickerTrigger = startFrameHandle?.asElement?.() || null;

    if (pickerTrigger) {
      await domClick(pickerTrigger);
      await waitMs(450, signal);
      await dismissUploadConsentIfPresent(page);

      if (preferMediaIds.length > 0 && validPaths.length === 1) {
        const pickedId = await trySelectExistingMediaInPicker(page, preferMediaIds);
        if (pickedId) {
          await waitMs(350, signal);
          if ((await countComposerImgs(page)) > beforeImgs) {
            return [pickedId];
          }
        }
      }

      const overlayInput = await page.$('.cdk-overlay-pane input[type="file"], flow-add-menu input[type="file"], input[type="file"]');
      if (overlayInput) {
        return await waitForMaseqUploads(page, flowProjectId, validPaths.length, async () => {
          await overlayInput.uploadFile(...validPaths);
          await dismissUploadConsentIfPresent(page);
        }, signal, 60_000);
      }

      const uploadBtnHandle = await page
        .evaluateHandle(() => {
          const scopes = Array.from(document.querySelectorAll('.cdk-overlay-pane, [role="menu"], [role="dialog"], flow-add-menu'));
          for (const scope of scopes) {
            const btns = Array.from(scope.querySelectorAll('button, [role="menuitem"]'));
            const hit = btns.find((b) => {
              const meta = `${b.getAttribute('aria-label') || ''} ${b.textContent || ''}`.toLowerCase();
              const icon = Array.from(b.querySelectorAll('mat-icon')).map((m) => (m.textContent || '').trim().toLowerCase()).join(' ');
              return /upload|tải lên|tải ảnh|từ máy|from device|add_photo_alternate|cloud_upload/.test(`${meta} ${icon}`);
            });
            if (hit) return hit;
          }
          return null;
        })
        .catch(() => null);

      const uploadBtn = uploadBtnHandle?.asElement?.() || null;
      if (uploadBtn) {
        return await waitForMaseqUploads(
          page,
          flowProjectId,
          validPaths.length,
          async () => {
            const [chooser] = await Promise.all([
              page.waitForFileChooser({ timeout: 10_000 }),
              uploadBtn.click(),
            ]);
            await chooser.accept(validPaths);
            await dismissUploadConsentIfPresent(page);
          },
          signal,
          60_000,
        );
      }
      await page.keyboard.press('Escape').catch(() => {});
    }

    const directInput = await page.$(`${FLOW_PROMPT_BOX} input[type="file"], flow-base-prompt-box input[type="file"], input[type="file"]`);
    if (directInput) {
      return await waitForMaseqUploads(page, flowProjectId, validPaths.length, async () => {
        await directInput.uploadFile(...validPaths);
        await dismissUploadConsentIfPresent(page);
      }, signal, 60_000);
    }
  } catch (err) {
    if (err?.name === 'AbortError' || err instanceof FlowRpcError) throw err;
    await page.keyboard.press('Escape').catch(() => {});
    if ((await countComposerImgs(page)) >= beforeImgs + validPaths.length) {
      return preferMediaIds.slice(0, validPaths.length);
    }
  }

  // Strategy C: In-page DataTransfer Paste / Drop constructed from base64 bytes
  const filesData = validPaths.map((fp) => ({
    name: path.basename(fp),
    mime: mimeFromExt(fp),
    base64: fs.readFileSync(fp).toString('base64'),
  }));

  return await waitForMaseqUploads(
    page,
    flowProjectId,
    validPaths.length,
    async () => {
      await page.evaluate(
        ({ files, editorSel, boxSel }) => {
          const dt = new DataTransfer();
          for (const f of files) {
            const bin = atob(f.base64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            dt.items.add(new File([bytes], f.name, { type: f.mime }));
          }
          const editor = document.querySelector(editorSel);
          if (editor) {
            editor.focus();
            editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
          }
          const box = document.querySelector(boxSel);
          if (box) {
            box.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
            box.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
            box.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
          }
        },
        { files: filesData, editorSel: FLOW_EDITOR, boxSel: FLOW_PROMPT_BOX },
      );
      await dismissUploadConsentIfPresent(page);
    },
    signal,
    60_000,
  );
}

export async function configureFlowSettings(page, opts) {
  await waitForVisibleSelector(page, FLOW_EDITOR, 30_000);

  if (opts.kind === 'image') {
    await selectFlowToggle(page, ['Mode', 'Chế độ'], ['Image', 'Hình ảnh']);
    await selectFlowAspectRatio(page, opts.aspectRatio || '16:9');
    const imageModel = await selectFlowImageModel(page, opts.imageModel || 'Nano Banana 3');
    await selectFlowToggleOrMenu(
      page,
      ['Output count', 'Số lượng kết quả đầu ra', 'Số lượng ảnh', 'Số lượng'],
      [`x${opts.outputCount || 2}`],
      { optional: true },
    );
    await closeSettingsPopover(page);
    return { imageModel };
  }

  await selectFlowToggle(page, ['Mode', 'Chế độ'], ['Video']);
  if (opts.videoSubMode === 'ingredients') {
    await selectFlowToggleOrMenu(
      page,
      ['Sub-mode', 'Mode', 'Chế độ'],
      ['Ingredients', 'Thành phần', 'Ingredients to video'],
      { optional: true },
    );
  } else {
    await selectFlowToggleOrMenu(
      page,
      ['Sub-mode', 'Mode', 'Chế độ'],
      ['Frames', 'Khung hình', 'Frames to video'],
      { optional: true },
    );
  }
  await selectFlowAspectRatio(page, opts.aspectRatio || '16:9');
  const modelResult = await selectFlowVideoModel(page, opts.videoModelTier || 'lite_low_priority');
  const dur = [4, 6, 8].includes(Number(opts.durationSec)) ? Number(opts.durationSec) : 8;
  await selectFlowToggleOrMenu(
    page,
    ['Duration', 'Thời lượng'],
    [`${dur} giây`, `${dur}s`, `${dur} sec`, `${dur} seconds`],
    { optional: true },
  );
  const count = Math.min(4, Math.max(1, Number(opts.outputCount) || 4));
  await selectFlowToggleOrMenu(
    page,
    ['Output count', 'Số lượng kết quả đầu ra', 'Số lượng'],
    [`x${count}`],
    { optional: true },
  );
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

function isTransientThrottleError(err) {
  if (!(err instanceof FlowRpcError)) return false;
  const body = String(err.responseBody || '');
  return err.status === 429 || /throttled|too_much_traffic|resource_exhausted|too many requests/i.test(body);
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
        if (!isFlowDomain(u.toString()) || !u.pathname.endsWith(FLOW_BATCH_PATH)) return;
        const sourcePath = u.searchParams.get('source-path') || '';
        if (flowProjectId && !sourcePath.includes(flowProjectId)) return;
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
  hasBackgroundPolls = false,
}) {
  fs.mkdirSync(outputDir, { recursive: true });
  const activeRefs = (referenceItems || []).filter((r) => r?.path && fs.existsSync(r.path));

  const preferredModel = settings.imageModel || 'Nano Banana 3';

  const runAttempt = async (refsToAttach, isRetry, overrideModel = null, retryReason = '') => {
    const targetModel = overrideModel || preferredModel;
    onProgress?.({
      step: 'prepare',
      message: isRetry
        ? `Cảnh ${scene.order}: ${retryReason || 'Thử lại tạo ảnh...'}`
        : `Cảnh ${scene.order}: Đang thiết lập chế độ Hình ảnh (${targetModel}) trên Google Flow...`,
    });
    await resetFlowComposer(page, flowProjectId, signal, { hasBackgroundPolls });
    await configureFlowSettings(page, {
      kind: 'image',
      aspectRatio: settings.aspectRatio || '16:9',
      imageModel: targetModel,
      outputCount: settings.imageOutputCount || 2,
    });
    if (refsToAttach.length > 0) {
      onProgress?.({ step: 'uploading', message: `Cảnh ${scene.order}: Đang tải lên ${refsToAttach.length} ảnh tham chiếu...` });
      await attachImagesToFlowComposer(page, flowProjectId, refsToAttach.map((r) => r.path), signal);
    }
    onProgress?.({ step: 'typing', message: `Cảnh ${scene.order}: Đang nhập prompt ảnh khung hình...` });
    await typePromptIntoEditor(page, scene.imagePrompt, signal);
    const submitBtn = await waitForVisibleSelector(page, `${FLOW_SUBMIT_BTN}:not([disabled])`, 15_000);
    onProgress?.({ step: 'generating', message: `Cảnh ${scene.order}: Đang gửi lệnh & chờ Google Flow tạo ảnh...` });
    return waitForFlowRpcResponse(
      page,
      flowProjectId,
      IMAGE_SUBMIT_RPCS,
      () => trustedSubmitPrompt(page, submitBtn, IMAGE_SUBMIT_RPCS, flowProjectId, signal),
      signal,
      240_000,
    );
  };

  let rpcRes;
  let notice = null;
  let activeModel = preferredModel;
  try {
    rpcRes = await runAttempt(activeRefs, false);
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    if (isTransientThrottleError(err)) {
      onProgress?.({
        step: 'prepare',
        message: `Cảnh ${scene.order}: Flow đang bận do chạy nhiều cảnh song song, tự thử lại sau 14s...`,
      });
      await waitMs(14_000, signal);
      try {
        rpcRes = await runAttempt(activeRefs, true, null, 'Thử lại tạo ảnh sau khi chờ Flow giải phóng...');
      } catch (err2) {
        if (err2 instanceof FlowRpcError) {
          throw Object.assign(
            new Error(formatFlowError(err2.status, err2.responseBody, activeModel, false)),
            { code: isAuthExpiredError(err2.status, err2.responseBody) ? 'need_login' : isQuotaError(err2.status, err2.responseBody) ? 'quota' : 'flow_error' },
          );
        }
        throw err2;
      }
    } else if (activeRefs.some((r) => r.role === 'comic') && isPolicyImageRefError(err)) {
      notice = 'Google Flow từ chối đính kèm Ảnh 2 do bộ lọc nhân vật/bản quyền. Đã tự động giữ Ảnh 3 (Mascot) và mô tả chất liệu truyện tranh bằng prompt.';
      try {
        rpcRes = await runAttempt(
          activeRefs.filter((r) => r.role !== 'comic'),
          true,
          null,
          'Thử lại tạo ảnh (bỏ đính kèm Ảnh 2 do bộ lọc nhân vật, giữ Mascot Ảnh 3)...',
        );
      } catch (err2) {
        if (err2 instanceof FlowRpcError) {
          throw Object.assign(
            new Error(formatFlowError(err2.status, err2.responseBody, activeModel, false)),
            { code: isAuthExpiredError(err2.status, err2.responseBody) ? 'need_login' : isQuotaError(err2.status, err2.responseBody) ? 'quota' : 'flow_error' },
          );
        }
        throw err2;
      }
    } else if (
      err instanceof FlowRpcError &&
      isQuotaError(err.status, err.responseBody) &&
      matchImageModelLabel(preferredModel) === 'Nano Banana Pro'
    ) {
      activeModel = 'Nano Banana 3';
      notice = 'Model Nano Banana Pro hết tín dụng/hạn mức, đã tự động chuyển sang Nano Banana 3 (0 tín dụng).';
      try {
        rpcRes = await runAttempt(
          activeRefs,
          true,
          'Nano Banana 3',
          'Nano Banana Pro hết tín dụng, đang tự động thử lại bằng Nano Banana 3 (0 tín dụng)...',
        );
      } catch (err2) {
        if (err2 instanceof FlowRpcError) {
          throw Object.assign(
            new Error(formatFlowError(err2.status, err2.responseBody, activeModel, false)),
            { code: isAuthExpiredError(err2.status, err2.responseBody) ? 'need_login' : isQuotaError(err2.status, err2.responseBody) ? 'quota' : 'flow_error' },
          );
        }
        throw err2;
      }
    } else if (err instanceof FlowRpcError) {
      throw Object.assign(
        new Error(formatFlowError(err.status, err.responseBody, activeModel, false)),
        { code: isAuthExpiredError(err.status, err.responseBody) ? 'need_login' : isQuotaError(err.status, err.responseBody) ? 'quota' : 'flow_error' },
      );
    } else {
      throw err;
    }
  }

  const payload = rpcRes.calls.find((c) => c.rpcId === rpcRes.rpcId)?.payload;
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
    onProgress?.({
      step: 'downloading',
      message: `Cảnh ${scene.order}: Đang tải ảnh ${i + 1}/${rows.length}...`,
      imagesDone: i,
      imagesTotal: rows.length,
    });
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
    onProgress?.({
      step: 'downloading',
      message: `Cảnh ${scene.order}: Đã tải ${images.length}/${rows.length} ảnh khung hình.`,
      imagesDone: images.length,
      imagesTotal: rows.length,
    });
  }
  if (images.length === 0) throw new Error('Không tải được ảnh khung hình nào từ Google Flow.');
  return { images, notice };
}

export function buildSafeEditorialVideoPrompt(originalPrompt) {
  let clean = String(originalPrompt || '').trim();
  clean = clean.replace(/\bAUDIO\s+TRACK\b[\s\S]*$/i, '').trim();
  clean = clean
    .replace(/\b(?:with\s+)?mouths?\s+(?:tightly\s+|firmly\s+)?(?:shut(?:\s+tight)?|closed)\b/gi, '')
    .replace(/\b(?:silent|silently|muted|mute|no\s+sound\s+effects?|no\s+voices?|no\s+speech|no\s+dialogue|no\s+music|audio|sound\s+effects?)\b/gi, '')
    .replace(/\b(?:peering|looking)\s+straight\s+down\b/gi, 'observing calmly from flat ground')
    .replace(/\btilts?\s+steeply\s+downward\b/gi, 'pans gently horizontally')
    .replace(/\bleans?\s+over(?:\s+slightly)?\b/gi, 'stands peacefully')
    .replace(/\b(?:chain-link|rusted\s+fencing|dead-end\s+railing|dead-end|railing|barbed\s+wire|fencing)\b/gi, 'open scenic path')
    .replace(/\b(?:broken|stranded|unfinished)\b/gi, 'historic weathered')
    .replace(/\b(?:slap|slapping)\b/gi, 'rippling')
    .replace(/\b(?:wistful|furiously|angrily|violently|aggressively|ominous)\b/gi, 'thoughtful')
    .replace(/\b(?:blood|bleeding|weapon|weapons|gun|guns|gunshot|gunfire|knife|corpse|dead\s+body|suicide|jump|jumping|falling|fall|explosion|exploding|bomb|bombing|battle|shooting)\b/gi, 'archival detail')
    .replace(/\s+([,;:.])/g, '$1')
    .replace(/([,;:])\s*\1+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[,\s;:.]+|[,\s;:]+$/g, '')
    .trim();
  if (!clean) {
    return 'Calm eye-level horizontal slow camera pan across the sunlit 2D hand-drawn colorful comic illustration, peaceful documentary storybook atmosphere, crisp ink outlines, zero text.';
  }
  if (!clean.endsWith('.')) clean += '.';
  return `${clean} Calm eye-level horizontal slow camera pan across the sunlit 2D hand-drawn colorful comic illustration, peaceful documentary storybook atmosphere, crisp ink outlines, zero text.`;
}

export function buildSafeEditorialSceneRewrite(scene = {}, settings = {}) {
  const aspect = settings.aspectRatio === '9:16' ? '9:16' : '16:9';
  const side = scene.narratorSide === 'left' ? 'bottom-left' : 'bottom-right';
  const contextText = [scene.narrationText, scene.sceneSetting, scene.sceneAction, scene.imagePrompt]
    .filter(Boolean)
    .join(' ');

  if (/cầu|sông|교각|다리|임진|강|bridge|river|border|분단|울타리/iu.test(contextText)) {
    return {
      sceneSetting: 'Toàn cảnh bờ sông yên bình nhìn ngang từ mặt đất bằng phẳng, dãy trụ đá lịch sử cổ kính giữa dòng nước trong xanh dưới ánh nắng dịu vẽ tay truyện tranh.',
      sceneAction: `Máy quay lia ngang êm dịu dọc theo bờ sông phẳng rộng với hàng trụ cầu lịch sử phía xa; Mori đứng an toàn trên bãi cỏ bằng phẳng ở góc ${side === 'bottom-left' ? 'trái' : 'phải'} quan sát.`,
      imagePrompt: `Eye-level wide ${aspect} 2D hand-drawn colorful comic landscape illustration, bold black ink outlines and warm storybook cel shading: seen from a flat grassy riverbank looking horizontally across historic stone bridge pillars resting calmly in clear sunlit river water beneath drifting white clouds and distant green hills. Cute 3D paper-cut blue chibi mascot Mori stands safely on flat grass at the ${side} corner looking thoughtful. Warm peaceful documentary atmosphere, zero text, no speech bubbles, no watermarks.`,
      videoPrompt: `Gentle horizontal camera pan at eye level across the calm sunlit 2D hand-drawn comic riverbank and historic stone pillars in soft water ripples while cute 3D paper-cut blue chibi mascot Mori stands peacefully on flat grass at the ${side} corner, crisp ink outlines, zero text.`,
    };
  }

  if (/chiến tranh|quân|tướng|lính|trận|전쟁|군|장군|사령관|부대|작전|military|general|army|war|soldier/iu.test(contextText)) {
    return {
      sceneSetting: 'Phòng tư liệu lịch sử ấm áp vẽ tay truyện tranh với bản đồ giấy trải phẳng trên bàn gỗ, la bàn đồng và các ghim đánh dấu sắc màu.',
      sceneAction: `Máy quay trượt ngang nhẹ trên bản đồ tư liệu lịch sử trải trên bàn gỗ sáng rõ; Mori đứng bên góc ${side === 'bottom-left' ? 'trái' : 'phải'} bàn gỗ quan sát.`,
      imagePrompt: `Eye-level ${aspect} 2D hand-drawn colorful comic editorial desk scene, bold black ink outlines and warm cel shading: a detailed illustrated paper map spread flat on a warm oak study table with a brass compass, neat wooden pushpins, and stacked archival folders under soft desk-lamp light. Cute 3D paper-cut blue chibi mascot Mori stands safely beside the ${side} corner of the desk looking thoughtful. Peaceful historical documentary mood, zero text, no speech bubbles, no watermarks.`,
      videoPrompt: `Smooth slow camera glide across the colorful hand-drawn 2D comic historical paper map and brass compass on a sunlit oak table while cute 3D paper-cut blue chibi mascot Mori stands calmly at the ${side} corner, warm documentary atmosphere, crisp ink outlines, zero text.`,
    };
  }

  return {
    sceneSetting: 'Bàn biên tập tin tức truyện tranh sáng rõ vẽ tay với hồ sơ tư liệu, kính lúp và đèn bàn ấm áp.',
    sceneAction: `Máy quay lia nhẹ qua bàn hồ sơ tư liệu vẽ tay ấm áp; Mori đứng ngay ngắn ở góc ${side === 'bottom-left' ? 'trái' : 'phải'} khung hình nhìn tập trung.`,
    imagePrompt: `Eye-level ${aspect} 2D hand-drawn colorful comic newsroom desk illustration, bold black ink outlines and vibrant cel shading: neat paper folders, a brass magnifying glass, a small globe, and warm morning sunlight streaming through a window. Cute 3D paper-cut blue chibi mascot Mori stands safely at the ${side} corner looking curious. Calm editorial storytelling mood, zero text, no speech bubbles, no watermarks.`,
    videoPrompt: `Gentle smooth slow camera pan across the sunlit 2D hand-drawn comic newsroom desk with neat folders and magnifying glass while cute 3D paper-cut blue chibi mascot Mori stands calmly at the ${side} corner, crisp ink outlines, zero text.`,
  };
}

export function buildSilentFallbackVideoPrompt(originalPrompt, tier = 1) {
  if ((Number(tier) || 1) >= 2) {
    return 'Gentle slow smooth camera drift across this 2D hand-drawn colorful comic illustration, subtle warm light shimmer and soft floating dust motes, calm still tableau, crisp ink linework, zero text.';
  }
  let clean = String(originalPrompt || '').trim();
  clean = clean.replace(/\bAUDIO\s+TRACK\b[\s\S]*$/i, '').trim();
  clean = clean
    .replace(/\b(?:with\s+)?mouths?\s+(?:tightly\s+|firmly\s+)?(?:shut(?:\s+tight)?|closed)\b/gi, '')
    .replace(/\b(?:silent|silently|muted|mute|no\s+sound\s+effects?|no\s+voices?|no\s+speech|no\s+dialogue|no\s+music|audio|sound\s+effects?)\b/gi, '')
    .replace(/\bleaning\s+furiously\b/gi, 'standing steadily')
    .replace(/\b(furiously|angrily|violently|aggressively|heavily|dramatically)\b/gi, 'calmly')
    .replace(/\b(screaming|shouting|yelling|roaring|barking|snarling|glaring)\b/gi, 'standing calmly')
    .replace(/\b(slamming|pounding|thudding|banging|smashing|crashing)\b/gi, 'standing steadily')
    .replace(/\b(gunshots?|gunfire|explosions?|exploding|bombing|blasts?)\b/gi, 'soft light flash')
    .replace(/\b(sirens?|alarms?)\b/gi, 'soft indicator glow')
    .replace(/\s+([,;:.])/g, '$1')
    .replace(/([,;:])\s*\1+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[,\s;:.]+|[,\s;:]+$/g, '')
    .trim();
  if (!clean) {
    return 'Gentle slow smooth camera pan across the 2D hand-drawn comic illustration, subtle ambient lighting shift, calm still atmosphere, crisp ink outlines, zero text.';
  }
  if (!clean.endsWith('.')) clean += '.';
  return `${clean} Gentle smooth slow camera pan across the 2D hand-drawn comic illustration, subtle ambient lighting shift, calm still atmosphere, crisp ink outlines, zero text.`;
}

export async function submitVideoForScene({
  page,
  flowProjectId,
  scene,
  keyframeFilePath,
  keyframeMediaId = '',
  settings,
  signal,
  onProgress,
  hasBackgroundPolls = false,
  videoPromptOverride = '',
}) {
  const durationSec = [4, 6, 8].includes(Number(settings.clipDurationSec)) ? Number(settings.clipDurationSec) : 8;
  const outputCount = Math.min(4, Math.max(1, Number(settings.videoOutputCount) || 4));
  const subMode = settings.videoSubMode === 'ingredients' ? 'ingredients' : 'frames';

  onProgress?.({
    step: 'prepare',
    message: `Cảnh ${scene.order}: Thiết lập Video → ${subMode === 'ingredients' ? 'Thành phần' : 'Khung hình'} → ${settings.aspectRatio} → Veo 3.1 Lite → ${durationSec}s → x${outputCount}...`,
  });

  await resetFlowComposer(page, flowProjectId, signal, { hasBackgroundPolls });
  // Configure Video mode settings BEFORE attaching the start frame so toggling mode does not clear chips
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
    onProgress?.({ step: 'uploading', message: `Cảnh ${scene.order}: Đang tự động gắn ảnh khung hình làm tham chiếu...` });
    try {
      await attachImagesToFlowComposer(page, flowProjectId, [keyframeFilePath], signal, {
        preferMediaIds: keyframeMediaId ? [keyframeMediaId] : [],
      });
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
  const effectivePrompt = String(videoPromptOverride || scene.videoPrompt || '').trim();
  await typePromptIntoEditor(page, effectivePrompt, signal);
  const submitBtn = await waitForVisibleSelector(page, `${FLOW_SUBMIT_BTN}:not([disabled])`, 15_000);
  onProgress?.({ step: 'submitting', message: `Cảnh ${scene.order}: Đang gửi lệnh tạo ${outputCount} video (${cfg.selectedVideoModelLabel})...` });

  let rpcRes;
  try {
    rpcRes = await waitForFlowRpcResponse(
      page,
      flowProjectId,
      VIDEO_SUBMIT_RPCS,
      () => trustedSubmitPrompt(page, submitBtn, VIDEO_SUBMIT_RPCS, flowProjectId, signal),
      signal,
      180_000,
    );
  } catch (err) {
    if (isTransientThrottleError(err)) {
      onProgress?.({
        step: 'submitting',
        message: `Cảnh ${scene.order}: Flow đang bận do chạy nhiều cảnh song song, tự thử lại sau 14s...`,
      });
      await waitMs(14_000, signal);
      try {
        rpcRes = await waitForFlowRpcResponse(
          page,
          flowProjectId,
          VIDEO_SUBMIT_RPCS,
          () => trustedSubmitPrompt(page, submitBtn, VIDEO_SUBMIT_RPCS, flowProjectId, signal),
          signal,
          180_000,
        );
      } catch (err2) {
        if (err2 instanceof FlowRpcError) {
          const reason2 = extractErrorReason(err2.responseBody).toUpperCase();
          throw Object.assign(
            new Error(formatFlowError(err2.status, err2.responseBody, cfg.selectedVideoModelLabel, true)),
            {
              code: reason2 === 'PUBLIC_ERROR_AUDIO_FILTERED'
                ? 'audio_filtered'
                : reason2 === 'PUBLIC_ERROR_UNSAFE_GENERATION' || reason2 === 'PUBLIC_ERROR_DANGER_FILTER'
                  ? 'content_safety'
                  : isAuthExpiredError(err2.status, err2.responseBody)
                    ? 'need_login'
                    : isQuotaError(err2.status, err2.responseBody)
                      ? 'quota'
                      : 'flow_error',
              failureReason: reason2 || '',
            },
          );
        }
        throw err2;
      }
    } else if (err instanceof FlowRpcError) {
      const reason = extractErrorReason(err.responseBody).toUpperCase();
      throw Object.assign(
        new Error(formatFlowError(err.status, err.responseBody, cfg.selectedVideoModelLabel, true)),
        {
          code: reason === 'PUBLIC_ERROR_AUDIO_FILTERED'
            ? 'audio_filtered'
            : reason === 'PUBLIC_ERROR_UNSAFE_GENERATION' || reason === 'PUBLIC_ERROR_DANGER_FILTER'
              ? 'content_safety'
              : isAuthExpiredError(err.status, err.responseBody)
                ? 'need_login'
                : isQuotaError(err.status, err.responseBody)
                  ? 'quota'
                  : 'flow_error',
          failureReason: reason || '',
        },
      );
    } else {
      throw err;
    }
  }

  const payload = rpcRes.calls.find((c) => c.rpcId === rpcRes.rpcId)?.payload;
  const generations = extractAllVideoGenerations(payload, flowProjectId);
  if (generations.length === 0) throw new Error(`Không lấy được mã video từ phản hồi ${rpcRes.rpcId}.`);

  return {
    generations,
    selectedVideoModelLabel: cfg.selectedVideoModelLabel,
    notice,
    durationSec,
  };
}

export async function pollVideoGenerationsForScene({
  page,
  scene,
  generations,
  selectedVideoModelLabel,
  durationSec,
  outputDir,
  signal,
  onProgress,
  onVideoReady,
}) {
  fs.mkdirSync(outputDir, { recursive: true });
  const pending = generations.map((g, i) => ({
    ...g,
    variantIndex: i + 1,
    done: false,
    failed: false,
    detailAttempts: 0,
  }));
  const completed = [];
  const maxPolls = 50;

  for (let attempt = 1; attempt <= maxPolls; attempt++) {
    const remaining = pending.filter((p) => !p.done && !p.failed);
    if (remaining.length === 0) break;

    onProgress?.({
      step: 'polling',
      message: `Cảnh ${scene.order}: Flow đang render ${remaining.length}/${pending.length} video (lần ${attempt}/${maxPolls})...`,
      progress: Math.min(95, Math.round((attempt / maxPolls) * 55) + Math.round((completed.length / pending.length) * 45)),
      clipsDone: completed.length,
      clipsTotal: pending.length,
    });

    await waitMs(8000, signal);

    for (const item of remaining) {
      checkAbort(signal);
      try {
        const status = await checkFlowVideoStatus({ page, projectId: item.projectId, mediaId: item.mediaId, signal });
        if (status.state === 'failed') {
          item.failureReason = status.failureReason || '';
          if (status.failureReason === 'PUBLIC_ERROR_AUDIO_FILTERED') {
            // Best-effort check: sometimes Google Flow still exposes a playable video URL without blocked audio
            const targetProjectId = status.projectId || item.projectId;
            const targetMediaId = status.mediaId || item.mediaId;
            let rescuedBuf = null;
            let rescuedDetail = null;
            try {
              rescuedDetail = await fetchFlowAssetDetail({
                page,
                projectId: targetProjectId,
                mediaId: targetMediaId,
                signal,
                isVideo: true,
              });
              const rescuedUrls = [...new Set([
                rescuedDetail?.videoUrl,
                ...(rescuedDetail?.candidateVideoUrls || []),
                rescuedDetail?.redirectVideoUrl,
              ].filter(Boolean))];
              for (const url of rescuedUrls) {
                try {
                  rescuedBuf = await downloadMediaBufferFromFlowPage(page, url, signal, { minBytes: 4096 });
                  break;
                } catch (dlErr) {
                  if (dlErr?.name === 'AbortError') throw dlErr;
                }
              }
            } catch (rescueErr) {
              if (rescueErr?.name === 'AbortError') throw rescueErr;
            }
            if (rescuedBuf) {
              const filename = `scene_${scene.order}_v${item.variantIndex}_${Date.now()}_${crypto.randomUUID().slice(0, 4)}.mp4`;
              const destPath = path.join(outputDir, filename);
              writeBufferAtomically(destPath, rescuedBuf);
              const info = await probeMedia(destPath, signal).catch(() => ({ duration: durationSec, width: 0, height: 0 }));
              const record = {
                id: `vid_${crypto.randomUUID().slice(0, 8)}`,
                filename,
                filePath: destPath,
                mediaId: rescuedDetail?.mediaId || targetMediaId,
                flowProjectId: rescuedDetail?.projectId || targetProjectId,
                variantIndex: item.variantIndex,
                modelLabel: selectedVideoModelLabel,
                durationSec: Math.round((info.duration || durationSec) * 100) / 100,
                width: info.width || 0,
                height: info.height || 0,
                size: rescuedBuf.length,
                silentFallback: true,
                createdAt: new Date().toISOString(),
              };
              item.done = true;
              completed.push(record);
              await onVideoReady?.(record);
              continue;
            }
          }
          item.failed = true;
          item.error = status.failureReason
            ? formatFlowError(400, JSON.stringify({ error: { details: [{ reason: status.failureReason }] } }), selectedVideoModelLabel, true)
            : 'Veo 3 báo render video thất bại.';
          continue;
        }
        if (status.state === 'success') {
          const targetProjectId = status.projectId || item.projectId;
          const targetMediaId = status.mediaId || item.mediaId;

          let buf = null;
          let detail = null;
          for (let dTry = 1; dTry <= 6 && !buf; dTry++) {
            checkAbort(signal);
            detail = await fetchFlowAssetDetail({
              page,
              projectId: targetProjectId,
              mediaId: targetMediaId,
              signal,
              isVideo: true,
            });
            const urlCandidates = [
              detail.videoUrl,
              ...(detail.candidateVideoUrls || []),
              detail.redirectVideoUrl,
            ].filter(Boolean);
            const uniqueUrls = [...new Set(urlCandidates)];

            for (const url of uniqueUrls) {
              try {
                buf = await downloadMediaBufferFromFlowPage(page, url, signal, { minBytes: 4096 });
                break;
              } catch (dlErr) {
                if (dlErr?.name === 'AbortError') throw dlErr;
              }
            }
            if (!buf && dTry < 6) await waitMs(2500, signal);
          }

          if (!buf) {
            item.detailAttempts += 1;
            if (item.detailAttempts >= 3) {
              item.failed = true;
              item.error = 'Video đã xong trên Flow nhưng không tải được file MP4.';
            }
            continue;
          }

          const filename = `scene_${scene.order}_v${item.variantIndex}_${Date.now()}_${crypto.randomUUID().slice(0, 4)}.mp4`;
          const destPath = path.join(outputDir, filename);
          writeBufferAtomically(destPath, buf);
          const info = await probeMedia(destPath, signal).catch(() => ({ duration: durationSec, width: 0, height: 0 }));

          const record = {
            id: `vid_${crypto.randomUUID().slice(0, 8)}`,
            filename,
            filePath: destPath,
            mediaId: detail?.mediaId || targetMediaId,
            flowProjectId: detail?.projectId || targetProjectId,
            variantIndex: item.variantIndex,
            modelLabel: selectedVideoModelLabel,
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
    const errMsg = pending.find((p) => p.error)?.error || 'Hết thời gian chờ Google Flow render video ngắn.';
    const err = new Error(errMsg);
    if (pending.some((p) => p.failureReason === 'PUBLIC_ERROR_AUDIO_FILTERED')) {
      err.code = 'audio_filtered';
      err.failureReason = 'PUBLIC_ERROR_AUDIO_FILTERED';
    } else {
      const safetyItem = pending.find(
        (p) => p.failureReason === 'PUBLIC_ERROR_UNSAFE_GENERATION' || p.failureReason === 'PUBLIC_ERROR_DANGER_FILTER',
      );
      if (safetyItem) {
        err.code = 'content_safety';
        err.failureReason = safetyItem.failureReason;
      }
    }
    throw err;
  }
  return { videos: completed };
}

export async function generateVideosForScene({
  page,
  flowProjectId,
  scene,
  keyframeFilePath,
  keyframeMediaId = '',
  settings,
  outputDir,
  signal,
  onProgress,
  onVideoReady,
}) {
  const submitted = await submitVideoForScene({
    page,
    flowProjectId,
    scene,
    keyframeFilePath,
    keyframeMediaId,
    settings,
    signal,
    onProgress,
  });
  const polled = await pollVideoGenerationsForScene({
    page,
    scene,
    generations: submitted.generations,
    selectedVideoModelLabel: submitted.selectedVideoModelLabel,
    durationSec: submitted.durationSec,
    outputDir,
    signal,
    onProgress,
    onVideoReady,
  });
  return { videos: polled.videos, notice: submitted.notice };
}
