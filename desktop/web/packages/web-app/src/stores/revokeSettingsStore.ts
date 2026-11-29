/**
 * 细粒度撤回开关（合规清单 §3.2 / ADR-028，migration035 合规配套）
 *
 * 契约：与 Android SettingsDataStore 对齐（remember_password /
 * feedback_screenshot），置于「隐私设置」区块，供用户在注册后按功能/数据类别
 * 单独撤回（与注销入口分开）。
 *
 * Web 特化说明：Android 另有「样本贡献 / 推送标识」两个开关（原生样本管线专用），
 * Web 无对应管线，故不提供——本 store 仅保留 Web 上有实际撤回行为的两个开关。
 *
 * 默认值语义（2026-08-24 修订，对齐 Android SettingsDataStore）：
 * - 记住密码 / 反馈截图上送：默认 false（首启同意弹窗已移除，同意内容仅保留在
 *   《用户协议》《隐私政策》文档 + 注册页双勾选单独同意；不再跟随首启整档同意）。
 *
 * 撤回行为（Web 特化）：
 * - 记住密码关闭 → 由 SettingsPage 清除 [REMEMBERED_CREDENTIALS_KEY]（仅存用户名，密码从不落盘）；
 * - 反馈/截图上送关闭 → FeedbackPage 不再附带/上传截图（A6/A7 停收集）。
 *
 * ✅ 符合 L1-014（状态提升全局容器）、L1-005（UI 经状态容器取数）、L2-011（key 单一来源）
 */
import { create } from 'zustand';

/** 记住密码存储 key（Web localStorage 仅存用户名；单一来源，LoginPage 复用） */
export const REMEMBERED_CREDENTIALS_KEY = 'remembered_credentials';

/** 细粒度撤回开关缓存 key（Web 特化，与 Android DataStore 语义对齐） */
const REVOKE_SETTINGS_KEY = 'loy_web_revoke_settings';

interface CacheShape {
  rememberPassword: boolean;
  feedbackScreenshot: boolean;
}

/** 无缓存时的默认值（均为 false：可选同意项默认关闭） */
function defaultValues(): CacheShape {
  return {
    rememberPassword: false,
    feedbackScreenshot: false,
  };
}

function loadCache(): CacheShape {
  try {
    const raw = localStorage.getItem(REVOKE_SETTINGS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<CacheShape>;
      return {
        rememberPassword: !!p.rememberPassword,
        feedbackScreenshot: !!p.feedbackScreenshot,
      };
    }
  } catch {
    // localStorage 不可用/损坏时按默认值处理
  }
  return defaultValues();
}

function saveCache(state: CacheShape): void {
  try {
    localStorage.setItem(REVOKE_SETTINGS_KEY, JSON.stringify(state));
  } catch {
    // 忽略写入失败（隐私浏览模式下不阻塞使用）
  }
}

export interface RevokeSettingsState {
  rememberPassword: boolean;
  feedbackScreenshot: boolean;
  /** 启动时从 localStorage 读取 */
  init: () => void;
  setRememberPassword: (v: boolean) => void;
  setFeedbackScreenshot: (v: boolean) => void;
}

export const useRevokeSettingsStore = create<RevokeSettingsState>((set) => ({
  rememberPassword: false,
  feedbackScreenshot: false,

  init: () => set(loadCache()),

  setRememberPassword: (v) =>
    set((s) => {
      const next = { ...s, rememberPassword: v };
      saveCache(next);
      return next;
    }),

  setFeedbackScreenshot: (v) =>
    set((s) => {
      const next = { ...s, feedbackScreenshot: v };
      saveCache(next);
      return next;
    }),
}));
