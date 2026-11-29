package com.loyshowdown.app.service

import com.loyshowdown.core.data.service.NameNormalizer
import com.loyshowdown.feature.battleui.contract.BannerFuzzyAlign
import com.loyshowdown.feature.battleui.contract.BattleBannerParserContract
import javax.inject.Inject

/**
 * 战斗横幅文本解析器（§4.3，2026-08-23；契约实现见 [BattleBannerParserContract]）。
 * 噪声治理与字段净化见 **ADR-012**。
 *
 * 消费战斗横幅区域（my_skill_banner / enemy_skill_banner，见 RegionConfigLoader 白名单）的
 * OCR 文本，按句法解析为结构化事件，并用首发阶段建立的「自定义精灵名 ↔ 精灵」映射
 * （[FloatingBattleSession.updateLineupPets]）做精灵解析。
 *
 * 句法（用户确认）：
 * 1. 换人：`{玩家名}召唤了{精灵名}！`
 * 2. 使用技能：`{精灵奖牌名}{精灵名}使出了{★N+技能名}！`
 *    - 应对变体：`{精灵名}使出了★{N}应对!{技能名}!`，「应对」是横幅类别标记而非技能名
 *      （ADR-012 Q5），剥离后置于 `UseSkill.isCounter`
 * 3. 特性生效/共鸣魔法首领化：`特性：{特性名}`
 * 4. 对手逃跑：`对手已逃跑...`
 * 5. 力竭（**双族并存**，ADR-012 §3.3 · ADR-103 批 A4 落地）：`{精灵名}力竭[,…后缀]`
 *    - 族 A（特性保护）：`卡瓦重力竭，因为它的特性，你的魔力没有损耗！`
 *    - 族 B（直接损耗，2026-09-16 实测）：`迪莫力竭，对手的魔力损耗了`
 *    - 归属 = 主语名 roster 反查（先本侧后对侧 + 模糊兜底）；magicOwner=魔力损耗方观测
 *      （用户 2026-10-12 定案），主语反查失败且族 B 时作补充侧别信号。
 *    力竭句归属**居中通知横幅** `fainted_notice`（叠层区域，见 §3.3 实测证据；
 *    力竭句落入左右技能横幅区时同样解析）。
 *
 * 纯逻辑无 UI/IO，可单测（L2-004）。侧别由横幅区域 key 决定（my_skill_banner → MY、
 * enemy_skill_banner → ENEMY），解析时优先用本侧精灵做名称匹配，跨侧作兜底。
 *
 * 备注：技能句式中「精灵奖牌名」与「精灵名」连写（如「完美的幻影灵菇」），此处以
 * 「本侧候选名中最长的后缀匹配」反查精灵名，可容忍奖牌前缀。
 *
 * **繁体 OCR 支持**（2026-09-17）：OCR 文本可能为繁体（实测结算帧「無敵戰神DQ」、繁体换人句
 * 「召喚了」此前在帧级白名单门控即被整帧丢弃）。白名单判定、句式标记定位与精灵名比对一律改在
 * **繁→简折叠副本**上进行（[NameNormalizer]，映射表在 Rust Core 单一真相源，L1-016）；
 * 折叠为逐字符 1:1 映射（长度不变）⇒ 下标与原文一一对应，可「折叠副本定位 + 同下标切原文」。
 * 展示与落库字段（`playerName` / `skillName` / `traitName` / `pet`）**恒为 OCR 原文**，不得被折叠值覆盖。
 *
 * **ADR-012 治理项**
 * - **S0 句式白名单**（§3.1）：不含 [BANNER_MARKERS] 的文本判为已知噪声，
 *   返回 `Unknown(droppedAsNoise=true)`，调用方丢弃。实测 Unknown 48.2%/81.7% → 1.8%/1.9%，
 *   473 条有效事件零误杀。
 * - **G4 按行拆分**（§7.1）：区域文本按行拆分逐行解析；ADR-103 批 A5 起**全部非噪声行
 *   各自成事件**（[parseAll][BattleBannerParserContract.parseAll]），原「取首个非噪声」
 *   语义由 `parse` 契约默认方法折算保留。
 * - **G5 字段净化**（§7.6）：技能段按 `!` 分段，剥离应对前缀与星标 OCR 变体。
 *   实测技能名修正率 25.7% / 13.2%。
 * - **G6 模糊匹配**（§3.1/§7.1）：精灵名后缀匹配放宽到编辑距离 ≤1，
 *   吸收 `裴卡/裘卡`、`石刺斯/石刺晰` 等形近误识。
 * - **G6+ 闭集最近邻兜底**（ADR-099 · Android 同构 ADR-103 A1，2026-10-12）：严格档
 *   （后缀精确/编辑距离 ≤1）全部失败后，走 [BannerFuzzyAlign] 闭集最近邻（阈值 0.55+
 *   分差 0.15，宁缺勿错）；技能段在当局闭集内最近邻收敛，未命中保持原文。
 *
 * ✅ 符合 L1-003（纯逻辑）、L1-009（无热路径大对象分配）、L2-004（可单测）、
 *    L2-010/L2-011（在线/离线双路径复用，无复制粘贴）、L2-015（Kotlin 编码）
 */
class BattleBannerParser internal constructor(
    /** 繁→简折叠（比对用）。生产走 [NameNormalizer]；JVM 单测无原生库，可注入替身验证接线。 */
    private val foldTradToSimp: (String) -> String,
) : BattleBannerParserContract {

    /** 生产构造：折叠经 [NameNormalizer]（Rust Core 单一真相源，L1-016）。 */
    @Inject
    constructor() : this(NameNormalizer::tradToSimp)

    /**
     * 解析一条横幅区域文本，返回**全部非噪声行**事件（ADR-103 批 A5 · 清 ADR-012 G4 TODO）。
     *
     * 实际实现效果：按行拆分逐行解析，噪声行丢弃、其余行各自成事件（保序）——粘连横幅
     * （如「特性:司\n叛逆的彩虹独角兽使出了★4折射!」）两行事件都产出，不再只取首行；
     * 全行为噪声返回空表（[parse][BattleBannerParserContract.parse] 契约默认方法将其折算为
     * `Unknown(droppedAsNoise=true)`，与 A5 前语义一致）。
     *
     * @param side 横幅所在侧别（决定解析出的精灵优先匹配哪一队）
     * @param raw 横幅区域 OCR 文本（可能含多行与首尾空白）
     * @param sidePets 本侧精灵映射
     * @param otherPets 对侧精灵映射（本侧未匹配到时的兜底）
     * @param skillCandidates 当局技能名闭集（ADR-099/ADR-103 A1：`use_skill` 技能段
     *   最近邻收敛；未命中/无候选保持 OCR 原文，对账可见不编造——L1-019）
     */
    override fun parseAll(
        side: BattleBannerParserContract.Side,
        raw: String,
        sidePets: List<BattleBannerParserContract.PetRef>,
        otherPets: List<BattleBannerParserContract.PetRef>,
        skillCandidates: List<String>,
    ): List<BattleBannerParserContract.BattleEvent> =
        splitLines(raw)
            .map { line -> parseLine(side, line, sidePets, otherPets, skillCandidates) }
            .filterNot { it is BattleBannerParserContract.Unknown && it.droppedAsNoise }

    /** 解析单行文本（[text] 已归一化前的原文为 [raw]）。 */
    private fun parseLine(
        side: BattleBannerParserContract.Side,
        raw: String,
        sidePets: List<BattleBannerParserContract.PetRef>,
        otherPets: List<BattleBannerParserContract.PetRef>,
        skillCandidates: List<String>,
    ): BattleBannerParserContract.BattleEvent {
        val text = normalize(raw)
        if (text.isEmpty()) return BattleBannerParserContract.Unknown(side, raw, droppedAsNoise = true)

        // 繁→简折叠副本（2026-09-17）：仅用于白名单判定与句式标记定位；原文切片仍取自 [text]，
        // 避免折叠值污染展示 / 落库字段。折叠逐字符 1:1（长度不变）⇒ 下标与 [text] 一一对应。
        val folded = foldTradToSimp(text)

        // S0 句式白名单门控（ADR-012 §3.1）——按折叠副本判定，繁体标记（「召喚了」）同样命中
        if (BANNER_MARKERS.none { folded.contains(it) }) {
            return BattleBannerParserContract.Unknown(side, raw, droppedAsNoise = true)
        }

        // 1) 对手逃跑（投降）：同时命中「对手」与「逃跑/投降」。
        if (folded.contains("对手") && (folded.contains("逃跑") || folded.contains("投降"))) {
            return BattleBannerParserContract.Surrendered(side, raw)
        }

        // 2) 特性生效/共鸣魔法首领化：特性：{特性名}
        // 正则跑在原文 [text] 上（「特性」繁简同形），使 traitName 保留 OCR 原文。
        Regex("^特性[:：]\\s*(.+)$").find(text)?.let { m ->
            return BattleBannerParserContract.TraitEffect(side, raw, m.groupValues[1].trim().ifEmpty { null })
        }

        // 3) 使用技能：{精灵奖牌名}{精灵名}使出了{★N+技能名}！
        val skillIdx = folded.indexOf(SKILL_MARKER)
        if (skillIdx >= 0) {
            val before = text.substring(0, skillIdx).trim()
            val (star, rest) = stripStarPrefix(text.substring(skillIdx + SKILL_MARKER.length))
            // G5：按 ! 分段 → 剥离「应对」类别前缀 → 末段为技能名。
            // 类别判定按折叠副本（繁体「應對」同样剥离），技能名仍取原文分段（不污染展示字段）。
            val segs = rest.split('!').map { it.trim().trimEnd('。', '.') }.filter { it.isNotEmpty() }
            val isCounter = segs.firstOrNull()?.let { foldTradToSimp(it) } == COUNTER_MARKER
            // ADR-099（2026-10-11 桌面实局实证「契约的形状」→「食2的」）：技能段在闭集内
            // 最近邻收敛——锚点词全对、内容错字是艺术字 OCR 的稳定形态；未命中/无候选
            // 保持原文（对账可见，不编造——L1-019）。
            val skillName = alignSkillName(
                segs.lastOrNull { foldTradToSimp(it) != COUNTER_MARKER }?.ifEmpty { null },
                skillCandidates,
            )
            return BattleBannerParserContract.UseSkill(
                side, raw, resolvePet(before, sidePets, otherPets), star, skillName, isCounter
            )
        }

        // 4) 换人：{玩家名}召唤了{精灵名}！
        val summonIdx = folded.indexOf(SUMMON_MARKER)
        if (summonIdx >= 0) {
            val player = text.substring(0, summonIdx).trim()
            val petText = text.substring(summonIdx + SUMMON_MARKER.length).trimEnd('!', '。', '.')
            return BattleBannerParserContract.Switch(
                side, raw, player.ifEmpty { null }, resolvePet(petText, sidePets, otherPets)
            )
        }

        // 5) 力竭（ADR-012 P1 · Q1/Q2 已回填 2026-10-12 · Android 落地 = ADR-103 批 A4）：
        //    {精灵名}力竭[,…后缀]。归属 = 主语名 roster 反查（先本侧后对侧，严格档 +
        //    闭集模糊兜底随 A1 生效）——居中通知无侧别区域，指示词（你的/对手的）指向
        //    **魔力损耗方**非阵亡方，禁作归属主源（桌面批 10 定案）；magicOwner 补充信号
        //    （用户定案「通常损耗方≈阵亡方」）仅用于主语反查失败且确有损耗（族 B）时推侧别。
        val faintIdx = folded.indexOf(FAINT_MARKER)
        if (faintIdx > 0) {
            val subject = text.substring(0, faintIdx).trimEnd('，', ',', '、', ' ').trim()
            val sideHit = resolveAmong(subject, sidePets)
            val pet = sideHit ?: resolveAmong(subject, otherPets)
            // magicOwner 观测（用户 2026-10-12 定案）：你的=玩家方(MY) / 对手的·对方的=对方(ENEMY)；
            // 指示词在「魔力」前的同一小句内探测，防主语名含相关字误读。
            var magicOwner: BattleBannerParserContract.Side? = null
            var magicNoLoss: Boolean? = null
            val magicIdx = folded.indexOf("魔力")
            if (magicIdx >= 0) {
                val clauseStart = folded.substring(0, magicIdx)
                    .lastIndexOfAny(charArrayOf('，', ',', '、', ' '))
                    .let { if (it < 0) 0 else it + 1 }
                val clause = folded.substring(clauseStart, magicIdx)
                magicOwner = when {
                    clause.contains('你') -> BattleBannerParserContract.Side.MY
                    clause.contains("对手") || clause.contains("对方") -> BattleBannerParserContract.Side.ENEMY
                    else -> null
                }
                if (magicOwner != null) magicNoLoss = folded.contains("没有损耗")
            }
            val finalSide = when {
                sideHit != null -> side
                pet != null -> otherSideOf(side)
                // 补充信号：主语反查失败 + 族 B（确有损耗）⇒ 损耗方 ≈ 阵亡方（留痕走识别流 JSONL）
                magicOwner != null && magicNoLoss == false -> magicOwner
                else -> side
            }
            return BattleBannerParserContract.Fainted(finalSide, raw, pet, magicOwner, magicNoLoss)
        }

        // 命中白名单但句法未匹配 → 疑似新句式（如未实现的「力竭」），保留供诊断
        return BattleBannerParserContract.Unknown(side, raw, droppedAsNoise = false)
    }

    /** 从横幅文本反查精灵：优先本侧、其次对侧；名称可能带奖牌前缀（如「完美的幻影灵菇」），
     *  取「候选名中最长的后缀匹配」精确反查自定义名/官方名（G6 放宽到编辑距离 ≤1）。 */
    private fun resolvePet(
        nameText: String,
        sidePets: List<BattleBannerParserContract.PetRef>,
        otherPets: List<BattleBannerParserContract.PetRef>,
    ): BattleBannerParserContract.PetRef? {
        if (nameText.isEmpty()) return null
        return resolveAmong(nameText, sidePets) ?: resolveAmong(nameText, otherPets)
    }

    /**
     * 在给定精灵列表中反查：后缀精确匹配优先，其次后缀编辑距离 ≤1 的模糊匹配，
     * 同级取候选名更长者（容忍「完美的幻影灵菇」这类奖牌前缀）。
     *
     * ADR-099 模糊兜底（Android 同构 = ADR-103 批 A1）：严格档全部失败后，把本列表
     * 全部候选名交 [BannerFuzzyAlign.fuzzyMatchBest] 闭集最近邻（阈值 0.55 + 领先分差
     * 0.15，宁缺勿错——错配会把活精灵标死）。实局实证案例（桌面 2026-10-11）：横幅读到
     * 「铠甲虫力竭」而严格反查差一字不中 ⇒ 力竭整条被门槛丢弃 ⇒ 面板零阵亡；模糊兜底
     * 即治此症。评分在繁→简折叠副本上进行（Android 增强，桌面候选恒简体无此需求），
     * 返回的 [BattleBannerParserContract.PetRef] 仍为候选名原文。
     */
    private fun resolveAmong(
        nameText: String,
        pets: List<BattleBannerParserContract.PetRef>,
    ): BattleBannerParserContract.PetRef? {
        val strict = pets
            .flatMap { pet -> pet.candidateNames.map { it to pet } }
            .mapNotNull { (name, pet) -> matchScore(nameText, name)?.let { Candidate(it, name.length, pet) } }
            .maxWithOrNull(compareBy({ it.kind }, { it.nameLen }))
            ?.pet
        if (strict != null) return strict
        val hit = BannerFuzzyAlign.fuzzyMatchBest(
            nameText, pets.flatMap { it.candidateNames }, foldTradToSimp,
        ) ?: return null
        return pets.firstOrNull { pet -> pet.candidateNames.any { it.trim() == hit.name } }
    }

    /** 技能段闭集对齐：候选内精确保持原文；否则最近邻收敛；未命中/无候选保持原文。 */
    private fun alignSkillName(raw: String?, candidates: List<String>): String? {
        if (raw == null) return null
        if (candidates.isEmpty() || candidates.contains(raw)) return raw
        return BannerFuzzyAlign.fuzzyMatchBest(raw, candidates, foldTradToSimp)?.name ?: raw
    }

    private class Candidate(val kind: Int, val nameLen: Int, val pet: BattleBannerParserContract.PetRef)

    /**
     * 匹配档位：`2` = 后缀精确匹配；`1` = 后缀编辑距离 ≤1（G6，吸收 OCR 形近误识）；
     * `null` = 不匹配。
     *
     * 两侧各自繁→简折叠后比对（2026-09-17，L1-016）：OCR 名与候选名可能一侧繁体一侧简体
     * （实测「無敵戰神DQ」），不折叠会静默匹配失败。折叠等长，仅作比较键；
     * 返回的 [BattleBannerParserContract.PetRef] 仍为候选名原文。
     */
    private fun matchScore(nameText: String, candidate: String): Int? {
        if (candidate.isBlank() || nameText.length < candidate.length) return null
        val name = foldTradToSimp(nameText)
        val candidateName = foldTradToSimp(candidate)
        if (name.endsWith(candidateName)) return 2
        if (candidateName.length < 2) return null
        return if (levenshteinAtMost1(name.takeLast(candidateName.length), candidateName)) 1 else null
    }

    /** 编辑距离是否 ≤1（提前剪枝，避免全量 DP 开销）。 */
    private fun levenshteinAtMost1(a: String, b: String): Boolean {
        if (a == b) return true
        val (short, long) = if (a.length <= b.length) a to b else b to a
        if (long.length - short.length > 1) return false
        if (long.length == short.length) {
            // 只能是一次替换
            var diff = 0
            for (i in short.indices) if (short[i] != long[i] && ++diff > 1) return false
            return true
        }
        // 长度差 1：只能是一次插入/删除
        var i = 0
        var j = 0
        var skip = 0
        while (i < short.length && j < long.length) {
            if (short[i] == long[j]) { i++; j++ } else { skip++; j++; if (skip > 1) return false }
        }
        return true
    }

    /** 对侧（力竭归属反查翻转用，ADR-103 批 A4）。 */
    private fun otherSideOf(side: BattleBannerParserContract.Side): BattleBannerParserContract.Side =
        if (side == BattleBannerParserContract.Side.MY) BattleBannerParserContract.Side.ENEMY
        else BattleBannerParserContract.Side.MY

    /** 剥离「★N」星级前缀（含 OCR 变体「食N」），返回星级与剩余文本。 */
    private fun stripStarPrefix(text: String): Pair<Int?, String> {
        val m = STAR_PREFIX.find(text) ?: return null to text
        return m.groupValues[1].toIntOrNull() to text.removePrefix(m.value)
    }

    /** 按行拆分（兼容 \n / \r\n / \r），去空白与空行。 */
    private fun splitLines(raw: String): List<String> =
        raw.split('\n', '\r').map { it.trim() }.filter { it.isNotEmpty() }

    /**
     * 归一化：折叠空白、统一全角感叹号为半角，并过错字替换表
     * （ADR-100 §3.2：ADR-012 §3.2 的使便出了/便出了 内联映射已并入契约层
     * [BattleBannerParserContract.applyBannerOcrReplace]，与门控共用同一张表，规则单点维护）。
     * 保留原文于 [raw]。
     *
     * 繁体标记（如「召喚了」）的繁→简折叠统一由 [NameNormalizer] 承担（L1-016）；
     * 替换表规则 1 对残余繁体变体（召換了等）亦覆盖。
     */
    private fun normalize(text: String): String =
        BattleBannerParserContract.applyBannerOcrReplace(
            text.replace(Regex("[\\s\\u00A0]+"), " ").trim().replace('！', '!')
        )

    private companion object {
        /** 使用技能标记。 */
        const val SKILL_MARKER = "使出了"

        /** 换人标记。 */
        const val SUMMON_MARKER = "召唤了"

        /** 应对类技能的横幅类别标记（非技能名，ADR-012 Q5）。 */
        const val COUNTER_MARKER = "应对"

        /** 力竭标记（ADR-012 P1 · ADR-103 批 A4 句式解析，白名单自 ADR-012 起已预留）。 */
        const val FAINT_MARKER = "力竭"

        /**
         * 句式白名单标记（ADR-012 §3.1）——统一取自契约层
         * [BattleBannerParserContract.BANNER_MARKERS]，与 MainActivity.isBannerText 共用同一白名单，
         * 避免两处定义分叉。
         * **严禁加入 `应对`**——实测加入后乱码误入，Unknown 从 4 反弹到 13。
         * 顺序：长标记在前，`力竭` 为 ADR-012 Q5 句式预留（当前只过白名单不解析）。
         */
        val BANNER_MARKERS = BattleBannerParserContract.BANNER_MARKERS

        /**
         * 星级前缀：`★2`，或 OCR 变体 `食1` / `冷0` / `會1` / `ォ0` / `*0`，允许前导空格。
         * 字符类取自两份录像实测（ADR-012 §五）：放宽后带标记文本的提取成功率
         * 99.2% / 97.9%，残余失败仅为「★ 后数字整体丢失」的 1~2 条。
         */
        val STAR_PREFIX = Regex("^\\s*[★食☆*冷會ォ]\\s*(\\d+)")
    }
}
