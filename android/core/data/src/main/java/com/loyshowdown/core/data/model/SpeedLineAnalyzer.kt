package com.loyshowdown.core.data.model

/**
 * 速度线分析器 —— 纯 Kotlin 移植（对齐 Flutter lib/application/speed_line_analyzer.dart）。
 *
 * 无状态纯逻辑类，由 ViewModel 层调用。
 * 输入我方完整阵容 + 敌方形态列表，输出 [SpeedLineData]。
 *
 * 实际实现效果（对齐 Flutter）：
 * - 我方：从本地阵容的完整配置（性格/IV）计算确定速度值（公式同 calculate_pet_stats）
 * - 敌方：从种族值计算理论极值区间（IV=0/性格-10% ~ IV=60/性格+20%，带 +50 修正）
 *
 * ✅ 纯计算，无 IO/UI 依赖（模型层合规）
 */
object SpeedLineAnalyzer {

    /** 分析双方速度线。 */
    fun analyze(
        mySlots: List<Pair<PetForm, TeamSlot>>,
        enemyForms: List<PetForm>,
    ): SpeedLineData = SpeedLineData(
        myPoints = mySlots.map { (form, slot) -> buildMySpeedPoint(form, slot) },
        enemyRanges = enemyForms.map { buildEnemySpeedRange(it) },
    )

    /**
     * 我方精灵的确定速度点。
     *
     * 公式（对齐 calculate_pet_stats speed）：
     * `round(round(1.1 × baseSpeed + iv × 0.55 + 10) × 性格修正)`
     * 性格修正：速度+ = 1.2 / 速度- = 0.9 / 其余 = 1.0。
     */
    private fun buildMySpeedPoint(form: PetForm, slot: TeamSlot): SpeedPoint {
        val beforeNature = Math.round(1.1 * form.speed + slot.ivSpeed * 0.55 + 10.0).toInt()
        val speed = Math.round(beforeNature * natureSpeedModifier(slot.nature)).toInt()
        return SpeedPoint(
            petName = form.petName,
            formName = form.formName ?: "",
            formUid = form.id,
            speed = speed,
            typeName = form.primaryType ?: "normal",
        )
    }

    /**
     * 敌方精灵的速度理论极值区间（对齐 Flutter _buildEnemySpeedRange）：
     * - 下限：IV=0 + 性格减速度（0.9）：`round(1.1 × base + 10) × 0.9 + 50`
     * - 上限：IV=60 + 性格加速度（1.2）：`round(1.1 × base + 60 × 0.55 + 10) × 1.2 + 50`
     */
    private fun buildEnemySpeedRange(form: PetForm): SpeedRange {
        val base = form.speed
        val beforeNatureMin = Math.round(1.1 * base + 10.0).toInt()
        val min = Math.round(beforeNatureMin * 0.9).toInt() + 50
        val beforeNatureMax = Math.round(1.1 * base + 60 * 0.55 + 10.0).toInt()
        val max = Math.round(beforeNatureMax * 1.2).toInt() + 50
        return SpeedRange(
            petName = form.petName,
            formName = form.formName ?: "",
            formUid = form.id,
            min = min,
            max = max,
            typeName = form.primaryType ?: "normal",
        )
    }

    /** 性格名 → 速度修正系数（30 种性格中与速度相关的两种方向）。 */
    private fun natureSpeedModifier(nature: String?): Double = when {
        nature.isNullOrBlank() -> 1.0
        nature.contains("速度+") -> 1.2
        nature.contains("速度-") -> 0.9
        else -> 1.0
    }
}
