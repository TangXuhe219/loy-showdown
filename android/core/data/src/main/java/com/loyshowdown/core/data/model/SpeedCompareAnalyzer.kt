package com.loyshowdown.core.data.model

import com.loyshowdown.core.data.repository.PetAliasRepository
import com.loyshowdown.core.data.search.SearchCore

/**
 * 速度对比分析器 —— 纯 Kotlin 纯函数集合（定位 / 参照轴 / 检索 / 两两对比）。
 *
 * 跨端对齐：逐条对齐 Web `src/core/speedCompareCore.ts`（同一需求的三端实现）。
 *
 * 职责边界（L1-018 游戏数值规则单一真相源）：
 * - 本对象**不实现速度公式**：配置速度由 ViewModel 经 Rust Core（UniFFI `calculatePetStats`）计算，
 *   与速度线排行 / 阵容编辑 / 伤害计算器同源；本对象只提供 [natureName]（档位 → 性格名）作为入参。
 * - 本对象只做「结构运算」：参照轴构建、定位扫描、相邻切片、检索与对比判定 —— 全部纯函数，无 IO / UI 依赖。
 *
 * ⚠️ 注意：同包的 [SpeedLineAnalyzer] 内联了一份我方速度公式（缺 +50 修正，属既有偏差），
 * 本对象**不得**照抄该实现；速度值一律以外部传入的权威计算结果为准。
 *
 * ✅ 符合 L1-001（纯逻辑层）、L1-003（计算下沉）、L1-018（数值规则不重复实现）、L2-004（可独立单测）
 */
object SpeedCompareAnalyzer {

    /** 相邻名单展示上限（速度最接近的更快 / 更慢形态各取前 N 条）。 */
    const val NEIGHBOR_LIMIT: Int = 6

    /** 定位浮窗形态瓦片行容量上限（防宽泛搜索词命中海量形态时浮窗抖动）。 */
    const val MATCH_LIMIT: Int = 24

    /** 对比弹窗选精灵检索的默认返回上限。 */
    const val DEFAULT_SEARCH_LIMIT: Int = 12

    // ── 性格档位 → 性格名（入参 Rust damage-core parse_nature_modifier） ──

    /**
     * 加速档性格名（速度 +20%，减项为物攻，对齐 GameConstants.NATURE_OPTIONS 条目）。
     */
    private const val NATURE_UP: String = "胆小 速度+ 物攻-"

    /**
     * 中性档性格名（增减项均不涉及速度 → 速度无修正，对齐 GameConstants.NATURE_OPTIONS 条目）。
     */
    private const val NATURE_NEUTRAL: String = "聪明 魔攻+ 物攻-"

    /**
     * 减速档性格名（速度 -10%，对齐 GameConstants.NATURE_OPTIONS 条目）。
     */
    private const val NATURE_DOWN: String = "冷静 魔攻+ 速度-"

    /**
     * 性格档位 → 性格名（交给 Rust Core 解析增减项）。
     *
     * 仅速度项语义与档位一致：+20% / 0 / -10%（其余项不影响速度计算）。
     */
    fun natureName(level: SpeedNatureLevel): String = when (level) {
        SpeedNatureLevel.Up -> NATURE_UP
        SpeedNatureLevel.Neutral -> NATURE_NEUTRAL
        SpeedNatureLevel.Down -> NATURE_DOWN
    }

    // ── 速度加成（用户推演参数，非游戏规则值；对齐 Web speedCompareCore.ts） ──

    /** 速度加成输入文本的合法性模式：可选正负号 + 纯整数 + 可选 `%` 后缀。 */
    private val BONUS_INPUT_PATTERN = Regex("^[+-]?\\d+%?$")

    /** 数值是否落在合法范围（[SPEED_BONUS_MIN] ~ [SPEED_BONUS_MAX]）。 */
    fun isValidSpeedBonusValue(value: Int): Boolean = value in SPEED_BONUS_MIN..SPEED_BONUS_MAX

    /**
     * 解析速度加成输入文本。
     *
     * 返回数值 = 合法（允许 `+/-` 前缀与 `%` 后缀）；返回 `null` = 不合法（空串 / 非数字 / 超范围）。
     * UI 据此给「轻提示」并**沿用上一次合法值**（不把非法值接入速度计算）。
     */
    fun parseSpeedBonusValue(raw: String): Int? {
        val text = raw.trim()
        if (!BONUS_INPUT_PATTERN.matches(text)) return null
        val numeric = (if (text.endsWith("%")) text.dropLast(1) else text).toIntOrNull() ?: return null
        return if (isValidSpeedBonusValue(numeric)) numeric else null
    }

    /** 步进速度加成值（+/- 按钮用），结果夹取到合法范围内。 */
    fun stepSpeedBonus(value: Int, delta: Int): Int =
        (value + delta).coerceIn(SPEED_BONUS_MIN, SPEED_BONUS_MAX)

    /**
     * 在「当前配置速度」之上叠加用户输入的速度加成，得到推演最终速度。
     *
     * 口径（2026-09-13 用户确认）：
     * - 叠加顺序：**先算配置速度（性格 + 个体），再叠加加成**；满速参照轴 / 对比基准不变。
     * - 固定值与百分比**同时生效**（非二选一）：`round((base + flat) × (1 + percent / 100))`
     *   —— 先加固定值，再按百分比放大。示例：配置 200 + 固定 20 + 百分比 10% → 242。
     * - 百分比基准 = 「加完固定值之后的**速度**」，而非配置速度本身。
     *
     * ⚠️ 本函数合成的是**用户推演参数**，**非游戏规则值**，故不经 Rust Core / UniFFI
     * （L1-018 的有意例外，见 [SpeedCompare] 文件头注释）；[configuredSpeed] 仍由 Rust Core 算出后传入。
     */
    fun applySpeedBonus(configuredSpeed: Int, bonus: SpeedBonus): Int =
        Math.round((configuredSpeed + bonus.flat) * (1 + bonus.percent / 100.0)).toInt()

    // ── 满速参照轴 ──

    /**
     * 构建「满速参照轴」：把筛选后的「形态 + 满速值」列表去重（同一形态只保留一条）并速度降序排列。
     *
     * [entries] 的满速值口径 = 性格加速 + 速度个体 60（由 ViewModel 预计算的 allBaseEntries 提供），
     * 且**必须不含搜索关键字**：被搜索的精灵是「被定位的对象」而非参照范围的一部分；
     * 若把搜索词也算进参照，则搜索任何精灵都只会得到「第 1 名 / 共 1 只」，定位失去意义。
     *
     * 排序与速度线排行严格同序（速度降序 → 图鉴号升序 → 形态 id 升序）——[locateOnSpeedLine] 依赖降序前提。
     */
    fun buildSpeedReference(entries: List<Pair<PetForm, Int>>): List<SpeedReferencePoint> {
        val seen = HashSet<String>()
        val out = ArrayList<SpeedReferencePoint>(entries.size)
        for ((form, fullSpeed) in entries) {
            if (!seen.add(form.id)) continue
            out.add(SpeedReferencePoint(form = form, fullSpeed = fullSpeed))
        }
        out.sortWith(
            compareByDescending<SpeedReferencePoint> { it.fullSpeed }
                .thenBy { it.form.pokedexNo }
                .thenBy { it.form.id },
        )
        return out
    }

    /**
     * 计算「配置速度」在满速参照轴上的位置。
     *
     * [reference] 必须为满速降序参照轴（见 [buildSpeedReference]）。
     *
     * 实现要点：参照轴降序，故「更快」段在「同速」段之前、「更慢」段在其后 ——
     * 只需一次线性扫描定位分界点，再按邻接切片取「最接近」的相邻形态
     * （若用前向累积会把最快的形态当成最接近的更快的形态，方向错误）。
     */
    fun locateOnSpeedLine(reference: List<SpeedReferencePoint>, speed: Int): SpeedLocation {
        val total = reference.size
        // 标尺极值：含被定位速度本身（我方可能快于 / 慢于全部参照形态）
        var lo = speed
        var hi = speed

        // ① 跳过「严格更快」段（降序：这一段位于列表头部，首个更快形态即全局最快）
        var i = 0
        while (i < total && reference[i].fullSpeed > speed) i++
        val outspeededByCount = i
        if (i > 0) hi = reference[0].fullSpeed

        // ② 跳过「同速」段
        var j = i
        while (j < total && reference[j].fullSpeed == speed) j++
        val sameSpeedCount = j - i

        // ③ 剩余即「严格更慢」段（降序尾部最小，直接取下界）
        val outspeedCount = total - j
        if (outspeedCount > 0) lo = reference[total - 1].fullSpeed

        val rank = outspeededByCount + 1
        val percentile =
            if (total > 0) Math.round(outspeedCount.toDouble() / total * 100.0).toInt() else 0
        // 两端各留 5% 余量（最小 1，防止极端同速参照轴塌缩为零宽轴）
        val pad = maxOf(1, Math.round((hi - lo) * 0.05).toInt())

        return SpeedLocation(
            speed = speed,
            total = total,
            outspeedCount = outspeedCount,
            outspeededByCount = outspeededByCount,
            sameSpeedCount = sameSpeedCount,
            rank = rank,
            percentile = percentile,
            scaleMin = lo - pad,
            scaleMax = hi + pad,
            // 邻接切片：更快段取紧邻我方的一段并反转（近 → 远），更慢段取紧随其后的一段（本身即近 → 远）
            justFaster = reference.subList(maxOf(0, i - NEIGHBOR_LIMIT), i).reversed(),
            justSlower = reference.subList(j, minOf(j + NEIGHBOR_LIMIT, total)),
        )
    }

    /**
     * 求「配置速度」在分级列表中的插入落位：标记插在首个「分组速度 ≤ 配置速度」的分组之前
     * （同速时位于该速段首位）；若所有分组都快于配置速度（我方最慢），落在最后一个非空区间末尾。
     *
     * 与 [locateOnSpeedLine] 的分工：后者给名次 / 百分位（基于满速参照轴），本函数只给**列表插入点**
     * （基于页面实际渲染的分组速度，特性加成模式下即含加成的展示速度），供页面直插标记行。
     * 返回 null = 列表无任何分组（空结果），此时页面不渲染标记。
     *
     * @param inverted 颠倒速度视图（传 [invertTiers] 产出的升序 tiers）：比较方向镜像，
     *   插在首个「分组速度 ≥ 配置速度」的分组之前；最慢 → 首档首位，最快 → 末档末尾（与降序视图对称）。
     */
    fun locateMarkerSlot(tiers: List<SpeedTier>, speed: Int, inverted: Boolean = false): SpeedMarkerSlot? {
        var lastContentTier = -1
        for (ti in tiers.indices) {
            val groups = tiers[ti].groups
            if (groups.isEmpty()) continue
            lastContentTier = ti
            for (gi in groups.indices) {
                val hit = if (inverted) groups[gi].speed >= speed else groups[gi].speed <= speed
                if (hit) return SpeedMarkerSlot(tierIndex = ti, groupIndex = gi)
            }
        }
        if (lastContentTier < 0) return null
        return SpeedMarkerSlot(tierIndex = lastContentTier, groupIndex = tiers[lastContentTier].groups.size)
    }

    /**
     * 颠倒速度视图（2026-11-05 用户需求：下赛季「颠倒速度」机制下的速度线倒序展示）。
     *
     * 纯展示变换，**不改分级**：档位顺序整体镜像（低速在前）、每档内同速分组镜像（速度升序）；
     * 同速分组内条目顺序不变（并列无先后手语义）。自反（连续调用两次回到原序），
     * 故切换开关可直接对当前 tiers 翻转，无需重算排行。
     */
    fun invertTiers(tiers: List<SpeedTier>): List<SpeedTier> =
        tiers.asReversed().map { it.copy(groups = it.groups.asReversed()) }

    // ── 命中形态收集与检索 ──

    /**
     * 收集当前排行（已应用搜索 / 属性 / 特征筛选）命中的形态，去重并截断到 [limit]。
     *
     * 口径 = 「页面上这次搜索展示了哪些形态」；入参直接复用 ViewModel 计算的 5 区间结果，
     * 不再重复过滤（避免与排行口径分叉）。区间顺序由高到低、组内速度降序 → 展平即降序。
     */
    fun collectMatchedForms(tiers: List<SpeedTier>, limit: Int = MATCH_LIMIT): List<PetForm> {
        val seen = HashSet<String>()
        val out = ArrayList<PetForm>()
        for (tier in tiers) {
            for (group in tier.groups) {
                for (entry in group.entries) {
                    if (!seen.add(entry.form.id)) continue
                    out.add(entry.form)
                    if (out.size >= limit) return out
                }
            }
        }
        return out
    }

    /**
     * 按关键字检索形态（精灵名 / 形态名；统一搜索核心 [SearchCore]，ADR-121）。
     *
     * 匹配口径 = 核心（归一化 + 拼音 + 多关键词 AND 先行、全空回退 OR、命中词数降序）；
     * 仅做防御性过滤（六维种族值均 > 0，排除脏数据形态），不受页面筛选条件约束
     * （对比弹窗为独立检索入口，与速度线页筛选解耦）。
     *
     * 空查询 / 仅分隔符（如「,」「、」）→ 空列表（检索入口语义，对齐 Web speedCompareCore.searchPetForms
     * 的 `if (!q) return []`；注意与 [SearchCore.filter] 的「无有效关键词返回原列表」语义不同，故此处保留早退）。
     *
     * ADR-129：主字段零命中时用社区俗称兜底（[SearchCore.filterWithAlias] 二轮制，对齐 Web
     * `searchPetForms` 的 `filterItemsWithAlias`；命中结果仍按原序 + limit 截断口径不变）。
     */
    fun searchPetForms(
        forms: List<PetForm>,
        query: String,
        limit: Int = DEFAULT_SEARCH_LIMIT,
    ): List<PetForm> {
        if (SearchCore.parseKeywords(query).isEmpty()) return emptyList()
        // 统一搜索核心（ADR-121）：字段=精灵名/形态名，口径与全应用一致；
        // ADR-129：别名只在主字段零命中时参与（进程内只读索引；唯一写入方 = PetAliasRepository）
        val hits = SearchCore.filterWithAlias(
            forms,
            query,
            fieldsOf = { listOf(it.petName, it.formName) },
            aliasFieldsOf = {
                PetAliasRepository.aliasesFor(it.pokedexNo.toLong(), it.petName, it.formName)
            },
        )
        val out = ArrayList<PetForm>(minOf(limit, hits.size))
        for (form in hits) {
            if (form.hp <= 0 || form.attack <= 0 || form.magicAttack <= 0 ||
                form.defense <= 0 || form.magicDefense <= 0 || form.speed <= 0
            ) {
                continue
            }
            out.add(form)
            if (out.size >= limit) return out
        }
        return out
    }

    /**
     * 命中多个形态时浮窗默认展示的下标（2026-09-13 用户确认「默认展示默认」）。
     *
     * 判定顺序：主形态（`isPrimaryForm`）→ 无形态名形态（家族默认形态）→ 首个命中形态。
     * Web 侧等价实现为「家族 mainForm → 无 formName → 0」，Android 以 [PetForm.isPrimaryForm] 等价替代。
     */
    fun defaultMatchIndex(forms: List<PetForm>): Int {
        if (forms.isEmpty()) return 0
        val primary = forms.indexOfFirst { it.isPrimaryForm }
        if (primary >= 0) return primary
        val unnamed = forms.indexOfFirst { it.formName.isBlank() }
        return if (unnamed >= 0) unnamed else 0
    }

    // ── 两两对比 ──

    /**
     * 两两对比：以双方已算得的速度值判定谁更快（同速返回 [SpeedCompareWinner.Tie]）。
     *
     * 速度值由调用方（ViewModel → Rust Core）计算后传入，本函数只做判定与差值。
     */
    fun compareSpeedSides(a: SpeedSideResult, b: SpeedSideResult): SpeedCompareResult {
        val diff = kotlin.math.abs(a.speed - b.speed)
        val faster = when {
            a.speed == b.speed -> SpeedCompareWinner.Tie
            a.speed > b.speed -> SpeedCompareWinner.A
            else -> SpeedCompareWinner.B
        }
        return SpeedCompareResult(a = a, b = b, diff = diff, faster = faster)
    }
}
