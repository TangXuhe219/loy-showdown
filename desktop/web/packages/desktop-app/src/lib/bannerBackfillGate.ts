/**
 * 横幅技能名视觉回填的**证据分档门**（2026-12-28 实机修复，配 F-43①/ADR-276）。
 *
 * 背景（2026-12-28 实机局 ledger_1798445958812_21116_1）：敌方技能面全程未知 ⇒ 横幅解析器
 * `alignSkillName` 零候选「保持原文」把 OCR 噪声「有1风阳」当已对齐名透传；旧回填把它
 * 当「id 映射可能脏」的证据，覆盖了协议已正确解析的技能名「风隐」（#7150270）。同局还有
 * 「2泡的」×2、「合」——噪声覆盖已知名不是孤例。被改的显示文本会流进对局记录 / AI 总结
 * 提示词 / 反馈问题 / 训练样本 events，实际影响超出「只改显示」。
 *
 * 本模块把两条门固化为纯函数（可独立单测）：
 * 1. **已对齐名采信门**：解析器给的 aligned 名必须**图鉴在册**才算真对齐——零候选/未命中
 *    的原文透传 ≠ 对齐成功（闭集对齐的候选面 = 当局技能面 ⊂ 图鉴在册名）。
 * 2. **回填目标分档门**：证据按强度分档——`aligned`（闭集对齐）/`exact`（尾段后缀精确命中
 *    图鉴名）可回填「未收录占位行」与「已知名行」（F-43① 的映射纠错场景）；`fuzzy`
 *    （闭集最近邻兜底）**只允许给未收录占位行命名**，禁止覆盖协议已知名（宁缺勿错）。
 *
 * ✅ 符合 L1-003（判定下沉纯函数）、L1-020（视觉零权级：噪声不得写字段）、L2-004（可单测）
 */

/** 横幅技能名证据强度档位（强 → 弱：aligned / exact / fuzzy）。 */
export type BannerNameTier = 'aligned' | 'exact' | 'fuzzy';

/**
 * ① 已对齐名采信门：`aligned` 非空、非占位、且**图鉴在册**才可信。
 * `inDex` 由调用方传入（图鉴名集合成员判定，protocolTruthFeed 持有数据）。
 */
export function alignedNameIsTrusted(aligned: string, inDex: boolean): boolean {
  if (!aligned) return false;
  if (aligned === '？？？' || aligned.includes('未收录')) return false;
  return inDex;
}

/**
 * ② 回填目标档位：返回待回填优先级（小 = 优先；-1 = 不处理）。
 *
 * - 仅技能行、每行只回填一次（visionRecovered）、必须有 skillId；
 * - 当前名已是目标名 ⇒ 无事可做；
 * - 未收录占位行（`技能（未收录#…）`）⇒ 档 0：各档证据都可给它命名（改它不会误伤正确行）；
 * - 已知名行 ⇒ 档 1：**仅强证据（aligned/exact）**可覆盖（F-43①：视觉无误时以视觉为真值，
 *   纠正 id→名映射脏）；fuzzy 兜底命中**不覆盖**——2026-12-28 实机教训：候选面残缺时
 *   兜底匹配噪声会打穿正确名。
 */
export function backfillRankOf(line: {
  kind: string;
  visionRecovered?: boolean;
  skillId?: number | null;
  /** 行内当前名（`【…】`内文本；调用方提取）。 */
  cur: string;
  /** 证据名。 */
  name: string;
  tier: BannerNameTier;
}): number {
  const { kind, visionRecovered, skillId, cur, name, tier } = line;
  if (kind !== 'skill' || visionRecovered || skillId == null) return -1;
  if (cur === name) return -1;
  if (cur.includes('未收录')) return 0;
  return tier === 'fuzzy' ? -1 : 1;
}
