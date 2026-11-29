package com.loyshowdown.app.capture

import com.loyshowdown.app.overlay.EnemyPossibleConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * B4 双源事实折算测试（ADR-351 双源仲裁批 · 2026-11-17）。
 *
 * FFI 依赖（公式档→原始档映射 / 性格表反查）全部以 lambda 注入——JVM 单测离线可跑；
 * 优先级仲裁（广场优先 / 反解收窄接管 / 矛盾不出错值）在 Rust `panel_truth` 已有
 * 四分支测试组，本文件只锁**折算层**语义（值域映射与归一，L1-018/L1-019）。
 */
class PanelConfigFactsTest {

    /** damage-core `raw_iv_from_effective(eff, 5)` 的查表等价（0-60 公式档 → 原始档）。 */
    private val rawIv: (Int) -> Int? = { eff ->
        mapOf(0 to 0, 42 to 7, 48 to 8, 54 to 9, 60 to 10)[eff] // 其余（31/25…）= 域外 null
    }

    /** 性格名归一（短名/全串 → 规范短名；查无 → null）。 */
    private val natureShort: (String) -> String? = { raw ->
        val short = raw.trim().substringBefore(' ')
        mapOf(
            "固执" to "固执", "胆小" to "胆小", "开朗" to "开朗",
        )[short]
    }

    /** ±stat key 对 → 性格名（snake 归一 camel 后查表）。 */
    private val natureNameOf: (String?, String?) -> String? = { inc, dec ->
        val camel: (String) -> String = { key ->
            key.split('_').mapIndexed { i, p -> if (i == 0) p else p.replaceFirstChar { it.uppercase() } }
                .joinToString("")
        }
        mapOf(
            "attack" to "magicAttack" to "固执",
            "speed" to "attack" to "胆小",
            "speed" to "magicAttack" to "开朗",
        )[(inc?.let(camel)) to (dec?.let(camel))]
    }

    // ── 广场源 ──────────────────────────────────────────────────────────────

    @Test
    fun `plaza maps formula domain 0-60 to raw domain`() {
        val rows = PanelConfigFacts.plazaRowsFrom(
            listOf(
                EnemyPossibleConfig(
                    petIndex = 2,
                    natureName = "固执",
                    ivBoostedStats = emptyList(),
                    bloodlineLabel = null,
                    skillNames = emptyList(),
                    // 0-60 公式档：42=7、60=10、0=未解出（HudSelfTest 老自检值 10 在此域外）
                    ivs = listOf(42, 60, 0, 0, 0, 60),
                ),
            ),
            mapIv = rawIv,
            natureShort = natureShort,
        )
        assertEquals(1, rows.size)
        assertEquals(3, rows[0].slot) // petIndex 0 基 → 协议槽 1 基
        assertEquals("固执", rows[0].natureName)
        assertEquals(listOf(7, 10, 0, 0, 0, 10), rows[0].ivs)
    }

    @Test
    fun `plaza drops out-of-domain dims as unresolved`() {
        // 老数据连续值 31/30/20（e2e 样本域）+ 全串性格 + 未知性格。
        val rows = PanelConfigFacts.plazaRowsFrom(
            listOf(
                EnemyPossibleConfig(
                    petIndex = 0,
                    natureName = "固执 物攻+ 魔攻-", // Web 写侧全量性格串形态
                    ivBoostedStats = emptyList(),
                    bloodlineLabel = null,
                    skillNames = emptyList(),
                    ivs = listOf(31, 30, 20, 60, 0, 42),
                ),
                EnemyPossibleConfig(
                    petIndex = 1,
                    natureName = "表外性格",
                    ivBoostedStats = emptyList(),
                    bloodlineLabel = null,
                    skillNames = emptyList(),
                    ivs = listOf(0, 0, 0, 0, 0, 0),
                ),
            ),
            mapIv = rawIv,
            natureShort = natureShort,
        )
        // 域外（31/30/20）⇒ 0 = 未解出（不猜）；域内（60/42）⇒ 10/7。
        assertEquals(listOf(0, 0, 0, 10, 0, 7), rows[0].ivs)
        // 全串性格取首段归一成功；查无性格 ⇒ null（不猜）。
        assertEquals("固执", rows[0].natureName)
        assertNull(rows[1].natureName)
        assertEquals(listOf(0, 0, 0, 0, 0, 0), rows[1].ivs)
    }

    // ── 反解源 ──────────────────────────────────────────────────────────────

    /** FFI `enemy_belief_summary` 的 configs 形状（belief_configs_json 同构）。 */
    private fun summary(natures: String, ivRanges: String): String =
        """{"side":1,"pet_slot":0,"pet_name":"x","has_belief":true,"solution_count":2,
            "applied":5,"contradictions":0,"rejected":0,"last_reason":"",
            "configs":{"natures":$natures,"iv_ranges":$ivRanges}}"""

    @Test
    fun `belief maps modifier pairs and iv ranges to raw domain`() {
        val row = PanelConfigFacts.beliefFrom(
            summaryJson = summary(
                natures = """[{"increased":"attack","decreased":"magic_attack"},
                              {"increased":"speed","decreased":"attack"}]""",
                ivRanges = """{"hp":[42,54],"attack":[48,48],"speed":[42,60],
                                "defense":[0,0],"magic_attack":[54,60]}""",
            ),
            petSlot = 0,
            mapIv = rawIv,
            natureNameOf = natureNameOf,
        )!!
        assertEquals(1, row.slot)
        // snake ±对 → 规范短名（去重保序）。
        assertEquals(listOf("固执", "胆小"), row.natureNames)
        // 六维序 hp/attack/magic_attack/defense/magic_defense/speed；区间逐界映射。
        assertEquals(
            listOf(
                7 to 9,   // hp [42,54]
                8 to 8,   // attack [48,48]
                9 to 10,  // magic_attack [54,60]
                0 to 0,   // defense [0,0]（合法坍缩值 0）
                null to null, // magic_defense 键缺席 = 无信息
                7 to 10,  // speed [42,60]
            ),
            row.ivRanges,
        )
    }

    @Test
    fun `belief drops whole dim when either bound out of domain`() {
        val row = PanelConfigFacts.beliefFrom(
            summaryJson = summary(
                natures = """[{"increased":"speed","decreased":"magic_attack"}]""",
                // speed 下界 25 域外（stat_reverse 理论上不产，防御性验证）⇒ 整维置 null。
                ivRanges = """{"hp":[0,60],"speed":[25,60]}""",
            ),
            petSlot = 3,
            mapIv = rawIv,
            natureNameOf = natureNameOf,
        )!!
        assertEquals(0 to 10, row.ivRanges[0]) // hp [0,60] 两界域内
        assertEquals(null to null, row.ivRanges[5]) // speed 一界域外 ⇒ 整维无信息
        assertEquals(4, row.slot)
        assertEquals(listOf("开朗"), row.natureNames)
    }

    @Test
    fun `belief absent configs or malformed json returns null`() {
        // 无信念（has_belief=false / configs 缺席）⇒ null。
        assertNull(
            PanelConfigFacts.beliefFrom(
                """{"side":1,"pet_slot":0,"has_belief":false}""",
                0,
                mapIv = rawIv,
                natureNameOf = natureNameOf,
            ),
        )
        // 空/损坏 JSON ⇒ null（不崩）。
        assertNull(PanelConfigFacts.beliefFrom("", 0, mapIv = rawIv, natureNameOf = natureNameOf))
        assertNull(PanelConfigFacts.beliefFrom("{", 0, mapIv = rawIv, natureNameOf = natureNameOf))
    }
}
