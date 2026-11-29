package com.loyshowdown.app.overlay

/**
 * 军师算力档位 UI 映射（ADR-103 批 A3 · 2026-10-12，D1=B/D2 用户拍板）。
 *
 * 档位合法域与预算语义唯一真相源 = Rust `ai_bridge::grade_config`（L1-018）：
 * Free=200ms/200 rollout、Standard=800ms/600、Elite=2000ms/1500（见
 * [FloatingBattleEngineManager.VALID_ADVISOR_GRADES]）；本文件只做**展示名/说明文案**
 * 映射，不另造档位口径。存储值恒为英文枚举（`floating_advisor_grade` prefs 键）。
 */
data class AdvisorGradeOption(
    /** 存储值（合法域枚举，写入 `floating_advisor_grade`）。 */
    val value: String,
    /** 展示名（设置卡单选行标题）。 */
    val label: String,
    /** 一句话说明。 */
    val desc: String,
    /** 预算标注（取 grade_config 真值，仅展示）。 */
    val budgetLabel: String,
)

object AdvisorGradeUi {

    /** 档位持久化键（`floating_overlay` prefs；MainActivity 启动回读同键，单一来源）。 */
    const val PREFS_KEY = "floating_advisor_grade"

    /** 设置卡三档（顺序即展示序，Standard 为默认档居中）。 */
    val OPTIONS: List<AdvisorGradeOption> = listOf(
        AdvisorGradeOption("Free", "快速", "适合快节奏对局", "≈0.2s"),
        AdvisorGradeOption("Standard", "均衡", "推荐档 · 深度与速度平衡", "≈0.8s"),
        AdvisorGradeOption("Elite", "深度", "追求最优解，出招稍慢", "≈2s"),
    )

    private val BY_VALUE = OPTIONS.associateBy { it.value }

    /** 展示名查档（非法/未知值回落默认档文案，不抛出——prefs 可能被外部写入）。 */
    fun optionFor(value: String?): AdvisorGradeOption = BY_VALUE[value] ?: BY_VALUE.getValue(DEFAULT)

    /** 当前档展示串（设置卡标题右侧胶囊「当前 · 均衡」）。 */
    fun currentLabel(value: String?): String = "当前 · ${optionFor(value).label}"

    /** 默认档（与 MainActivity 启动回读缺省一致）。 */
    const val DEFAULT = "Standard"
}
