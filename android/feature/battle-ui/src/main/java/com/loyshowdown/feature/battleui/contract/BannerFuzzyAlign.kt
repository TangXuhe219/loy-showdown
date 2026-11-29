package com.loyshowdown.feature.battleui.contract

import kotlin.math.max
import kotlin.math.round

/**
 * 横幅闭集模糊对齐（ADR-099 · 2026-10-12；Android 同构镜像 = ADR-103 批 A1，2026-10-12）。
 *
 * 背景（2026-10-11 桌面实局 862 行识别流实证）：横幅艺术字 OCR 错字+漏字严重
 * （「召唤了」→「召晚了/召映了」、「力量增效」→「订量增效」），但**模板锚点词
 * （使出了/力竭）几乎全对**、内容段与闭集候选字符重叠 20~33%——用户口径
 * 「只言片语能够反证协议，虽然文字不会完全一致，但是有一样的部分」。
 *
 * 本模块把横幅文本段与**封闭候选集**（当局 roster 名 / 当局技能池）做最近邻对齐：
 * 先验当真值、视觉做确认。
 *
 * **同构镜像纪律**（同 [BattleBannerParserContract.BANNER_OCR_REPLACE]）：本模块与桌面
 * `desktop-app/src/lib/bannerFuzzyAlign.ts` 保持算法与阈值镜像——阈值/分差/满分规则为
 * 锁定向量，**改任一端须两端同步**，禁止单端漂移（L1-016/L2-010）。
 * Android 增强差异（TS 无）：评分比对可选经繁→简折叠副本进行（[fuzzyMatchBest] 的
 * `fold` 参数；桌面候选集来自协议池恒简体故无此需求，Android OCR 可能输出繁体）。
 *
 * 防误配纪律（宁缺勿错——模糊反查错一侧会把活精灵标死）：
 * - 段是候选超串 / 候选包含段且段长≥3 → 满分；
 * - 模糊评分 = 0.6×字符覆盖率 + 0.4×(1-长度归一编辑距离)，≥ [ALIGN_THRESHOLD] 才收；
 * - 且需显著领先第二名（≥ [RUNNER_UP_GAP]），双候选纠缠时返回 null。
 *
 * 纯函数无 IO/UI（L1-003/L2-004）。
 */
object BannerFuzzyAlign {

    /** 模糊命中阈值（低于此返回 null，宁缺勿错）。与桌面镜像，禁止单端改值。 */
    const val ALIGN_THRESHOLD = 0.55

    /** 第一名需领先第二名的最小分差（防双方 roster 纠缠时乱配）。与桌面镜像，禁止单端改值。 */
    const val RUNNER_UP_GAP = 0.15

    /** 对齐结果：命中候选名（调用方传入的原文，未折叠）+ 评分 0~1（1 = 精确包含）。 */
    data class FuzzyAlignResult(val name: String, val confidence: Double)

    /**
     * 全量编辑距离（DP；横幅段与候选名均为短串 ≤16 字，开销可忽略）。
     */
    fun levenshtein(a: String, b: String): Int {
        if (a == b) return 0
        if (a.isEmpty()) return b.length
        if (b.isEmpty()) return a.length
        var prev = IntArray(b.length + 1) { it }
        for (i in 1..a.length) {
            val cur = IntArray(b.length + 1)
            cur[0] = i
            for (j in 1..b.length) {
                cur[j] = minOf(
                    prev[j] + 1,
                    cur[j - 1] + 1,
                    prev[j - 1] + if (a[i - 1] == b[j - 1]) 0 else 1,
                )
            }
            prev = cur
        }
        return prev[b.length]
    }

    /** 候选字符覆盖率：|set(段) ∩ set(候选)| / |set(候选)|（「铠甲虫」→「铠甲虫王」=0.75）。 */
    private fun charCoverage(segment: String, candidate: String): Double {
        val cs = candidate.toSet()
        if (cs.isEmpty()) return 0.0
        val ss = segment.toSet()
        return cs.count { it in ss }.toDouble() / cs.size
    }

    /** 模糊评分（0~1）。入参为**已折叠**副本（折叠由 [fuzzyMatchBest] 统一处理）。 */
    internal fun score(segment: String, candidate: String): Double {
        val s = segment.trim()
        val c = candidate.trim()
        if (s.isEmpty() || c.isEmpty()) return 0.0
        // 单字段不可信（桌面冒烟实证：「食2的」星级剥离后残段「的」被任意含「的」的候选
        // 以包含关系打满分会乱配）——短于 2 字直接 0 分。
        if (s.length < 2) return 0.0
        // 段是候选超串（如「完美的次布丁」⊃「次布丁」）→ 满分；
        // 候选包含段仅在段足够长（≥3）时满分（「力量增效」类完整子串），
        // 2 字子串（如「力量」⊂「力量增效」）不足以满分，落到字符级评分。
        if (s.contains(c)) return 1.0
        if (c.contains(s) && s.length >= 3) return 1.0
        val cov = charCoverage(s, c)
        val lev = 1.0 - levenshtein(s, c).toDouble() / max(s.length, c.length)
        return 0.6 * cov + 0.4 * lev
    }

    /**
     * 闭集最近邻对齐。命中返回最高分候选（须过阈值且显著领先）；否则 null。
     * 候选集 trim 去重后为空 / 段空白 → 恒 null。
     *
     * @param fold 折叠函数（默认恒等）：评分在**折叠副本**上进行（繁→简），返回的
     *   [FuzzyAlignResult.name] 仍为调用方传入的候选原文（不污染展示/落库字段）。
     */
    fun fuzzyMatchBest(
        segment: String,
        candidates: List<String>,
        fold: (String) -> String = { it },
    ): FuzzyAlignResult? {
        val uniq = candidates.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        if (uniq.isEmpty() || segment.isBlank()) return null
        val seg = fold(segment.trim())
        var bestName: String? = null
        var bestScore = 0.0
        var runnerUp = 0.0
        for (c in uniq) {
            val s = score(seg, fold(c))
            if (s > bestScore) {
                runnerUp = bestScore
                bestName = c
                bestScore = s
            } else if (s > runnerUp) {
                runnerUp = s
            }
        }
        val name = bestName ?: return null
        if (bestScore < ALIGN_THRESHOLD) return null
        if (uniq.size > 1 && bestScore - runnerUp < RUNNER_UP_GAP) return null // 双候选纠缠，弃配
        return FuzzyAlignResult(name, round(bestScore * 100) / 100)
    }

    /**
     * 技能候选集净化：过滤空串与「未收录」回落名（它们不是真实候选，混入会拉低
     * 对齐质量——与桌面 `collectBannerSkillCandidates` 同源镜像）。
     */
    fun collectBannerSkillCandidates(sideSkills: List<List<String>>): List<String> =
        sideSkills.flatten()
            .map { it.trim() }
            .filter { it.isNotEmpty() && !it.contains("未收录") }
            .distinct()
}
