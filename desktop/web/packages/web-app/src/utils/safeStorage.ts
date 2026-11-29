/**
 * localStorage 安全包装（隐私模式/禁存储容错）
 *
 * 浏览器隐私模式或禁用站点数据时，localStorage 的 setItem/removeItem 会直接抛
 * SecurityError/QuotaExceededError，裸写会中断登录、切主题、存队伍等主流程。
 * 此处统一 try-catch 包装：失败静默降级（console.debug 记录），调用方主流程照常，
 * 数据仅在内存态生效（刷新后丢失，属隐私模式的可接受降级）。
 *
 * 先例：App.tsx tester 一次性标记 try-catch（「存储不可用」注释）、
 * authStore.resolveTester、EditProfilePage.loadPrivacySettings。
 *
 * ✅ 符合 L1-002（DOM/平台能力收敛于 utils 层）
 */

/** 读 localStorage（存储不可用/键不存在 → null） */
export function safeGetItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch (e) {
    console.debug('[safeStorage] 存储不可用，读取降级为 null:', key, e);
    return null;
  }
}

/** 写 localStorage（存储不可用 → 静默跳过，仅内存态生效） */
export function safeSetItem(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch (e) {
    console.debug('[safeStorage] 存储不可用，写入跳过（仅内存生效）:', key, e);
  }
}

/** 删 localStorage（存储不可用 → 静默跳过） */
export function safeRemoveItem(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch (e) {
    console.debug('[safeStorage] 存储不可用，删除跳过:', key, e);
  }
}

/** 命名空间形式（与上三函数等价，调用点按可读性自选） */
export const safeStorage = { getItem: safeGetItem, setItem: safeSetItem, removeItem: safeRemoveItem };

