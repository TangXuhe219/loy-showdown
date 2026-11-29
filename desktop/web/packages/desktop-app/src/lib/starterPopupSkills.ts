/**
 * 悬浮助手 · 首发弹窗读取结果共享存储（ADR-086 B2，2026-10-05）。
 *
 * 独立小模块（F10）：`assistantStarterInspect`（生产者，长按弹窗读取 4 技能名）与
 * `assistantAutoPoller`（消费者，引擎播种时以弹窗真值覆盖我方槽技能）之间的数据缝。
 * 放独立文件而非互相 import——两端都是大模块，直接互拉会造循环依赖。
 *
 * 键 = 我方槽位号 0..5（与 autoRosters.my 槽序同空间）；值 = OCR 出的技能名原文数组
 * （归一化/名→id 解析在消费端经 catalogNameKey + skillIdByName 完成，与既有技能链同口径）。
 *
 * 生命周期：随助手会话复位清空（poller 复位路径调用 `clearStarterPopupSkillNames`）——
 * 弹窗真值是「本局首发阵容」的观测，跨局必须失效（随机宠每局重掷，L1-019 禁陈旧真值复用）。
 */

const skillNamesBySlot = new Map<number, string[]>();

/** 弹窗读取链写入（整批覆盖；空结果不覆盖已有值）。 */
export function setStarterPopupSkillNames(map: Map<number, string[]>): void {
  skillNamesBySlot.clear();
  map.forEach((v, k) => {
    if (v.length > 0) skillNamesBySlot.set(k, [...v]);
  });
}

/** 引擎播种读取（返回副本；无数据返回空 Map）。 */
export function getStarterPopupSkillNames(): Map<number, string[]> {
  return new Map(Array.from(skillNamesBySlot.entries(), ([k, v]) => [k, [...v]] as const));
}

/** 会话复位清空（跨局失效，见模块头）。 */
export function clearStarterPopupSkillNames(): void {
  skillNamesBySlot.clear();
}
