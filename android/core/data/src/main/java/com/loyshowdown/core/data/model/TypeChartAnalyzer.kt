package com.loyshowdown.core.data.model

// ═════════════════════════════════════════════════════════════════════
//  属性克制分析器（TypeChartAnalyzer）— 纯函数，无 UI/IO 依赖
//
//  背景（2026-08-20）：队伍编辑页「打击面分析」原为 [TODO] 占位，
//  对齐 Flutter team_weakness_coverage（计算委托 PetPositionAnalyzer
//  纯函数）。此处提供共享的克制计算，供 TypeChartViewModel 与
//  TeamEditViewModel 复用（低耦合、不重复 type-chart 计算）。
//
//  数据源：Rust damage-core `getFullTypeChart()`（UniFFI，18×18 完整矩阵），
//  原始 JSON 格式 { attack: { defend: "Weak|Resist|Normal" } }。
//
//  ⚠️ 3 色约束：本工具只产数据（属性名/Relation/计数），不含颜色。
// ═════════════════════════════════════════════════════════════════════

import org.json.JSONObject

/**
 * 属性克制分析器（纯函数，可独立单元测试）。
 */
object TypeChartAnalyzer {

    /** 单格克制关系（WEAK=攻击克制防守 2x，RESIST=攻击被抵抗 0.5x）。 */
    enum class Relation { WEAK, RESIST, NORMAL }

    /** 18 系属性（英文，与种子库/damage-core 顺序一致）。 */
    val ALL_TYPES: List<String> = listOf(
        "normal", "grass", "fire", "water", "light", "ground", "ice", "dragon",
        "electric", "poison", "bug", "fighting", "flying", "cute", "ghost",
        "dark", "machine", "phantom",
    )

    /** 解析 FFI JSON → 关系矩阵 chart[attack][defend] = Relation。 */
    fun parseChart(json: String): Map<String, Map<String, Relation>> {
        val root = JSONObject(json)
        val result = mutableMapOf<String, Map<String, Relation>>()
        for (attack in ALL_TYPES) {
            val inner = root.optJSONObject(attack) ?: continue
            val row = mutableMapOf<String, Relation>()
            for (defend in ALL_TYPES) {
                row[defend] = when (inner.optString(defend, "Normal")) {
                    "Weak" -> Relation.WEAK
                    "Resist" -> Relation.RESIST
                    else -> Relation.NORMAL
                }
            }
            result[attack] = row
        }
        return result
    }

    /** 某攻击属性对某防守属性的关系（缺省 NORMAL）。 */
    fun relation(
        chart: Map<String, Map<String, Relation>>,
        attack: String,
        defend: String,
    ): Relation = chart[attack]?.get(defend) ?: Relation.NORMAL

    /**
     * 双属性复合克制倍率（唯一口径 = damage-core `calculate_type_modifier` /
     * Web `typeChartCatalog.multiplierAgainst`，DBT-ENGINE-011 拍板，L1-012 同名同义契约）。
     *
     * 公式：克制加法叠加 `1 + 被克次数`、抵抗乘法叠加 `×0.5^抵抗次数`、先加后乘——
     * 双克 3x / 双抗 0.25x / **一克一抗 = 1.0 自然抵消**。
     * 入参为主/副属性（同名重复会重复计数，调用方传主+副即天然无重复）。
     */
    fun multiplier(
        chart: Map<String, Map<String, Relation>>,
        attack: String,
        defenseTypes: List<String>,
    ): Double {
        var modifier = 1.0
        var resistCount = 0
        for (defend in defenseTypes) {
            if (defend.isEmpty()) continue
            when (relation(chart, attack, defend)) {
                Relation.WEAK -> modifier += 1.0
                Relation.RESIST -> resistCount += 1
                Relation.NORMAL -> Unit
            }
        }
        repeat(resistCount) { modifier *= 0.5 }
        return modifier
    }

    /** 某攻击属性克制的防守属性列表（Weak，用于属性详情页展示）。 */
    fun attackStrongAgainst(
        chart: Map<String, Map<String, Relation>>,
        attack: String,
    ): List<String> = ALL_TYPES.filter { relation(chart, attack, it) == Relation.WEAK }

    /** 某攻击属性被抵抗的防守属性列表（Resist）。 */
    fun attackResistedBy(
        chart: Map<String, Map<String, Relation>>,
        attack: String,
    ): List<String> = ALL_TYPES.filter { relation(chart, attack, it) == Relation.RESIST }

    // ── 系别反查（配队阵容分析点击轻提示 · ADR-312 · 单属性口径） ──

    /**
     * 克制某防守属性的攻击属性列表（Weak；按 [ALL_TYPES] 顺序）。
     *
     * 用于「打击面」chip 点击提示——chip 是**防守属性**，提示回答「谁打它是 2x」。
     * 单属性口径（三色模型值域 {WEAK, RESIST, NORMAL}）；双属性 3x/0.25x 复合见
     * [multiplier]，那是「某只精灵」的倍率，不属于系别提示（ADR-312 D3）。
     * 与 Web `teamAnalysis.defenseCounteredBy` 同名同义（L1-012）。
     */
    fun defenseCounteredBy(
        chart: Map<String, Map<String, Relation>>,
        defend: String,
    ): List<String> = ALL_TYPES.filter { attack -> relation(chart, attack, defend) == Relation.WEAK }

    /**
     * 系别反查快照（静态 · 只依赖克制表；按 [ALL_TYPES] 顺序预生成 18 系两向列表）。
     *
     * - [counteredBy]：防守属性 → 克制它的攻击属性（打击面 chip 提示「克制该系别的属性」）；
     * - [resistedBy]：攻击属性 → 抵抗它的防守属性（抵抗面 chip 提示「抵抗该系别的属性」）。
     */
    data class TypeMatchupHints(
        val counteredBy: Map<String, List<String>> = emptyMap(),
        val resistedBy: Map<String, List<String>> = emptyMap(),
    ) {
        /** 空快照 = 克制表未就绪（chips 不挂点击，避免弹出空提示）。 */
        val isEmpty: Boolean
            get() = counteredBy.isEmpty() && resistedBy.isEmpty()
    }

    /**
     * 一次性生成系别反查快照（调用方在克制表解析后预生成，组件点击时只查表）。
     * 空表返回空快照（UI 侧据 [TypeMatchupHints.isEmpty] 决定是否可点）。
     */
    fun matchupHints(chart: Map<String, Map<String, Relation>>): TypeMatchupHints {
        if (chart.isEmpty()) return TypeMatchupHints()
        return TypeMatchupHints(
            counteredBy = ALL_TYPES.associateWith { defenseCounteredBy(chart, it) },
            resistedBy = ALL_TYPES.associateWith { attackResistedBy(chart, it) },
        )
    }

    // ── 队伍打击面（对齐 Flutter teamCoverage） ──

    /** 打击面结果：克制（2x）/ 覆盖（1x，含克制）。 */
    data class CoverageResult(
        val superEffective: List<String>,
        val covered: List<String>,
    )

    /**
     * 队伍打击面：给定攻击属性集合，计算对 18 系防守属性的覆盖。
     * - 克制（superEffective）：任一攻击属性 WEAK 该防守属性
     * - 覆盖（covered）：任一攻击属性非 RESIST 该防守属性（1x+2x 均算覆盖）
     */
    fun teamCoverage(
        chart: Map<String, Map<String, Relation>>,
        attackTypes: List<String>,
    ): CoverageResult {
        if (attackTypes.isEmpty()) return CoverageResult(emptyList(), emptyList())
        val distinct = attackTypes.toSet()
        val superEffective = mutableListOf<String>()
        val covered = mutableListOf<String>()
        for (defend in ALL_TYPES) {
            val hasWeak = distinct.any { relation(chart, it, defend) == Relation.WEAK }
            val hasNormalOrWeak = distinct.any { relation(chart, it, defend) != Relation.RESIST }
            if (hasWeak) superEffective.add(defend)
            if (hasNormalOrWeak) covered.add(defend)
        }
        return CoverageResult(superEffective, covered)
    }

    // ── 队伍弱点（对齐 Flutter teamWeaknessCounts） ──

    /** 弱点条目：某攻击属性克制的队伍精灵数。 */
    data class WeaknessEntry(
        val attackType: String,
        val count: Int,
    )

    /**
     * 队伍弱点：给定防守属性集合（队伍精灵的主/副属性），
     * 统计各攻击属性对它们的克制数（2x 克制，count 降序）。
     */
    fun teamWeakness(
        chart: Map<String, Map<String, Relation>>,
        defenseTypes: List<String>,
    ): List<WeaknessEntry> {
        if (defenseTypes.isEmpty()) return emptyList()
        val entries = ALL_TYPES.map { attack ->
            val count = defenseTypes.count { relation(chart, attack, it) == Relation.WEAK }
            WeaknessEntry(attackType = attack, count = count)
        }
        return entries
            .filter { it.count > 0 }
            .sortedByDescending { it.count }
    }

    // ── 打击缺口排序（配队军师保底候选池 · 2026-10-06 根修） ──

    /**
     * 打击缺口攻击属性排序（与 Web teamAnalysis.rankCoverageGapTypes 同名同义契约 L1-012）：
     * 对每个候选攻击属性，计「能克制（WEAK）的、全队当前未覆盖（被 RESIST <1x）防守属性数」，
     * 降序取前 [topN]（0 分不入列；并列按 [ALL_TYPES] 顺序稳定截断）。
     *
     * 语义：「下一个最值得补的攻击属性」——补打击面视角下候选池的价值排序。
     * 产出为**引擎属性键**（小写英文，locale 无关），直接作为配队军师 context 的
     * `gap_types` 上行（服务端 normalize_type 同空间识别）；空列表 = 全覆盖不上送。
     */
    fun rankCoverageGapTypes(
        chart: Map<String, Map<String, Relation>>,
        attackTypes: List<String>,
        topN: Int,
    ): List<String> {
        val coverage = teamCoverage(chart, attackTypes)
        val uncovered = ALL_TYPES.filter { it !in coverage.covered }
        if (uncovered.isEmpty()) return emptyList()
        return ALL_TYPES
            .map { attack -> attack to uncovered.count { relation(chart, attack, it) == Relation.WEAK } }
            .filter { it.second > 0 }
            .sortedByDescending { it.second }
            .take(topN.coerceAtLeast(0))
            .map { it.first }
    }

    // ── 单精灵克制/抵抗明细（对齐 Flutter _TypeEffectivenessWidget） ──

    /** 克制明细：某防守精灵（可能双属性）的 2x 弱点组与 0.5x 抵抗组。 */
    data class Effectiveness(
        /** 对当前精灵造成 2x 伤害的攻击属性（恰一个防守属性被克制、另一个正常）。 */
        val weakness2x: List<String>,
        /** 对当前精灵造成 0.5x 伤害的攻击属性（恰一个防守属性被抵抗、另一个正常）。 */
        val resistHalf: List<String>,
    )

    /**
     * 计算防守精灵的克制/抵抗分组（对齐 Flutter _TypeEffectivenessWidget 的 2x/0.5x 语义）。
     *
     * 倍率语义（三色模型可精确表达的部分）：
     * - **2x**：攻击属性克制防守精灵的恰一个属性，另一个属性正常（单属性被克制）。
     *   双属性同时被克制（Flutter 中为 3x/4x 叠加）不归入本组——需数值倍率模型才可表达，
     *   三色模型仅能精确区分 2x/0.5x/1x。
     * - **0.5x**：攻击属性被防守精灵的恰一个属性抵抗，另一个属性正常。
     *   双属性同时被抵抗（0.25x）同理不归入本组。
     *
     * @param chart 18×18 关系矩阵（parseChart 产物）
     * @param defenseTypes 防守精灵的主/副属性（英文枚举名，如 ["normal"] / ["fire","water"]）
     */
    fun effectiveness(
        chart: Map<String, Map<String, Relation>>,
        defenseTypes: List<String>,
    ): Effectiveness {
        val types = defenseTypes.filter { it.isNotEmpty() }.distinct()
        if (types.isEmpty()) return Effectiveness(emptyList(), emptyList())
        val weakness2x = mutableListOf<String>()
        val resistHalf = mutableListOf<String>()
        for (attack in ALL_TYPES) {
            val rels = types.map { relation(chart, attack, it) }
            val weakCount = rels.count { it == Relation.WEAK }
            val resistCount = rels.count { it == Relation.RESIST }
            // 2x：恰一个属性被克制，其余正常
            if (weakCount == 1 && resistCount == 0) weakness2x.add(attack)
            // 0.5x：恰一个属性被抵抗，其余正常
            if (resistCount == 1 && weakCount == 0) resistHalf.add(attack)
        }
        return Effectiveness(weakness2x, resistHalf)
    }

    /**
     * 全倍率克制/抵抗分组（对齐 Flutter _TypeEffectivenessWidget 六桶语义）。
     *
     * 倍率推导规则（对齐 damage-core `calculate_type_modifier`，克制加法叠加 + 抵抗乘法叠加）：
     * - 克制加法：`1 + 被克制次数`（双属性同时被克 = 3x，本作非宝可梦 4x 乘法规则）
     * - 抵抗乘法：每被抵抗一次 `×0.5`（双属性同时被抵 = 0.25x）
     * - 克制与抵抗并存：先加法叠加克制，再乘法叠加抵抗（如 1 克 1 抵 = 2x×0.5 = 1x，归普通）
     *
     * 分组（按倍率取整归类）：
     * - 弱点：4x（克制 3 次以上，理论不出现）/ 3x（克制 2 次）/ 2x（克制 1 次）
     * - 抵抗：0.5x（抵抗 1 次）/ 0.25x（抵抗 2 次）
     * - 免疫：倍率 ≤ 0.001（本作克制表无 0x 组合，保留语义兜底）
     *
     * @param chart 18×18 关系矩阵（parseChart 产物）
     * @param defenseTypes 防守精灵的主/副属性（英文枚举名，如 ["normal"] / ["fire","water"]）
     */
    fun effectivenessFull(
        chart: Map<String, Map<String, Relation>>,
        defenseTypes: List<String>,
    ): EffectivenessFull {
        val types = defenseTypes.filter { it.isNotEmpty() }.distinct()
        if (types.isEmpty()) return EffectivenessFull()
        val weakness4x = mutableListOf<String>()
        val weakness3x = mutableListOf<String>()
        val weakness2x = mutableListOf<String>()
        val resistHalf = mutableListOf<String>()
        val resistQuarter = mutableListOf<String>()
        val immune = mutableListOf<String>()
        for (attack in ALL_TYPES) {
            // 复合倍率收口至 [multiplier]（与伤害引擎/ Web 同一实现口径）
            val modifier = multiplier(chart, attack, types)
            when {
                modifier >= 3.999 -> weakness4x.add(attack)
                modifier >= 2.999 -> weakness3x.add(attack)
                modifier >= 1.999 -> weakness2x.add(attack)
                modifier <= 0.001 -> immune.add(attack)
                modifier <= 0.251 -> resistQuarter.add(attack)
                modifier <= 0.501 -> resistHalf.add(attack)
            }
        }
        return EffectivenessFull(
            weakness4x = weakness4x,
            weakness3x = weakness3x,
            weakness2x = weakness2x,
            resistHalf = resistHalf,
            resistQuarter = resistQuarter,
            immune = immune,
        )
    }

    /** 全倍率克制/抵抗分组结果（六桶，对齐 Flutter 六组）。 */
    data class EffectivenessFull(
        /** 4x 弱点（克制 3 次以上，当前克制表理论上不出现，保留语义）。 */
        val weakness4x: List<String> = emptyList(),
        /** 3x 弱点（双属性同时被克制，克制加法叠加）。 */
        val weakness3x: List<String> = emptyList(),
        /** 2x 弱点（单属性被克制）。 */
        val weakness2x: List<String> = emptyList(),
        /** 0.5x 抵抗（单属性被抵抗）。 */
        val resistHalf: List<String> = emptyList(),
        /** 0.25x 抵抗（双属性同时被抵抗，抵抗乘法叠加）。 */
        val resistQuarter: List<String> = emptyList(),
        /** 0x 无效（倍率 ≤ 0.001）。 */
        val immune: List<String> = emptyList(),
    ) {
        /** 是否无任何特殊克制关系（六桶全空）。 */
        val isEmpty: Boolean
            get() = weakness4x.isEmpty() && weakness3x.isEmpty() &&
                weakness2x.isEmpty() && resistHalf.isEmpty() &&
                resistQuarter.isEmpty() && immune.isEmpty()
    }
}
