package com.loyshowdown.core.data.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 速度对比分析器单元测试。
 *
 * 跨端对齐：镜像 Web `tests/speed-compare.test.ts`（同一需求的三端实现）。
 *
 * **刻意不测速度公式**（L1-018 游戏数值规则单一真相源）：配置速度由 ViewModel 经 Rust Core
 * （UniFFI `calculatePetStats`）计算后注入，[SpeedCompareAnalyzer] 只做结构运算。
 * 故 Web 侧 `computeConfiguredSpeed` / `resolveSpeedSide` 两组用例在本端不存在对应实现 ——
 * 速度值一律以手工给定值验证判定与定位逻辑。
 *
 * 覆盖：
 * - [SpeedCompareAnalyzer.natureName]：三档 → 性格名（复用 GameConstants.NATURE_OPTIONS 条目）。
 * - [SpeedCompareAnalyzer.buildSpeedReference]：速度降序、图鉴号并列序、形态去重。
 * - [SpeedCompareAnalyzer.locateOnSpeedLine]：更快 / 同速 / 更慢段计数、名次、百分比、
 *   邻接顺序（近 → 远）、全轴之外边界、同速轴不塌缩、空轴不崩溃。
 * - [SpeedCompareAnalyzer.searchPetForms]：精灵名 / 形态名命中、空串、无命中、limit、零种族值防御。
 * - [SpeedCompareAnalyzer.defaultMatchIndex]：主形态 → 无形态名 → 首个命中形态三级回退。
 * - [SpeedCompareAnalyzer.collectMatchedForms]：去重、MATCH_LIMIT(24) 上限、展平顺序。
 * - [SpeedCompareAnalyzer.compareSpeedSides]：A 快 / B 快 / 同速 tie 与 diff。
 * - 速度加成：[SpeedCompareAnalyzer.parseSpeedBonusValue] / [SpeedCompareAnalyzer.isValidSpeedBonusValue] /
 *   [SpeedCompareAnalyzer.stepSpeedBonus] / [SpeedCompareAnalyzer.applySpeedBonus]
 *   （固定值与百分比叠加口径、范围夹取、非法输入判定）。
 */
class SpeedCompareAnalyzerTest {

    // ── 构造辅助 ──

    /** 默认种族值（速度 100，六项均 > 0 以通过数据层防御过滤）。 */
    private val defaultStats = Stats(hp = 80, attack = 80, magicAttack = 80, defense = 80, magicDefense = 80, speed = 100)

    /** 种族值载体（避免逐个具名传参）。 */
    private data class Stats(
        val hp: Int,
        val attack: Int,
        val magicAttack: Int,
        val defense: Int,
        val magicDefense: Int,
        val speed: Int,
    )

    /** 形态工厂（仅填必要字段，其余走默认值；测试关注速度链路的结构运算）。 */
    private fun makeForm(
        formId: Int,
        petName: String = "测试精灵",
        formName: String = "",
        pokedexNo: Int = formId,
        primaryType: String = "normal",
        isPrimaryForm: Boolean = true,
        stats: Stats = defaultStats,
    ): PetForm = PetForm(
        id = "form_$formId",
        pokedexNo = pokedexNo,
        petName = petName,
        formName = formName,
        primaryType = primaryType,
        secondaryType = null,
        hp = stats.hp,
        attack = stats.attack,
        magicAttack = stats.magicAttack,
        defense = stats.defense,
        magicDefense = stats.magicDefense,
        speed = stats.speed,
        traitName = null,
        leaderTraitName = null,
        isPrimaryForm = isPrimaryForm,
    )

    /** 参照轴工厂（速度值手工给定，用于精确定位断言）。 */
    private fun makeRef(speeds: List<Int>): List<SpeedReferencePoint> =
        speeds.mapIndexed { i, fullSpeed ->
            SpeedReferencePoint(form = makeForm(formId = 100 + i, pokedexNo = 100 + i), fullSpeed = fullSpeed)
        }

    private fun makeEntry(form: PetForm, speed: Int): SpeedEntry =
        SpeedEntry(petName = form.petName, form = form, speed = speed)

    private fun makeGroup(speed: Int, entries: List<SpeedEntry>): SpeedGroup =
        SpeedGroup(speed = speed, entries = entries)

    private fun makeTier(level: SpeedTierLevel, groups: List<SpeedGroup>): SpeedTier =
        SpeedTier(level = level, groups = groups)

    private fun side(
        form: PetForm,
        nature: SpeedNatureLevel,
        iv: Int,
        speed: Int,
        bonus: SpeedBonus = DEFAULT_SPEED_BONUS,
    ): SpeedSideResult =
        SpeedSideResult(form = form, natureLevel = nature, ivUserView = iv, speed = speed, bonus = bonus)

    // ── 默认值常量（2026-09-13 用户确认口径） ──

    @Test
    fun `默认口径为加速性格 + 速度个体 10`() {
        assertEquals("默认性格档位应为加速", SpeedNatureLevel.Up, DEFAULT_SPEED_NATURE_LEVEL)
        assertEquals("默认速度个体（用户视角）应为 10", 10, DEFAULT_SPEED_IV)
    }

    // ── natureName ──

    @Test
    fun `natureName 三档均映射到 GameConstants 中的合法性格名`() {
        assertEquals("加速档应为速度+性格", "胆小 速度+ 物攻-", SpeedCompareAnalyzer.natureName(SpeedNatureLevel.Up))
        assertEquals("中性档应为不涉速性格", "聪明 魔攻+ 物攻-", SpeedCompareAnalyzer.natureName(SpeedNatureLevel.Neutral))
        assertEquals("减速档应为速度-性格", "冷静 魔攻+ 速度-", SpeedCompareAnalyzer.natureName(SpeedNatureLevel.Down))

        // 档位语义与性格名的速度项严格一致（交给 Rust damage-core 解析增减项）
        for (level in SpeedNatureLevel.entries) {
            assertTrue(
                "档位 $level 的性格名必须取自 NATURE_OPTIONS",
                SpeedCompareAnalyzer.natureName(level) in com.loyshowdown.core.data.constants.GameConstants.NATURE_OPTIONS,
            )
        }
        assertNotEquals(
            "三档性格名必须互不相同",
            SpeedCompareAnalyzer.natureName(SpeedNatureLevel.Up),
            SpeedCompareAnalyzer.natureName(SpeedNatureLevel.Down),
        )
    }

    // ── buildSpeedReference ──

    @Test
    fun `buildSpeedReference：速度严格降序（locateOnSpeedLine 的前提）`() {
        val entries = listOf(
            makeForm(formId = 41) to 200,
            makeForm(formId = 42) to 234,
            makeForm(formId = 43) to 152,
        )
        val ref = SpeedCompareAnalyzer.buildSpeedReference(entries)
        assertEquals("应保留下全部形态", 3, ref.size)
        assertEquals("满速值应为 [234, 200, 152]", listOf(234, 200, 152), ref.map { it.fullSpeed })
        for (i in 1 until ref.size) {
            assertTrue("参照轴必须降序", ref[i - 1].fullSpeed >= ref[i].fullSpeed)
        }
    }

    @Test
    fun `buildSpeedReference：同速度时按图鉴号升序、再按形态 id 升序`() {
        val entries = listOf(
            makeForm(formId = 52, pokedexNo = 9) to 200,
            makeForm(formId = 50, pokedexNo = 3) to 200,
            makeForm(formId = 51, pokedexNo = 3) to 200,
        )
        val ref = SpeedCompareAnalyzer.buildSpeedReference(entries)
        assertEquals("同速按图鉴号升序（3 < 9），同图鉴号按形态 id 升序", listOf("form_50", "form_51", "form_52"), ref.map { it.form.id })
    }

    @Test
    fun `buildSpeedReference：同一形态只出一行（按形态 id 去重，不按加成场景展开）`() {
        val form = makeForm(formId = 51)
        // 特性加成模式下速度线排行会展开为「1 层 / 2 层」两行，参照轴只关心形态本身
        val entries = listOf(form to 200, form to 350)
        val ref = SpeedCompareAnalyzer.buildSpeedReference(entries)
        assertEquals("参照轴按形态去重后仅 1 行", 1, ref.size)
        assertEquals("去重后保留首次出现的满速值", 200, ref.single().fullSpeed)
    }

    @Test
    fun `buildSpeedReference：空输入返回空轴`() {
        assertTrue(SpeedCompareAnalyzer.buildSpeedReference(emptyList()).isEmpty())
    }

    // ── locateOnSpeedLine ──

    @Test
    fun `locateOnSpeedLine：位于轴中部时更快同速更慢段计数、名次、百分比、标尺均正确`() {
        val ref = makeRef(listOf(200, 180, 160, 140, 120))
        val loc = SpeedCompareAnalyzer.locateOnSpeedLine(ref, 160)
        assertEquals("轴总长 5", 5, loc.total)
        assertEquals("200 / 180 快于我方", 2, loc.outspeededByCount)
        assertEquals("自身同速段 1", 1, loc.sameSpeedCount)
        assertEquals("140 / 120 慢于我方", 2, loc.outspeedCount)
        assertEquals("名次 3", 3, loc.rank)
        assertEquals("百分比 = round(2/5*100)", 40, loc.percentile)
        assertEquals("标尺下界 = 120 - pad 4", 116, loc.scaleMin)
        assertEquals("标尺上界 = 200 + pad 4", 204, loc.scaleMax)
    }

    @Test
    fun `locateOnSpeedLine：邻接名单为近到远顺序（更快段反转）`() {
        val ref = makeRef(listOf(200, 180, 160, 140, 120))
        val loc = SpeedCompareAnalyzer.locateOnSpeedLine(ref, 160)
        // 更快的近邻：180（最近）→ 200（最远）
        assertEquals("更快近邻应为 [180, 200]", listOf(180, 200), loc.justFaster.map { it.fullSpeed })
        // 更慢的近邻：140（最近）→ 120（更慢）
        assertEquals("更慢近邻应为 [140, 120]", listOf(140, 120), loc.justSlower.map { it.fullSpeed })
    }

    @Test
    fun `locateOnSpeedLine：快于全轴时名次 1、百分比 100、更快名单为空`() {
        val ref = makeRef(listOf(200, 180, 160, 140, 120))
        val loc = SpeedCompareAnalyzer.locateOnSpeedLine(ref, 300)
        assertEquals("无人快于我", 0, loc.outspeededByCount)
        assertEquals("全部 5 只慢于我", 5, loc.outspeedCount)
        assertEquals("名次 1", 1, loc.rank)
        assertEquals("百分比 100", 100, loc.percentile)
        assertTrue("更快名单为空", loc.justFaster.isEmpty())
        assertEquals("更慢名单含全轴", listOf(200, 180, 160, 140, 120), loc.justSlower.map { it.fullSpeed })
        assertTrue("标尺上界应包含被定位速度本身", loc.scaleMax > 300)
    }

    @Test
    fun `locateOnSpeedLine：慢于全轴时名次 total+1、百分比 0、更慢名单为空`() {
        val ref = makeRef(listOf(200, 180, 160, 140, 120))
        val loc = SpeedCompareAnalyzer.locateOnSpeedLine(ref, 100)
        assertEquals("全部 5 只快于我", 5, loc.outspeededByCount)
        assertEquals("无人慢于我", 0, loc.outspeedCount)
        assertEquals("名次 total+1", 6, loc.rank)
        assertEquals("百分比 0", 0, loc.percentile)
        assertTrue("更慢名单为空", loc.justSlower.isEmpty())
        // 更快段近 → 远：120 → 200
        assertEquals("更快名单应为 [120, 140, 160, 180, 200]", listOf(120, 140, 160, 180, 200), loc.justFaster.map { it.fullSpeed })
        assertTrue("标尺下界应包含被定位速度本身", loc.scaleMin < 100)
    }

    @Test
    fun `locateOnSpeedLine：同速段有多个形态时并列首名，同速计入相同名次`() {
        val ref = makeRef(listOf(200, 160, 160, 160, 100))
        val loc = SpeedCompareAnalyzer.locateOnSpeedLine(ref, 160)
        assertEquals("1 只快于我", 1, loc.outspeededByCount)
        assertEquals("3 只与我同速", 3, loc.sameSpeedCount)
        assertEquals("1 只慢于我", 1, loc.outspeedCount)
        assertEquals("并列首名 = 1 + 1", 2, loc.rank)
        assertEquals("百分比 = round(1/5*100)", 20, loc.percentile)
        assertEquals("更快名单 [200]", listOf(200), loc.justFaster.map { it.fullSpeed })
        assertEquals("更慢名单 [100]", listOf(100), loc.justSlower.map { it.fullSpeed })
    }

    @Test
    fun `locateOnSpeedLine：同速参照轴也不会塌缩为零宽标尺（pad 兜底不小于 1）`() {
        val ref = makeRef(listOf(150, 150, 150))
        val loc = SpeedCompareAnalyzer.locateOnSpeedLine(ref, 150)
        assertEquals("3 只与我同速", 3, loc.sameSpeedCount)
        assertEquals("无人慢于我", 0, loc.outspeedCount)
        assertEquals("无人快于我", 0, loc.outspeededByCount)
        assertEquals("名次 1", 1, loc.rank)
        assertTrue("标尺仍有宽度", loc.scaleMax > loc.scaleMin)
    }

    @Test
    fun `locateOnSpeedLine：空参照轴不崩溃（total 0）`() {
        val loc = SpeedCompareAnalyzer.locateOnSpeedLine(emptyList(), 150)
        assertEquals("轴总长 0", 0, loc.total)
        assertEquals("名次兜底 1", 1, loc.rank)
        assertEquals("百分比兜底 0", 0, loc.percentile)
        assertTrue("更快名单为空", loc.justFaster.isEmpty())
        assertTrue("更慢名单为空", loc.justSlower.isEmpty())
    }

    // ── locateMarkerSlot ──

    /** 分组工厂（速度手工给定；条目只用于满足结构，落位判定只看 group.speed）。 */
    private fun speedGroup(speed: Int): SpeedGroup =
        makeGroup(speed, listOf(makeEntry(makeForm(formId = speed, pokedexNo = speed), speed)))

    @Test
    fun `locateMarkerSlot：配置速度恰等于某分组速度时插在该分组之前（同速排该速段首位）`() {
        val tiers = listOf(
            makeTier(SpeedTierLevel.high, listOf(speedGroup(300), speedGroup(290))),
            makeTier(SpeedTierLevel.midHigh, listOf(speedGroup(270), speedGroup(260))),
        )
        assertEquals("恰等于 290 → 高速区间第 2 组之前", SpeedMarkerSlot(tierIndex = 0, groupIndex = 1), SpeedCompareAnalyzer.locateMarkerSlot(tiers, 290))
        assertEquals("恰等于 270 → 中高速区间首位", SpeedMarkerSlot(tierIndex = 1, groupIndex = 0), SpeedCompareAnalyzer.locateMarkerSlot(tiers, 270))
    }

    @Test
    fun `locateMarkerSlot：速度落在两分组之间时插在首个不快于它的分组之前`() {
        val tiers = listOf(
            makeTier(SpeedTierLevel.high, listOf(speedGroup(300), speedGroup(280))),
            makeTier(SpeedTierLevel.midHigh, listOf(speedGroup(250), speedGroup(240))),
        )
        // 270 < 280 且 270 > 250 → 落在中高速区间首位
        assertEquals(SpeedMarkerSlot(tierIndex = 1, groupIndex = 0), SpeedCompareAnalyzer.locateMarkerSlot(tiers, 270))
    }

    @Test
    fun `locateMarkerSlot：快于全部分组时落在首个区间首位`() {
        val tiers = listOf(
            makeTier(SpeedTierLevel.high, listOf(speedGroup(300), speedGroup(290))),
            makeTier(SpeedTierLevel.low, listOf(speedGroup(200))),
        )
        assertEquals(SpeedMarkerSlot(tierIndex = 0, groupIndex = 0), SpeedCompareAnalyzer.locateMarkerSlot(tiers, 999))
    }

    @Test
    fun `locateMarkerSlot：慢于全部分组时追加到最后一个非空区间末尾（跳过空区间）`() {
        val tiers = listOf(
            makeTier(SpeedTierLevel.high, listOf(speedGroup(300))),
            makeTier(SpeedTierLevel.low, listOf(speedGroup(200), speedGroup(190))),
            makeTier(SpeedTierLevel.midLow, emptyList()),
        )
        assertEquals(SpeedMarkerSlot(tierIndex = 1, groupIndex = 2), SpeedCompareAnalyzer.locateMarkerSlot(tiers, 1))
    }

    @Test
    fun `locateMarkerSlot：区间全空（无任何分组）时返回 null`() {
        assertEquals(null, SpeedCompareAnalyzer.locateMarkerSlot(emptyList(), 250))
        assertEquals(
            null,
            SpeedCompareAnalyzer.locateMarkerSlot(
                listOf(makeTier(SpeedTierLevel.high, emptyList()), makeTier(SpeedTierLevel.low, emptyList())),
                250,
            ),
        )
    }

    // ── invertTiers / 颠倒速度视图（2026-11-05） ──

    @Test
    fun `invertTiers：档位与同档分组整体镜像（低速在前），且自反（两次调用回到原序）`() {
        val tiers = listOf(
            makeTier(SpeedTierLevel.high, listOf(speedGroup(300), speedGroup(290))),
            makeTier(SpeedTierLevel.mid, listOf(speedGroup(250))),
            makeTier(SpeedTierLevel.low, listOf(speedGroup(200), speedGroup(190))),
        )
        val inverted = SpeedCompareAnalyzer.invertTiers(tiers)
        assertEquals(
            "档位顺序镜像（低速在前）",
            listOf(SpeedTierLevel.low, SpeedTierLevel.mid, SpeedTierLevel.high),
            inverted.map { it.level },
        )
        assertEquals("低档内分组同为升序", listOf(190, 200), inverted[0].groups.map { it.speed })
        assertEquals("高档内分组同为升序", listOf(290, 300), inverted[2].groups.map { it.speed })
        // 自反：VM 切换开关时直接翻转当前 tiers、无需重跑排行
        val restored = SpeedCompareAnalyzer.invertTiers(inverted)
        assertEquals(tiers.map { it.level }, restored.map { it.level })
        assertEquals(tiers[2].groups.map { it.speed }, restored[2].groups.map { it.speed })
    }

    @Test
    fun `locateMarkerSlot（颠倒视图）：比较方向镜像 —— 最慢落首档首位、最快落末档末尾`() {
        val inverted = SpeedCompareAnalyzer.invertTiers(
            listOf(
                makeTier(SpeedTierLevel.high, listOf(speedGroup(300), speedGroup(290))),
                makeTier(SpeedTierLevel.low, listOf(speedGroup(200), speedGroup(190))),
            ),
        )
        // 比全部都慢 → 升序列表开头（低速档首位）
        assertEquals(SpeedMarkerSlot(tierIndex = 0, groupIndex = 0), SpeedCompareAnalyzer.locateMarkerSlot(inverted, 1, inverted = true))
        // 比全部都快 → 升序列表末尾（高速档末尾）
        assertEquals(SpeedMarkerSlot(tierIndex = 1, groupIndex = 2), SpeedCompareAnalyzer.locateMarkerSlot(inverted, 999, inverted = true))
        // 中间值：插在首个「不慢于它」的分组之前（190 之后、200 之前）
        assertEquals(SpeedMarkerSlot(tierIndex = 0, groupIndex = 1), SpeedCompareAnalyzer.locateMarkerSlot(inverted, 195, inverted = true))
    }

    // ── searchPetForms ──

    @Test
    fun `searchPetForms：精灵名与形态名均可命中`() {
        val forms = listOf(
            makeForm(formId = 11, petName = "雷鸣兽"),
            makeForm(formId = 12, petName = "水滴", formName = "水系形态"),
        )
        assertEquals("精灵名命中 1 条", 1, SpeedCompareAnalyzer.searchPetForms(forms, "雷鸣").size)
        assertEquals("精灵名精确命中的形态", "form_12", SpeedCompareAnalyzer.searchPetForms(forms, "水滴").single().id)
        assertEquals("形态名命中同一形态", "form_12", SpeedCompareAnalyzer.searchPetForms(forms, "水系").single().id)
    }

    @Test
    fun `searchPetForms：空串或纯空白返回空列表`() {
        val forms = listOf(makeForm(formId = 11, petName = "雷鸣兽"))
        assertTrue("空串返回空", SpeedCompareAnalyzer.searchPetForms(forms, "").isEmpty())
        assertTrue("纯空白返回空", SpeedCompareAnalyzer.searchPetForms(forms, "   ").isEmpty())
    }

    @Test
    fun `searchPetForms：无命中返回空列表`() {
        val forms = listOf(makeForm(formId = 11, petName = "雷鸣兽"))
        assertTrue(SpeedCompareAnalyzer.searchPetForms(forms, "不存在的东西").isEmpty())
    }

    @Test
    fun `searchPetForms：limit 生效（默认 12，可显式收窄）`() {
        val forms = (0 until 30).map { makeForm(formId = 200 + it, petName = "测试精灵") }
        assertEquals("显式 limit 5", 5, SpeedCompareAnalyzer.searchPetForms(forms, "测试", limit = 5).size)
        assertEquals("默认上限 12", 12, SpeedCompareAnalyzer.searchPetForms(forms, "测试").size)
    }

    @Test
    fun `searchPetForms：零种族值形态被防御性跳过`() {
        val dirty = makeForm(formId = 31, petName = "异常精灵", stats = defaultStats.copy(hp = 0))
        val forms = listOf(dirty, makeForm(formId = 32, petName = "正常精灵"))
        val hits = SpeedCompareAnalyzer.searchPetForms(forms, "精灵")
        assertEquals("脏数据形态被跳过，仅剩正常形态", 1, hits.size)
        assertEquals("form_32", hits.single().id)
    }

    // ── defaultMatchIndex ──

    @Test
    fun `defaultMatchIndex：优先主形态`() {
        val forms = listOf(
            makeForm(formId = 1, formName = "变体", isPrimaryForm = false),
            makeForm(formId = 2, formName = "默认", isPrimaryForm = true),
            makeForm(formId = 3, formName = "", isPrimaryForm = false),
        )
        assertEquals("应命中主形态（下标 1）", 1, SpeedCompareAnalyzer.defaultMatchIndex(forms))
    }

    @Test
    fun `defaultMatchIndex：无主形态时回退无形态名形态`() {
        val forms = listOf(
            makeForm(formId = 1, formName = "变体甲", isPrimaryForm = false),
            makeForm(formId = 2, formName = "", isPrimaryForm = false),
        )
        assertEquals("应命中无形态名形态（下标 1）", 1, SpeedCompareAnalyzer.defaultMatchIndex(forms))
    }

    @Test
    fun `defaultMatchIndex：无主形态且全具名时回退首个命中形态`() {
        val forms = listOf(
            makeForm(formId = 1, formName = "变体甲", isPrimaryForm = false),
            makeForm(formId = 2, formName = "变体乙", isPrimaryForm = false),
        )
        assertEquals("回退下标 0", 0, SpeedCompareAnalyzer.defaultMatchIndex(forms))
        assertEquals("空列表兜底 0", 0, SpeedCompareAnalyzer.defaultMatchIndex(emptyList()))
    }

    // ── collectMatchedForms ──

    @Test
    fun `collectMatchedForms：按区间顺序展平并去重（同一形态不重复）`() {
        val form = makeForm(formId = 81, petName = "警戒兽")
        val other = makeForm(formId = 82, petName = "警戒兽甲")
        // 同一形态在特性加成模式下会同时出现在「1 层 / 2 层」两个分组 → 必须去重
        val tiers = listOf(
            makeTier(SpeedTierLevel.high, listOf(makeGroup(300, listOf(makeEntry(form, 350))), makeGroup(250, listOf(makeEntry(form, 300))))),
            makeTier(SpeedTierLevel.mid, listOf(makeGroup(200, listOf(makeEntry(other, 200))))),
        )
        val matches = SpeedCompareAnalyzer.collectMatchedForms(tiers)
        assertEquals("去重后 2 条", 2, matches.size)
        assertEquals("顺序为区间由高到低展平", listOf("form_81", "form_82"), matches.map { it.id })
    }

    @Test
    fun `collectMatchedForms：宽泛命中受 MATCH_LIMIT(24) 上限约束`() {
        val entries = (0 until 30).map { makeEntry(makeForm(formId = 300 + it, petName = "测试精灵"), 300 - it) }
        val tiers = listOf(makeTier(SpeedTierLevel.high, listOf(makeGroup(300, entries))))
        val matches = SpeedCompareAnalyzer.collectMatchedForms(tiers)
        assertEquals("截断到 MATCH_LIMIT", 24, matches.size)
        assertEquals("去重校验：形态 id 唯一", 24, matches.map { it.id }.toSet().size)
    }

    @Test
    fun `collectMatchedForms：可显式收窄上限且空区间返回空`() {
        val entries = (0 until 10).map { makeEntry(makeForm(formId = 400 + it, petName = "测试精灵"), 300 - it) }
        val tiers = listOf(makeTier(SpeedTierLevel.high, listOf(makeGroup(300, entries))))
        assertEquals("显式 limit 3", 3, SpeedCompareAnalyzer.collectMatchedForms(tiers, limit = 3).size)
        assertEquals("空区间列表返回空", 0, SpeedCompareAnalyzer.collectMatchedForms(emptyList()).size)
    }

    // ── 速度加成（用户推演参数，对齐 Web speedCompareCore.ts 同名用例） ──

    @Test
    fun `parseSpeedBonusValue：合法整数（含正负号与 % 后缀）解析为数值`() {
        assertEquals(10, SpeedCompareAnalyzer.parseSpeedBonusValue("10"))
        assertEquals("+10 应解析为 10（正号被消化）", 10, SpeedCompareAnalyzer.parseSpeedBonusValue("+10"))
        assertEquals("-30 允许负值", -30, SpeedCompareAnalyzer.parseSpeedBonusValue("-30"))
        assertEquals("10% 的百分号被剥离，数值仍为 10", 10, SpeedCompareAnalyzer.parseSpeedBonusValue("10%"))
        assertEquals("首尾空白被裁剪", 20, SpeedCompareAnalyzer.parseSpeedBonusValue(" 20 "))
        assertEquals(0, SpeedCompareAnalyzer.parseSpeedBonusValue("0"))
    }

    @Test
    fun `parseSpeedBonusValue：空串 非数字 小数 超范围均为 null（UI 据此给轻提示）`() {
        assertEquals("空串", null, SpeedCompareAnalyzer.parseSpeedBonusValue(""))
        assertEquals("纯符号", null, SpeedCompareAnalyzer.parseSpeedBonusValue("-"))
        assertEquals("非数字", null, SpeedCompareAnalyzer.parseSpeedBonusValue("abc"))
        assertEquals("小数不支持", null, SpeedCompareAnalyzer.parseSpeedBonusValue("1.5"))
        assertEquals("双百分号", null, SpeedCompareAnalyzer.parseSpeedBonusValue("10%%"))
        assertEquals("超上界", null, SpeedCompareAnalyzer.parseSpeedBonusValue((SPEED_BONUS_MAX + 1).toString()))
        assertEquals("超下界", null, SpeedCompareAnalyzer.parseSpeedBonusValue((SPEED_BONUS_MIN - 1).toString()))
    }

    @Test
    fun `isValidSpeedBonusValue：范围边界 -999 与 999 合法，越界非法`() {
        assertTrue(SpeedCompareAnalyzer.isValidSpeedBonusValue(SPEED_BONUS_MIN))
        assertTrue(SpeedCompareAnalyzer.isValidSpeedBonusValue(SPEED_BONUS_MAX))
        assertTrue("0 合法", SpeedCompareAnalyzer.isValidSpeedBonusValue(0))
        assertTrue("负数合法", SpeedCompareAnalyzer.isValidSpeedBonusValue(-1))
        assertEquals(false, SpeedCompareAnalyzer.isValidSpeedBonusValue(SPEED_BONUS_MIN - 1))
        assertEquals(false, SpeedCompareAnalyzer.isValidSpeedBonusValue(SPEED_BONUS_MAX + 1))
    }

    @Test
    fun `stepSpeedBonus：每次步进一个单位（10），并在合法范围两端夹取`() {
        assertEquals("步进单位 = 10", 10, SPEED_BONUS_STEP)
        assertEquals(10, SpeedCompareAnalyzer.stepSpeedBonus(0, SPEED_BONUS_STEP))
        assertEquals(-10, SpeedCompareAnalyzer.stepSpeedBonus(0, -SPEED_BONUS_STEP))
        assertEquals("上界夹取", SPEED_BONUS_MAX, SpeedCompareAnalyzer.stepSpeedBonus(SPEED_BONUS_MAX, SPEED_BONUS_STEP))
        assertEquals("下界夹取", SPEED_BONUS_MIN, SpeedCompareAnalyzer.stepSpeedBonus(SPEED_BONUS_MIN, -SPEED_BONUS_STEP))
    }

    @Test
    fun `applySpeedBonus：固定值直接相加 百分比以加完固定值后的速度为基准四舍五入`() {
        // Flat：base + flat（允许负值）
        assertEquals(210, SpeedCompareAnalyzer.applySpeedBonus(200, SpeedBonus(flat = 10)))
        assertEquals(150, SpeedCompareAnalyzer.applySpeedBonus(200, SpeedBonus(flat = -50)))
        assertEquals("默认加成 = 无变化", 200, SpeedCompareAnalyzer.applySpeedBonus(200, DEFAULT_SPEED_BONUS))
        // Percent：round((base + flat) × (1 + percent / 100))
        assertEquals(220, SpeedCompareAnalyzer.applySpeedBonus(200, SpeedBonus(percent = 10)))
        assertEquals(180, SpeedCompareAnalyzer.applySpeedBonus(200, SpeedBonus(percent = -10)))
        assertEquals("205 × 1.1 = 225.5 四舍五入为 226", 226, SpeedCompareAnalyzer.applySpeedBonus(205, SpeedBonus(percent = 10)))
    }

    @Test
    fun `applySpeedBonus：固定值与百分比同时生效（先固定值 后百分比）`() {
        // (200 + 20) × 1.1 = 242
        assertEquals(242, SpeedCompareAnalyzer.applySpeedBonus(200, SpeedBonus(flat = 20, percent = 10)))
        // (200 - 20) × 0.9 = 162
        assertEquals(162, SpeedCompareAnalyzer.applySpeedBonus(200, SpeedBonus(flat = -20, percent = -10)))
        // 百分比基准 = 加完固定值后的速度：(200 + 10) × 1.1 = 231（若误以配置速度 200 为基准则为 230）
        assertEquals("百分比基准含固定值", 231, SpeedCompareAnalyzer.applySpeedBonus(200, SpeedBonus(flat = 10, percent = 10)))
    }

    @Test
    fun `applySpeedBonus：默认口径为固定值 0 且百分比 0（无加成）`() {
        assertEquals(0, DEFAULT_SPEED_BONUS.flat)
        assertEquals(0, DEFAULT_SPEED_BONUS.percent)
    }

    // ── compareSpeedSides ──

    @Test
    fun `compareSpeedSides：A 更快时 faster=A，diff 为速度差`() {
        val result = SpeedCompareAnalyzer.compareSpeedSides(
            side(makeForm(formId = 1), SpeedNatureLevel.Up, 10, 234),
            side(makeForm(formId = 2), SpeedNatureLevel.Neutral, 10, 195),
        )
        assertEquals("A 更快", SpeedCompareWinner.A, result.faster)
        assertEquals("diff = |234 - 195|", 39, result.diff)
        assertEquals("A 侧速度透传", 234, result.a.speed)
        assertEquals("B 侧速度透传", 195, result.b.speed)
    }

    @Test
    fun `compareSpeedSides：B 更快时 faster=B，diff 取绝对值`() {
        val result = SpeedCompareAnalyzer.compareSpeedSides(
            side(makeForm(formId = 3), SpeedNatureLevel.Down, 7, 150),
            side(makeForm(formId = 3), SpeedNatureLevel.Up, 10, 234),
        )
        assertEquals("B 更快", SpeedCompareWinner.B, result.faster)
        assertEquals("diff = |150 - 234|（绝对值）", 84, result.diff)
    }

    @Test
    fun `compareSpeedSides：完全同速时 faster=Tie，diff=0`() {
        val form = makeForm(formId = 4)
        val result = SpeedCompareAnalyzer.compareSpeedSides(
            side(form, SpeedNatureLevel.Neutral, 9, 200),
            side(form, SpeedNatureLevel.Neutral, 9, 200),
        )
        assertEquals("同速判定为平局", SpeedCompareWinner.Tie, result.faster)
        assertEquals("diff 为 0", 0, result.diff)
    }

    @Test
    fun `compareSpeedSides：结果保留双方配置（形态、档位、个体、加成）`() {
        val bonusA = SpeedBonus(percent = 10)
        val bonusB = SpeedBonus(flat = -20)
        val a = side(makeForm(formId = 5), SpeedNatureLevel.Up, 8, 210, bonusA)
        val b = side(makeForm(formId = 6), SpeedNatureLevel.Down, 7, 160, bonusB)
        val result = SpeedCompareAnalyzer.compareSpeedSides(a, b)
        assertEquals("A 形态保留", "form_5", result.a.form.id)
        assertEquals("A 档位保留", SpeedNatureLevel.Up, result.a.natureLevel)
        assertEquals("A 个体保留", 8, result.a.ivUserView)
        assertEquals("A 加成保留", bonusA, result.a.bonus)
        assertEquals("B 形态保留", "form_6", result.b.form.id)
        assertEquals("B 档位保留", SpeedNatureLevel.Down, result.b.natureLevel)
        assertEquals("B 个体保留", 7, result.b.ivUserView)
        assertEquals("B 加成保留", bonusB, result.b.bonus)
    }

    @Test
    fun `compareSpeedSides：加成抬速后判定随之翻转（B 侧从慢于变为快于 A）`() {
        val formA = makeForm(formId = 7)
        val formB = makeForm(formId = 8)
        // 配置速度 A 200 > B 190；B 叠加固定 +20 后 210 > A 200
        val flipped = SpeedCompareAnalyzer.compareSpeedSides(
            side(formA, SpeedNatureLevel.Up, 10, 200),
            side(formB, SpeedNatureLevel.Up, 10, 210, SpeedBonus(flat = 20)),
        )
        assertEquals("加成后的 B 侧获胜", SpeedCompareWinner.B, flipped.faster)
        assertEquals("diff = |200 - 210|", 10, flipped.diff)
    }
}
