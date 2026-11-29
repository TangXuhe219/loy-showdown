package com.loyshowdown.app.capture

/**
 * 协议链自检（ADR-183 验收辅助）：把「这一局真值链是否自洽」变成可读结论。
 *
 * 实际实现效果：按当前探针快照计算一组**不变量**，每项给出 ✓/✗ + 失败原因，
 * 设置页直接展示（用户不必抓日志）。设计约束：
 * - **只判定可判定项**：没有数据就报「未观测」，不把缺席当失败（L1-019）；
 * - 纯函数（无 Android 依赖），JVM 单测覆盖；
 * - 不修改任何状态（只读快照）。
 *
 * 覆盖的不变量：
 * 1. 名单槽位：我方 6 槽、敌方 1..6 槽（敌方 <6 = 大师以下不揭示，如实标注不算失败）；
 * 2. 实时血能：`side` 必须是 my/enemy、`slot` 必须 1..6（跨侧串槽是历史真实 bug）；
 * 3. 动作行：每条都有侧别前缀或「R\d」，且不含裸「技能#0」；
 * 4. 阶段机：IDLE 但已有 0x3bc 事实 ⇒ 失败（阶段没跟上）；SETTLE 后仍显示面板属另一处闸门；
 * 5. 结算落盘：本局已结算时应有记录行（只校验计数，不读内容）。
 */
internal object ProtocolSelfCheck {

    data class Result(
        val ok: Boolean,
        /** 全部检查行（✓/—/✗ 前缀）。 */
        val lines: List<String>,
    )

    fun run(
        phase: ProtocolSessionState,
        epoch: Long,
        starterSeen: Boolean,
        myRoster: List<ProtocolCaptureProbe.RosterRow>,
        enemyRoster: List<ProtocolCaptureProbe.RosterRow>,
        liveHp: List<ProtocolCaptureProbe.LiveHpRow>,
        actionLines: List<String>,
        settleRecordLines: Int,
        settledThisEpoch: Boolean,
        captureStalled: Boolean = false,
    ): Result {
        val lines = mutableListOf<String>()
        var failed = 0

        // 0. 采集停滞（最高优先级根因判定）：TUN 计数 ≥30s 不增 = 游戏流量没进 VPN。
        //    此时「无名单/无回合/IDLE」全都不是解析问题——先修这个再看其它（L1-019：先给根因）。
        if (captureStalled) {
            failed++
            lines += "✗ 识别停滞：游戏数据未接入（重开识别服务；检查系统网络加速/双通道）"
        } else {
            lines += "✓ 识别活跃"
        }

        // 1. 名单槽位
        if (myRoster.isEmpty() && enemyRoster.isEmpty()) {
            lines += "— 名单槽位：未观测"
        } else {
            val mySlots = myRoster.map { it.slot }.toSet()
            val enemySlots = enemyRoster.map { it.slot }.toSet()
            val myBad = myRoster.count { it.slot !in 1..6 }
            val enemyBad = enemyRoster.count { it.slot !in 1..6 }
            if (myBad > 0 || enemyBad > 0) {
                failed++
                lines += "✗ 名单槽位越界：我 $myBad / 敌 $enemyBad 条不在 1..6"
            } else if (mySlots.size < 6) {
                // 我方恒可知（0x132c 12 条），不足 6 属真缺陷。
                failed++
                lines += "✗ 我方名单仅 ${mySlots.size} 槽（应 6）"
            } else if (enemySlots.size < 6) {
                lines += "— 敌方名单 ${enemySlots.size} 槽（大师以下不揭示，允许）"
            } else {
                lines += "✓ 名单槽位 6/6"
            }
        }

        // 2. 实时血能侧别/槽位（跨侧串槽是真实历史 bug：只按 slot 建索引会互相覆盖）
        if (liveHp.isEmpty()) {
            lines += "— 实时血能：未观测"
        } else {
            val bad = liveHp.count { it.side !in setOf("my", "enemy") || it.slot !in 1..6 }
            if (bad > 0) {
                failed++
                lines += "✗ 实时血能 ${bad} 条侧别/槽位非法"
            } else {
                lines += "✓ 实时血能 ${liveHp.size} 条（侧别+槽位合法）"
            }
        }

        // 3. 动作行
        if (actionLines.isEmpty()) {
            lines += "— 动作行：未观测"
        } else {
            val noSide = actionLines.count { line ->
                !line.contains("我方") && !line.contains("敌方") &&
                    !Regex("^R\\d+ ").containsMatchIn(line)
            }
            val placeholder = actionLines.count { it.contains("技能#0") }
            if (noSide > 0 || placeholder > 0) {
                failed++
                lines += "✗ 动作行：$noSide 条缺侧别 / $placeholder 条占位技能#0"
            } else {
                lines += "✓ 动作行 ${actionLines.size} 条（侧别齐全）"
            }
        }

        // 4. 阶段机与事实一致（有 0x3bc 却停在 IDLE = 阶段没跟上）
        if (starterSeen && epoch > 0 && phase == ProtocolSessionState.IDLE) {
            failed++
            lines += "✗ 阶段机：已见 0x3bc（epoch=$epoch）却停在 IDLE"
        } else {
            lines += "✓ 阶段机：$phase（epoch=$epoch）"
        }

        // 5. 结算落盘（只校验「已结算 ⇒ 有记录」，不读内容）
        if (settledThisEpoch) {
            if (settleRecordLines > 0) {
                lines += "✓ 结算名单已落盘（文件 $settleRecordLines 行）"
            } else {
                failed++
                lines += "✗ 本局已结算但落盘文件无记录"
            }
        } else {
            lines += "— 结算落盘：本局未结算"
        }

        return Result(ok = failed == 0, lines = lines)
    }
}
