package com.loyshowdown.feature.battleui.contract

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * [BannerFuzzyAlign] 单元测试（ADR-099 闭集模糊对齐 · Android 同构 = ADR-103 批 A1）。
 *
 * 向量**镜像桌面冒烟 9 例的真实乱码样本形态**（ADR-099 §四：faint 主语模糊命中 /
 * 技能错字收敛 / 星级残段不乱配 / 召换目标命中 / 同分纠缠拒配等——桌面冒烟脚本为
 * 会话内 esbuild+node 断言未入库，本文件即两端共享的**锁定向量**，改阈值/规则须两端同步过）。
 *
 * ✅ 符合 L2-004（纯逻辑可单测）
 */
class BannerFuzzyAlignTest {

    // ── 基础评分件 ────────────────────────────────────────────

    @Test
    fun `levenshtein 全量编辑距离`() {
        assertEquals(0, BannerFuzzyAlign.levenshtein("力量增效", "力量增效"))
        assertEquals(1, BannerFuzzyAlign.levenshtein("铠甲虫", "铠甲虫王"))
        assertEquals(2, BannerFuzzyAlign.levenshtein("订量增效", "力量增郊"))
        assertEquals(4, BannerFuzzyAlign.levenshtein("", "力量增效"))
    }

    @Test
    fun `主语模糊命中 铠甲虫到铠甲虫王`() {
        // ADR-099 实局案例：横幅读「铠甲虫力竭」严格反查差一字不中 ⇒ 面板零阵亡的根治向量。
        // 严格档失败原因 = 段短于候选（后缀匹配无门）；闭集档「铠甲虫王」⊃段且段长 3 ≥ 3 → 满分。
        val hit = BannerFuzzyAlign.fuzzyMatchBest("铠甲虫", listOf("铠甲虫王"))
        assertEquals("铠甲虫王", hit?.name)
        assertEquals(1.0, hit?.confidence ?: 0.0, 1e-9)
    }

    @Test
    fun `技能错字收敛 订量增效到力量增效`() {
        // ADR-099 实局案例：「力量增效」→「订量增效」（首字错读）。
        val hit = BannerFuzzyAlign.fuzzyMatchBest("订量增效", listOf("力量增效", "离子震荡"))
        assertEquals("力量增效", hit?.name)
    }

    @Test
    fun `星级残段不乱配 段长小于2恒零分`() {
        // 桌面冒烟实证：「食2的」星级剥离后残段「的」被任意含「的」候选以包含关系打满分乱配——已修。
        assertNull(BannerFuzzyAlign.fuzzyMatchBest("的", listOf("契约的形状", "完美的", "对手的")))
        assertNull(BannerFuzzyAlign.fuzzyMatchBest("食2", listOf("契约的形状")))
    }

    @Test
    fun `换人目标命中 段是候选超串满分`() {
        // 换人横幅「{玩家名}召唤了{精灵名}」，OCR 段常带奖牌前缀粘连。
        val hit = BannerFuzzyAlign.fuzzyMatchBest("完美的次布丁", listOf("次布丁"))
        assertEquals("次布丁", hit?.name)
        assertEquals(1.0, hit?.confidence ?: 0.0, 1e-9)
    }

    @Test
    fun `候选包含段 段长至少3才满分 2字子串落字符级评分`() {
        assertEquals(1.0, BannerFuzzyAlign.fuzzyMatchBest("力量增效", listOf("力量增效的形状"))?.confidence ?: 0.0, 1e-9)
        // 「力量」⊂「力量增效」但段长 2：cov 0.5 + lev 0.5 → 0.5 < 0.55 拒配
        assertNull(BannerFuzzyAlign.fuzzyMatchBest("力量", listOf("力量增效")))
    }

    @Test
    fun `同分纠缠拒配 宁缺勿错`() {
        // 双候选对段「力量增」均走候选包含段满分（各 1.0）→ 分差 0 < 0.15 → 弃配
        assertNull(BannerFuzzyAlign.fuzzyMatchBest("力量增", listOf("力量增效", "力量增郊")))
    }

    @Test
    fun `阈值拒配 无关文本不命中`() {
        assertNull(BannerFuzzyAlign.fuzzyMatchBest("xyz", listOf("力量增效")))
        assertNull(BannerFuzzyAlign.fuzzyMatchBest("食2的", listOf("契约的形状")))
    }

    @Test
    fun `空候选与空白段恒 null`() {
        assertNull(BannerFuzzyAlign.fuzzyMatchBest("力量增效", emptyList()))
        assertNull(BannerFuzzyAlign.fuzzyMatchBest("  ", listOf("力量增效")))
        assertNull(BannerFuzzyAlign.fuzzyMatchBest("力量增效", listOf(" ", "")))
    }

    @Test
    fun `候选去重与领先分差 正常命中路径`() {
        // 去重后唯一候选不受分差门限制约（uniq.size > 1 才查分差——镜像桌面语义）
        val hit = BannerFuzzyAlign.fuzzyMatchBest("力量增效", listOf("力量增效", " 力量增效 "))
        assertEquals("力量增效", hit?.name)
    }

    // ── Android 增强：繁→简折叠评分（桌面无此需求，候选来自协议池恒简体）────────

    @Test
    fun `折叠评分 繁体段命中简体候选`() {
        val fold: (String) -> String = { it.replace("鎧", "铠") }
        // 不折叠：cov 2/4 + lev 2/4 → 0.5 < 0.55 拒配；折叠后「铠甲虫王」⊃「铠甲虫」且段长 3 → 满分
        assertNull(BannerFuzzyAlign.fuzzyMatchBest("鎧甲虫", listOf("铠甲虫王")))
        val hit = BannerFuzzyAlign.fuzzyMatchBest("鎧甲虫", listOf("铠甲虫王"), fold)
        assertEquals("铠甲虫王", hit?.name)
        // 返回候选原文（折叠仅作比较键，不污染展示字段）
        assertEquals(1.0, hit?.confidence ?: 0.0, 1e-9)
    }

    // ── 候选集净化 ────────────────────────────────────────────

    @Test
    fun `collectBannerSkillCandidates 滤未收录与空串并去重`() {
        val out = BannerFuzzyAlign.collectBannerSkillCandidates(
            listOf(
                listOf("力量增效", "", " 技能（未收录#7070110）"),
                listOf("力量增效", "离子震荡", "  "),
            )
        )
        assertEquals(listOf("力量增效", "离子震荡"), out)
        assertTrue(out.none { it.contains("未收录") })
    }
}
