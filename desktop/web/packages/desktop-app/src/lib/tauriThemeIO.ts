/**
 * Windows（Tauri）主题文件 IO —— 系统「打开 / 另存为」对话框（ADR-274 A13）
 *
 * 与 Web 的差别：
 *  - Web：`<input type=file>` + Blob 下载（文件落到浏览器下载目录，用户不能选路径）
 *  - Windows：`plugin-dialog` 选路径 + `theme_read_file/theme_write_file` 命令读写（真正的「另存为」）
 *
 * 注入方式：桌面壳启动时 `installTauriThemeIO()`，由 web-app 的 `getThemeFileIO()` 取用。
 * 非 Tauri 环境（浏览器直开桌面 dev server）自动跳过，回落 Web 实现。
 *
 * ✅ 符合 L1-013（文件 IO 在 Rust 命令里，前端不直接碰 FS）
 */
import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { setThemeFileIO, type ThemeFileIO } from '@web/services/themeFileIO';

/** 单文件上限（与 Web/Android 一致的 64KB 量级；读侧留余量） */
const MAX_BYTES = 128 * 1024;

const tauriThemeFileIO: ThemeFileIO = {
  async pickText() {
    const picked = await open({
      multiple: false,
      directory: false,
      filters: [{ name: 'Loy Theme', extensions: ['loytheme', 'json'] }],
    });
    if (typeof picked !== 'string') return null;
    try {
      const text = await invoke<string>('theme_read_file', { path: picked });
      return { text };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  },

  async saveText(fileName: string, text: string) {
    if (text.length > MAX_BYTES) return { ok: false, error: '内容过大' };
    const path = await save({
      defaultPath: fileName,
      filters: [{ name: 'Loy Theme', extensions: ['loytheme'] }],
    });
    if (!path) return { ok: false, canceled: true };
    try {
      await invoke('theme_write_file', { path, contents: text });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  },
};

/** 桌面壳启动时调用一次；非 Tauri 环境为空操作。 */
export function installTauriThemeIO(): void {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (!isTauri) return;
  setThemeFileIO(tauriThemeFileIO);
}
