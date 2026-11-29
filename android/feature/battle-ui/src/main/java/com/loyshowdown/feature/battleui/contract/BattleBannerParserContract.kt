package com.loyshowdown.feature.battleui.contract

/**
 * 战斗横幅文本解析契约（ADR-007：Android 服务实现保留在 app 壳，battle-ui 仅依赖纯契约）。
 *
 * 消费战斗横幅区域 OCR 文本，按句法解析为结构化事件：
 * 1. 换人：`{玩家名}召唤了{精灵名}！`
 * 2. 使用技能：`{精灵奖牌名}{精灵名}使出了{★N+技能名}！`
 *    - 应对类技能变体：`...使出了★{N}应对!{技能名}!`，「应对」为横幅类别标记，
 *      非技能名的一部分（ADR-012 Q5），剥离后置于 [UseSkill.isCounter]。
 * 3. 特性生效/共鸣魔法首领化：`特性：{特性名}`
 * 4. 对手逃跑：`对手已逃跑...`
 * 5. 力竭：`{精灵名}力竭[,…后缀]`——归属=主语名 roster 反查（先本侧后对侧）+
 *    magicOwner 补充信号（ADR-012 Q1/Q2 已回填 2026-10-12，见 [Fainted]）。
 *
 * 噪声治理（ADR-012 P0）：不含句式标记的文本一律判为已知噪声，
 * 返回 [Unknown] 且 `droppedAsNoise=true`，调用方不记录、不展示。
 *
 * 侧别由横幅区域 key 决定（my_skill_banner → MY、enemy_skill_banner → ENEMY）。
 */
interface BattleBannerParserContract {

    /** 横幅侧别。 */
    enum class Side { MY, ENEMY }

    /** 被首发记录映射的精灵（自定义名 ↔ 官方名/形态）。 */
    data class PetRef(
        val petName: String,
        val displayName: String?,
        /** 形态业务键 form_uid 字符串（空串 = 未知；仅供承载透传，匹配逻辑不消费）。 */
        val formId: String = "",
    ) {
        /** 用于展示的名称：自定义名优先，否则官方名。 */
        val label: String
            get() = displayName?.takeIf { it.isNotBlank() } ?: petName

        /** 候选匹配名（用于从横幅文本反查精灵）：自定义名优先，官方名兜底，过滤空白。 */
        val candidateNames: List<String>
            get() = buildList {
                displayName?.takeIf { it.isNotBlank() }?.let { add(it) }
                if (petName.isNotBlank() && petName != label) add(petName)
            }
    }

    /** 解析后的横幅事件。 */
    sealed interface BattleEvent {
        val side: Side
        val raw: String
    }

    /** 换人：`{玩家名}召唤了{精灵名}！`。 */
    data class Switch(
        override val side: Side,
        override val raw: String,
        val playerName: String?,
        val pet: PetRef?,
    ) : BattleEvent

    /** 使用技能：`{精灵奖牌名}{精灵名}使出了{★N+技能名}！`。 */
    data class UseSkill(
        override val side: Side,
        override val raw: String,
        val pet: PetRef?,
        val star: Int?,
        val skillName: String?,
        /**
         * 是否为「应对」类技能（`...使出了★{N}应对!{技能名}!`）。
         * 「应对」是这类技能的特殊横幅表达，**不是技能名的一部分**（ADR-012 Q5），
         * 故 [skillName] 只保留真实技能名，类别信息存于此字段。
         */
        val isCounter: Boolean = false,
    ) : BattleEvent

    /** 特性生效/共鸣魔法首领化：`特性：{特性名}`。 */
    data class TraitEffect(
        override val side: Side,
        override val raw: String,
        val traitName: String?,
    ) : BattleEvent

    /** 对手逃跑（投降）。 */
    data class Surrendered(
        override val side: Side,
        override val raw: String,
    ) : BattleEvent

    /**
     * 力竭（阵亡通知）：`{精灵名}力竭[,…后缀]`（ADR-012 P1 · Q1/Q2 已回填 2026-10-12；
     * Android 落地 = ADR-103 批 A4）。双族实测句式（ADR-012 §3.3）：
     * - 族 A（特性保护）：`卡瓦重力竭，因为它的特性，你的魔力没有损耗！`
     * - 族 B（直接损耗）：`迪莫力竭，对手的魔力损耗了`
     *
     * **归属**：主语名 roster 反查（先本侧后对侧，严格档 + 闭集模糊兜底）；[side] 为
     * 区域名义侧别（力竭通知为居中区域无侧别，主语反查命中对侧时由解析器翻转到真实侧别）。
     *
     * **magicOwner（用户 2026-10-12 定案）**：「你的=玩家方魔力、对手的=对方魔力」，
     * 指向**魔力损耗方**；通常与阵亡方同主（魔力损耗和阵亡挂钩）——仅作**补充信号**：
     * 主语反查失败且确有损耗（族 B）时以 [magicOwner] 推侧别；族 A「没有损耗」无信号、
     * 特例句式（帕尔萨斯类额外损耗）未采集，故**不作归属主源**（桌面批 10 同口径：
     * 指示词禁用作归属主源——L1-019 补充信号留痕经识别流 JSONL）。
     */
    data class Fainted(
        override val side: Side,
        override val raw: String,
        val pet: PetRef?,
        /** 魔力损耗方（你的=玩家方 MY / 对手的·对方的=对方 ENEMY；null=句式未含指示词）。 */
        val magicOwner: Side? = null,
        /** true=「没有损耗」（族 A 特性保护）；false=「损耗了」（族 B）；null=未识别到魔力子句。 */
        val magicNoLoss: Boolean? = null,
    ) : BattleEvent

    /**
     * 未匹配到任何已知句法：透传原文。
     *
     * @param droppedAsNoise `true` = 未命中句式白名单，是**已知噪声**（UI 标题/血量数字/
     *   精灵名碎片/形近乱码），调用方应丢弃、不记录不展示；
     *   `false` = 命中白名单但句法未匹配，**疑似新句式**需进诊断日志（ADR-012 §3.5）。
     */
    data class Unknown(
        override val side: Side,
        override val raw: String,
        val droppedAsNoise: Boolean = false,
    ) : BattleEvent

    /**
     * 解析一条横幅文本，返回**首个非噪声行**事件（向后兼容语义，等价
     * `parseAll(...).firstOrNull()`；全行为噪声时返回 `Unknown(droppedAsNoise=true)`）。
     */
    fun parse(
        side: Side,
        raw: String,
        sidePets: List<PetRef>,
        otherPets: List<PetRef>,
    ): BattleEvent = parseAll(side, raw, sidePets, otherPets).firstOrNull()
        ?: Unknown(side, raw, droppedAsNoise = true)

    /**
     * 解析一条横幅文本（无技能闭集——等价传空候选，保持既有调用兼容）。
     */
    fun parseAll(
        side: Side,
        raw: String,
        sidePets: List<PetRef>,
        otherPets: List<PetRef>,
    ): List<BattleEvent> = parseAll(side, raw, sidePets, otherPets, emptyList())

    /**
     * 解析一条横幅文本，返回**全部非噪声行**事件（ADR-103 批 A5 · 清 ADR-012 G4 TODO）。
     *
     * 实际实现效果：区域文本按行拆分逐行解析，**噪声行丢弃、其余行各自成事件**（保序）——
     * 粘连横幅（如「特性:司\n叛逆的彩虹独角兽使出了★4折射!」两行各自有效）不再只取首行，
     * 第二行事件不再丢失；命中白名单但句法未匹配的「疑似新句式」行（`Unknown(false)`）
     * 同样保留供诊断。全行为噪声返回空表。
     *
     * @param side 横幅所在侧别（决定解析出的精灵优先匹配哪一队）
     * @param raw 横幅区域 OCR 文本（可能含多行与首尾空白）
     * @param sidePets 本侧精灵映射
     * @param otherPets 对侧精灵映射（本侧未匹配到时的兜底）
     * @param skillCandidates 当局技能名闭集（识别出的双方实际携带技能；实现侧用于
     *   `use_skill` 技能段最近邻收敛，未命中/无候选**保持 OCR 原文**不编造——L1-019）
     */
    fun parseAll(
        side: Side,
        raw: String,
        sidePets: List<PetRef>,
        otherPets: List<PetRef>,
        skillCandidates: List<String>,
    ): List<BattleEvent>

    companion object {
        /** 使用技能标记。 */
        const val SKILL_MARKER = "使出了"

        /** 换人标记。 */
        const val SUMMON_MARKER = "召唤了"

        /** 应对类技能的横幅类别标记（非技能名，ADR-012 Q5）。 */
        const val COUNTER_MARKER = "应对"

        /**
         * 句式白名单标记（ADR-012 §3.1）。命中任一标记 → 视为横幅文本；否则判为已知噪声。
         * **严禁加入 `应对`**——实测加入后乱码误入，Unknown 从 4 反弹到 13。
         * 顺序：长标记在前，`力竭` 为 ADR-012 Q5 句式预留。
         */
        val BANNER_MARKERS = arrayOf(SKILL_MARKER, SUMMON_MARKER, "特性", "力竭", "逃跑", "投降")

        /**
         * 横幅 OCR 错字替换表（ADR-100 §3.2，2026-10-12）——与桌面
         * `desktop-app/src/lib/bannerOcrReplace.ts` 的 `BANNER_OCR_REPLACE` **同源镜像**
         * （改表须两端同步，同 BANNER_MARKERS 纪律）。
         *
         * 规则来源 = `assistant_vision_trace.jsonl` 实测错字统计：「召唤了」被读成
         * 「召晚了(88)/召映了(65)/召酸了(24)/…」共 220+ 例——错的正是白名单标记本身，
         * 整条横幅会过不了门控被当噪声丢弃。参考 MAA `ocr_replace.json` 纠错层做法：
         * 不追模型精度，标记词错字用数据表治理；内容段错字由 ADR-099 闭集对齐收敛。
         *
         * 规则为**有序**列表（前规则输出不得被后规则改写）；须幂等（防替换产物二次命中）。
         * 新增规则须带 JSONL 实测计数依据并两端同步。
         */
        val BANNER_OCR_REPLACE: List<Pair<Regex, String>> = listOf(
            // 召X了 → 召唤了（召晚了88/召映了65/召酸了24/召膜了18/召模了5/召换…）。
            // 繁体「召喚了」同规则吸收；(?!唤) 防正确文本自激。
            Regex("召(?!唤)[^了]了") to SUMMON_MARKER,
            // 使使出了 → 使出了（叠字 5 例）。须在「便出了」规则前，防中间态改写。
            Regex("使使出了") to SKILL_MARKER,
            // 使便出了 → 使出了（ADR-012 §3.2 既有规则并入本表）。
            Regex("使便出了") to SKILL_MARKER,
            // 便出了 → 使出了（同上）。
            Regex("便出了") to SKILL_MARKER,
            // (?<!使)出了(星级前缀紧随) → 使出了：「武者鸡出了食3回照」= 使字丢失且星级
            // 前缀紧随（食/會/★等，与桌面 STAR_PREFIX 同字符类），确定是技能句位置。
            // 约束星级前缀才替换 = 不误伤正文「出了」；(?<!使) 防幂等自激。
            Regex("(?<!使)出了(?=\\s*[★食☆*冷會ォ])") to SKILL_MARKER,
        )

        /**
         * 对横幅 OCR 文本应用错字替换表（按序全局替换，幂等）。
         * 门控（[isBannerText]）与解析（normalize）**双双过表**——门控不过表则错字标记
         * 在进解析器前就整条被丢。
         */
        fun applyBannerOcrReplace(text: String): String {
            var out = text
            for ((re, to) in BANNER_OCR_REPLACE) out = re.replace(out, to)
            return out
        }

        /**
         * 是否横幅文本：命中任一句式白名单标记（ADR-012 §3.1）。
         *
         * 供 [com.loyshowdown.app.MainActivity.isBattleBannerFrame] 等复用——判定「本帧是否为
         * 横幅帧」不应只看区域文本非空（banner 区域会被 v1 几何关联灌入 HP/精灵名/军师面板等
         * 常驻 UI 文本而恒判为横幅），而应命中真实横幅句式（使出了/召唤了/特性/力竭/逃跑/投降）。
         *
         * ADR-100：先过错字替换表再判标记——标记词本身被艺术字读错（「召晚了」220+ 例）
         * 时不过表会整条被当噪声丢弃；替换表幂等，与 normalize 重复过表无副作用。
         */
        fun isBannerText(raw: String?): Boolean {
            if (raw.isNullOrBlank()) return false
            return BANNER_MARKERS.any { applyBannerOcrReplace(raw).contains(it) }
        }
    }
}

/** 事件 → 悬浮窗可读文本（侧别前缀 + 结构化字段，未匹配字段回退原文）。 */
fun BattleBannerParserContract.BattleEvent.describe(): String {
    val side = if (this.side == BattleBannerParserContract.Side.MY) "我方 " else "敌方 "
    return when (this) {
        is BattleBannerParserContract.Switch ->
            "${side}换人：${playerName.orEmpty()} 召唤了 ${pet?.label ?: "(未识别精灵)"}"
        is BattleBannerParserContract.UseSkill -> {
            val starText = star?.let { "★$it " } ?: ""
            val counterText = if (isCounter) "[应对]" else ""
            "${side}${pet?.label ?: "(未识别精灵)"} 使出 $starText$counterText${skillName.orEmpty()}"
        }
        is BattleBannerParserContract.TraitEffect -> "特性：${traitName.orEmpty()}"
        is BattleBannerParserContract.Surrendered -> "对手已逃跑"
        is BattleBannerParserContract.Fainted -> {
            val ownerLabel = magicOwner?.let { if (it == BattleBannerParserContract.Side.MY) "我方" else "对方" }
            val magic = when {
                ownerLabel != null && magicNoLoss == true -> "（${ownerLabel}魔力无损耗）"
                ownerLabel != null -> "（${ownerLabel}魔力损耗）"
                else -> ""
            }
            "${side}力竭：${pet?.label ?: "(未识别精灵)"}$magic"
        }
        // 已知噪声不进 UI（ADR-012 P0）
        is BattleBannerParserContract.Unknown -> if (droppedAsNoise) "" else "${side}$raw"
    }
}
