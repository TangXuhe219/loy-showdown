/**
 * 底部导航「滚动方向驱动自动隐藏」判定核心（**纯逻辑，零 React / DOM 依赖**）—— ADR-051。
 *
 * 从 `useAutoHideBottomNav` 抽出，理由与本项目既有约定一致（对齐 `core/speedCompareCore.ts`）：
 * 判定逻辑可脱离浏览器独立单测（L2-004），React hook 只负责「把滚动事件喂进来 / 把结果写进 store」。
 *
 * **方向口径（内容 / 滚动语义，与 Android 侧同构）**：
 *   - **内容前进**（往下读，`scrollTop` 增加；等价手指**上滑**）→ **隐藏**
 *   - **内容回看**（往上回翻，`scrollTop` 减少；等价手指**下滑**）→ **显示**
 * 论证见 ADR-051 §二。**禁止**在本文件之外另立方向语义。
 *
 * 显示侧补充规则（ADR-051 AD-6，仅方向正确不够）：方向迟滞 / 首次隐藏门槛 / 到顶必显 /
 * 不足一屏不隐藏。**不做**「停止滚动 N 秒后自动复现」——那会在「滚动→停下阅读」最高频路径上
 * 抵消全部空间收益。
 */

/** 同向累计切换阈值（**行为参数**，非视觉令牌；与 Android 侧同值，ADR-051 §3.2）。 */
export const HYSTERESIS_PX = 24;

/** 首次隐藏所需净前进量（行为参数；与 Android 侧同值，ADR-051 §3.2）。 */
export const FIRST_HIDE_PX = 56;

export interface BottomNavHideTracker {
  readonly hidden: boolean;
  /** 复位为显示态（路由切换 / 关闭沉浸模式 / 换滚动容器）。 */
  reset(): void;
  /**
   * 喂入一次滚动采样。
   *
   * @param key 滚动容器标识（同一容器同一引用；换容器即视为换上下文并复位累计量）
   * @param scrollTop 当前滚动位置
   * @param clientHeight 当前可视高度
   * @param scrollable 是否确有可滚动空间（`scrollHeight > clientHeight`）
   */
  push(key: unknown, scrollTop: number, clientHeight: number, scrollable: boolean): void;
}

/**
 * 创建判定器。`onChange` 仅在**结果变化**时回调（避免每帧写 store 触发无谓渲染）。
 */
export function createBottomNavHideTracker(
  onChange: (hidden: boolean) => void,
): BottomNavHideTracker {
  let activeKey: unknown = null;
  let lastY = 0;
  let lastClientHeight = 0;
  let netForward = 0;
  let dirAccum = 0;
  let hidden = false;

  const emit = (next: boolean) => {
    if (next === hidden) return;
    hidden = next;
    onChange(next);
  };

  return {
    get hidden() {
      return hidden;
    },

    reset() {
      activeKey = null;
      lastY = 0;
      lastClientHeight = 0;
      netForward = 0;
      dirAccum = 0;
      emit(false);
    },

    push(key, scrollTop, clientHeight, scrollable) {
      // 不足一屏：无滚动空间可省，隐藏只有损失（ADR-051 AD-6）
      if (!scrollable) return;

      if (key !== activeKey) {
        // 换滚动容器 = 换上下文，全部累计量复位（尚未前进 → 显示态）
        activeKey = key;
        lastY = scrollTop;
        lastClientHeight = clientHeight;
        netForward = 0;
        dirAccum = 0;
        emit(false);
        return;
      }

      if (clientHeight !== lastClientHeight) {
        // 容器高度变化引发的 scrollTop 夹取**不是**用户滚动：底栏自身收敛会改 <main> 高度，
        // 在页面底部会把 scrollTop 夹小并伪造出「回看」增量，从而与隐藏动作形成自激振荡。
        // 移动端软键盘 / 地址栏伸缩同理。此类采样只更新基线，不参与方向判定。
        lastClientHeight = clientHeight;
        lastY = scrollTop;
        return;
      }

      const delta = scrollTop - lastY;
      lastY = scrollTop;
      if (delta === 0) return;

      if (delta > 0) {
        // 内容前进（手指上滑）→ 隐藏
        dirAccum = dirAccum > 0 ? dirAccum + delta : delta;
        netForward += delta;
        if (dirAccum >= HYSTERESIS_PX && netForward > FIRST_HIDE_PX) emit(true);
      } else {
        // 内容回看（手指下滑）→ 显示
        dirAccum = dirAccum < 0 ? dirAccum + delta : delta;
        netForward = Math.max(0, netForward + delta);
        if (dirAccum <= -HYSTERESIS_PX) emit(false);
        // 到顶必显：净前进量归零说明已回到起点
        if (netForward === 0) emit(false);
      }
    },
  };
}
