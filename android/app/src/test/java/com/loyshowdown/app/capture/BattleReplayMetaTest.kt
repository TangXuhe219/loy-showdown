package com.loyshowdown.app.capture

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * [BattleReplayMeta] 单元测试（ADR-414 AD-4 / ADR-409 AD-3 · 欠账清单 B65）。
 *
 * 锁定口径：
 * - `battle_mode` = 结算块 `battleConfId`：340005→ladder / 307001→friend / 其他→pve /
 *   **缺失（null 或键不存在）→ unknown（不猜，L1-019）**；
 * - `battle_view` = 既有身份判定结果：participate / spectate 透传，空串与 unknown → unknown。
 *
 * ✅ 符合 L2-004（纯映射可单测）、L1-019（缺来源 = unknown）
 */
class BattleReplayMetaTest {

    @Test
    fun `battle_mode and battle_view follow the ADR-409 table and fall back to unknown`() {
        // ── mode：三条已定档 + 未知 id（近似债 DBT-PROTO-082：其他 id 归 pve）──
        assertEquals(BattleReplayMeta.MODE_LADDER, BattleReplayMeta.modeOfSettleJson(settleJson(340_005L)))
        assertEquals(BattleReplayMeta.MODE_FRIEND, BattleReplayMeta.modeOfSettleJson(settleJson(307_001L)))
        assertEquals(BattleReplayMeta.MODE_PVE, BattleReplayMeta.modeOfSettleJson(settleJson(123_456L)))
        // 缺来源：battleConfId = null / 键不存在 / 无结算块 / 空串 ⇒ 一律 unknown（禁止拿 realPvp 冒充）。
        assertEquals(BattleReplayMeta.MODE_UNKNOWN, BattleReplayMeta.modeOfSettleJson(settleJson(null)))
        assertEquals(
            BattleReplayMeta.MODE_UNKNOWN,
            BattleReplayMeta.modeOfSettleJson("""[{"settle":{"resultCode":66}}]"""),
        )
        assertEquals(
            BattleReplayMeta.MODE_UNKNOWN,
            BattleReplayMeta.modeOfSettleJson("""[{"settle":null}]"""),
        )
        assertEquals(BattleReplayMeta.MODE_UNKNOWN, BattleReplayMeta.modeOfSettleJson(""))
        // 多记录（有界最近 4 局）⇒ 取最新一条。
        assertEquals(
            BattleReplayMeta.MODE_LADDER,
            BattleReplayMeta.modeOfSettleJson(
                """[{"settle":{"battleConfId":307001}},{"settle":{"battleConfId":340005}}]""",
            ),
        )

        // ── view：既有判定结果透传；缺来源 = unknown ──
        assertEquals(BattleReplayMeta.VIEW_PARTICIPATE, BattleReplayMeta.viewOf("participate"))
        assertEquals(BattleReplayMeta.VIEW_SPECTATE, BattleReplayMeta.viewOf("spectate"))
        assertEquals(BattleReplayMeta.VIEW_UNKNOWN, BattleReplayMeta.viewOf("unknown"))
        assertEquals(BattleReplayMeta.VIEW_UNKNOWN, BattleReplayMeta.viewOf(""))
    }

    /** 构造 FFI `protocolSettleJson()` 形态（数组 + 最新记录内 `settle.battleConfId`）。 */
    private fun settleJson(confId: Long?): String =
        if (confId == null) {
            """[{"t_wall_usec":1,"settle":{"resultCode":66,"battleConfId":null}}]"""
        } else {
            """[{"t_wall_usec":1,"settle":{"resultCode":66,"battleConfId":$confId}}]"""
        }
}
