/**
 * 「不再提示」状态机（纯逻辑，无 IO / 无浏览器依赖，可单测）
 *
 * 语义（用户 2026-11-21 定稿）：
 * - 勾选框默认不勾；**勾选 + 确认** → 落永久标记（账号级 + 本地镜像）；
 * - **未勾选 + 确认** → 只在当前会话内抑制，不写任何持久化标记；
 * - 会话抑制活在内存里：页面刷新 / 应用重启即失效（=「本次会话」）。
 *
 * IO 由 `deps` 注入：本地镜像读写 + 远端推送（`core/uiHints.ts` 负责用真实依赖装配）。
 */

export interface UiHintsDeps {
  /** 读本地镜像（无键 → null） */
  readLocal: (key: string) => string | null;
  /** 写本地镜像（存储不可用时静默） */
  writeLocal: (key: string, value: string) => void;
  /** 推送账号级标记（失败静默：本地镜像已是真相） */
  pushRemote: (patch: Record<string, boolean>) => Promise<unknown>;
}

export interface UiHints {
  /** 提示键 → 本地镜像键的映射（除会话内存外，读写的唯一来源） */
  localKeys: Record<string, string>;
  /** 该提示是否已抑制（本会话已确认 或 已落永久标记）。 */
  isDismissed: (key: string) => boolean;
  /** 未勾选确认：只在当前会话内抑制（不落任何持久化标记）。 */
  ackForSession: (key: string) => void;
  /** 勾选确认：本地镜像 + 账号级双写（推送失败静默）。 */
  dismissForever: (key: string) => void;
  /** 远端标记 → 覆盖本地镜像（只把 true 写进镜像，不反向推送）。 */
  applyRemote: (remote: Record<string, boolean>) => void;
}

export function createUiHints(deps: UiHintsDeps, localKeys: Record<string, string>): UiHints {
  /** 本会话内已确认的提示键（未勾选也抑制；只活在内存）。 */
  const sessionAcked = new Set<string>();

  return {
    localKeys,

    isDismissed(key: string): boolean {
      if (sessionAcked.has(key)) return true;
      const localKey = localKeys[key];
      return localKey ? deps.readLocal(localKey) === '1' : false;
    },

    ackForSession(key: string): void {
      sessionAcked.add(key);
    },

    dismissForever(key: string): void {
      sessionAcked.add(key);
      const localKey = localKeys[key];
      if (localKey) deps.writeLocal(localKey, '1');
      void deps.pushRemote({ [key]: true }).catch(() => {
        // 未登录 / 离线：本次已抑制；下次 boot 拉取兜底对齐（不再重复打扰）
      });
    },

    applyRemote(remote: Record<string, boolean>): void {
      for (const [key, localKey] of Object.entries(localKeys)) {
        if (remote?.[key] === true) deps.writeLocal(localKey, '1');
      }
    },
  };
}
