package com.loyshowdown.app.service

import com.loyshowdown.feature.battleui.contract.RegionConfigLoaderContract.RoiRegionDef
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * [paddedLineupNameRegion] 单测（2026-10-25 名字 ROI 留边）。
 *
 * 证据：20 帧/160 槽复核，4 个真实漏识别全部由上下各扩约 40% 高度恢复；
 * 扩边只允许作用于首发槽位名字，头像/技能/玩家名必须原样返回。
 */
class LineupNameRoiPaddingTest {

    private fun region(id: String, h: Int, textOnly: Boolean = true) = RoiRegionDef(
        id = id,
        x = 258,
        y = 314,
        w = 233,
        h = h,
        textOnly = textOnly,
    )

    @Test
    fun `首发名字区域上下各扩 40 百分比高度`() {
        val out = paddedLineupNameRegion(region("left_pet_1_name", h = 56))
        assertEquals(22, 56 * 2 / 5)
        assertEquals(258, out.x)
        assertEquals(314 - 22, out.y)
        assertEquals(233, out.w)
        assertEquals(56 + 44, out.h)
    }

    @Test
    fun `下界 10px 兜底`() {
        val out = paddedLineupNameRegion(region("right_pet_6_name", h = 20))
        assertEquals(314 - 10, out.y)
        assertEquals(40, out.h)
    }

    @Test
    fun `头像区域不扩边`() {
        val r = region("left_pet_1_avatar", h = 136, textOnly = false)
        assertEquals(r, paddedLineupNameRegion(r))
    }

    @Test
    fun `非首发名字文本区不扩边`() {
        for (id in listOf("skill_1_name", "battle7_skill_2_name", "left_player_name", "left_pet_1_question")) {
            val r = region(id, h = 40)
            assertEquals("$id 不应扩边", r, paddedLineupNameRegion(r))
        }
    }
}
