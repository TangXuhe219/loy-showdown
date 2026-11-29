// @theme-fixed: 剪贴板降级 HTML 的 var() 兜底值（仅令牌 CSS 缺失时生效，非主题色违规）
/**
 * Web 剪贴板工具（三层降级）
 *
 * 遵循 ADR-Web-014：Web 剪贴板读写容错。
 * 提供复制和读取的降级方案，确保在 HTTPS/HTTP 下均正常工作。
 *
 * ✅ 符合 L1-002（DOM 操作收敛于 utils 层）
 * ✅ 符合 L2-011（抽离公共能力，禁止重复实现）
 * ✅ 符合 ADR-Web-014
 */

import i18n from '../i18n';

// ── 复制 ──

/** 复制文本到剪贴板（三层降级） */
export async function copyToClipboard(text: string): Promise<boolean> {
  // 第一层：navigator.clipboard.writeText（需安全上下文 + 用户手势）
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 第二层：execCommand('copy') 回退
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const success = document.execCommand('copy');
      document.body.removeChild(textarea);
      if (success) return true;
    } catch { /* 忽略 */ }

    // 第三层：手动复制对话框
    showManualCopyDialog(text);
    return false;
  }
}

/** 显示手动复制对话框 */
function showManualCopyDialog(text: string): void {
  // 创建模态遮罩
  const overlay = document.createElement('div');
  overlay.style.cssText = `
    position: fixed; top: 0; left: 0; right: 0; bottom: 0;
    background: rgba(0,0,0,0.5); display: flex;
    align-items: center; justify-content: center; z-index: 9999;
  `;

  // 会话AZ：文案迁 i18n、配色迁主题 CSS 变量（原硬编码中文+浅色静态值在暗色下刺眼；
  // 裸 DOM 对话框脱离 React，直接消费 index.html :root/[data-theme=dark] 变量随主题切换）。
  // textarea 内容改属性赋值（原 ${text} 直插 innerHTML，剪贴板文本含 HTML 时有注入面）。
  const dialog = document.createElement('div');
  dialog.style.cssText = `
    background: var(--loy-surface, #ffffff); border-radius: 12px; padding: 24px;
    max-width: 480px; width: 90%; box-shadow: 0 8px 32px rgba(0,0,0,0.2);
  `;

  dialog.innerHTML = `
    <h3 style="margin: 0 0 12px; font-size: 16px; color: var(--loy-text, #1a1a1a);">
      ${i18n.t('common_clipboard_copy_manual_title')}
    </h3>
    <p style="margin: 0 0 16px; font-size: 14px; color: var(--loy-text-2, #666);">
      ${i18n.t('common_clipboard_copy_manual_desc')}
    </p>
    <textarea
      readonly
      style="
        width: 100%; height: 80px; padding: 8px; border: 1px solid var(--loy-border, #e0e0e0);
        border-radius: 8px; font-size: 14px; resize: none; margin-bottom: 16px;
        box-sizing: border-box; background: var(--loy-surface-2, transparent); color: var(--loy-text, #1a1a1a);
      "
    ></textarea>
    <button
      style="
        width: 100%; padding: 10px; background: var(--loy-primary, #007AFF); color: #fff;
        border: none; border-radius: 8px; font-size: 14px; cursor: pointer;
      "
    >${i18n.t('close')}</button>
  `;

  const closeBtn = dialog.querySelector('button')!;
  closeBtn.onclick = () => document.body.removeChild(overlay);

  overlay.appendChild(dialog);
  document.body.appendChild(overlay);

  // 自动选中文本
  const textarea = dialog.querySelector('textarea')!;
  textarea.value = text;
  textarea.focus();
  textarea.select();
}

// ── 读取 ──

/** 从剪贴板读取文本（双层降级） */
export async function readFromClipboard(): Promise<string | null> {
  // 第一层：navigator.clipboard.readText
  try {
    const text = await navigator.clipboard.readText();
    return text || null;
  } catch {
    // 第二层：手动粘贴对话框
    return showManualPasteDialog();
  }
}

/** 显示手动粘贴对话框，返回粘贴的文本或 null（取消） */
function showManualPasteDialog(): Promise<string | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.style.cssText = `
      position: fixed; top: 0; left: 0; right: 0; bottom: 0;
      background: rgba(0,0,0,0.5); display: flex;
      align-items: center; justify-content: center; z-index: 9999;
    `;

    const dialog = document.createElement('div');
    dialog.style.cssText = `
      background: var(--loy-surface, #ffffff); border-radius: 12px; padding: 24px;
      max-width: 480px; width: 90%; box-shadow: 0 8px 32px rgba(0,0,0,0.2);
    `;

    dialog.innerHTML = `
      <h3 style="margin: 0 0 12px; font-size: 16px; color: var(--loy-text, #1a1a1a);">
        ${i18n.t('common_clipboard_paste_title')}
      </h3>
      <p style="margin: 0 0 16px; font-size: 14px; color: var(--loy-text-2, #666);">
        ${i18n.t('common_clipboard_paste_desc')}
      </p>
      <textarea
        style="
          width: 100%; height: 80px; padding: 8px; border: 1px solid var(--loy-border, #e0e0e0);
          border-radius: 8px; font-size: 14px; resize: none; margin-bottom: 16px;
          box-sizing: border-box; background: var(--loy-surface-2, transparent); color: var(--loy-text, #1a1a1a);
        "
      ></textarea>
      <div style="display: flex; gap: 8px;">
        <button
          class="cancel-btn"
          style="
            flex: 1; padding: 10px; background: var(--loy-surface-2, #f5f5f5); color: var(--loy-text, #1a1a1a);
            border: 1px solid var(--loy-border, #e0e0e0); border-radius: 8px; font-size: 14px; cursor: pointer;
          "
        >${i18n.t('cancel')}</button>
        <button
          class="confirm-btn"
          style="
            flex: 1; padding: 10px; background: var(--loy-primary, #007AFF); color: #fff;
            border: none; border-radius: 8px; font-size: 14px; cursor: pointer;
          "
        >${i18n.t('confirm')}</button>
      </div>
    `;

    const textarea = dialog.querySelector('textarea')!;
    textarea.focus();

    dialog.querySelector('.cancel-btn')!.addEventListener('click', () => {
      document.body.removeChild(overlay);
      resolve(null);
    });

    dialog.querySelector('.confirm-btn')!.addEventListener('click', () => {
      document.body.removeChild(overlay);
      resolve(textarea.value || null);
    });

    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
  });
}