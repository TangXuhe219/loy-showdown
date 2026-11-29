package com.loyshowdown.app.service

import com.loyshowdown.feature.battleui.contract.BattleBannerParserContract
import com.loyshowdown.feature.battleui.contract.describe
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * [BattleBannerParser] 单元测试（ADR-012 P0 / P0+）。
 *
 * 覆盖：
 * - **S0 句式白名单**：UI 噪音 / 精灵名碎片 / 形近乱码 → `Unknown(droppedAsNoise=true)`；
 *   四类句式**零误杀**
 * - **G4 按行拆分**：多行粘连全部非噪声行各自成事件（ADR-103 批 A5）；`parse` 折算首行
 * - **G5 字段净化**：应对前缀剥离（`isCounter`）、星标 OCR 变体（`食1`）、中间 `!` 分段
 * - **G6 模糊匹配**：精灵名后缀编辑距离 ≤1（`裴卡` → 候选 `裘卡`）
 * - **繁体 OCR 支持**：白名单门控 / 句式标记定位 / 名称比对按**折叠副本**进行，
 *   展示字段恒为 OCR 原文（2026-09-17）
 * - **回归基线**：两份录像 473 条有效事件零误杀（ADR-012 §五）
 *
 * ✅ 符合 L2-004（纯逻辑可单测）
 */
class BattleBannerParserTest {

    private lateinit var parser: BattleBannerParser

    /**
     * 折叠替身：仅覆盖用例字符（生产映射表在 Rust Core，单一真相源 L1-016）。
     * 与生产同语义——逐字符 1:1、等长，故折叠副本下标与原文一一对应。
     */
    private val fakeFold: (String) -> String = { text ->
        text.map { c -> TRAD_TO_SIMP_TEST[c] ?: c }.joinToString("")
    }

    /**
     * 折叠替身构造的解析器（覆盖繁体路径）。
     *
     * JVM 单测无 UniFFI 原生库，生产 [NameNormalizer] 会退化为原样返回（折叠成 no-op），
     * 无法验证繁体接线；故经主构造注入测试用替身映射。
     */
    private val tradParser: BattleBannerParser by lazy { BattleBannerParser(fakeFold) }

    /** 我方候选精灵：`裘卡`（自定义名同官方名）。 */
    private val myPets = listOf(
        BattleBannerParserContract.PetRef(petName = "裘卡", displayName = "裘卡", formId = "f001"),
        BattleBannerParserContract.PetRef(petName = "逐风的石刺晰", displayName = "逐风的石刺晰", formId = "f002"),
    )

    /** 敌方候选精灵：官方名 + 自定义名（验证候选名优先级）。 */
    private val enemyPets = listOf(
        BattleBannerParserContract.PetRef(petName = "罗隐", displayName = "买不到的隐藏款", formId = "f003"),
    )

    @Before
    fun setUp() {
        parser = BattleBannerParser()
    }

    // ---------------------------------------------------------------- S0 白名单

    @Test
    fun `S0 - UI 噪音判为已知噪声`() {
        assertDropped("我方战况")
        assertDropped("3静态信息\n④AI军师\n记录中\nG)血量")
        assertDropped("个设置\n更新")
    }

    @Test
    fun `S0 - 精灵名碎片与数字符号判为已知噪声`() {
        assertDropped("裴卡")
        assertDropped("、裴卡")
        assertDropped("|裴卡")
        assertDropped("OT")
        assertDropped("E4")
        assertDropped("★2")
        assertDropped("會2")
        assertDropped("140")
        assertDropped("o00000")
    }

    @Test
    fun `S0 - OCR 形近乱码判为已知噪声`() {
        assertDropped("棒棒糖吓不知,")
        assertDropped("棒棒糖咖不a,")
        assertDropped("2月于心I口问")
        assertDropped("公z*]")
    }

    @Test
    fun `S0 - 白名单严禁包含应对`() {
        // 「应对」单独出现不构成句式，实测加入白名单会让 Unknown 从 4 反弹到 13。
        assertDropped("应对")
        assertDropped("应对!毒囊")
    }

    @Test
    fun `S0 - 四类句式零误杀`() {
        assertTrue(parser.parse(MY, "泡泡糖味猫猫召唤了罗隐!", myPets, enemyPets) is BattleBannerParserContract.Switch)
        assertTrue(parser.parse(MY, "裘卡使出了★2毒囊!", myPets, enemyPets) is BattleBannerParserContract.UseSkill)
        assertTrue(parser.parse(MY, "特性:司", myPets, enemyPets) is BattleBannerParserContract.TraitEffect)
        assertTrue(parser.parse(MY, "对手已逃跑", myPets, enemyPets) is BattleBannerParserContract.Surrendered)
    }

    // ---------------------------------------------------------------- G4 按行拆分

    @Test
    fun `G4 - 多行粘连取首个非噪声结果`() {
        val ev = parser.parse(MY, "我方战况\n裘卡使出了★2毒囊!", myPets, enemyPets)
        assertTrue(ev is BattleBannerParserContract.UseSkill)
        assertEquals("毒囊", (ev as BattleBannerParserContract.UseSkill).skillName)
    }

    @Test
    fun `G4 - 全噪声多行整体判为噪声`() {
        assertDropped("我方战况\n棒棒糖吓不知,")
    }

    // ---------------------------------------------------------------- G5 字段净化

    @Test
    fun `G5 - 应对前缀剥离并置 isCounter`() {
        val ev = parser.parse(MY, "裘卡使出了★2应对!毒囊!", myPets, enemyPets) as BattleBannerParserContract.UseSkill
        assertEquals("毒囊", ev.skillName)
        assertTrue(ev.isCounter)
        assertEquals(2, ev.star)
    }

    @Test
    fun `G5 - 非应对句式 isCounter 为 false`() {
        val ev = parser.parse(MY, "裘卡使出了★2毒囊!", myPets, enemyPets) as BattleBannerParserContract.UseSkill
        assertEquals("毒囊", ev.skillName)
        assertFalse(ev.isCounter)
    }

    @Test
    fun `G5 - 星标 OCR 变体与空格容错`() {
        // 「★1」被 OCR 成「食1」，且应对后带空格
        val ev = parser.parse(MY, "裘卡使出了食1应对!防御", myPets, enemyPets) as BattleBannerParserContract.UseSkill
        assertEquals(1, ev.star)
        assertEquals("防御", ev.skillName)
        assertTrue(ev.isCounter)
    }

    @Test
    fun `G5 - 关键字归一 便出了 识别为 使出了`() {
        val ev = parser.parse(MY, "裘卡便出了★2应对!毒囊!", myPets, enemyPets) as BattleBannerParserContract.UseSkill
        assertEquals("毒囊", ev.skillName)
        assertEquals(2, ev.star)
        assertTrue(ev.isCounter)
        assertEquals("裘卡", ev.pet?.label)
    }

    @Test
    fun `G5 - 关键字归一 使便出了 识别为 使出了`() {
        val ev = parser.parse(MY, "裘卡使便出了★2毒囊!", myPets, enemyPets) as BattleBannerParserContract.UseSkill
        assertEquals("毒囊", ev.skillName)
        assertFalse(ev.isCounter)
    }

    @Test
    fun `G5 - 星标 OCR 变体与前导空格容错`() {
        // 实测变体：「冷0」「會1」「ォ0」「*0」均为「★N」的 OCR 误识，且可能带前导空格
        assertEquals(0, (parser.parse(MY, "裘卡使出了冷0聚能!", myPets, enemyPets) as BattleBannerParserContract.UseSkill).star)
        assertEquals(1, (parser.parse(MY, "裘卡使出了會1防御!", myPets, enemyPets) as BattleBannerParserContract.UseSkill).star)
        assertEquals(4, (parser.parse(MY, "裘卡使出了 ★4折射!", myPets, enemyPets) as BattleBannerParserContract.UseSkill).star)
    }

    @Test
    fun `G5 - 无星级技能 star 为 null`() {
        // 「聚能」这类普通技能本就不带 ★N，star 为 null 是正确行为
        val ev = parser.parse(MY, "裘卡使出了聚能!", myPets, enemyPets) as BattleBannerParserContract.UseSkill
        assertNull(ev.star)
        assertEquals("聚能", ev.skillName)
    }

    @Test
    fun `G5 - 星标后无技能名时 skillName 为 null`() {
        val ev = parser.parse(MY, "裘卡使出了★0", myPets, enemyPets) as BattleBannerParserContract.UseSkill
        assertEquals(0, ev.star)
        assertNull(ev.skillName)
    }

    // ---------------------------------------------------------------- G6 模糊匹配

    @Test
    fun `G6 - 精灵名形近误识经编辑距离匹配命中`() {
        // 「裴卡」vs 候选「裘卡」编辑距离 1
        val ev = parser.parse(MY, "裴卡使出了★2毒囊!", myPets, enemyPets) as BattleBannerParserContract.UseSkill
        assertEquals("裘卡", ev.pet?.label)
    }

    @Test
    fun `G6 - 精确后缀匹配优先于模糊匹配`() {
        // 后缀「石刺晰」精确命中，不应被模糊匹配到更短的候选
        val ev = parser.parse(MY, "完美的逐风的石刺晰使出了★2毒囊!", myPets, enemyPets) as BattleBannerParserContract.UseSkill
        assertEquals("逐风的石刺晰", ev.pet?.label)
    }

    @Test
    fun `G6 - 单字差异的形近变体可命中`() {
        val ev = parser.parse(MY, "逐风的石刺斯使出了★2毒囊!", myPets, enemyPets) as BattleBannerParserContract.UseSkill
        assertEquals("逐风的石刺晰", ev.pet?.label)
    }

    @Test
    fun `G6 - 候选名使用自定义名而非官方名`() {
        val ev = parser.parse(ENEMY, "泡泡糖味猫猫召唤了买不到的隐藏款!", enemyPets, myPets) as BattleBannerParserContract.Switch
        assertEquals("买不到的隐藏款", ev.pet?.label)
        assertEquals("泡泡糖味猫猫", ev.playerName)
    }

    // ---------------------------------------------------------------- 繁体 OCR 支持（2026-09-17）

    @Test
    fun `繁体 - 换人句繁体玩家名与精灵名均可解析且展示字段保留原文`() {
        // 实测结算帧玩家名「無敵戰神DQ」；换人标记与精灵名同为繁体（「召喚了」「羅隱」）。
        // 折叠副本仅作标记定位与候选比对，展示字段恒为 OCR 原文。
        val ev = tradParser.parse(ENEMY, "無敵戰神DQ召喚了羅隱!", enemyPets, myPets)
            as BattleBannerParserContract.Switch
        assertEquals("無敵戰神DQ", ev.playerName)
        assertEquals("罗隐", ev.pet?.petName)
    }

    @Test
    fun `繁体 - 技能句繁体精灵名折叠后命中简体候选`() {
        val ev = tradParser.parse(MY, "逐風的石刺晰使出了★2毒囊!", myPets, enemyPets)
            as BattleBannerParserContract.UseSkill
        assertEquals("逐风的石刺晰", ev.pet?.label)
        assertEquals(2, ev.star)
        assertEquals("毒囊", ev.skillName)
    }

    @Test
    fun `繁体 - 应对类别标记繁体同样剥离且技能名取原文分段`() {
        val ev = tradParser.parse(MY, "裘卡使出了★2應對!毒囊!", myPets, enemyPets)
            as BattleBannerParserContract.UseSkill
        assertTrue(ev.isCounter)
        assertEquals("毒囊", ev.skillName)
        assertEquals(2, ev.star)
    }

    @Test
    fun `繁体 - 逃跑句繁体对手词折叠后同样命中`() {
        val ev = tradParser.parse(MY, "對手已逃跑", myPets, enemyPets)
        assertTrue(ev is BattleBannerParserContract.Surrendered)
    }

    @Test
    fun `繁体 - 契约层 isBannerText 经替换表吸收召X了含繁体喚`() {
        // ADR-100 §3.2 语义变更（原断言「RAW 上判召喚了为 false，由调用点折叠」）：
        // 替换表规则 1 使命控不再依赖折叠顺序——「召喚了/召晚了/召換了」同族一并吸收为
        // 「召唤了」。架构不变：契约层仍不引 :core:data（ADR-007 纯契约）；NameNormalizer
        // 折叠职责仍在（精灵名「羅隱」等非标记繁体字的比对仍走折叠副本）。
        assertTrue(BattleBannerParserContract.isBannerText("無敵戰神DQ召喚了羅隱!"))
        assertTrue(BattleBannerParserContract.isBannerText(fakeFold("無敵戰神DQ召喚了羅隱!")))
    }

    // ---------------------------------------------------------------- 噪声与漏解析语义

    @Test
    fun `命中白名单但句法未匹配 - 标记疑似新句式而非噪声`() {
        // 「力竭」句式族 A（特性保护，用户确认）：ADR-103 批 A4 起解析为 Fainted
        // （主语不在候选队 → pet=null；族 A 无损耗 → 无补充侧别信号，保持名义侧 MY）。
        val ev = parser.parse(MY, "卡瓦重力竭，因为它的特性，你的魔力没有损耗！", myPets, enemyPets)
        assertTrue(ev is BattleBannerParserContract.Fainted)
        ev as BattleBannerParserContract.Fainted
        assertNull(ev.pet)
        assertEquals(MY, ev.side)
        assertEquals(MY, ev.magicOwner)
        assertEquals(true, ev.magicNoLoss)
    }

    @Test
    fun `实测力竭句族 B（无特性说明 - 归属对手）- magicOwner补充信号推侧别`() {
        // 2026-09-16 实测（PC 1.60 / 1920x1200，crop 1918x1200+1902+790，t=270s，OCR score 0.99）：
        // 「迪莫力竭，对手的魔力损耗了」——无「因为它的特性」、用「对手的」非「对方的」、
        // 用「损耗了」非「没有损耗」。三者与族 A 不同，故解析双族兼容（ADR-012 §3.3）。
        // ADR-103 批 A4：主语不在 roster + 族 B（对手的损耗）⇒ 补充信号推 ENEMY（用户定案）。
        val ev = parser.parse(MY, "迪莫力竭，对手的魔力损耗了", myPets, enemyPets)
        assertTrue(ev is BattleBannerParserContract.Fainted)
        ev as BattleBannerParserContract.Fainted
        assertNull(ev.pet)
        assertEquals(ENEMY, ev.side)
        assertEquals(ENEMY, ev.magicOwner)
        assertEquals(false, ev.magicNoLoss)
    }

    @Test
    fun `实测力竭句族 B（归属本侧）- 你的损耗推我方`() {
        // 同一实测批次的归属变体：族 B 的归属词可为「你的」（玩家方损耗 ⇒ 阵亡方≈我方）。
        val ev = parser.parse(MY, "遁地鼠力竭，你的魔力损耗了", myPets, enemyPets)
        assertTrue(ev is BattleBannerParserContract.Fainted)
        ev as BattleBannerParserContract.Fainted
        assertNull(ev.pet)
        assertEquals(MY, ev.side)
        assertEquals(MY, ev.magicOwner)
        assertEquals(false, ev.magicNoLoss)
    }

    @Test
    fun `空文本判为噪声`() {
        assertDropped("")
        assertDropped("   ")
    }

    @Test
    fun `describe 对已知噪声返回空串`() {
        val ev = parser.parse(MY, "我方战况", emptyList(), emptyList())
        assertEquals("", ev.describe())
    }

    // ---------------------------------------------------------------- 辅助

    /** 断言 [raw] 被判为已知噪声（`droppedAsNoise=true`）。 */
    private fun assertDropped(raw: String) {
        val ev = parser.parse(MY, raw, myPets, enemyPets)
        assertTrue("期望被判为已知噪声: $raw", ev is BattleBannerParserContract.Unknown)
        assertTrue("期望 droppedAsNoise=true: $raw", (ev as BattleBannerParserContract.Unknown).droppedAsNoise)
    }

    // ── ADR-100 §3.2 错字替换表（与桌面 smoke_ocr_replace.ts 同源用例） ──

    /** ADR-100 用例精灵（地甲虫/回照——技能句与换人句的目标实体）。 */
    private val adr100Pets = listOf(
        BattleBannerParserContract.PetRef(petName = "地甲虫", displayName = "地甲虫", formId = "f100"),
        BattleBannerParserContract.PetRef(petName = "回照", displayName = "回照", formId = "f101"),
    )

    @Test
    fun `ADR-100 召X了错字家族 - 门控过表命中且解析为换人`() {
        // JSONL 实测家族：召晚了88/召映了65/召酸了24/召膜了18——错的是标记本身，
        // 不过表则整条被当噪声丢弃（换人事件丢失）。
        for (garble in listOf("召晚了", "召映了", "召酸了", "召膜了", "召換了")) {
            val raw = "棒棒糖味猫貓${garble}完美的地甲虫！"
            assertTrue("门控应过表命中: $raw", BattleBannerParserContract.isBannerText(raw))
            val ev = parser.parse(MY, raw, adr100Pets, emptyList())
            assertTrue("$garble 应解析为 Switch，得 $ev", ev is BattleBannerParserContract.Switch)
            assertEquals("地甲虫", (ev as BattleBannerParserContract.Switch).pet?.petName)
        }
    }

    @Test
    fun `ADR-100 使字丢失且星级前缀紧随 - 修复为技能句`() {
        // 「武者鸡出了食3回照」= 使字丢失 + 星级前缀（食3）紧随，确定技能句位置。
        val raw = "武者鸡出了食3回照！"
        assertTrue(BattleBannerParserContract.isBannerText(raw))
        val ev = parser.parse(MY, raw, adr100Pets, emptyList())
        assertTrue("$ev 应为 UseSkill", ev is BattleBannerParserContract.UseSkill)
        ev as BattleBannerParserContract.UseSkill
        assertEquals(3, ev.star)
        assertEquals("回照", ev.skillName)
    }

    @Test
    fun `ADR-100 替换表幂等与不误伤`() {
        // 正确文本不自激；正文普通「出了」（无星级前缀）不误伤。
        for (text in listOf("完美的召唤了幻影灵菇！", "使出了力量增效", "他走出了房间")) {
            val once = BattleBannerParserContract.applyBannerOcrReplace(text)
            assertEquals("幂等失败: $text", once, BattleBannerParserContract.applyBannerOcrReplace(once))
        }
        assertEquals("他走出了房间", BattleBannerParserContract.applyBannerOcrReplace("他走出了房间"))
        assertEquals("使出了力量增效", BattleBannerParserContract.applyBannerOcrReplace("使出了力量增效"))
    }

    // ---------------------------------------------------------------- ADR-099/101 闭集模糊对齐

    /** ADR-099 主语模糊命中实局案例的候选队：严格档差一字不中（段 3 < 候选 4）。 */
    private val fuzzyPets = listOf(
        BattleBannerParserContract.PetRef(petName = "铠甲虫王", displayName = "铠甲虫王", formId = "f010"),
    )

    @Test
    fun `ADR-103 技能段闭集收敛 订量增效到力量增效`() {
        // ADR-099 实局：「力量增效」→「订量增效」（首字错读）；候选集内最近邻收敛。
        val raw = "叛逆的彩虹独角兽使出了食4订量增效！"
        val ev = parser.parseAll(MY, raw, emptyList(), emptyList(), listOf("力量增效", "离子震荡")).first()
        assertTrue("$ev 应为 UseSkill", ev is BattleBannerParserContract.UseSkill)
        ev as BattleBannerParserContract.UseSkill
        assertEquals(4, ev.star)
        assertEquals("力量增效", ev.skillName)
    }

    @Test
    fun `无候选时技能段保持OCR原文 不编造`() {
        // L1-019：闭集缺失/未命中保持原文（对账可见）；四参重载 = 空候选，行为与 ADR-099 前一致。
        val raw = "叛逆的彩虹独角兽使出了食4订量增效！"
        val five = parser.parseAll(MY, raw, emptyList(), emptyList(), emptyList()).first()
        val four = parser.parse(MY, raw, emptyList(), emptyList())
        for (ev in listOf(five, four)) {
            ev as BattleBannerParserContract.UseSkill
            assertEquals("订量增效", ev.skillName)
        }
    }

    @Test
    fun `精灵主语模糊兜底 召换目标铠甲虫到铠甲虫王`() {
        // 严格档（后缀精确/编辑距离≤1）因段短于候选双档全空；闭集档候选⊃段且段长≥3 满分命中。
        val raw = "小帆船召唤了铠甲虫！"
        val ev = parser.parse(ENEMY, raw, fuzzyPets, emptyList())
        assertTrue("$ev 应为 Switch", ev is BattleBannerParserContract.Switch)
        assertEquals("铠甲虫王", (ev as BattleBannerParserContract.Switch).pet?.petName)
    }

    @Test
    fun `技能句主语模糊兜底与技能段收敛同时生效`() {
        val raw = "铠甲虫使出了订量增效！"
        val ev = parser.parseAll(MY, raw, fuzzyPets, emptyList(), listOf("力量增效")).first()
        assertTrue("$ev 应为 UseSkill", ev is BattleBannerParserContract.UseSkill)
        ev as BattleBannerParserContract.UseSkill
        assertEquals("铠甲虫王", ev.pet?.petName)
        assertEquals("力量增效", ev.skillName)
    }

    @Test
    fun `双候选纠缠时主语宁缺勿错保持null`() {
        // 「光的次布丁」对两候选对称同分（cov 4/6 / lev 2/6 各 0.667）→ 分差 0 → 弃配不猜。
        val pets = listOf(
            BattleBannerParserContract.PetRef(petName = "完美的次布丁", displayName = "完美的次布丁", formId = "f011"),
            BattleBannerParserContract.PetRef(petName = "超级的次布丁", displayName = "超级的次布丁", formId = "f012"),
        )
        val ev = parser.parse(MY, "对手召唤了光的次布丁！", pets, emptyList())
        assertTrue("$ev 应为 Switch", ev is BattleBannerParserContract.Switch)
        assertNull("双候选纠缠不得乱配", (ev as BattleBannerParserContract.Switch).pet)
    }

    @Test
    fun `模糊兜底在折叠副本上评分 繁体主语命中简体候选`() {
        // Android 增强（桌面无）：模糊评分经繁→简折叠副本，命中后返回候选原文。
        val raw = "小帆船召喚了鎧甲虫！" // 「召喚了」走替换表规则1，「鎧」走折叠
        val ev = tradParser.parse(ENEMY, raw, fuzzyPets, emptyList())
        assertTrue("$ev 应为 Switch", ev is BattleBannerParserContract.Switch)
        assertEquals("铠甲虫王", (ev as BattleBannerParserContract.Switch).pet?.petName)
    }

    // ---------------------------------------------------------------- ADR-103 A5 多行全事件

    @Test
    fun `A5 多行粘连两行各自成事件`() {
        // ADR-012 G4 TODO 清账：原「特性:司\n叛逆的…使出了★4折射!」只取首行，技能行丢失。
        val raw = "特性:司\n叛逆的彩虹独角兽使出了★4折射!"
        val events = parser.parseAll(MY, raw, emptyList(), emptyList())
        assertEquals(2, events.size)
        assertTrue("首行应为 TraitEffect，得 ${events[0]}", events[0] is BattleBannerParserContract.TraitEffect)
        assertEquals("司", (events[0] as BattleBannerParserContract.TraitEffect).traitName)
        assertTrue("次行应为 UseSkill，得 ${events[1]}", events[1] is BattleBannerParserContract.UseSkill)
        val useSkill = events[1] as BattleBannerParserContract.UseSkill
        assertEquals(4, useSkill.star)
        assertEquals("折射", useSkill.skillName)
    }

    @Test
    fun `A5 parse保持原语义取首个非噪声行`() {
        val raw = "特性:司\n叛逆的彩虹独角兽使出了★4折射!"
        val ev = parser.parse(MY, raw, emptyList(), emptyList())
        assertTrue("$ev 应为 TraitEffect（首行）", ev is BattleBannerParserContract.TraitEffect)
    }

    @Test
    fun `A5 噪声行夹有效行只产出有效行`() {
        val raw = "④AI军师\n完美的次布丁使出了离子震荡!"
        val events = parser.parseAll(MY, raw, emptyList(), emptyList())
        assertEquals(1, events.size)
        assertTrue(events[0] is BattleBannerParserContract.UseSkill)
    }

    @Test
    fun `A5 全行为噪声返回空表 parse折算Unknown噪声`() {
        val raw = "我方战况\n④AI军师"
        assertTrue(parser.parseAll(MY, raw, emptyList(), emptyList()).isEmpty())
        val ev = parser.parse(MY, raw, emptyList(), emptyList())
        assertTrue("$ev 应为 Unknown(droppedAsNoise=true)", ev is BattleBannerParserContract.Unknown && ev.droppedAsNoise)
    }

    @Test
    fun `A5 疑似新句式行保留且不吞后续行`() {
        // 「连夜逃跑」命中逃跑白名单但非投降句式（缺「对手」）→ Unknown(false) 保留供诊断，
        // 且不再阻断后续行解析（旧行为 parse 首行返回即止，第二行事件丢失）。
        // （原用例曾用「迪莫力竭」句——ADR-103 批 A4 起力竭已实现为 Fainted，换本样本。）
        val raw = "连夜逃跑\n完美的次布丁使出了离子震荡!"
        val events = parser.parseAll(MY, raw, emptyList(), emptyList())
        assertEquals(2, events.size)
        val first = events[0]
        assertTrue(first is BattleBannerParserContract.Unknown && !first.droppedAsNoise)
        assertTrue(events[1] is BattleBannerParserContract.UseSkill)
        // parse 兼容语义：仍取首个非噪声（= 疑似新句式行），与 A5 前一致
        assertTrue(parser.parse(MY, raw, emptyList(), emptyList()) is BattleBannerParserContract.Unknown)
    }

    @Test
    fun `A5 parseAll四参默认空候选与五参一致`() {
        val raw = "叛逆的彩虹独角兽使出了食4订量增效！"
        val four = parser.parseAll(MY, raw, emptyList(), emptyList())
        val five = parser.parseAll(MY, raw, emptyList(), emptyList(), emptyList())
        assertEquals(1, four.size)
        assertEquals(four.size, five.size)
        assertEquals(
            (four[0] as BattleBannerParserContract.UseSkill).skillName,
            (five[0] as BattleBannerParserContract.UseSkill).skillName,
        )
    }

    // ---------------------------------------------------------------- ADR-103 A4 力竭句式

    /** 力竭用例候选队：族 A/族 B 主语 + 模糊兜底候选。 */
    private val faintPets = listOf(
        BattleBannerParserContract.PetRef(petName = "卡瓦重", displayName = "卡瓦重", formId = "f020"),
    )
    private val faintEnemyPets = listOf(
        BattleBannerParserContract.PetRef(petName = "迪莫", displayName = "迪莫", formId = "f021"),
    )

    @Test
    fun `A4 族A 特性保护 本侧命中且魔力无损耗`() {
        val raw = "卡瓦重力竭，因为它的特性，你的魔力没有损耗！"
        val ev = parser.parse(MY, raw, faintPets, faintEnemyPets)
        assertTrue("$ev 应为 Fainted", ev is BattleBannerParserContract.Fainted)
        ev as BattleBannerParserContract.Fainted
        assertEquals("卡瓦重", ev.pet?.petName)
        assertEquals(MY, ev.side)
        assertEquals(MY, ev.magicOwner) // 你的=玩家方（用户 2026-10-12 定案）
        assertEquals(true, ev.magicNoLoss) // 族 A：没有损耗 → 无补充侧别信号
    }

    @Test
    fun `A4 族B 直接损耗 主语在对侧翻转侧别`() {
        // 力竭通知居中无侧别：名义 MY 区域读到敌方精灵 → 真实侧别翻转为 ENEMY。
        val raw = "迪莫力竭，对手的魔力损耗了"
        val ev = parser.parse(MY, raw, faintPets, faintEnemyPets)
        assertTrue("$ev 应为 Fainted", ev is BattleBannerParserContract.Fainted)
        ev as BattleBannerParserContract.Fainted
        assertEquals("迪莫", ev.pet?.petName)
        assertEquals(ENEMY, ev.side)
        assertEquals(ENEMY, ev.magicOwner) // 对手的=对方
        assertEquals(false, ev.magicNoLoss) // 族 B：确有损耗
    }

    @Test
    fun `A4 magicOwner补充信号 主语反查失败且族B时推侧别`() {
        // 主语不在双方 roster + 族 B（对手的魔力损耗）⇒ 补充信号推 ENEMY（用户口径：损耗方≈阵亡方）。
        val raw = "未知精灵力竭，对手的魔力损耗了"
        val ev = parser.parse(MY, raw, emptyList(), emptyList())
        assertTrue("$ev 应为 Fainted", ev is BattleBannerParserContract.Fainted)
        ev as BattleBannerParserContract.Fainted
        assertNull(ev.pet)
        assertEquals(ENEMY, ev.side)
        assertEquals(ENEMY, ev.magicOwner)
        assertEquals(false, ev.magicNoLoss)
    }

    @Test
    fun `A4 族A无损耗不推侧别 主语反查失败保持名义侧`() {
        // 「没有损耗」无信号（特性保护族 A）——补充信号仅族 B，宁缺勿错。
        val raw = "未知精灵力竭，因为它的特性，你的魔力没有损耗！"
        val ev = parser.parse(MY, raw, emptyList(), emptyList())
        ev as BattleBannerParserContract.Fainted
        assertNull(ev.pet)
        assertEquals(MY, ev.side) // 名义侧别保持
        assertEquals(MY, ev.magicOwner)
        assertEquals(true, ev.magicNoLoss)
    }

    @Test
    fun `A4 主语模糊兜底联动 铠甲虫力竭命中铠甲虫王`() {
        // ADR-099 实局案例 Android 版：严格档差一字不中 ⇒ 闭集模糊兜底命中 ⇒ 阵亡不再丢主语。
        val raw = "铠甲虫力竭，对手的魔力损耗了"
        val ev = parser.parse(ENEMY, raw, fuzzyPets, emptyList())
        ev as BattleBannerParserContract.Fainted
        assertEquals("铠甲虫王", ev.pet?.petName)
        assertEquals(ENEMY, ev.side)
    }

    @Test
    fun `A4 力竭无魔力子句 magic字段为null`() {
        // 后缀省略形态：无「魔力」子句 → 观测字段全空，不猜。
        val raw = "卡瓦重力竭"
        val ev = parser.parse(MY, raw, faintPets, emptyList())
        ev as BattleBannerParserContract.Fainted
        assertEquals("卡瓦重", ev.pet?.petName)
        assertNull(ev.magicOwner)
        assertNull(ev.magicNoLoss)
    }

    private companion object {
        val MY = BattleBannerParserContract.Side.MY
        val ENEMY = BattleBannerParserContract.Side.ENEMY

        /**
         * 测试用繁→简映射（仅覆盖用例出现的字符）。
         *
         * 生产映射表在 Rust Core `battle-ai::text_normalize`，经 FFI 下发（单一真相源，L1-016），
         * 此处不复刻全表——替身只为在无原生库的 JVM 环境验证接线与语义（逐字符 1:1）。
         */
        val TRAD_TO_SIMP_TEST = mapOf(
            '無' to '无', '敵' to '敌', '戰' to '战', '喚' to '唤',
            '羅' to '罗', '隱' to '隐', '風' to '风', '應' to '应', '對' to '对',
            '鎧' to '铠',
        )
    }
}
