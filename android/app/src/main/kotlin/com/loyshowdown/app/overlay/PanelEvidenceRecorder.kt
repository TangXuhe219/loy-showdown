package com.loyshowdown.app.overlay

/**
 * 面板证据记录器（L1.7）：每回合一行「面板拿到了什么」的机读证据。
 *
 * ## 为什么需要
 *
 * `acceptance_score/v1`（`core/boundary-common/src/acceptance.rs`）要判 A2「技能面
 * 是否等于协议携带面」、A3「每个协议回合有没有对应行动态行」。没有这份逐回合证据，
 * 这两个指标永远是 `unknown`——而「串宠/残面/回合缺失」正是实机报障的高发区。
 *
 * ## 能测什么、不能测什么（重要）
 *
 * - **能测**：A2（`OverlayPet.skills` vs 协议 `f12` 逐只携带面）、A3（协议回合号 vs
 *   回合动态行）。这两条比较的是「喂给面板的数据」，缺陷发生在这条装配链上。
 * - **不能测**：A1 / A1b / A6。面板就是照着 `PanelSnapshot` 画的，状态层拿不到
 *   「实际画出的值」与「有没有来源角标」⇒ 这三项必须由 UI 插桩（L4）提供。
 *   故本记录器输出 `uiInstrumented=false`，让 Rust 侧把这三项判为 `unknown`，
 *   **禁止**用状态层数据冒充渲染事实（L1-019）。
 *
 * ## 开销纪律（L1-015）
 *
 * - 只在回合号变化时写一行（每局 ≤ 数十行），环形上限 [maxTurns]；
 * - 不分配大对象、不做 JSON 解析；输出只在局末或诊断时调用。
 */
class PanelEvidenceRecorder(private val maxTurns: Int = 64) {

    private data class Row(
        val turn: Int,
        val myActive: Int?,
        val enemyActive: Int?,
        /** 面板拿到/展示的我方出战技能面（`OverlayPet.skills`）。 */
        val shownMySkills: List<String>,
        /** 协议 `f12` 逐只携带面（`SkillPoolRow.equippedNames`）。 */
        val truthMySkills: List<String>,
        /** 该回合在「回合动态」里是否有行。 */
        val roundRowPresent: Boolean,
    )

    private val rows = LinkedHashMap<Int, Row>()
    private var epoch: Long = -1L

    /** 当前记录的纪元（-1 = 尚未开始）。 */
    fun epoch(): Long = epoch

    /**
     * 每拍喂一次（内部按回合去重：同一回合后到的覆盖先到的 = 用户最终看到的）。
     *
     * [skillPools] 来自 `ProtocolCaptureProbe.State.skillPools`（协议逐槽技能池，
     * 含 `equippedNames` = f12 携带面）。
     */
    fun observe(
        state: OverlayState,
        epoch: Long,
        skillPools: List<com.loyshowdown.app.capture.ProtocolCaptureProbe.SkillPoolRow>,
    ) {
        if (epoch <= 0L) return
        if (epoch != this.epoch) {
            this.epoch = epoch
            rows.clear()
        }
        val turn = state.turn
        if (turn <= 0) return
        val myActive = state.protocolActiveMy
        val enemyActive = state.protocolActiveEnemy
        rows[turn] = Row(
            turn = turn,
            myActive = myActive,
            enemyActive = enemyActive,
            shownMySkills = skillsOf(state.my, myActive),
            truthMySkills = carriedNames(skillPools, "my", myActive),
            roundRowPresent = state.protocolRounds.any { it.round == turn },
        )
        while (rows.size > maxTurns) {
            val oldest = rows.keys.firstOrNull() ?: break
            rows.remove(oldest)
        }
    }

    fun reset() {
        rows.clear()
        epoch = -1L
    }

    /**
     * 组装 `acceptance_score/v1` 的输入 JSON（`AcceptanceInput` 子集）。
     *
     * `uiInstrumented=false` 是**故意的**：见类注释。空记录返回 `""`（调用方不落盘）。
     */
    fun inputJson(sessionId: String): String {
        if (rows.isEmpty()) return ""
        val sb = StringBuilder(256 + rows.size * 160)
        sb.append("{\"sessionId\":").append(quote(sessionId))
        sb.append(",\"uiInstrumented\":false,\"turns\":[")
        var first = true
        for (row in rows.values) {
            if (!first) sb.append(',')
            first = false
            sb.append("{\"turn\":").append(row.turn)
            sb.append(",\"truth\":{\"myActive\":").append(row.myActive?.toString() ?: "null")
            sb.append(",\"enemyActive\":").append(row.enemyActive?.toString() ?: "null")
            sb.append(",\"mySkillFace\":").append(names(row.truthMySkills))
            // shown 只给「技能面」：出战槽在状态层就是协议字段（≠ 渲染事实），
            // 由 uiInstrumented=false 挡住 A1/A1b，不能在这里冒充。
            sb.append("},\"shown\":{\"mySkillFace\":").append(names(row.shownMySkills))
            sb.append(",\"roundRowPresent\":").append(row.roundRowPresent)
            // 伤害/建议证据未接入（A4/A7 依赖采集侧结构化样本）：显式留空 ⇒ 指标 unknown。
            sb.append("},\"damageSamples\":[],\"damageEvents\":0,\"adviceSamples\":[]}")
        }
        sb.append("]}")
        return sb.toString()
    }

    /** 诊断摘要（反馈文本用）：`R3 我1/敌3 技能面4/4 行✓`。 */
    fun summary(): String {
        if (rows.isEmpty()) return "无面板证据"
        return rows.values.joinToString(" · ") { row ->
            val myFace = "${row.shownMySkills.size}/${row.truthMySkills.size}"
            "R${row.turn} 我${row.myActive ?: "?"}/敌${row.enemyActive ?: "?"} " +
                "技能面$myFace ${if (row.roundRowPresent) "行✓" else "行缺"}"
        }
    }

    private fun skillsOf(
        pets: List<OverlayPet>,
        slot: Int?,
    ): List<String> {
        val pet = slot?.let { pets.getOrNull(it - 1) } ?: return emptyList()
        return pet.skills.map { it.name }.filter { it.isNotBlank() }
    }

    private fun carriedNames(
        pools: List<com.loyshowdown.app.capture.ProtocolCaptureProbe.SkillPoolRow>,
        side: String,
        slot: Int?,
    ): List<String> {
        val s = slot ?: return emptyList()
        return pools.firstOrNull { it.side == side && it.slot == s }
            ?.equippedNames
            ?.filter { it.isNotBlank() }
            ?: emptyList()
    }

    private fun names(list: List<String>): String =
        list.joinToString(",", "[", "]") { quote(it) }

    private fun quote(raw: String): String {
        val sb = StringBuilder(raw.length + 2)
        sb.append('"')
        for (ch in raw) {
            when (ch) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> if (ch < ' ') sb.append("\\u").append(ch.code.toString(16).padStart(4, '0'))
                else sb.append(ch)
            }
        }
        sb.append('"')
        return sb.toString()
    }
}
