/**
 * 横幅闭集模糊对齐（ADR-099 · 2026-10-12）。
 *
 * 背景（2026-10-11 实局 862 行识别流实证）：横幅艺术字 OCR 错字+漏字严重
 * （「召唤了」→「召晚了/召映了」、「契约的形状」→「食2的」），但**模板锚点词
 * （使出了/力竭）几乎全对**、内容与协议闭集字符重叠 20~33%——用户口径「只言片语
 * 能够反证协议，虽然文字不会完全一致，但是有一样的部分」。
 *
 * 本模块把横幅文本段与**封闭候选集**（当局 roster 名 / 协议技能池）做最近邻对齐：
 * 协议当先验、视觉做确认（E-20 白名单约束视觉候选的文本层推广）。
 *
 * 防误配纪律（宁缺勿错——模糊反查错一侧会把活精灵标死）：
 * - 精确包含/后缀 → 直接命中；
 * - 模糊评分 = 0.6×字符覆盖率 + 0.4×(1-长度归一编辑距离)，≥ ALIGN_THRESHOLD 才收；
 * - 且需显著领先第二名（≥ RUNNER_UP_GAP），双候选纠缠时返回 null。
 *
 * 纯函数无 IO/UI（L1-003/L2-004）；候选集注入由调用方负责（解析层经
 * `collectBannerSkillCandidates` 取协议当局技能池，本模块不 import 生产模块——
 * protocolTruthFeed 经调用方传入，保持可测）。
 */

/** 模糊命中阈值（低于此返回 null，宁缺勿错）。 */
const ALIGN_THRESHOLD = 0.55;
/** 第一名需领先第二名的最小分差（防双方 roster 纠缠时乱配）。 */
const RUNNER_UP_GAP = 0.15;

/** 对齐结果。 */
export interface FuzzyAlignResult {
  /** 命中的候选名（原文，未归一）。 */
  name: string;
  /** 评分 0~1（1 = 精确包含）。 */
  confidence: number;
}

/**
 * 全量编辑距离（DP；横幅段与候选名均为短串 ≤16 字，开销可忽略）。
 */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

/** 候选字符覆盖率：|set(段) ∩ set(候选)| / |set(候选)|（「铠甲虫」→「铠甲虫王」=0.75）。 */
function charCoverage(segment: string, candidate: string): number {
  const cs = new Set(candidate);
  if (cs.size === 0) return 0;
  const ss = new Set(segment);
  let hit = 0;
  for (const ch of cs) if (ss.has(ch)) hit += 1;
  return hit / cs.size;
}

/** 模糊评分（0~1）。 */
function score(segment: string, candidate: string): number {
  const s = segment.trim();
  const c = candidate.trim();
  if (!s || !c) return 0;
  // 单字段不可信（冒烟实证：「食2的」星级剥离后残段「的」被任意含「的」的候选
  // 以包含关系打满分会乱配）——短于 2 字直接 0 分。
  if (s.length < 2) return 0;
  // 段是候选超串（如「完美的次布丁」⊃「次布丁」）→ 满分；
  // 候选包含段仅在段足够长（≥3）时满分（「力量增效」类完整子串），
  // 2 字子串（如「力量」⊂「力量增效」）不足以满分，落到字符级评分。
  if (s.includes(c)) return 1;
  if (c.includes(s) && s.length >= 3) return 1;
  const cov = charCoverage(s, c);
  const lev = 1 - levenshtein(s, c) / Math.max(s.length, c.length);
  return 0.6 * cov + 0.4 * lev;
}

/**
 * 闭集最近邻对齐。命中返回最高分候选（须过阈值且显著领先）；否则 null。
 * 候选集去重后为空 → 恒 null。
 */
export function fuzzyMatchBest(segment: string, candidates: string[]): FuzzyAlignResult | null {
  const uniq = [...new Set(candidates.map((c) => c.trim()).filter(Boolean))];
  if (uniq.length === 0 || !segment.trim()) return null;
  let best: { name: string; s: number } | null = null;
  let runnerUp = 0;
  for (const c of uniq) {
    const s = score(segment, c);
    if (best == null || s > best.s) {
      if (best != null) runnerUp = best.s;
      best = { name: c, s };
    } else if (s > runnerUp) {
      runnerUp = s;
    }
  }
  if (!best || best.s < ALIGN_THRESHOLD) return null;
  if (uniq.length > 1 && best.s - runnerUp < RUNNER_UP_GAP) return null; // 双候选纠缠，弃配
  return { name: best.name, confidence: Math.round(best.s * 100) / 100 };
}

/**
 * 协议当局技能候选集（技能名对齐用）。调用方注入两侧技能池（含敌方观测技），
 * 过滤「未收录」回落名（它们不是真实候选，混入会拉低对齐质量）。
 */
export function collectBannerSkillCandidates(sideSkills: string[][]): string[] {
  const out: string[] = [];
  for (const skills of sideSkills) {
    for (const s of skills) {
      const t = s.trim();
      if (t && !t.includes('未收录')) out.push(t);
    }
  }
  return out;
}
