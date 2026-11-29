package com.loyshowdown.app.overlay

/**
 * 技能名闸（Android **薄壳**，2026-11-14 ADR-345 批建立 · 2026-11-17 ADR-351 P3 复核）。
 *
 * 语义**逐条对齐**桌面 `desktop-app/src/lib/skillNameGuards.ts`（局12 建立）：
 * 三类不是玩家可读技能名的值——
 * 1. 引擎空槽默认动作（撞击/聚能/赋予效果用技能/文本待补充）；
 * 2. pak 研发占位代号（`水1`/`水星水1`/`S3流明坎德拉B`/含「测试用」/ASCII 字母+数字前缀）；
 * 3. unresolved 占位（`？？？`）与 `效果#<id>`。
 *
 * 判据只认**结构特征**，不改数据、不猜语义（L1-019）；判为占位时调用方不得当真技能名上屏。
 *
 * ## ADR-351 P3 Batch B 状态（B7）：薄壳保留，原因如下
 *
 * Rust 单表已上线（`core/protocol-wire/src/placeholder_skills.rs`，快照字段
 * `displaySkills` = 协议携带面过滤结果），但**只覆盖协议面**；本闸唯一存活消费方 =
 * C 档 HUD 技能池（`HudController.poolLines`）渲染的是**引擎推断面**（候选/推测行，
 * 含协议之外的引擎候选名），快照 `displaySkills` 无法承担该面的过滤。删壳 = 泄漏
 * 占位名或丢候选行，二选一都错 ⇒ 按 ADR-351 D6「双端薄壳或删」取**薄壳**。
 *
 * 收敛路径（DBT 债务不变）：Rust 导出 `is_placeholder_skill_name` FFI 后本壳改转发
 * 并删除本地表；触发条件 = 下一次 core/ffi 开放批（本批 UniFFI 面零签名改动约束）。
 */
internal object SkillNameGuards {

    private val ENGINE_PLACEHOLDER_NAMES = setOf(
        "撞击",
        "聚能",
        "赋予效果用技能",
        "文本待补充",
        "？？？",
    )

    /** true = 该名字不是玩家可读技能名（占位/默认动作/研发代号）。 */
    fun isPlaceholder(name: String?): Boolean {
        val n = name?.trim().orEmpty()
        if (n.isEmpty()) return true
        if (n in ENGINE_PLACEHOLDER_NAMES) return true
        if (n.startsWith("效果#")) return true
        // pak 研发代号：ASCII 字母/数字前缀（S3…, X1…）、水N / 水星水N、含「测试用」。
        // 实测清单（core/protocol-wire/src/skill_names_extra_generated.rs）：水1/水2/水3/水星水1；
        // 正常名「水泡能量/水系友善/水翼推进/水翼飞升」不得误伤 ⇒ 只匹配「水(星水)?+数字」整串。
        if (Regex("^[A-Za-z]\\d").containsMatchIn(n)) return true
        if (Regex("^水(星水)?\\d+$").containsMatchIn(n)) return true
        if (n.contains("测试用")) return true
        return false
    }
}
