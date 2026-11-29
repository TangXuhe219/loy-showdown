package com.loyshowdown.core.data.model

import kotlin.math.ceil
import kotlin.math.floor
import org.json.JSONArray
import org.json.JSONObject
import uniffi.loy_showdown_ffi.getFullTypeChart

/**
 * 特性三通道威力修正（对位分析内部承载；v3 起数值唯一来源 = Rust `trait_power_preview`
 * 经 [TraitPowerQuery]，静态 Kotlin 表已随 B50 删除）。
 */
data class TraitPowerModifiers(
    /** 特性威力百分比修正（`Trait::get_power_modifier` 通道）。 */
    val traitPowerPercentDelta: Double = 0.0,
    /** 技能威力增减百分比（`Trait::get_power_percent_delta` 通道）。 */
    val powerPercentDelta: Double = 0.0,
    /** 固定值威力修正（`Trait::get_fixed_power_modifier` 通道）。 */
    val fixedPowerDelta: Int = 0,
)

/**
 * 对位分析器（Android 版，移植自 Flutter lib/application/matchup_analyzer.dart）。
 *
 * 纯逻辑无状态类，负责计算两只精灵之间的 Check / Counter 关系，
 * 以及当前精灵相对于全部精灵图鉴的「劣势 / 优势 / 均势」三组分类。
 *
 * 属性计算规则（与 Flutter 冻结基准一致，2026-07-24 用户确认）：
 * - 攻击方（最大化伤害）：
 *   * 物攻技能：性格加物攻(+20%) + 满个体值(60)
 *   * 魔攻技能：性格加魔攻(+20%) + 满个体值(60)
 * - 防守方（最优抵抗）：
 *   * 个体值：HP60 / 物防60 / 魔防60 / 速度60，物攻0 / 魔攻0（不影响生存）
 *   * 性格：分别计算 HP+ / 物防+ / 魔防+ 三种抵抗加点，取伤害最低的那个
 * - 速度判定（独立维度，与伤害计算性格解耦）：双方都按性格加速度 + 满速度个体(60)
 *
 * 实际实现效果（2026-08-22 Android v1 → 2026-08-26 v2 特性修正接入 → 2026-11-21 v3 特性通道引擎单点）：
 * - 伤害/属性计算在 Kotlin 内联实现（移植自 damage_core.rs 公式），克制表经
 *   getFullTypeChart() 一次取全量（解析后纯查表）。原因：全量对位需数万次伤害
 *   计算，逐次 FFI 调用在 Android 上存在对象编组 GC 开销（实测数百形态 × 技能 ×
 *   3 抵抗性格 ≈ 6 万次调用，耗时分钟级且 GC 抖动严重）；Kotlin 直算 < 1s。
 *   本逻辑属 spec data_contracts.matchup_analyzer「待沉 Core」，未来沉 Rust 后
 *   三端改为消费同一契约（保留算法结构与 Flutter 参考实现一致）。
 * - STAB = 1.25（对齐 Flutter StaticEstimator；注意与 DamageCalcViewModel 的 1.5 无关）。
 * - typeModifier = 主/副属性克制倍率相乘（对齐 Flutter multiplierAgainst 全乘语义）。
 * - 特性威力修正（v3，B50 · ADR-315）：Kotlin 静态表 `TraitPowerResolver` 已删除
 *   （与引擎双源，用户 2026-11-08 拍板同批收敛），改逐技能查 Rust
 *   `trait_power_preview`（经 [TraitPowerQuery]），`determinate=false` 时三通道
 *   恒 0（依赖对局状态的特性不臆造数值）；请求按 JSON 串做实例级缓存削减 FFI 开销。
 * - 连击 hitCount 恒 1；能量上限恒 10（"多人宿舍"999 例外未接入）。
 * - 实例级缓存（统计值 / 克制倍率 / 速度 / 特性查询）削减重复计算。
 *
 * ✅ 符合 L1-003（逻辑与 UI 解耦，纯计算类）
 */
class MatchupAnalyzer(
    /** formUid → 该形态全部技能（含非攻击技能，过滤在内部完成）。 */
    private val skillsByFormUid: Map<String, List<Skill>>,
) {
    companion object {
        /** PVP 平衡等级（对齐 Flutter _kBattleLevel = 60）。 */
        const val BATTLE_LEVEL = 60

        /** 能量上限（默认 10；无特性注册表，恒默认值）。 */
        const val ENERGY_CAP = 10

        /** 本系加成 STAB（对齐 Flutter StaticEstimator 1.25）。 */
        const val SAME_TYPE_MODIFIER = 1.25

        /** 攻击方物攻性格（物攻+ 20%，魔攻- 不影响物攻技能伤害）。 */
        val NATURE_ATTACK = Nature(Stat.ATTACK, Stat.MAGIC_ATTACK)

        /** 攻击方魔攻性格（魔攻+ 20%，物攻- 不影响魔攻技能伤害）。 */
        val NATURE_MAGIC_ATTACK = Nature(Stat.MAGIC_ATTACK, Stat.ATTACK)

        /** 防守方抵抗性格候选：HP+ / 物防+ / 魔防+（减项攻击- 对防守生存无影响）。 */
        val DEFENDER_NATURES: List<Nature> = listOf(
            Nature(Stat.HP, Stat.ATTACK),
            Nature(Stat.DEFENSE, Stat.ATTACK),
            Nature(Stat.MAGIC_DEFENSE, Stat.ATTACK),
        )

        /** 速度判定专用性格（速度+ 20%）。 */
        val NATURE_SPEED = Nature(Stat.SPEED, Stat.ATTACK)

        /** 防守方个体值：HP/物防/魔防/速度满(60)，物攻/魔攻 0。 */
        val DEFENDER_IVS = Iv(hp = 60, attack = 0, magicAttack = 0, defense = 60, magicDefense = 60, speed = 60)

        /** 攻击方满个体值（balancedMax，全部 60）。 */
        val BALANCED_MAX_IVS = Iv(hp = 60, attack = 60, magicAttack = 60, defense = 60, magicDefense = 60, speed = 60)

        /** 回合模拟上限（对齐 Flutter _canKillBeforeDeath 10 回合）。 */
        const val MAX_SIMULATED_TURNS = 10

        /** 性格修正：提升 +0.2，降低 -0.1（对齐 damage_core NatureModifier.modifier_for）。 */
        const val NATURE_INCREASE = 0.2
        const val NATURE_DECREASE = -0.1
    }

    /** 六维属性枚举。 */
    enum class Stat { HP, ATTACK, MAGIC_ATTACK, DEFENSE, MAGIC_DEFENSE, SPEED }

    /** 性格（单项提升 +0.2、单项降低 -0.1；与 damage_core 语义一致）。 */
    data class Nature(val increased: Stat, val decreased: Stat)

    /** 个体值。 */
    data class Iv(val hp: Int, val attack: Int, val magicAttack: Int, val defense: Int, val magicDefense: Int, val speed: Int)

    /** 计算后的实际六维属性（对齐 FfiPetStats）。 */
    data class Stats(val hp: Int, val attack: Int, val magicAttack: Int, val defense: Int, val magicDefense: Int, val speed: Int)

    /** 统计值缓存：key = "formId|nature|ivKind"，同一组合只算一次。 */
    private val statsCache = HashMap<String, Stats>()

    /** 克制倍率缓存：key = "attackType|defenderFormId"。 */
    private val typeModifierCache = HashMap<String, Double>()

    /** 特性威力查询缓存（v3：key = 请求 JSON；全量对位同上下文重复查询多，缓存削减 FFI 开销）。 */
    private val traitQueryCache = HashMap<String, TraitPowerQuery.Result?>()

    /** 全量克制表（attackType → defendType → 倍率），getFullTypeChart() 一次取全量。 */
    private val typeChart: Map<String, Map<String, Double>> by lazy { parseTypeChart(getFullTypeChart()) }

    /**
     * 解析 Rust get_full_type_chart 返回的 JSON：{ "attack": { "defend": "Weak|Resist|Normal" } }。
     * Weak=2.0 / Resist=0.5 / Normal=1.0（对齐 get_type_effectiveness 映射）。
     */
    private fun parseTypeChart(json: String): Map<String, Map<String, Double>> {
        val root = JSONObject(json)
        val chart = HashMap<String, Map<String, Double>>()
        for (attackType in root.keys()) {
            val inner = root.getJSONObject(attackType)
            val row = HashMap<String, Double>()
            for (defendType in inner.keys()) {
                row[defendType] = when (inner.getString(defendType)) {
                    "Weak" -> 2.0
                    "Resist" -> 0.5
                    else -> 1.0
                }
            }
            chart[attackType] = row
        }
        return chart
    }

    // ──────────────────────────────────────────────
    //  属性 / 伤害计算（移植自 damage_core.rs，纯 Kotlin）
    // ──────────────────────────────────────────────

    /** 四舍五入（RoundMode::Normal = round half away from zero；正值与 Math.round 一致）。 */
    private fun roundByMode(v: Double): Int = Math.round(v).toInt()

    /**
     * 攻击方特性对当前技能的三通道修正（v3，B50 · ADR-315：引擎单点 `trait_power_preview`）。
     *
     * 只传静态分析确实知道的上下文：先手假设 true（对位口径 = 伤害上限估计）；星陨层数 /
     * 特性增益层数 / 爆发态 / 上回合系别未知 → 省略（依赖它们的特性判为不可判定 →
     * 三通道 0，不臆造，L1-019）。号位 = 技能在该形态携带列表中的下标（与
     * `selfCarriedSkillTypes` 同一列表，对齐 Rust `skill_slot_index` 语义）。
     */
    private fun traitModifiersFor(
        attackerForm: PetForm,
        defenderForm: PetForm,
        skill: Skill,
    ): TraitPowerModifiers {
        val traitName = attackerForm.traitName ?: attackerForm.leaderTraitName
            ?: return TraitPowerModifiers()
        val carried = skillsByFormUid[attackerForm.id].orEmpty()
        val defenderSkills = skillsByFormUid[defenderForm.id].orEmpty()
        val request = JSONObject().apply {
            put("traitName", traitName)
            put("skillName", skill.name)
            put("skillType", skill.type)
            put("skillEnergyCost", skill.cost)
            put("skillIsAttack", skill.category == "physical" || skill.category == "magical")
            // 已知缺口：Android Skill 模型未透传 has_additional_effects（seed 有列、模型
            // 没接）→ 省略按 false 处理（与旧静态表「不移」保守给加成口径一致，无回归）。
            put("selfTypes", JSONArray(listOfNotNull(attackerForm.primaryType, attackerForm.secondaryType)))
            put("selfCarriedSkillTypes", JSONArray(carried.map { it.type }))
            put("skillSlotIndex", carried.indexOfFirst { it.id == skill.id }.takeIf { it >= 0 } ?: 0)
            put("enemyCarriedEnergyCosts", JSONArray(defenderSkills.map { it.cost }))
            put("enemyCarriedSkillTypes", JSONArray(defenderSkills.map { it.type }))
            put("enemyHasLeaderForm", defenderForm.formType == "leader")
            put("selfMovesFirst", true)
        }.toString()
        val result = traitQueryCache.getOrPut(request) { TraitPowerQuery.query(request) }
        return if (result != null && result.determinate) {
            TraitPowerModifiers(
                traitPowerPercentDelta = result.powerPercent,
                powerPercentDelta = result.powerPercentDelta,
                fixedPowerDelta = result.fixedPower,
            )
        } else {
            TraitPowerModifiers()
        }
    }

    /** 计算实际六维属性（对齐 calculate_pet_stats：先算自然值再乘性格修正，分步取整）。
     *  B4-3：nature 允许 null = 中性性格（全部修正系数 1.0，服务端配置双 null / wiki 无性格提示场景）。 */
    private fun calcStats(form: PetForm, iv: Iv, nature: Nature?): Stats {
        fun modFor(s: Stat): Double = when {
            nature == null -> 0.0
            s == nature.increased -> NATURE_INCREASE
            s == nature.decreased -> NATURE_DECREASE
            else -> 0.0
        }
        fun hp(base: Int, ivV: Int): Int {
            val before = roundByMode(1.7 * base + ivV * 0.85 + 70.0)
            return roundByMode(before * (1.0 + modFor(Stat.HP)))
        }
        fun other(base: Int, ivV: Int, s: Stat): Int {
            val before = roundByMode(1.1 * base + ivV * 0.55 + 10.0)
            return roundByMode(before * (1.0 + modFor(s)))
        }
        return Stats(
            hp = hp(form.hp, iv.hp),
            attack = other(form.attack, iv.attack, Stat.ATTACK),
            magicAttack = other(form.magicAttack, iv.magicAttack, Stat.MAGIC_ATTACK),
            defense = other(form.defense, iv.defense, Stat.DEFENSE),
            magicDefense = other(form.magicDefense, iv.magicDefense, Stat.MAGIC_DEFENSE),
            speed = other(form.speed, iv.speed, Stat.SPEED),
        )
    }

    /**
     * 计算单次伤害（移植自 calculate_damage；对位固定上下文：
     * rankModifier=1、finalModifier=1、level=60、RoundMode::Normal）。
     *
     * 实际实现效果：
     * - basePowerZone = skill.power + fixedPowerDelta（特性固定威力修正）
     * - effectivePower = round(basePowerZone * (1 + powerPercentDelta) * (1 + traitPowerPercentDelta))
     * - displayPower = round(effectivePower * sameTypeMod * typeMod)
     * - damage = floor(attack * displayPower * levelCoefficient / defense)
     */
    private fun calcDamage(
        attacker: Stats,
        defender: Stats,
        skill: Skill,
        sameTypeMod: Double,
        typeMod: Double,
        traitModifiers: TraitPowerModifiers = TraitPowerModifiers(),
    ): Int {
        val attackValue = if (skill.category == "physical") attacker.attack else attacker.magicAttack
        val defenseValue = if (skill.category == "physical") defender.defense else defender.magicDefense
        val basePowerZone = skill.power + traitModifiers.fixedPowerDelta
        if (basePowerZone <= 0) return 0
        // 2026-10-29 公式 v3：中间量一律不取整（对齐 Rust calculate_damage）——
        // 吹火 62.5 保留 → 91（取整成 63 会给 92）；天洪 187.5 → 233（成 188 给 234）。
        val effectivePowerExact =
            basePowerZone * (1.0 + traitModifiers.powerPercentDelta) * (1.0 + traitModifiers.traitPowerPercentDelta)
        if (effectivePowerExact <= 0) return 0
        val displayPower = effectivePowerExact * sameTypeMod * typeMod * 1.0
        val levelCoefficient = (BATTLE_LEVEL * 45.0 / 100.0 + 10.0) / 41.0
        val rawDamage = attackValue * displayPower * levelCoefficient / defenseValue * 1.0
        return floor(rawDamage).toInt()
    }

    /** 属性克制倍率：**克制加算、抵抗相乘**（对齐 Rust calculate_type_modifier，2026-10-29 实机定案）。
     *
     * 旧实现是「主属性倍率 × 副属性倍率」，双克制会算成 4.0；实机为 1 + 克制次数（= 3.0，
     * 用草打「光+地面」目标验证：3.0 → 215 命中，4.0 → 287 与实机不符）。 */
    private fun typeMultiplier(attackType: String, defenderForm: PetForm): Double =
        typeModifierCache.getOrPut("$attackType|${defenderForm.id}") {
            val row = typeChart[attackType] ?: return@getOrPut 1.0
            val effects = listOfNotNull(
                row[defenderForm.primaryType],
                defenderForm.secondaryType?.let { row[it] },
            )
            var multiplier = 1.0 + effects.count { it > 1.0 }
            repeat(effects.count { it < 1.0 }) { multiplier *= 0.5 }
            multiplier
        }

    /** 本系判定：技能属性 ∈ 精灵主/副属性。 */
    private fun sameType(pet: PetForm, skillType: String): Boolean =
        pet.primaryType == skillType || pet.secondaryType == skillType

    /** 统计值（带全局缓存，同一组合只算一次）。 */
    private fun stats(form: PetForm, nature: Nature, iv: Iv, kind: String): Stats =
        statsCache.getOrPut("${form.id}|${nature.increased}|${nature.decreased}|$kind") {
            calcStats(form, iv, nature)
        }

    /** 速度判定专用统计（性格加速度 + 满个体值，缓存复用）。 */
    private fun speedStats(form: PetForm): Stats =
        stats(form, NATURE_SPEED, BALANCED_MAX_IVS, "speed")

    /** 攻击方满个体统计。 */
    private fun attackStats(form: PetForm, nature: Nature): Stats =
        stats(form, nature, BALANCED_MAX_IVS, "balanced")

    /** 防守方抵抗个体统计。 */
    private fun defendStats(form: PetForm, nature: Nature): Stats =
        stats(form, nature, DEFENDER_IVS, "defender")

    /**
     * 分析 B（defender）相对于 A（attacker）的对位关系。
     *
     * 命名沿用联攻理论视角：B 是否能"防御"A 的进攻。
     * - [defenderForm]：评估方 B（当前精灵）
     * - [attackerForm]：被评估方 A（已在场上的精灵）
     */
    fun analyzeMatchup(defenderForm: PetForm, attackerForm: PetForm): MatchupResult {
        // 1. 找 B→A 最佳攻击技能（B 攻击方最大化 + A 防守方最优抵抗）
        val bToA = findBestAttack(attackerForm = defenderForm, defenderForm = attackerForm)

        // 2. 找 A→B 最佳攻击技能（A 攻击方最大化 + B 防守方最优抵抗）
        val aToB = findBestAttack(attackerForm = attackerForm, defenderForm = defenderForm)

        // 3. 速度对比（独立维度：双方都按性格加速度+满速度个体计算）
        val defenderSpeed = speedStats(defenderForm).speed
        val attackerSpeed = speedStats(attackerForm).speed
        val defenderIsFaster = defenderSpeed > attackerSpeed

        // 4. HP 基准（取防守方最优抵抗性格配置下的 HP，与伤害计算一致）
        val attackerHp = bToA.defenderHp
        val defenderHp = aToB.defenderHp

        // 5. 计算 B 后手换入吃 A 一击后的剩余 HP
        val defenderHpAfterSwitchIn = defenderHp - aToB.damage

        // 6. 判定对位关系
        val relationship = determineRelationship(
            bToADamage = bToA.damage,
            aToBDamage = aToB.damage,
            bHp = defenderHp,
            aHp = attackerHp,
            bIsFaster = defenderIsFaster,
        )

        return MatchupResult(
            defender = defenderForm,
            attacker = attackerForm,
            relationship = relationship,
            defenderBestSkillName = bToA.skillName,
            defenderToAttackerDamage = bToA.damage,
            defenderToAttackerDamagePercent = if (attackerHp == 0) 0.0 else bToA.damage * 100.0 / attackerHp,
            defenderKoHits = bToA.koHits,
            attackerBestSkillName = aToB.skillName,
            attackerToDefenderDamage = aToB.damage,
            attackerToDefenderDamagePercent = if (defenderHp == 0) 0.0 else aToB.damage * 100.0 / defenderHp,
            attackerKoHits = aToB.koHits,
            defenderSpeed = defenderSpeed,
            attackerSpeed = attackerSpeed,
            defenderIsFaster = defenderIsFaster,
            defenderHpAfterSwitchIn = defenderHpAfterSwitchIn,
            defenderHpPercentAfterSwitchIn = if (defenderHp == 0) 0.0 else defenderHpAfterSwitchIn * 100.0 / defenderHp,
        )
    }

    /**
     * 批量分析当前精灵相对于全部精灵图鉴的对位关系。
     *
     * 去重规则（与 Flutter 一致，用户确认 2026-07-24）：
     * - 同进化链去重：同一 familyId 的所有精灵只保留一个最优结果
     * - 优先最高阶：关系强度相同时，优先选最高阶形态（Android 用家族内最大 evolutionStage 判定）
     * - 关系强度优先：counter > check > neutral > checkedBy > counteredBy
     */
    fun analyzeAllMatchups(subjectForm: PetForm, allPets: List<PetForm>): MatchupSummary {
        val predators = mutableListOf<MatchupResult>()
        val preys = mutableListOf<MatchupResult>()
        val neutrals = mutableListOf<MatchupResult>()
        var errorMessage: String? = null

        try {
            // 按 familyId 分组，跳过当前精灵自身的家族
            val familyGroups = LinkedHashMap<String, MutableList<PetForm>>()
            for (pet in allPets) {
                if (pet.familyId == subjectForm.familyId) continue
                familyGroups.getOrPut(pet.familyId) { mutableListOf() }.add(pet)
            }

            for ((_, petsInFamily) in familyGroups) {
                // 家族候选形态：**排除首领形态**（2026-09-10 修复）。
                // 首领形态 = 对战内临时进化的最终形态（用户确认 2026-09-03「不计入常驻最高阶」），
                // 其 evolutionStage 恒高于普通形态（实测 35 个含首领家族全部如此）。若计入
                // 「最高阶」判定，家族代表形态会被首领形态独占（对位列表显示「圣光迪莫」而非「迪莫」），
                // 且首领形态立绘资源缺失 → 爪子占位。异常数据（家族仅首领形态）回退全形态。
                val candidates = petsInFamily.filter { !it.isLeaderForm }.ifEmpty { petsInFamily }
                // 家族内最高阶判定：候选形态中最大 evolutionStage（对齐 Flutter pet.isHighestStage 语义）
                val maxStage = candidates.maxOf { it.evolutionStage }

                var bestResult: MatchupResult? = null
                var bestIsHighest = false

                for (form in candidates) {
                    val isHighest = form.evolutionStage == maxStage
                    val result = analyzeMatchup(defenderForm = subjectForm, attackerForm = form)

                    if (isBetterMatchupResult(result, isHighest, bestResult, bestIsHighest)) {
                        bestResult = result
                        bestIsHighest = isHighest
                    }
                }

                if (bestResult == null) continue

                // 分类（subject 视角：counter/check = 占优，被 check/counter = 劣势）
                when (bestResult.relationship) {
                    PositionalRelationship.CHECK,
                    PositionalRelationship.COUNTER,
                    -> preys.add(bestResult)

                    PositionalRelationship.CHECKED_BY,
                    PositionalRelationship.COUNTERED_BY,
                    -> predators.add(bestResult)

                    PositionalRelationship.NEUTRAL -> neutrals.add(bestResult)
                }
            }

            // 排序（用户需求 2026-07-24）：
            // - 劣势列表：counteredBy 优先于 checkedBy（最严重威胁优先展示）
            // - 优势列表：counter 优先于 check（我方 counter 对方 = 最强优势）
            // - 同关系内按击杀回合数升序（劣势看 attackerKoHits，优势看 defenderKoHits）
            predators.sortWith { a, b -> compareByRelationshipThenKoHits(a, b, isPredatorList = true) }
            preys.sortWith { a, b -> compareByRelationshipThenKoHits(a, b, isPredatorList = false) }
        } catch (e: Exception) {
            errorMessage = e.message
        }

        return MatchupSummary(
            subject = subjectForm,
            predators = predators,
            preys = preys,
            neutrals = neutrals,
            errorMessage = errorMessage,
        )
    }

    /**
     * 带配置的最佳攻击查找（B4-3 实战模式，对齐 Web findBestAttackWithBuilds）。
     *
     * 与 [findBestAttack] 的差异：攻/守任一侧有 [MatchupBuild] 配置时**直用配置**——
     * - 攻方：性格/个体取配置（不再按物理/魔法最大化），技能源 = 配置技能过滤攻击技
     *   （空则回退形态技能池）；
     * - 守方：单变体计算（无 3 抵抗性格循环），个体/性格取配置；
     * - 无配置侧完全回退现行为。特性修正/能耗过滤/本系/属性倍率/缓存语义一致。
     * 带配置统计绕过 [stats] 缓存（缓存键不含个体值，不同配置会互撞），直接 [calcStats]。
     */
    private fun findBestAttackWithBuilds(
        attackerForm: PetForm,
        attackerBuild: MatchupBuild?,
        defenderForm: PetForm,
        defenderBuild: MatchupBuild?,
    ): BestAttackResult {
        val attackSkills = (attackerBuild?.skills?.takeIf { it.isNotEmpty() }
            ?: skillsByFormUid[attackerForm.id].orEmpty())
            .filter { it.power > 0 && (it.category == "physical" || it.category == "magical") }

        fun defenderHpFor(nature: Nature): Int =
            if (defenderBuild != null) {
                calcStats(defenderForm, defenderBuild.iv, defenderBuild.nature).hp
            } else {
                defendStats(defenderForm, nature).hp
            }

        if (attackSkills.isEmpty()) {
            val fallbackNature = defenderBuild?.nature ?: DEFENDER_NATURES.first()
            val defenderHp = defenderHpFor(fallbackNature)
            return BestAttackResult(skillName = "无攻击技能", damage = 0, defenderHp = defenderHp, damagePercent = 0.0, koHits = null)
        }

        var bestDamage = 0
        var bestSkillName = attackSkills.first().name
        var bestDefenderHp = defenderHpFor(defenderBuild?.nature ?: DEFENDER_NATURES.first())

        for (skill in attackSkills) {
            if (skill.power <= 0 || skill.cost > ENERGY_CAP) continue

            // 特性三通道（v3：引擎单点；上下文见 traitModifiersFor 注释）
            val traitModifiers = traitModifiersFor(attackerForm, defenderForm, skill)

            // 攻方统计：有配置直用（性格/个体均取配置）；无配置按物理/魔法最大化性格 + 满个体。
            val attackerStats = if (attackerBuild != null) {
                calcStats(attackerForm, attackerBuild.iv, attackerBuild.nature)
            } else {
                val nature = if (skill.category == "physical") NATURE_ATTACK else NATURE_MAGIC_ATTACK
                attackStats(attackerForm, nature)
            }
            val sameTypeMod = if (sameType(attackerForm, skill.type)) SAME_TYPE_MODIFIER else 1.0
            val typeMod = typeMultiplier(skill.type, defenderForm)

            // 守方：有配置单变体；无配置 3 抵抗性格取伤害最低（最优抵抗）。
            var minDamageForSkill = Int.MAX_VALUE
            var defenderHpForSkill = bestDefenderHp
            if (defenderBuild != null) {
                val defenderStats = calcStats(defenderForm, defenderBuild.iv, defenderBuild.nature)
                minDamageForSkill = calcDamage(attackerStats, defenderStats, skill, sameTypeMod, typeMod, traitModifiers)
                defenderHpForSkill = defenderStats.hp
            } else {
                for (defenderNature in DEFENDER_NATURES) {
                    val defenderStats = defendStats(defenderForm, defenderNature)
                    val damage = calcDamage(attackerStats, defenderStats, skill, sameTypeMod, typeMod, traitModifiers)
                    if (damage < minDamageForSkill) {
                        minDamageForSkill = damage
                        defenderHpForSkill = defenderStats.hp
                    }
                }
            }

            if (minDamageForSkill > bestDamage) {
                bestDamage = minDamageForSkill
                bestSkillName = skill.name
                bestDefenderHp = defenderHpForSkill
            }
        }

        val damagePercent = if (bestDefenderHp == 0) 0.0 else bestDamage * 100.0 / bestDefenderHp
        val koHits = if (bestDamage > 0) ceil(bestDefenderHp.toDouble() / bestDamage).toInt() else null

        return BestAttackResult(
            skillName = bestSkillName,
            damage = bestDamage,
            defenderHp = bestDefenderHp,
            damagePercent = damagePercent,
            koHits = koHits,
        )
    }

    /**
     * 带配置的单对对位（B4-3）：计算链与 [analyzeMatchup] 完全一致（速度/换入/关系判定），
     * 仅两侧最佳攻击改走 [findBestAttackWithBuilds]；速度在带配置侧用配置性格/个体
     * （性格可能加/减速度，与理想口径的恒加速度+满个体不同——对齐 Web 实战语义）。
     */
    fun analyzeMatchupWithBuilds(
        defenderForm: PetForm,
        defenderBuild: MatchupBuild?,
        attackerForm: PetForm,
        attackerBuild: MatchupBuild?,
    ): MatchupResult {
        val bToA = findBestAttackWithBuilds(
            attackerForm = defenderForm, attackerBuild = defenderBuild,
            defenderForm = attackerForm, defenderBuild = attackerBuild,
        )
        val aToB = findBestAttackWithBuilds(
            attackerForm = attackerForm, attackerBuild = attackerBuild,
            defenderForm = defenderForm, defenderBuild = defenderBuild,
        )

        val defenderSpeed = if (defenderBuild != null) {
            calcStats(defenderForm, defenderBuild.iv, defenderBuild.nature).speed
        } else {
            speedStats(defenderForm).speed
        }
        val attackerSpeed = if (attackerBuild != null) {
            calcStats(attackerForm, attackerBuild.iv, attackerBuild.nature).speed
        } else {
            speedStats(attackerForm).speed
        }
        val defenderIsFaster = defenderSpeed > attackerSpeed

        val attackerHp = bToA.defenderHp
        val defenderHp = aToB.defenderHp
        val defenderHpAfterSwitchIn = defenderHp - aToB.damage

        val relationship = determineRelationship(
            bToADamage = bToA.damage,
            aToBDamage = aToB.damage,
            bHp = defenderHp,
            aHp = attackerHp,
            bIsFaster = defenderIsFaster,
        )

        return MatchupResult(
            defender = defenderForm,
            attacker = attackerForm,
            relationship = relationship,
            defenderBestSkillName = bToA.skillName,
            defenderToAttackerDamage = bToA.damage,
            defenderToAttackerDamagePercent = if (attackerHp == 0) 0.0 else bToA.damage * 100.0 / attackerHp,
            defenderKoHits = bToA.koHits,
            attackerBestSkillName = aToB.skillName,
            attackerToDefenderDamage = aToB.damage,
            attackerToDefenderDamagePercent = if (defenderHp == 0) 0.0 else aToB.damage * 100.0 / defenderHp,
            attackerKoHits = aToB.koHits,
            defenderSpeed = defenderSpeed,
            attackerSpeed = attackerSpeed,
            defenderIsFaster = defenderIsFaster,
            defenderHpAfterSwitchIn = defenderHpAfterSwitchIn,
            defenderHpPercentAfterSwitchIn = if (defenderHp == 0) 0.0 else defenderHpAfterSwitchIn * 100.0 / defenderHp,
        )
    }

    /**
     * 带配置批量对位（B4-3 实战模式，对齐 Web analyzeAllMatchupsWithBuilds 无模拟升级版）。
     *
     * 家族去重/首领排除/最高阶代表/分桶/排序与 [analyzeAllMatchups] 完全一致；
     * 仅单对计算走 [analyzeMatchupWithBuilds]——[subjectBuild] 为我方（defender 侧）配置，
     * [enemyBuildOf] 按敌方形态给配置（attacker 侧），无配置侧自动回退理想口径。
     */
    fun analyzeAllMatchupsWithBuilds(
        subjectForm: PetForm,
        allPets: List<PetForm>,
        subjectBuild: MatchupBuild?,
        enemyBuildOf: (PetForm) -> MatchupBuild?,
    ): MatchupSummary {
        val predators = mutableListOf<MatchupResult>()
        val preys = mutableListOf<MatchupResult>()
        val neutrals = mutableListOf<MatchupResult>()
        var errorMessage: String? = null

        try {
            val familyGroups = LinkedHashMap<String, MutableList<PetForm>>()
            for (pet in allPets) {
                if (pet.familyId == subjectForm.familyId) continue
                familyGroups.getOrPut(pet.familyId) { mutableListOf() }.add(pet)
            }

            for ((_, petsInFamily) in familyGroups) {
                val candidates = petsInFamily.filter { !it.isLeaderForm }.ifEmpty { petsInFamily }
                val maxStage = candidates.maxOf { it.evolutionStage }

                var bestResult: MatchupResult? = null
                var bestIsHighest = false

                for (form in candidates) {
                    val isHighest = form.evolutionStage == maxStage
                    val result = analyzeMatchupWithBuilds(
                        defenderForm = subjectForm,
                        defenderBuild = subjectBuild,
                        attackerForm = form,
                        attackerBuild = enemyBuildOf(form),
                    )
                    if (isBetterMatchupResult(result, isHighest, bestResult, bestIsHighest)) {
                        bestResult = result
                        bestIsHighest = isHighest
                    }
                }

                if (bestResult == null) continue

                when (bestResult.relationship) {
                    PositionalRelationship.CHECK,
                    PositionalRelationship.COUNTER,
                    -> preys.add(bestResult)

                    PositionalRelationship.CHECKED_BY,
                    PositionalRelationship.COUNTERED_BY,
                    -> predators.add(bestResult)

                    PositionalRelationship.NEUTRAL -> neutrals.add(bestResult)
                }
            }

            predators.sortWith { a, b -> compareByRelationshipThenKoHits(a, b, isPredatorList = true) }
            preys.sortWith { a, b -> compareByRelationshipThenKoHits(a, b, isPredatorList = false) }
        } catch (e: Exception) {
            errorMessage = e.message
        }

        return MatchupSummary(
            subject = subjectForm,
            predators = predators,
            preys = preys,
            neutrals = neutrals,
            errorMessage = errorMessage,
        )
    }

    // ──────────────────────────────────────────────
    //  最佳攻击技能查找（攻击方最大化 / 防守方最优抵抗）
    // ──────────────────────────────────────────────

    /**
     * 找攻击方对防守方伤害最高的攻击技能。
     *
     * 攻防博弈（纳什均衡，与 Flutter _findBestAttack 一致）：
     * - 攻击方：每个技能用对应性格最大化伤害
     * - 防守方：对每个技能试 3 种抵抗性格，取伤害最低的（最优抵抗）
     * - 最终选伤害最高的技能（防守方最优抵抗后的最高伤害）
     *
     * 返回的 [BestAttackResult.defenderHp] 为防守方在最优抵抗性格配置下的 HP。
     */
    private fun findBestAttack(attackerForm: PetForm, defenderForm: PetForm): BestAttackResult {
        // 收集攻击技能（物理/魔法且威力 > 0，对齐 Flutter category.isAttack）
        val attackSkills = skillsByFormUid[attackerForm.id].orEmpty()
            .filter { it.power > 0 && (it.category == "physical" || it.category == "magical") }

        if (attackSkills.isEmpty()) {
            val defenderHp = defendStats(defenderForm, DEFENDER_NATURES.first()).hp
            return BestAttackResult(skillName = "无攻击技能", damage = 0, defenderHp = defenderHp, damagePercent = 0.0, koHits = null)
        }

        var bestDamage = 0
        var bestSkillName = attackSkills.first().name
        var bestDefenderHp = defendStats(defenderForm, DEFENDER_NATURES.first()).hp

        for (skill in attackSkills) {
            if (skill.power <= 0) continue
            // 过滤能耗超过能量上限的"永远放不出"技能（对齐 Flutter 2026-08-06 修复）
            if (skill.cost > ENERGY_CAP) continue

            // 特性三通道（v3：引擎单点；上下文见 traitModifiersFor 注释）
            val traitModifiers = traitModifiersFor(attackerForm, defenderForm, skill)

            val attackerNature = if (skill.category == "physical") NATURE_ATTACK else NATURE_MAGIC_ATTACK
            val attackerStats = attackStats(attackerForm, attackerNature)
            val sameTypeMod = if (sameType(attackerForm, skill.type)) SAME_TYPE_MODIFIER else 1.0
            val typeMod = typeMultiplier(skill.type, defenderForm)

            // 防守方试 3 种抵抗性格，取伤害最低的（最优抵抗）
            var minDamageForSkill = Int.MAX_VALUE
            var defenderHpForSkill = bestDefenderHp
            for (defenderNature in DEFENDER_NATURES) {
                val defenderStats = defendStats(defenderForm, defenderNature)
                val damage = calcDamage(attackerStats, defenderStats, skill, sameTypeMod, typeMod, traitModifiers)
                if (damage < minDamageForSkill) {
                    minDamageForSkill = damage
                    defenderHpForSkill = defenderStats.hp
                }
            }

            // 取所有技能中伤害最高的（防守方最优抵抗后的最高伤害）
            if (minDamageForSkill > bestDamage) {
                bestDamage = minDamageForSkill
                bestSkillName = skill.name
                bestDefenderHp = defenderHpForSkill
            }
        }

        val damagePercent = if (bestDefenderHp == 0) 0.0 else bestDamage * 100.0 / bestDefenderHp
        val koHits = if (bestDamage > 0) ceil(bestDefenderHp.toDouble() / bestDamage).toInt() else null

        return BestAttackResult(
            skillName = bestSkillName,
            damage = bestDamage,
            defenderHp = bestDefenderHp,
            damagePercent = damagePercent,
            koHits = koHits,
        )
    }

    // ──────────────────────────────────────────────
    //  对位关系判定（对齐 Flutter _determineRelationship）
    // ──────────────────────────────────────────────

    /**
     * 判定对位关系（B 相对于 A）。
     *
     * 基于游戏回合制严格推导（用户确认 2026-07-24）：
     * - 换人占一回合，换入方本回合无法操作
     * - 速度决定先后手（同速视为不保证先手）
     * - 双方均使用对对方伤害最高的技能
     */
    private fun determineRelationship(
        bToADamage: Int,
        aToBDamage: Int,
        bHp: Int,
        aHp: Int,
        bIsFaster: Boolean,
    ): PositionalRelationship {
        val bKoHits = if (bToADamage > 0) ceil(aHp.toDouble() / bToADamage).toInt() else null
        val aKoHits = if (aToBDamage > 0) ceil(bHp.toDouble() / aToBDamage).toInt() else null

        val bCanOhko = bKoHits != null && bKoHits <= 1
        val bCan2Hko = bKoHits != null && bKoHits <= 2
        val aCanOhko = aKoHits != null && aKoHits <= 1

        // ══ Counter 判定（B 后手换入面对 A）══
        val bHpAfterSwitchIn = bHp - aToBDamage

        var bCountersA = false
        if (bHpAfterSwitchIn > 0) {
            // 条件1: B 吃一击后 HP > 66%，且 B 先手 2HKO A
            if (bIsFaster && bCan2Hko && bHpAfterSwitchIn > bHp * 0.66) {
                bCountersA = true
            }
            // 条件2: B 吃一击后 HP > 0，且即使后手也不会在击杀 A 前阵亡
            else if (bKoHits != null &&
                canKillBeforeDeath(
                    bRemainingHp = bHpAfterSwitchIn,
                    aDamagePerHit = aToBDamage,
                    bDamagePerHit = bToADamage,
                    aHp = aHp,
                    bIsFaster = bIsFaster,
                )
            ) {
                bCountersA = true
            }
        }

        // ══ Check 判定（双方同时入场）══
        var bChecksA = false
        if (bIsFaster) {
            if (bCanOhko) {
                bChecksA = true
            } else if (bCan2Hko && bHp - aToBDamage > 0) {
                bChecksA = true
            }
        } else {
            if (bCanOhko && bHp - aToBDamage > 0) {
                bChecksA = true
            } else if (bCan2Hko && bHp - 2 * aToBDamage > 0) {
                bChecksA = true
            }
        }

        // ══ 对称判定（A 对 B 的 check / counter）══
        val aHpAfterSwitchIn = aHp - bToADamage

        var aCountersB = false
        if (aHpAfterSwitchIn > 0) {
            if (!bIsFaster && aKoHits != null && aKoHits <= 2 && aHpAfterSwitchIn > aHp * 0.66) {
                aCountersB = true
            } else if (aKoHits != null &&
                canKillBeforeDeath(
                    bRemainingHp = aHpAfterSwitchIn,
                    aDamagePerHit = bToADamage,
                    bDamagePerHit = aToBDamage,
                    aHp = bHp,
                    bIsFaster = !bIsFaster,
                )
            ) {
                aCountersB = true
            }
        }

        var aChecksB = false
        if (!bIsFaster) {
            if (aCanOhko) {
                aChecksB = true
            } else if (aKoHits != null && aKoHits <= 2 && aHp - bToADamage > 0) {
                aChecksB = true
            }
        } else {
            if (aCanOhko && aHp - bToADamage > 0) {
                aChecksB = true
            } else if (aKoHits != null && aKoHits <= 2 && aHp - 2 * bToADamage > 0) {
                aChecksB = true
            }
        }

        // ══ 关系优先级: counter > check > neutral ══
        return when {
            bCountersA -> PositionalRelationship.COUNTER
            bChecksA -> PositionalRelationship.CHECK
            aCountersB -> PositionalRelationship.COUNTERED_BY
            aChecksB -> PositionalRelationship.CHECKED_BY
            else -> PositionalRelationship.NEUTRAL
        }
    }

    /**
     * 判断 B（剩余 HP）是否能在阵亡前击杀 A（回合模拟法，最多 10 回合）。
     */
    private fun canKillBeforeDeath(
        bRemainingHp: Int,
        aDamagePerHit: Int,
        bDamagePerHit: Int,
        aHp: Int,
        bIsFaster: Boolean,
    ): Boolean {
        var bHp = bRemainingHp
        var aHpCurrent = aHp

        for (turn in 0 until MAX_SIMULATED_TURNS) {
            if (bIsFaster) {
                aHpCurrent -= bDamagePerHit
                if (aHpCurrent <= 0) return true
                bHp -= aDamagePerHit
                if (bHp <= 0) return false
            } else {
                bHp -= aDamagePerHit
                if (bHp <= 0) return false
                aHpCurrent -= bDamagePerHit
                if (aHpCurrent <= 0) return true
            }
        }
        return false
    }

    // ──────────────────────────────────────────────
    //  排序与关系强度（对齐 Flutter）
    // ──────────────────────────────────────────────

    /**
     * 判断新结果是否比当前最优结果更好。
     *
     * 比较优先级（用户确认 2026-07-24）：
     * 1. 最高阶优先（isHighest == true 的形态优先于低阶形态）
     * 2. 同为最高阶或同非最高阶时，按关系强度排序
     *    counter(5) > check(4) > neutral(3) > checkedBy(2) > counteredBy(1)
     * 3. 关系强度也相同时，保留当前最优（稳定排序）
     */
    private fun isBetterMatchupResult(
        newResult: MatchupResult,
        newIsHighest: Boolean,
        currentBest: MatchupResult?,
        currentBestIsHighest: Boolean,
    ): Boolean {
        if (currentBest == null) return true

        if (newIsHighest != currentBestIsHighest) {
            return newIsHighest
        }

        val newStrength = relationshipStrength(newResult.relationship)
        val bestStrength = relationshipStrength(currentBest.relationship)

        if (newStrength != bestStrength) {
            return newStrength > bestStrength
        }

        return false
    }

    /** 关系强度排序值（counter=5 > check=4 > neutral=3 > checkedBy=2 > counteredBy=1）。 */
    private fun relationshipStrength(r: PositionalRelationship): Int = when (r) {
        PositionalRelationship.COUNTER -> 5
        PositionalRelationship.CHECK -> 4
        PositionalRelationship.NEUTRAL -> 3
        PositionalRelationship.CHECKED_BY -> 2
        PositionalRelationship.COUNTERED_BY -> 1
    }

    /**
     * 排序比较器（实例入口，委托顶层实现，见 [compareMatchupRows]）。
     */
    private fun compareByRelationshipThenKoHits(
        a: MatchupResult,
        b: MatchupResult,
        isPredatorList: Boolean,
    ): Int = compareMatchupRows(a, b, isPredatorList)
}

/**
 * 对位列表排序比较器（顶层纯函数，供 JVM 单测直测；ADR-096 ③，2026-10-11 与 Web sortPreys 同构）：
 * - 关系档：劣势 counteredBy(0) < checkedBy(1)；优势 counter(0) < check(1)；
 * - 击杀发数档：劣势比 attackerKoHits、优势比 defenderKoHits，升序——**档位内对敌伤害
 *   无区分度**（用户裁定：只要能确1，200% 与 100% 等价）；
 * - 承伤 tie-break（仅优势列表）：同档按**承受伤害% 升序**（换入吃对方最高伤害技能，
 *   被打得越少越好）；
 * - 尾键 attacker.pokedexNo 升序（同分确定性，对齐 Web familyId 尾键）。
 */
internal fun compareMatchupRows(
    a: MatchupResult,
    b: MatchupResult,
    isPredatorList: Boolean,
): Int {
    fun priorityOf(r: PositionalRelationship): Int {
        if (isPredatorList) {
            return if (r == PositionalRelationship.COUNTERED_BY) 0 else 1
        }
        return if (r == PositionalRelationship.COUNTER) 0 else 1
    }

    val aPriority = priorityOf(a.relationship)
    val bPriority = priorityOf(b.relationship)
    if (aPriority != bPriority) return aPriority - bPriority

    val aKo = if (isPredatorList) (a.attackerKoHits ?: 999) else (a.defenderKoHits ?: 999)
    val bKo = if (isPredatorList) (b.attackerKoHits ?: 999) else (b.defenderKoHits ?: 999)
    if (aKo != bKo) return aKo.compareTo(bKo)

    if (!isPredatorList) {
        val tank = a.attackerToDefenderDamagePercent.compareTo(b.attackerToDefenderDamagePercent)
        if (tank != 0) return tank
    }
    return a.attacker.pokedexNo.compareTo(b.attacker.pokedexNo)
}

/** 最佳攻击技能计算结果（内部中间数据，对齐 Flutter _BestAttackResult）。 */
data class BestAttackResult(
    val skillName: String,
    val damage: Int,
    val defenderHp: Int,
    val damagePercent: Double,
    val koHits: Int?,
)
