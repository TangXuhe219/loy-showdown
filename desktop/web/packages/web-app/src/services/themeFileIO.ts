/**
 * 主题文件 IO 抽象（ADR-274 A13）
 *
 * 为什么需要抽象：Web 用 `<input type=file>` + Blob 下载；Windows（Tauri）应走**系统「另存为」
 * 对话框**并把内容写盘。两套实现不能混进同一份页面代码：web-app 不得 import Tauri API
 * （web 构建打包会炸，且违反 L1-013「IO 收敛壳层」）。
 *
 * 机制：web-app 只用本文件暴露的 `ThemeFileIO` 接口；桌面壳在启动时通过
 * `setThemeFileIO(...)` 注入 Tauri 实现（见 desktop-app `lib/tauriThemeIO.ts`）。
 * 未注入时回落 Web 实现 —— 行为与改造前一致。
 */
import { MAX_PACK_BYTES } from '@loyshowdown/shared-ui';

export type PickResult = { text: string } | { error: string } | null;

export interface SaveResult {
  ok: boolean;
  canceled?: boolean;
  error?: string;
}

export interface ThemeFileIO {
  /** 让用户选一个主题文件并读取文本；null = 用户取消。 */
  pickText(): Promise<PickResult>;
  /** 让用户选保存位置并写入；canceled = 用户取消。 */
  saveText(fileName: string, text: string): Promise<SaveResult>;
}

/** 导入前的字节闸（读入内存前先看 size，避免把超大文件读进来） */
export const MAX_IMPORT_BYTES = 96 * 1024;

let injected: ThemeFileIO | null = null;

/** 桌面壳注入平台实现（传 null 恢复默认）。 */
export function setThemeFileIO(io: ThemeFileIO | null): void {
  injected = io;
}

/** 当前生效实现（未注入 = Web 默认）。 */
export function getThemeFileIO(): ThemeFileIO {
  return injected ?? webThemeFileIO;
}

/** Web 默认实现：动态 `<input type=file>` + Blob 下载。 */
export const webThemeFileIO: ThemeFileIO = {
  pickText(): Promise<PickResult> {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.loytheme,application/json';
      input.style.display = 'none';
      input.addEventListener('change', () => {
        const file = input.files?.[0];
        input.remove();
        if (!file) {
          resolve(null);
          return;
        }
        if (file.size > MAX_IMPORT_BYTES) {
          resolve({ error: `文件过大：${Math.round(file.size / 1024)}KB` });
          return;
        }
        file
          .text()
          .then((text) => resolve({ text }))
          .catch(() => resolve({ error: '读取文件失败' }));
      });
      // 用户按取消时不会触发 change；用 focus 回焦兜底（避免 Promise 永挂）
      const onFocus = (): void => {
        window.removeEventListener('focus', onFocus);
        setTimeout(() => {
          if (!input.isConnected) return;
          input.remove();
          resolve(null);
        }, 600);
      };
      window.addEventListener('focus', onFocus, { once: true });
      document.body.appendChild(input);
      input.click();
    });
  },

  async saveText(fileName: string, text: string): Promise<SaveResult> {
    try {
      if (text.length > MAX_PACK_BYTES * 2) return { ok: false, error: '内容过大' };
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : '导出失败' };
    }
  },
};
