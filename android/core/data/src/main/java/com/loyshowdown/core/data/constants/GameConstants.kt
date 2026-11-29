package com.loyshowdown.core.data.constants

/**
 * 游戏数值常量（单一真相源，消除跨页面重复，L2-011）。
 *
 * 数据源：与 Flutter 端 lib/models/pet_nature.dart / lib/widgets/iv_selector.dart
 * 权威目录一致；性格名格式与 Rust damage-core `parse_nature_modifier` 兼容。
 */
object GameConstants {

    // ── 性格（30 种标准性格） ──

    /**
     * 30 种标准性格目录。
     * 名称格式「称号 加成项+ 减项-」（如「胆小 速度+ 物攻-」），
     * damage-core 按名称解析增减项（+20% / -10%）。
     */
    val NATURE_OPTIONS: List<String> = listOf(
        "聪明 魔攻+ 物攻-", "专注 魔攻+ 物防-", "偏执 魔攻+ 魔防-", "冷静 魔攻+ 速度-", "理性 魔攻+ 生命-",
        "固执 物攻+ 魔攻-", "大胆 物攻+ 物防-", "调皮 物攻+ 魔防-", "勇敢 物攻+ 速度-", "逞强 物攻+ 生命-",
        "警惕 魔防+ 物攻-", "害羞 魔防+ 魔攻-", "温顺 魔防+ 物防-", "慎重 魔防+ 速度-", "焦虑 魔防+ 生命-",
        "稳重 物防+ 物攻-", "天真 物防+ 魔攻-", "悠闲 物防+ 速度-", "懒散 物防+ 魔防-", "坦率 物防+ 生命-",
        "胆小 速度+ 物攻-", "开朗 速度+ 魔攻-", "急躁 速度+ 物防-", "莽撞 速度+ 魔防-", "热情 速度+ 生命-",
        "沉默 生命+ 物攻-", "平和 生命+ 魔攻-", "忧郁 生命+ 物防-", "粗心 生命+ 魔防-", "踏实 生命+ 速度-",
    )

    /**
     * 随机性格兜底（对齐 Flutter `pet_build_fallback.dart::randomNature`）。
     *
     * 业务规则：游戏中不存在「无性格」的精灵，因此槽位初始值 / 重置值一律用随机
     * 性格兜底，而非 null（null 会被引擎当作无修正的中性语义，与游戏实际不符）。
     */
    fun randomNature(): String = NATURE_OPTIONS.random()

    // ── 个体值（IV） ──

    /** IV 用户视角可选项（点击档位；未选 = 0）。 */
    val IV_USER_OPTIONS: List<Int> = listOf(7, 8, 9, 10)

    /**
     * 同时最多选中 IV 的项数（游戏规则：一只精灵最多 3 项个体值拉满档）。
     */
    const val IV_MAX_SELECTED = 3

    /** 用户视角档位 → 引擎存储值（×6；0/42/48/54/60）。 */
    fun ivToStored(userView: Int): Int = if (userView <= 0) 0 else userView * 6

    /** 引擎存储值 → 用户视角档位（容错：就近取档）。 */
    fun ivToUserView(stored: Int): Int =
        if (stored <= 0) 0 else (stored / 6.0).toInt().coerceIn(7, 10)

    // ── 性格属性名归一化（英文 stat key ↔ 中文展示名） ──

    /** 六维属性英文 key → 中文属性名（与 [NATURE_OPTIONS] 中的中文属性名一致）。 */
    private val STAT_KEY_TO_ZH = mapOf(
        "hp" to "生命",
        "attack" to "物攻",
        "magicAttack" to "魔攻",
        "defense" to "物防",
        "magicDefense" to "魔防",
        "speed" to "速度",
    )

    /**
     * 属性名归一化为中文（如 "attack" → "物攻"）。
     *
     * 用途：`LineupCode.natureIdToModifier` 的值是英文 stat key，若直接拼进性格串
     * （如「固执 attack+ magicAttack-」），UI 侧按中文属性名解析会失败、性格无法编辑。
     * 已为中文 / 未知值原样返回，兼容存量脏数据。
     */
    fun statKeyToZh(stat: String): String = STAT_KEY_TO_ZH[stat] ?: stat

    /**
     * 中文属性名 → 英文 stat key（[statKeyToZh] 逆映射；ADR-063 D6 阵容码导出
     * 性格 ±属性用——从性格串「X+ Y-」段反查）。
     */
    fun zhToStatKey(zh: String): String? = STAT_KEY_TO_ZH.entries.firstOrNull { it.value == zh }?.key
}
