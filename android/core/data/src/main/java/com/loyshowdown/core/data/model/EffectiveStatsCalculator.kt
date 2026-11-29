package com.loyshowdown.core.data.model

// ═════════════════════════════════════════════════════════════════════
//  有效种族值计算器（EffectiveStatsCalculator）— 纯函数，无 UI/IO 依赖
//
//  对齐 Flutter lib/models/effective_stats.dart（文档依据：
//  temp_references/docs/有效种族值的计算.txt）。
//
//  核心概念：有效种族值 = 剔除无效分配的实战估算——核心维度满权，
//  非核心维度按溢出程度打折。
//
//  5 个视角（EffectiveStatsProfile）：
//  - 默认：HP/速度满权，双攻总权重 1.6 按种族值高项 1.28/低项 0.32 分配，
//    双防总权重 1.6 同理（不预设定位）
//  - 物攻速攻 / 特攻速攻：主攻 1.5、双防 0.3、副攻 >80 废点扣除(×0) / ≤80 折算(×0.5)
//  - 物盾 / 特盾：主防 1.0、次防 0.5、双攻 max×0.3、速度 0.7
// ═════════════════════════════════════════════════════════════════════

/** 有效种族值计算视角（对齐 Flutter EffectiveStatsProfile）。 */
enum class EffectiveStatsProfile(val label: String) {
    Default("默认"),
    PhysicalAttack("物攻"),
    MagicAttack("特攻"),
    PhysicalDefense("物盾"),
    MagicDefense("特盾"),
}

/** 有效种族值计算结果（不可变）。 */
data class EffectiveStatsResult(
    val profile: EffectiveStatsProfile,
    /** 有效种族值总和（向下取整）。 */
    val total: Int,
    /** 六维权重（维度 → 权重 0.0~1.5）。 */
    val weights: Map<String, Double>,
    /** 六维有效值（权重 × 种族值，向下取整）。 */
    val effectiveValues: Map<String, Int>,
    /** 满权维度集合（权重 ≥ 1.0）。 */
    val fullWeightStats: Set<String>,
    /** 原始六维中数值最低的维度（雷达图红色标注短板）。 */
    val weakestStat: String,
)

/** 有效种族值计算器（纯静态方法，可独立单测）。 */
object EffectiveStatsCalculator {

    private val STATS = listOf("hp", "attack", "magicAttack", "defense", "magicDefense", "speed")

    /**
     * 计算指定视角下的有效种族值。
     *
     * @param hp/attack/magicAttack/defense/magicDefense/speed 精灵六维种族值
     */
    fun compute(
        hp: Int, attack: Int, magicAttack: Int, defense: Int, magicDefense: Int, speed: Int,
        profile: EffectiveStatsProfile,
    ): EffectiveStatsResult {
        val raw = mapOf(
            "hp" to hp, "attack" to attack, "magicAttack" to magicAttack,
            "defense" to defense, "magicDefense" to magicDefense, "speed" to speed,
        )
        val weights = computeWeights(raw, profile)
        val effective = mutableMapOf<String, Int>()
        var total = 0.0
        for (stat in STATS) {
            val eff = (raw[stat]!! * weights[stat]!!).toInt() // floor（正数向下取整 = toInt）
            effective[stat] = eff
            total += eff
        }
        val fullWeight = STATS.filter { weights[it]!! >= 1.0 }.toSet()
        return EffectiveStatsResult(
            profile = profile,
            total = total.toInt(),
            weights = weights,
            effectiveValues = effective,
            fullWeightStats = fullWeight,
            weakestStat = raw.minBy { it.value }.key,
        )
    }

    /** 计算六维权重（对齐 Flutter _computeWeights）。 */
    private fun computeWeights(
        raw: Map<String, Int>,
        profile: EffectiveStatsProfile,
    ): Map<String, Double> = when (profile) {
        EffectiveStatsProfile.Default -> {
            // 双攻/双防总权重 1.6：高项 1.28、低项 0.32（按种族值比较，>= 取前者为高项）。
            val attackHigher = raw["attack"]!! >= raw["magicAttack"]!!
            val defenseHigher = raw["defense"]!! >= raw["magicDefense"]!!
            mapOf(
                "hp" to 1.0,
                "attack" to if (attackHigher) 1.28 else 0.32,
                "magicAttack" to if (attackHigher) 0.32 else 1.28,
                "defense" to if (defenseHigher) 1.28 else 0.32,
                "magicDefense" to if (defenseHigher) 0.32 else 1.28,
                "speed" to 1.0,
            )
        }
        EffectiveStatsProfile.PhysicalAttack -> {
            // 特攻 > 80 → 废点扣除（×0）；≤ 80 → 副攻折算（×0.5）；主攻 1.5、双防 0.3。
            val magicWeight = if (raw["magicAttack"]!! > 80) 0.0 else 0.5
            mapOf(
                "hp" to 1.0,
                "attack" to 1.5,
                "magicAttack" to magicWeight,
                "defense" to 0.3,
                "magicDefense" to 0.3,
                "speed" to 1.0,
            )
        }
        EffectiveStatsProfile.MagicAttack -> {
            val attackWeight = if (raw["attack"]!! > 80) 0.0 else 0.5
            mapOf(
                "hp" to 1.0,
                "attack" to attackWeight,
                "magicAttack" to 1.5,
                "defense" to 0.3,
                "magicDefense" to 0.3,
                "speed" to 1.0,
            )
        }
        EffectiveStatsProfile.PhysicalDefense -> {
            // 双攻按 max × 0.3 计入"能偶尔反伤"，min 项权重 0；主防 1.0、次防 0.5、速度 0.7。
            val attackHigher = raw["attack"]!! > raw["magicAttack"]!!
            mapOf(
                "hp" to 1.0,
                "attack" to if (attackHigher) 0.3 else 0.0,
                "magicAttack" to if (attackHigher) 0.0 else 0.3,
                "defense" to 1.0,
                "magicDefense" to 0.5,
                "speed" to 0.7,
            )
        }
        EffectiveStatsProfile.MagicDefense -> {
            val attackHigher = raw["attack"]!! > raw["magicAttack"]!!
            mapOf(
                "hp" to 1.0,
                "attack" to if (attackHigher) 0.3 else 0.0,
                "magicAttack" to if (attackHigher) 0.0 else 0.3,
                "defense" to 0.5,
                "magicDefense" to 1.0,
                "speed" to 0.7,
            )
        }
    }
}
