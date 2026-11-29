package com.loyshowdown.feature.battleui.motion

import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * 对战动效计划（RM-UI-006 / ADR-373）——Web `battleMotionPlan.ts` 的 Android 投影。
 *
 * ```
 * 引擎事件流 → buildMotionPlan(纯函数) → MotionPlan → Compose 执行层按下发动作
 * ```
 *
 * 本文件是**纯 Kotlin**（无 Android / Compose 依赖，L2-004 可脱离平台单测）；
 * Compose 执行层见 [BattleMotion]。
 *
 * ## 词汇表（9 动作，封闭；新增动作必须先有协议事件）
 *
 * | 事件 | 动作 |
 * |---|---|
 * | `damage`（攻击技能只发 damage） | 攻方 [MotionAction.ATTACK_LUNGE] + 受方 [MotionAction.HIT_SHAKE] |
 * | `skill_used.category=="status"` | [MotionAction.STATUS_CAST] |
 * | `skill_used.category=="defense"` | [MotionAction.GUARD_BRACE] |
 * | `resonance` | [MotionAction.RESONANCE_CAST]（固定单一淡色，不做三色） |
 * | `faint` | [MotionAction.FAINT_COLLAPSE]（抖动→缩小淡出，不旋转） |
 * | `revive` | [MotionAction.REVIVE_RISE] |
 * | `switch` | [MotionAction.SWAP_IN]（两段淡出→滑入回弹） |
 *
 * ## 应对编排（ADR-373，用户 2026-11-20 口径 = 游戏内实际表现）
 *
 * **被应对一方的动作先出；演到 30% 时应对动作插入，同时被应对动作慢放；随后两个动作各自播完。**
 * 不做金环、不做关系标签；三种应对靠「谁先动、谁后动、各自是什么动作」自然区分。
 *
 * 数据依据：应对方 = `is_counter_success=true` 的 `damage`/`skill_used`；被应对技能类别 =
 * 被应对方同回合的动作事件；被打断（无事件）时用应对成功方事件上的
 * `countered_skill_category`（ADR-373 additive 字段）合成。
 *
 * ## 降级（reducedMotion）
 *
 * 位移/震屏/闪白整类丢弃，只留伤害浮字——浮字是读数，不是装饰。
 *
 * ✅ 符合 L1-003（纯呈现逻辑，无业务规则）、L2-004（纯 JVM 单测）、L2-011（与 Web 同词表）
 */

/** 侧别（与 Web `'my' | 'opp'` 对应）。 */
enum class MotionSide { MY, OPP }

/** 动效词汇表（封闭集合，9 动作；`IDLE` 为静止占位）。 */
enum class MotionAction {
    IDLE,
    ATTACK_LUNGE,
    STATUS_CAST,
    GUARD_BRACE,
    RESONANCE_CAST,
    HIT_SHAKE,
    FAINT_COLLAPSE,
    REVIVE_RISE,
    SWAP_IN,
}

/** 命中分级：决定震屏力度与闪白强度（克制/抵抗要一眼看出来）。 */
enum class HitTier { SUPER, NORMAL, RESIST, COUNTER }

/** 浮字语义（颜色与文案由执行层按 kind 消费；heal 绿 / 其余红）。 */
enum class FloatKind { DAMAGE, HEAL, ENERGY, STATUS }

/** 震屏力度（light = ±半幅，heavy = ±全幅）。 */
enum class ShakePower { LIGHT, HEAVY }

/** 技能动作大类（由事件类别推出，不读客户端技能表）。 */
enum class SkillKind { ATTACK, STATUS, DEFENSE }

/**
 * 计划的时间参数（调用方从 [com.loyshowdown.core.ui.theme.Tokens.Battle] 构造）。
 *
 * Android 横幅第 0 行立即出现 ⇒ `firstRowAtMs=0`；Web 第 0 行在 step 后 ⇒ Web 传 step。
 */
data class MotionTiming(
    val stepMs: Int,
    val firstRowAtMs: Int,
    /** 普通攻击命中点（前冲峰值 45%）。 */
    val impactDelayMs: Int,
    val actionDurationMs: Map<MotionAction, Int>,
    val floatDurationMs: Int,
    val shakeDurationMs: Int,
    val flashDurationMs: Int,
)

/** 应对插入点（被应对动作的 30% 处）与慢放倍率（0.5x）——两端同值。 */
const val COUNTER_INSERT_RATIO = 0.3f
const val COUNTER_SLOW_FACTOR = 0.5f
/** 攻击前冲峰值在 keyframes 里的进度（与 Web `ATTACK_IMPACT_PROGRESS` 同值）。 */
const val ATTACK_IMPACT_PROGRESS = 0.45f

/**
 * VM → UI 的动效输入载荷（UiState 携带，`BattleMotionPlayer` 消费）：
 * 本回合事件（与横幅同一份数据源）+ 判侧单点。
 */
class BattleMotionInput(
    val events: List<MotionEventInput>,
    val sideOfPet: SideResolver,
)

/**
 * 事件输入（字段已由调用方展平：本地引擎事件本就扁平；在线 wire 事件 payload 提升到顶层）。
 */
data class MotionEventInput(
    val kind: String,
    val fields: Map<String, Any?>,
)

/** 单位动作（「哪个侧别的哪只精灵做什么动作，序号几」）。 */
data class UnitMotion(
    val side: MotionSide,
    /** 精灵 id（有则带，供渲染层定位到具体立绘）。 */
    val petId: String?,
    val action: MotionAction,
    /** 动作序号：同一帧里同一单位可能先后动作，渲染层按序播放/重启。 */
    val order: Int,
    /** 相对拍起点的延迟（ms）：命中点/应对插入点。 */
    val delayMs: Int = 0,
    /** 慢放起点（相对该单位动作开始；ms）。仅应对编排的被应对方使用。 */
    val slowAtMs: Int? = null,
    /** 慢放倍率（0.5 = 半速）。 */
    val slowFactor: Float? = null,
    /** 含慢放后的有效时长（调度器保活用）。 */
    val effectiveDurationMs: Int? = null,
)

/** 浮字（展示文本已格式化，如 `-128`、`+40`）。 */
data class FloatSpec(
    val side: MotionSide,
    val text: String,
    val kind: FloatKind,
    /** 同侧多条时的序号（渲染层据此横向错峰）。 */
    val index: Int,
    /** 相对拍起点的延迟（ms）。 */
    val delayMs: Int = 0,
)

data class ShakeSpec(
    val side: MotionSide,
    val power: ShakePower,
    /** 相对拍起点的延迟（ms）。 */
    val delayMs: Int = 0,
)

/** 需要闪白的单位（克制闪白更强，为渲染层提供分级）。 */
data class FlashSpec(
    val side: MotionSide,
    val petId: String?,
    val tier: HitTier,
    /** 相对拍起点的延迟（ms）。 */
    val delayMs: Int = 0,
    /** 同侧连续闪白的重启序号（渲染层作 key）。 */
    val order: Int = 0,
)

/** 一拍 = 一条产动效事件的全套呈现（与横幅第 row+1 行同刻播放）。 */
data class MotionBeat(
    /** 源事件在「过滤 phase_start 后的事件列表」里的下标（横幅行号，0 起）。 */
    val row: Int,
    /** 相对回合开始的绝对播放时刻（ms）。 */
    val atMs: Int,
    val units: List<UnitMotion>,
    val floats: List<FloatSpec>,
    val shakes: List<ShakeSpec>,
    val flashes: List<FlashSpec>,
)

/** 计划产出：拍列表是调度器唯一消费形状；聚合数组供测试断言。 */
data class MotionPlan(
    val units: List<UnitMotion>,
    val floats: List<FloatSpec>,
    val shakes: List<ShakeSpec>,
    val flashes: List<FlashSpec>,
    val beats: List<MotionBeat>,
    /** 本回合演完时刻（含动作/浮字/闪白/震屏；不含换气间隔）。 */
    val endMs: Int,
    /** 横幅行数（过滤 phase_start；即使没有动效也用于回放驻留）。 */
    val rowCount: Int,
    /** 空计划（无事件 / 全部被降级过滤）：调用方据此跳过调度，不白起协程。 */
    val empty: Boolean,
) {
    companion object {
        val EMPTY = MotionPlan(
            units = emptyList(), floats = emptyList(), shakes = emptyList(),
            flashes = emptyList(), beats = emptyList(), endMs = 0, rowCount = 0, empty = true,
        )
    }
}

// ── 判侧单点（对齐 Web battleSideOfPet.ts——唯一的解析单点，禁止各页再各写一套） ──────

/** 最小精灵信息（两种 id 口径都可能只给一部分）。 */
data class SidePetLike(
    /** 状态视图 id（通常是 `String(instance_id)`）。 */
    val id: String,
    val name: String,
)

/** 同键跨侧冲突（镜像局双方同名同槽位）⇒ 判不出，该条不出动作（不猜）。 */
typealias SideResolver = (petId: String, playerId: String?) -> MotionSide?

/**
 * 建立 `petId → 侧别` 查表（含玩家 id 消歧）。
 *
 * 两种口径**都登记**（同侧）；同键登记到不同侧 ⇒ 记为冲突（判不出）。
 * `skill_used` / `faint` / `revive` / `switch` 等事件自带 `player_id`——无歧义证据，
 * 优先于 id 表（镜像局也能判对）；`damage` / `status_tick` 不带 player_id，镜像局
 * 判不出 ⇒ 不出动作（诚实降级）。
 */
fun buildSideOfPet(
    myPets: List<SidePetLike>,
    oppPets: List<SidePetLike>,
    playerSides: Map<String, MotionSide> = emptyMap(),
): SideResolver {
    val map = HashMap<String, MotionSide?>()
    fun add(side: MotionSide, pets: List<SidePetLike>) {
        pets.forEachIndexed { i, p ->
            val keys = listOfNotNull(
                p.id.takeIf { it.isNotBlank() },
                p.name.takeIf { it.isNotBlank() }?.let { "${it}_$i" },
                // 纯名字：回放/真值舞台不知道真实槽位时按名字兜底（同名跨侧仍记冲突）。
                p.name.takeIf { it.isNotBlank() },
            )
            for (key in keys) {
                when {
                    !map.containsKey(key) -> map[key] = side
                    map[key] != side -> map[key] = null // 同键跨侧冲突 ⇒ 判不出（不是后写覆盖）
                    else -> Unit
                }
            }
        }
    }
    add(MotionSide.MY, myPets)
    add(MotionSide.OPP, oppPets)
    return { petId, playerId ->
        // 玩家 id 是事件自带的无歧义证据，优先于 id 表；给了但表里没有 = 不猜。
        if (playerId != null) {
            playerSides[playerId]
        } else {
            val direct = map[petId]
            if (direct != null) {
                direct
            } else {
                // 事件 id 可能是 `名字_槽位`，而舞台只注册了 `名字_数组下标`（槽位≠下标）
                // ⇒ 退而按名字查。同名跨侧在建表时已标 null，fallback 也不猜侧。
                val base = petId.replace(Regex("_\\d+$"), "")
                if (base != petId) map[base] else null
            }
        }
    }
}

// ── 字段读取（对齐 Web str/num：null 安全，缺键归零/空串） ─────────────────────────

private fun str(fields: Map<String, Any?>, key: String): String =
    fields[key]?.toString() ?: ""

private fun num(fields: Map<String, Any?>, key: String): Int =
    (fields[key] as? Number)?.toInt() ?: 0

/** 事件的 player_id（空/缺失 = 未带，归一成 null，让侧别解析走 id 表）。 */
private fun playerIdOf(fields: Map<String, Any?>): String? =
    str(fields, "player_id").ifBlank { null }

private fun opposite(side: MotionSide): MotionSide =
    if (side == MotionSide.MY) MotionSide.OPP else MotionSide.MY

/**
 * 从伤害事件里读命中分级（只认事件已有依据；不前端补算克制）。
 */
fun hitTierOf(fields: Map<String, Any?>): HitTier {
    if (fields["is_counter_success"] == true) return HitTier.COUNTER
    val mult = ((fields["derivation"] as? Map<*, *>)?.get("inputs") as? Map<*, *>)
        ?.get("typeModifier") as? Number
    return when {
        mult == null -> HitTier.NORMAL
        mult.toDouble() > 1.0 -> HitTier.SUPER
        mult.toDouble() < 1.0 -> HitTier.RESIST
        else -> HitTier.NORMAL
    }
}

/** 原始技能类别 → 技能动作大类（`physical/magical` = 攻击）。 */
fun skillKindOfCategory(category: String): SkillKind? = when (category) {
    "physical", "magical" -> SkillKind.ATTACK
    "status" -> SkillKind.STATUS
    "defense" -> SkillKind.DEFENSE
    else -> null
}

/** 技能动作大类 → 动作词汇。 */
fun actionOfSkillKind(kind: SkillKind): MotionAction = when (kind) {
    SkillKind.DEFENSE -> MotionAction.GUARD_BRACE
    SkillKind.STATUS -> MotionAction.STATUS_CAST
    SkillKind.ATTACK -> MotionAction.ATTACK_LUNGE
}

private fun durationOf(timing: MotionTiming, action: MotionAction): Int =
    timing.actionDurationMs[action]?.coerceAtLeast(0) ?: 0

// ── 事件扫描（应对编排需要两遍：先找应对对，再按锚点输出场景） ───────────────────

private data class ScanItem(
    val index: Int,
    /** 横幅行号（phase_start = -1）。 */
    val row: Int,
    val fields: Map<String, Any?>,
    val playerId: String?,
    val kind: String,
    /** 该事件的「动作方」侧别（damage=攻方 / skill_used=施法方 / switch=新宠方）。 */
    val side: MotionSide?,
    val petId: String?,
    val skillKind: SkillKind?,
    val action: MotionAction?,
    val defenderSide: MotionSide?,
    val defenderPetId: String?,
    val isCounter: Boolean,
    /** 应对成功方事件上带的「被应对技能类别」（ADR-373）。 */
    val counteredCategory: String?,
)

private data class CounterScene(
    val counterIndex: Int,
    val counteredIndex: Int?,
    val anchorIndex: Int,
    val counterSide: MotionSide,
    val counteredSide: MotionSide,
    val counterPetId: String?,
    val counteredPetId: String?,
    val counterAction: MotionAction,
    val counteredAction: MotionAction,
    /** 被应对方是攻击时，它的伤害字段（用于命中浮字/闪白/震屏）。 */
    val counteredDamage: Map<String, Any?>?,
    /** 应对方是攻击时，它的伤害字段。 */
    val counterDamage: Map<String, Any?>?,
    val slowAtMs: Int,
    val effectiveCounteredMs: Int,
    val counterStartMs: Int,
    val counteredImpactMs: Int?,
    val counterImpactMs: Int?,
)

/** 被应对动作的「进度 → 场景时间」换算（前 30% 原速，之后按 0.5x 慢放）。 */
private fun progressTimeMs(progress: Float, durationMs: Int): Int {
    val slowAt = durationMs * COUNTER_INSERT_RATIO
    return if (progress <= COUNTER_INSERT_RATIO) {
        (progress * durationMs).roundToInt()
    } else {
        (slowAt + ((progress - COUNTER_INSERT_RATIO) * durationMs) / COUNTER_SLOW_FACTOR).roundToInt()
    }
}

private fun scanEvents(events: List<MotionEventInput>, sideOfPet: SideResolver): Pair<List<ScanItem>, Int> {
    val items = ArrayList<ScanItem>(events.size)
    var row = -1
    events.forEachIndexed { index, ev ->
        if (ev.kind == "phase_start") {
            items.add(
                ScanItem(
                    index = index, row = -1, fields = ev.fields, playerId = null, kind = ev.kind,
                    side = null, petId = null, skillKind = null, action = null,
                    defenderSide = null, defenderPetId = null, isCounter = false, counteredCategory = null,
                ),
            )
            return@forEachIndexed
        }
        row += 1
        val p = ev.fields
        val playerId = playerIdOf(p)
        var side: MotionSide? = null
        var petId: String? = null
        var skillKind: SkillKind? = null
        var action: MotionAction? = null
        var defenderSide: MotionSide? = null
        var defenderPetId: String? = null
        when (ev.kind) {
            "damage" -> {
                petId = str(p, "attacker_id").ifBlank { null }
                side = sideOfPet(str(p, "attacker_id"), playerId)
                defenderPetId = str(p, "defender_id").ifBlank { null }
                defenderSide = sideOfPet(str(p, "defender_id"), playerId)
                skillKind = SkillKind.ATTACK
                action = MotionAction.ATTACK_LUNGE
            }
            "skill_used" -> {
                petId = str(p, "pet_id").ifBlank { null }
                side = sideOfPet(str(p, "pet_id"), playerId)
                skillKind = if (str(p, "category") == "defense") SkillKind.DEFENSE else SkillKind.STATUS
                action = actionOfSkillKind(skillKind)
            }
            "resonance" -> {
                side = sideOfPet("", playerId)
                action = MotionAction.RESONANCE_CAST
            }
            "faint" -> {
                petId = str(p, "pet_id").ifBlank { null }
                side = sideOfPet(str(p, "pet_id"), playerId)
                action = MotionAction.FAINT_COLLAPSE
            }
            "revive" -> {
                petId = str(p, "pet_id").ifBlank { null }
                side = sideOfPet(str(p, "pet_id"), playerId)
                action = MotionAction.REVIVE_RISE
            }
            "switch" -> {
                val newId = str(p, "new_pet_id")
                val oldId = str(p, "old_pet_id")
                petId = newId.ifBlank { oldId }.ifBlank { null }
                side = sideOfPet(newId, playerId) ?: sideOfPet(oldId, playerId)
                action = MotionAction.SWAP_IN
            }
            "status_tick" -> {
                petId = str(p, "pet_id").ifBlank { null }
                side = sideOfPet(str(p, "pet_id"), playerId)
                action = MotionAction.HIT_SHAKE
            }
            "heal" -> {
                petId = str(p, "pet_id").ifBlank { null }
                side = sideOfPet(str(p, "pet_id"), playerId)
            }
        }
        items.add(
            ScanItem(
                index = index, row = row, fields = p, playerId = playerId, kind = ev.kind,
                side = side, petId = petId, skillKind = skillKind, action = action,
                defenderSide = defenderSide, defenderPetId = defenderPetId,
                isCounter = p["is_counter_success"] == true,
                counteredCategory = str(p, "countered_skill_category").ifBlank { null },
            ),
        )
    }
    return items to (row + 1)
}

private fun isCounteredActionCandidate(it: ScanItem, counteredSide: MotionSide): Boolean {
    if (it.side != counteredSide) return false
    if (it.kind == "damage") {
        // 被应对的攻击：对方侧的攻击伤害；排除技能效果触发的「反击」行。
        return !it.isCounter && str(it.fields, "skill_id") != "counter"
    }
    return it.kind == "skill_used"
}

/** 找被应对方的动作事件（同回合、对方侧、与类别匹配；取离应对事件最近的一条）。 */
private fun findCounteredItem(
    items: List<ScanItem>,
    counter: ScanItem,
    kind: SkillKind,
): ScanItem? {
    val counteredSide = opposite(counter.side ?: return null)
    val candidates = items.filter { it ->
        if (it.index == counter.index || it.row < 0) return@filter false
        if (it.side != counteredSide) return@filter false
        if (kind == SkillKind.ATTACK) {
            it.kind == "damage" && !it.isCounter && str(it.fields, "skill_id") != "counter"
        } else {
            it.kind == "skill_used" && it.skillKind == kind
        }
    }
    if (candidates.isEmpty()) return null
    return candidates.minByOrNull { abs(it.index - counter.index) }
}

/** 旧数据无 `countered_skill_category`：从被应对方同回合的动作事件反推类别。 */
private fun findCounteredItemAny(items: List<ScanItem>, counter: ScanItem): ScanItem? {
    val counteredSide = opposite(counter.side ?: return null)
    val candidates = items.filter { it ->
        it.index != counter.index && it.row >= 0 && isCounteredActionCandidate(it, counteredSide)
    }
    if (candidates.isEmpty()) return null
    return candidates.minByOrNull { abs(it.index - counter.index) }
}

private fun buildCounterScenes(items: List<ScanItem>, timing: MotionTiming): List<CounterScene> {
    val scenes = ArrayList<CounterScene>()
    for (counter in items) {
        if (counter.row < 0 || !counter.isCounter) continue
        if (counter.kind != "damage" && counter.kind != "skill_used") continue
        if (counter.side == null || counter.action == null) continue
        val counteredSide = opposite(counter.side)

        val fieldKind = counter.counteredCategory?.let { skillKindOfCategory(it) }
        // 新数据用字段精确匹配；旧数据缺字段时从对方同回合动作事件反推（找不到才降级）。
        val counteredItem = if (fieldKind != null) {
            findCounteredItem(items, counter, fieldKind)
        } else {
            findCounteredItemAny(items, counter)
        }
        val counteredKind = fieldKind ?: counteredItem?.skillKind ?: continue
        val counteredAction = actionOfSkillKind(counteredKind)
        val anchor = counteredItem ?: counter
        val d1 = durationOf(timing, counteredAction)
        if (d1 <= 0) continue

        val slowAtMs = (d1 * COUNTER_INSERT_RATIO).roundToInt()
        val effectiveCounteredMs = (slowAtMs + (d1 - slowAtMs) / COUNTER_SLOW_FACTOR).roundToInt()
        val counterStartMs = slowAtMs
        val counterDamage = if (counter.kind == "damage") counter.fields else null
        val counteredDamage = if (counteredItem?.kind == "damage") counteredItem.fields else null

        scenes.add(
            CounterScene(
                counterIndex = counter.index,
                counteredIndex = counteredItem?.index,
                anchorIndex = anchor.index,
                counterSide = counter.side,
                counteredSide = counteredSide,
                counterPetId = counter.petId,
                counteredPetId = counteredItem?.petId,
                counterAction = counter.action,
                counteredAction = counteredAction,
                counteredDamage = counteredDamage,
                counterDamage = counterDamage,
                slowAtMs = slowAtMs,
                effectiveCounteredMs = effectiveCounteredMs,
                counterStartMs = counterStartMs,
                counteredImpactMs = if (counteredDamage != null) {
                    progressTimeMs(ATTACK_IMPACT_PROGRESS, d1)
                } else null,
                counterImpactMs = if (counterDamage != null) {
                    counterStartMs + (ATTACK_IMPACT_PROGRESS * durationOf(timing, counter.action)).roundToInt()
                } else null,
            ),
        )
    }
    return scenes
}

/**
 * 构建动效计划。
 *
 * 事件按传入顺序消费（引擎事件流本身是有序的）；每条产动效的事件产一拍。
 * 应对场景例外：动作/命中特效统一挂到锚点拍（被应对方动作事件，缺失时挂应对事件）。
 */
fun buildMotionPlan(
    events: List<MotionEventInput>,
    sideOfPet: SideResolver,
    timing: MotionTiming,
    reducedMotion: Boolean = false,
): MotionPlan {
    if (events.isEmpty()) return MotionPlan.EMPTY

    val (items, rowCount) = scanEvents(events, sideOfPet)
    val scenes = buildCounterScenes(items, timing)

    val sceneByAnchor = HashMap<Int, CounterScene>()
    val sceneEventIndexes = HashSet<Int>()
    for (scene in scenes) {
        sceneByAnchor[scene.anchorIndex] = scene
        sceneEventIndexes.add(scene.counterIndex)
        scene.counteredIndex?.let { sceneEventIndexes.add(it) }
    }

    val units = ArrayList<UnitMotion>()
    val floats = ArrayList<FloatSpec>()
    val shakes = ArrayList<ShakeSpec>()
    val flashes = ArrayList<FlashSpec>()
    val beats = ArrayList<MotionBeat>()
    val floatIndexBySide = MotionSide.values().associateWith { 0 }.toMutableMap()
    var order = 0
    var flashOrder = 0
    var maxEnd = 0

    fun atMsOf(row: Int): Int = timing.firstRowAtMs + row * timing.stepMs

    fun pushFloat(side: MotionSide, text: String, kind: FloatKind, delayMs: Int = 0): FloatSpec {
        val spec = FloatSpec(side, text, kind, floatIndexBySide[side] ?: 0, delayMs)
        floats.add(spec)
        floatIndexBySide[side] = spec.index + 1
        return spec
    }

    fun pushFlash(
        beatFlashes: MutableList<FlashSpec>,
        side: MotionSide,
        petId: String?,
        tier: HitTier,
        delayMs: Int,
    ) {
        beatFlashes.add(FlashSpec(side, petId, tier, delayMs, flashOrder++))
    }

    fun unitEnd(atMs: Int, unit: UnitMotion): Int {
        val start = atMs + unit.delayMs
        val duration = unit.effectiveDurationMs ?: durationOf(timing, unit.action)
        return start + duration
    }

    var beatUnits = ArrayList<UnitMotion>()
    var beatFloats = ArrayList<FloatSpec>()
    var beatShakes = ArrayList<ShakeSpec>()
    var beatFlashes = ArrayList<FlashSpec>()

    fun flushBeat(row: Int) {
        if (beatUnits.isEmpty() && beatFloats.isEmpty() && beatShakes.isEmpty() && beatFlashes.isEmpty()) return
        val atMs = atMsOf(row)
        beats.add(
            MotionBeat(
                row = row, atMs = atMs,
                units = beatUnits.toList(), floats = beatFloats.toList(),
                shakes = beatShakes.toList(), flashes = beatFlashes.toList(),
            ),
        )
        units.addAll(beatUnits)
        shakes.addAll(beatShakes)
        flashes.addAll(beatFlashes)
        for (u in beatUnits) maxEnd = maxOf(maxEnd, unitEnd(atMs, u))
        for (f in beatFloats) maxEnd = maxOf(maxEnd, atMs + f.delayMs + timing.floatDurationMs)
        for (s in beatShakes) maxEnd = maxOf(maxEnd, atMs + s.delayMs + timing.shakeDurationMs)
        for (f in beatFlashes) maxEnd = maxOf(maxEnd, atMs + f.delayMs + timing.flashDurationMs)
        beatUnits = ArrayList()
        beatFloats = ArrayList()
        beatShakes = ArrayList()
        beatFlashes = ArrayList()
    }

    /** 应对场景：被应对动作先出，30% 处应对动作插入，被应对动作慢放后两者播完。 */
    fun emitScene(scene: CounterScene) {
        if (reducedMotion) {
            fun emitDamage(payload: Map<String, Any?>?, target: MotionSide, delayMs: Int?) {
                if (payload == null || delayMs == null) return
                val dmg = num(payload, "damage")
                beatFloats.add(pushFloat(target, "-${abs(dmg)}", FloatKind.DAMAGE, delayMs))
            }
            emitDamage(scene.counteredDamage, scene.counterSide, scene.counteredImpactMs)
            emitDamage(scene.counterDamage, scene.counteredSide, scene.counterImpactMs)
            return
        }

        beatUnits.add(
            UnitMotion(
                side = scene.counteredSide, petId = scene.counteredPetId,
                action = scene.counteredAction, order = order++,
                delayMs = 0, slowAtMs = scene.slowAtMs, slowFactor = COUNTER_SLOW_FACTOR,
                effectiveDurationMs = scene.effectiveCounteredMs,
            ),
        )
        beatUnits.add(
            UnitMotion(
                side = scene.counterSide, petId = scene.counterPetId,
                action = scene.counterAction, order = order++,
                delayMs = scene.counterStartMs,
            ),
        )

        if (scene.counteredDamage != null && scene.counteredImpactMs != null) {
            val tier = hitTierOf(scene.counteredDamage)
            val dmg = num(scene.counteredDamage, "damage")
            pushFlash(beatFlashes, scene.counterSide, scene.counterPetId, tier, scene.counteredImpactMs)
            beatFloats.add(pushFloat(scene.counterSide, "-${abs(dmg)}", FloatKind.DAMAGE, scene.counteredImpactMs))
            beatShakes.add(
                ShakeSpec(
                    scene.counterSide,
                    if (tier == HitTier.SUPER || tier == HitTier.COUNTER) ShakePower.HEAVY else ShakePower.LIGHT,
                    scene.counteredImpactMs,
                ),
            )
        }
        if (scene.counterDamage != null && scene.counterImpactMs != null) {
            val tier = hitTierOf(scene.counterDamage)
            val dmg = num(scene.counterDamage, "damage")
            pushFlash(beatFlashes, scene.counteredSide, scene.counteredPetId, tier, scene.counterImpactMs)
            beatFloats.add(pushFloat(scene.counteredSide, "-${abs(dmg)}", FloatKind.DAMAGE, scene.counterImpactMs))
            beatShakes.add(
                ShakeSpec(
                    scene.counteredSide,
                    if (tier == HitTier.SUPER || tier == HitTier.COUNTER) ShakePower.HEAVY else ShakePower.LIGHT,
                    scene.counterImpactMs,
                ),
            )
        }
    }

    for (item in items) {
        if (item.row < 0) continue
        val row = item.row

        val scene = sceneByAnchor[item.index]
        if (scene != null) {
            emitScene(scene)
            flushBeat(row)
            continue
        }
        if (sceneEventIndexes.contains(item.index)) continue

        val p = item.fields
        when (item.kind) {
            "damage" -> {
                val attackerSide = item.side
                val defenderSide = item.defenderSide
                val tier = hitTierOf(p)
                val dmg = num(p, "damage")
                if (!reducedMotion) {
                    if (attackerSide != null) {
                        beatUnits.add(
                            UnitMotion(attackerSide, item.petId, MotionAction.ATTACK_LUNGE, order++),
                        )
                    }
                    if (defenderSide != null) {
                        beatUnits.add(
                            UnitMotion(
                                defenderSide, item.defenderPetId, MotionAction.HIT_SHAKE, order++,
                                delayMs = timing.impactDelayMs,
                            ),
                        )
                        pushFlash(beatFlashes, defenderSide, item.defenderPetId, tier, timing.impactDelayMs)
                        beatShakes.add(
                            ShakeSpec(
                                defenderSide,
                                if (tier == HitTier.SUPER || tier == HitTier.COUNTER) ShakePower.HEAVY else ShakePower.LIGHT,
                                timing.impactDelayMs,
                            ),
                        )
                    }
                }
                if (defenderSide != null) {
                    beatFloats.add(
                        pushFloat(
                            defenderSide, "-${abs(dmg)}", FloatKind.DAMAGE,
                            if (reducedMotion) 0 else timing.impactDelayMs,
                        ),
                    )
                }
            }
            "status_tick" -> {
                val side = item.side
                val dmg = num(p, "damage")
                if (side != null) {
                    if (!reducedMotion) {
                        beatUnits.add(UnitMotion(side, item.petId, MotionAction.HIT_SHAKE, order++))
                        beatShakes.add(ShakeSpec(side, ShakePower.LIGHT))
                    }
                    if (dmg != 0) beatFloats.add(pushFloat(side, "-${abs(dmg)}", FloatKind.STATUS))
                }
            }
            "skill_used" -> {
                val side = item.side
                val action = item.action
                if (side != null && action != null && !reducedMotion) {
                    beatUnits.add(UnitMotion(side, item.petId, action, order++))
                }
            }
            "resonance" -> {
                if (item.side != null && !reducedMotion) {
                    beatUnits.add(UnitMotion(item.side, null, MotionAction.RESONANCE_CAST, order++))
                }
            }
            "faint" -> {
                if (item.side != null && !reducedMotion) {
                    beatUnits.add(UnitMotion(item.side, item.petId, MotionAction.FAINT_COLLAPSE, order++))
                }
            }
            "revive" -> {
                if (item.side != null && !reducedMotion) {
                    beatUnits.add(UnitMotion(item.side, item.petId, MotionAction.REVIVE_RISE, order++))
                }
            }
            "switch" -> {
                if (item.side != null && !reducedMotion) {
                    beatUnits.add(UnitMotion(item.side, item.petId, MotionAction.SWAP_IN, order++))
                }
            }
            "heal" -> {
                val side = item.side
                val amount = num(p, "amount").takeIf { it != 0 } ?: num(p, "hp_after")
                if (side != null && amount > 0) beatFloats.add(pushFloat(side, "+${abs(amount)}", FloatKind.HEAL))
            }
        }
        flushBeat(row)
    }

    if (beats.isEmpty()) {
        return MotionPlan.EMPTY.copy(
            rowCount = rowCount,
            endMs = if (rowCount > 0) atMsOf(rowCount - 1) + timing.stepMs else 0,
        )
    }
    return MotionPlan(
        units = units,
        floats = floats,
        shakes = shakes,
        flashes = flashes,
        beats = beats,
        endMs = maxOf(maxEnd, atMsOf(rowCount - 1) + timing.stepMs),
        rowCount = rowCount,
        empty = false,
    )
}
