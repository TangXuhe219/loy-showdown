package com.loyshowdown.core.data.model

import uniffi.loy_showdown_ffi.FfiLineupBloodRow
import uniffi.loy_showdown_ffi.lineupBloodIdToElement
import uniffi.loy_showdown_ffi.lineupBloodTable

/**
 * 血脉语义（中文名 ↔ 引擎枚举名）——**唯一 Kotlin 入口**，数据全部取自 Rust
 * `lineup_code::BLOOD_TABLE`（L1-018 规则值单一真相源 / L1-016 收敛不变量）。
 *
 * 2026-11-08 收敛（ADR-317）：此前 Android 有 4 份手写副本（本文件原 when 分支、
 * `TeamSnapshotBuilder.bloodlineSnapshotOf`、`PetBuildEditViewModel` 两个映射函数、
 * `SkillConfigSheet.BLOODLINE_TYPE_CHOICES`），都停在 18 号血脉；Rust 表已有 20~24
 * （巨兽/黑魔法/异核/污染/奇异），导致新血脉解析成 `null`。现统一消费 FFI 表，
 * 禁止在本文件之外再出现血脉名/元素名的字面量表。
 *
 * 实现效果：
 * - 属性血脉（如「草系血脉」）→ `"type" to "grass"`；
 * - 「首领血脉」→ `"leader" to null`（首领无属性元素，元素兜底由调用方取精灵主系）；
 * - 空 / 未识别 → `null to null`（不猜，L1-019）；
 * - 历史存档兼容（「石/幽灵/恶魔系血脉」）由 Rust `parse_bloodline_id` 承担
 *   （ground/ghost/dark），Kotlin 不再维护别名表。
 *
 * 行为变化（2026-11-20）：普通系血脉恢复为一等公民——proto `PetBloodType.PBT_COMMON=1`
 * 即「普通系血脉」，不是「无血脉」（用户口径：游戏中不存在无血脉，默认血脉 = 首个系别）。
 * 此前 `bloodId 0/1 = 无血脉` 的判断把普通系精灵（友爰星飞等）显示成「无血脉」，
 * 并让普通血脉技能无法被选；现 `typeChoices()` 覆盖 `1..=18`。
 * `0` 仅表示未设置/随机槽，由调用方按形态主系兜底，不再作为可选项。
 *
 * FFI 不可用时各查询返回空/未识别（runCatching），调用方据此显示空态——不抛异常打断
 * 构建/快照路径，也不回退到本地表（回退即重新制造第二真相源）。
 */
object BloodlineSemantics {

    /** 首领血脉的元素标识（Rust 表内 `element == "leader"`）。 */
    const val LEADER_ELEMENT: String = "leader"

    private fun rows(): List<FfiLineupBloodRow> =
        runCatching { lineupBloodTable() }.getOrDefault(emptyList())

    /**
     * **属性血脉**选项 `(element, 中文名)`：取 id `1..=18`（含 1 = 普通系血脉）。
     *
     * 排除 `19`（首领血脉，按形态由 `showLeaderBloodline` 单独控制）与 `20..=24`
     * （奇遇/变异血脉，非属性衍生，不属「属性血脉」下拉语义——当前 UI 不提供选择，
     * 但展示层 [nameOfElement] 与解析层 [elementOfName] 均支持，保证阵容码与标签正确）。
     */
    fun typeChoices(): List<Pair<String, String>> =
        rows()
            .filter { it.id in 1..18 }
            .map { it.element to it.name }

    /** 元素英文名 → 血脉中文名（含 20~24 变异血脉）；表外 → null。 */
    fun nameOfElement(element: String): String? =
        rows().firstOrNull { it.element == element }?.name

    /** 血脉中文名 → 元素英文名（历史兼容由 Rust 解析器承担）；未识别 → null。 */
    fun elementOfName(name: String): String? = runCatching {
        if (name.isBlank()) return@runCatching null
        lineupBloodIdToElement(parseBloodlineId(name))
    }.getOrNull()

    /** 血脉中文名 → 快照字段 `(bloodline_type, bloodline_element)`。 */
    fun resolve(name: String?): Pair<String?, String?> {
        if (name.isNullOrBlank()) return null to null
        val element = elementOfName(name) ?: return null to null
        return if (element == LEADER_ELEMENT) LEADER_ELEMENT to null else "type" to element
    }
}
