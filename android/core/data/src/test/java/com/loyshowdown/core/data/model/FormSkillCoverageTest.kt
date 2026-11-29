package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 形态级自愈评分裁决单元测试（2026-10-14 用户报告：乌拉塔 极夜被导入成极昼）。
 *
 * 跨端对齐：镜像 Web `lineupCodeService.ts` 的 `refineFormBySkillCoverage`
 * （及单测 tests/lineup-code-form-rematch.test.ts），裁决口径逐条同义（L1-012）：
 * 唯一最优且严格更好才切；平局 / 无证据 / 当前已最优一律维持（L1-019 防乱切）。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class FormSkillCoverageTest {

    private val nightOnly = 7090270 // 滚雪球：仅极夜（真实数据口径）
    private val dayOnly = 7020850 // 极昼专属
    private val shared = 7070010 // 两形态共有

    private val ids = listOf("form_night", "form_day")
    private val pools = listOf(
        setOf(nightOnly, shared),
        setOf(dayOnly, shared),
    )

    @Test
    fun `技能面制胜 - 当前形态缺关键技能则切换`() {
        // 当前=极夜但技能面全落在极昼专属 → 切极昼
        val picked = FormSkillCoverage.pick(ids, pools, listOf(dayOnly, shared), currentIdx = 0)
        assertEquals(1, picked)
    }

    @Test
    fun `当前已最优 - 不切换`() {
        val picked = FormSkillCoverage.pick(ids, pools, listOf(nightOnly, shared), currentIdx = 0)
        assertEquals(0, picked)
    }

    @Test
    fun `平局 - 维持当前`() {
        val picked = FormSkillCoverage.pick(ids, pools, listOf(nightOnly, dayOnly), currentIdx = 0)
        assertEquals(0, picked)
    }

    @Test
    fun `无证据 - 空技能或本地池缺漏不参与打分`() {
        assertEquals(0, FormSkillCoverage.pick(ids, pools, emptyList(), currentIdx = 0))
        assertEquals(0, FormSkillCoverage.pick(ids, pools, listOf(0, 9999999), currentIdx = 0))
    }

    @Test
    fun `哨兵过滤 - 空槽与随机技能哨兵不参与打分`() {
        // 0 = 空槽哨兵、10001 = 随机技能哨兵（传入 randomSkillGid）
        val picked = FormSkillCoverage.pick(
            ids, pools, listOf(0, 10001, dayOnly), currentIdx = 0, randomSkillGid = 10001,
        )
        assertEquals(1, picked)
    }

    @Test
    fun `单候选或越界当前 - 不切换`() {
        assertEquals(0, FormSkillCoverage.pick(listOf(ids[0]), listOf(pools[0]), listOf(dayOnly), currentIdx = 0))
        // currentIdx 越界 = 无当前基准：只认唯一最优（dayOnly 唯一命中 → 切）
        assertEquals(1, FormSkillCoverage.pick(ids, pools, listOf(dayOnly), currentIdx = 5))
        // 越界且平局 → 维持（返回原 currentIdx，由调用方兜底）
        assertEquals(5, FormSkillCoverage.pick(ids, pools, listOf(nightOnly, dayOnly), currentIdx = 5))
    }
}
