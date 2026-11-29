/**
 * 敌方首发先验 most（F-85 P0 · D1，2026-10-16 用户拍板；零依赖纯函数 L1-003 / F12）。
 *
 * 备战期播种（0x3bc 名单证据，D2）敌方首发尚未观测 ⇒ 取「先验样本量最高」的形态作为
 * 首发假设（置于 0 号槽；引擎以 pets[0] 为首发）。真首发经战场帧识别后由
 * `calibrateStartersWithRecognition`（ADR-032 S2b）重启会话校准并刷新建议。
 *
 * 样本口径（L1-019 近似登记）：取广场匹配 `sampleCount`——L2 单形态聚合计数 / 本地缓存
 * 回放计数（＝该形态被广场配置携带的次数，携带率代理）；L1 命中时为整队 usage_count、
 * G5 FALLBACK/无配置为 0。全部缺失或并列 ⇒ 0（名单序兜底，不臆造）。升级路径 = ADR-091
 * 出场率（见 docs/规划_赛前第0回合建议_军师先验接线_20261016.md §三 P1）。
 */

export interface PriorLeadSample {
  /** 参与比较的槽位下标（对齐 pets 数组序） */
  index: number;
  /** 先验样本数（缺失记 0） */
  sample: number;
}

/** 取先验样本数最高的槽位下标；空数组 → 0；并列取首个（输入序 = 名单序，稳定不抖动）。 */
export function pickPriorMostLeadIdx(samples: PriorLeadSample[]): number {
  let best = 0;
  let bestSample = -1;
  for (const s of samples) {
    if (s.sample > bestSample) {
      bestSample = s.sample;
      best = s.index;
    }
  }
  return best;
}
