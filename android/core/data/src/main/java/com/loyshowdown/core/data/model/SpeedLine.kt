package com.loyshowdown.core.data.model

/**
 * 速度线数据模型。
 *
 * 对齐 Flutter lib/models/speed_line.dart。
 * 描述战斗助手速度线分析的输出数据结构：
 * - 我方：6 只精灵的确定速度值（完整配置 → calculatePetStats 计算）
 * - 敌方：6 只精灵的理论速度区间（仅形态 → 极值计算）
 *
 * 数据流向：SpeedLineAnalyzer → SpeedLineData → 速度线图表（CustomPainter）。
 *
 * @param myPoints 我方 6 只精灵的确定速度点
 * @param enemyRanges 敌方 6 只精灵的速度区间
 */
data class SpeedLineData(
    val myPoints: List<SpeedPoint> = emptyList(),
    val enemyRanges: List<SpeedRange> = emptyList(),
) {
    /**
     * 计算可变刻度范围的下限。
     *
     * 取双方所有速度值（我方确定值 + 敌方范围下限/上限）的最小值减 20。
     * 无任何速度值时返回 0。
     */
    val scaleMin: Int
        get() {
            val speeds = allSpeeds()
            if (speeds.isEmpty()) return 0
            return (speeds.minOrNull() ?: 0) - 20
        }

    /**
     * 计算可变刻度范围的上限。
     *
     * 取双方所有速度值的最大值加 20。无任何速度值时返回 360。
     */
    val scaleMax: Int
        get() {
            val speeds = allSpeeds()
            if (speeds.isEmpty()) return 360
            return (speeds.maxOrNull() ?: 0) + 20
        }

    /** 刻度跨度（上限 - 下限）。为 0 时（所有速度相同）调用方应追加默认跨度 40。 */
    val scaleSpan: Int
        get() = scaleMax - scaleMin

    private fun allSpeeds(): List<Int> = buildList {
        myPoints.forEach { add(it.speed) }
        enemyRanges.forEach { add(it.min); add(it.max) }
    }
}

/**
 * 我方精灵速度点（确定值）。
 *
 * 对齐 Flutter lib/models/speed_line.dart 的 `SpeedPoint`。
 * 我方使用本地阵容的完整配置（性格+IV+血脉），通过 calculatePetStats 计算确定速度值。
 *
 * @param petName 精灵名称（如「迪莫」）
 * @param formName 形态名称（空字符串表示默认形态）
 * @param formUid 形态 UID（pet_forms.form_uid）
 * @param speed 确定速度值（经过性格/IV/血脉修正后的最终值）
 * @param typeName 主属性名（用于颜色标识，如 "normal"、"fire"）
 */
data class SpeedPoint(
    val petName: String,
    val formName: String = "",
    val formUid: String = "",
    val speed: Int,
    val typeName: String = "",
)

/**
 * 敌方精灵速度区间（理论极值范围）。
 *
 * 对齐 Flutter lib/models/speed_line.dart 的 `SpeedRange`（敌方版）。
 * 敌方仅选精灵形态，性格/IV 未知，展示为理论极值区间（IV=0/性格-10% ~ IV=60/性格+20%）。
 * 速度线图中敌方位置对齐到范围最高点 [max]。
 *
 * 注意：speed_tier.dart 中存在同名的 `SpeedRange`（仅 min/max 的速度范围），
 * Kotlin 端为避免同名冲突将其移植为 [SpeedTierRange]。
 *
 * @param petName 精灵名称
 * @param formName 形态名称（空字符串表示默认形态）
 * @param formUid 形态 UID
 * @param min 理论下限（IV=0 + 性格减速度 0.9）
 * @param max 理论上限（IV=60 + 性格加速度 1.2）
 * @param typeName 主属性名
 */
data class SpeedRange(
    val petName: String,
    val formName: String = "",
    val formUid: String = "",
    val min: Int,
    val max: Int,
    val typeName: String = "",
) {
    /** 速度范围跨度。 */
    val span: Int
        get() = max - min

    /** 格式化范围文本（如 "100~180"）。 */
    val rangeText: String
        get() = "$min~$max"
}
