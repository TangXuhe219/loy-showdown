/**
 * 技能面写回重试判定（ADR-459 P0-2 · 纯函数）。
 *
 * 背景：旧实现「同签名第二次到达直接 return」⇒ 写入被引擎侧丢弃/回灌时整局无恢复通道。
 * 现在同签名但引擎面仍未落地时按间隔重试；本函数只回答「这一拍要不要再写一次」，
 * 时间与签名由调用方提供（可单测，不依赖 Date.now）。
 */

/** 同签名写回的最小重试间隔（2s tick 上避免逐拍重写；写回幂等）。 */
export const SKILL_RESTORE_RETRY_MS = 3_000;

/**
 * @param sig       本次目标面的签名（宠名|来源|排序后面）
 * @param lastSig   上次成功写回的签名（'' = 本局尚未写回）
 * @param lastAtMs  上次成功写回的时刻（ms；0 = 尚未写回）
 * @param nowMs     当前时刻（ms）
 * @param retryMs   同签名重试间隔（默认 {@link SKILL_RESTORE_RETRY_MS}）
 *
 * - 签名变化 ⇒ 立即写（新面必须落地）；
 * - 同签名且未到间隔 ⇒ 不写（防逐拍刷屏；等引擎面生效）；
 * - 同签名且到间隔 ⇒ 重写一次（写入失败/被回灌时的唯一恢复通道）；
 * - 时钟回拨（now < lastAt）⇒ 按未到间隔处理（不因时钟跳变刷写）。
 */
export function shouldAttemptSkillWriteback(
  sig: string,
  lastSig: string,
  lastAtMs: number,
  nowMs: number,
  retryMs: number = SKILL_RESTORE_RETRY_MS,
): boolean {
  if (sig !== lastSig) return true;
  return nowMs - lastAtMs >= retryMs;
}
