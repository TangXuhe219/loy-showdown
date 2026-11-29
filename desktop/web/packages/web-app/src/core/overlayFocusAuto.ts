/**
 * 推断页「视角自动跟随」开关（2026-11-26 用户口径）——Web / Windows **单一共享实现**（L1-016）。
 *
 * ## 语义（用户原话）
 *
 * 「如果回合推进了，视角会自动切，可以在设置开启或关闭视角自动，默认是开启的」：
 * - **开（默认）**：任一侧换上/换下精灵 ⇒ 推断页的选中视角自动回到该侧**场上**精灵
 *   （两侧钉选一并解除，与 2026-11-24「场上凡有精灵切换都默认换到场上」同口径）；
 * - **关**：保持用户点选的精灵；只有当**被点选的那只阵亡/不在场**时才回到场上。
 *
 * ## 存储
 *
 * localStorage 键 `assistant_overlay_focus_auto`：`'0'` = 关；缺省 / 其它 = 开
 * （默认开，无需迁移）。设置项在应用设置页「悬浮助手」区；主窗随战斗状态 DTO 下发
 * （`focusAutoFollow`），浮窗只消费——浮窗是独立 WebView2 profile，不直接读主窗 localStorage。
 *
 * ✅ 符合 L1-016（单点）/ L1-019（缺省=开，不猜其它值）
 */

const FOCUS_AUTO_KEY = 'assistant_overlay_focus_auto';

/** 读设置（缺省 / 存储不可用 ⇒ 开）。 */
export function readFocusAutoFollow(): boolean {
  try {
    return localStorage.getItem(FOCUS_AUTO_KEY) !== '0';
  } catch {
    return true;
  }
}

/** 写设置（存储不可用静默；内存态由调用方持有）。 */
export function writeFocusAutoFollow(on: boolean): void {
  try {
    localStorage.setItem(FOCUS_AUTO_KEY, on ? '1' : '0');
  } catch {
    /* 存储不可用：本次运行内由调用方 state 生效 */
  }
}
