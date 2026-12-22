package com.loyshowdown.app.overlay

import com.google.gson.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ADR-514 P1：敌方信念 seed 载荷判定纯函数单测（不触 FFI / Android）。
 *
 * 锁定口径：
 * 1. L1/L2 命中且 nature 三段式 + ivs 六维齐全（0..=60）→ 可 seed，来源分别留痕
 *    formation-l1 / plaza-l2；
 * 2. FALLBACK（wiki/使用率推测，ADR-263 停发档）→ 不 seed；
 * 3. 字段不全 / 越界 → 不 seed（不猜）；
 * 4. 裸名 nature（无「增+ 减-」后缀）→ 不 seed（不补造后缀）；
 * 5. ivDerived=true（老数据 60/0 推导或 iv_values 缺键 0 填）→ 不 seed（L1-019）。
 */
class EnemyBeliefSeedSpecTest {

    private fun config(
        source: EnemyConfigSource,
        natureName: String = "胆小 速度+ 物攻-",
        ivs: IntArray = intArrayOf(42, 60, 0, 48, 54, 60),
        ivDerived: Boolean = false,
    ): EnemyPetConfig = EnemyPetConfig(
        petFormUid = "pet-1",
        natureName = natureName,
        ivs = ivs,
        skillNames = emptyList(),
        bloodlineType = null,
        bloodlineElement = null,
        ivDerived = ivDerived,
        source = source,
    )

    @Test
    fun `TEMPLATE_L1 齐全时可 seed 且来源为 formation-l1`() {
        val spec = enemyBeliefSeedSpec(config(EnemyConfigSource.TEMPLATE_L1))
        assertNotNull(spec)
        assertEquals("胆小 速度+ 物攻-", spec!!.nature)
        assertEquals(42, spec.ivHp)
        assertEquals(60, spec.ivAttack)
        assertEquals(0, spec.ivMagicAttack)
        assertEquals(48, spec.ivDefense)
        assertEquals(54, spec.ivMagicDefense)
        assertEquals(60, spec.ivSpeed)
        assertEquals("formation-l1", spec.source)
    }

    @Test
    fun `SINGLE_L2 齐全时可 seed 且来源为 plaza-l2`() {
        val spec = enemyBeliefSeedSpec(config(EnemyConfigSource.SINGLE_L2))
        assertNotNull(spec)
        assertEquals("plaza-l2", spec!!.source)
    }

    @Test
    fun `FALLBACK 不 seed`() {
        assertNull(enemyBeliefSeedSpec(config(EnemyConfigSource.FALLBACK)))
    }

    @Test
    fun `配置缺省不 seed`() {
        assertNull(enemyBeliefSeedSpec(null))
    }

    @Test
    fun `裸名 nature 不 seed`() {
        assertNull(enemyBeliefSeedSpec(config(EnemyConfigSource.TEMPLATE_L1, natureName = "聪明")))
    }

    @Test
    fun `两段或空 nature 不 seed`() {
        assertNull(enemyBeliefSeedSpec(config(EnemyConfigSource.SINGLE_L2, natureName = "聪明 魔攻+")))
        assertNull(
            enemyBeliefSeedSpec(config(EnemyConfigSource.SINGLE_L2, natureName = "聪明 魔攻+ 物攻- 多余")),
        )
        assertNull(enemyBeliefSeedSpec(config(EnemyConfigSource.SINGLE_L2, natureName = "")))
    }

    @Test
    fun `中性性格串不 seed`() {
        assertNull(enemyBeliefSeedSpec(config(EnemyConfigSource.SINGLE_L2, natureName = "无修正")))
    }

    @Test
    fun `ivs 少于六维不 seed`() {
        assertNull(
            enemyBeliefSeedSpec(
                config(EnemyConfigSource.TEMPLATE_L1, ivs = intArrayOf(60, 60, 60, 60, 60)),
            ),
        )
    }

    @Test
    fun `ivs 越界不 seed`() {
        assertNull(
            enemyBeliefSeedSpec(
                config(EnemyConfigSource.TEMPLATE_L1, ivs = intArrayOf(61, 0, 0, 0, 0, 0)),
            ),
        )
        assertNull(
            enemyBeliefSeedSpec(
                config(EnemyConfigSource.TEMPLATE_L1, ivs = intArrayOf(-1, 0, 0, 0, 0, 0)),
            ),
        )
    }

    @Test
    fun `ivDerived 为真时不 seed`() {
        assertNull(
            enemyBeliefSeedSpec(
                config(EnemyConfigSource.TEMPLATE_L1, ivDerived = true),
            ),
        )
        assertNull(
            enemyBeliefSeedSpec(
                config(EnemyConfigSource.SINGLE_L2, ivDerived = true),
            ),
        )
    }

    @Test
    fun `iv_values 缺键 0 填构造的 config 标记 derive 且不 seed`() {
        val json = JsonObject().apply {
            addProperty("nature_name", "胆小 速度+ 物攻-")
            add(
                "iv_values",
                JsonObject().apply {
                    addProperty("hp", 42)
                    addProperty("attack", 60)
                    addProperty("magic_attack", 0)
                    addProperty("defense", 48)
                    addProperty("magic_defense", 54)
                    // 缺 speed 键 ⇒ 旧实现 0 填，现须标 ivDerived=true
                },
            )
        }
        val cfg = buildEnemyConfig("pet-1", json, EnemyConfigSource.SINGLE_L2)
        assertTrue("iv_values 缺键必须标 ivDerived", cfg.ivDerived)
        assertEquals(0, cfg.ivs[5])
        assertNull("缺键 0 填是近似值，不得 seed", enemyBeliefSeedSpec(cfg))
    }

    @Test
    fun `iv_values 六键齐全时不标 derived 且可 seed`() {
        val json = JsonObject().apply {
            addProperty("nature_name", "胆小 速度+ 物攻-")
            add(
                "iv_values",
                JsonObject().apply {
                    addProperty("hp", 42)
                    addProperty("attack", 60)
                    addProperty("magic_attack", 48)
                    addProperty("defense", 54)
                    addProperty("magic_defense", 60)
                    addProperty("speed", 42)
                },
            )
        }
        val cfg = buildEnemyConfig("pet-1", json, EnemyConfigSource.TEMPLATE_L1)
        assertFalse("六键齐全且未显式派生 ⇒ ivDerived=false", cfg.ivDerived)
        val spec = enemyBeliefSeedSpec(cfg)
        assertNotNull(spec)
        assertEquals("formation-l1", spec!!.source)
    }
}
