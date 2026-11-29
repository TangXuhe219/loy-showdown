package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 阵容码导出文本模板单测（ADR-065 D1）。
 *
 * fixture = 用户 2026-09-25 实机复制的真实游戏导出文本（队伍「方舟毒063」）——
 * 断言本仓模板与游戏原生形态**逐行同形**，且除码行外每行都以 `#` 开头
 * （解码头「丢弃空行与 `#` 行、其余拼接为码」⇒ 未注释的说明行会让整码不可导入）。
 *
 * 纯函数测试，不依赖 UniFFI 原生库。
 */
class LineupExportTextTest {

    private val realRemarks = listOf(
        "# 机幕方舟：恶系血脉、{等价交换、倾泻、过山车、齿轮切开}",
        "# 九幽菇：火系血脉、{藤绞、泥浆铠甲、移花接木、抛石}",
        "# 爆焰喷喷：冰系血脉、{炎息、淬火、龙吟、吓退}",
        "# 裘卡：地系血脉、{毒孢子、毒囊、晒太阳、旋转突击}",
        "# 厉毒修萝：武系血脉、{三连破、疾风刺、趁火打劫、重金属粉尘}",
        "# 锤头鹳：恶系血脉、{水花四溅、魔法增效、洗礼、翼击}",
    )

    private val realCode = "B~G6X~~~Q~C~BQBPB"

    @Test
    fun `与游戏原生形态逐行同形`() {
        val text = LineupExportText.build(
            teamName = "方舟毒063",
            magicName = "愿力强化",
            remarks = realRemarks,
            code = realCode,
        )
        val lines = text.split("\n")
        assertEquals("### 方舟毒063", lines[0])
        assertEquals("# 魔法：愿力强化", lines[1])
        assertEquals("#", lines[2])
        assertEquals(realRemarks, lines.subList(3, 9))
        assertEquals("#", lines[9])
        assertEquals(realCode, lines[10])
        assertEquals("#", lines[11])
        assertEquals("#使用方法：复制全部内容，粘贴到游戏编队界面导入。", lines[12])
        assertEquals(13, lines.size)
    }

    @Test
    fun `无魔法时省略魔法行但仍保留首尾分隔`() {
        val text = LineupExportText.build("无魔法队", null, emptyList(), "B~A~")
        val lines = text.split("\n")
        assertEquals("### 无魔法队", lines[0])
        assertEquals("#", lines[1])
        assertEquals("#", lines[2])
        assertEquals("B~A~", lines[3])
        assertEquals("#", lines[4])
        assertTrue(lines[5].startsWith("#"))
        assertEquals(6, lines.size)
    }

    @Test
    fun `除码行外每一行都以井号开头（往返可导入硬约束）`() {
        val text = LineupExportText.build("方舟毒063", "愿力强化", realRemarks, realCode)
        val nonHashLines = text.split("\n").filter { it.isNotEmpty() && !it.startsWith("#") }
        assertEquals(listOf(realCode), nonHashLines)
    }

    @Test
    fun `备注条目数与码内槽位数同数（防按名兜底错位）`() {
        val text = LineupExportText.build("方舟毒063", "愿力强化", realRemarks, realCode)
        // 备注行 = `# <名>：<血脉>、{技能}`（带技能括号）；魔法行 `# 魔法：…` 无括号，不计
        val remarkCount = text.split("\n").count { it.startsWith("# ") && '{' in it }
        assertEquals(realRemarks.size, remarkCount)
    }
}
