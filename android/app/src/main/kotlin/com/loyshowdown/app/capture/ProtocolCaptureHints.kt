package com.loyshowdown.app.capture

/**
 * 采集健康提示的唯一文案源（设置页 / 悬浮面板 / 悬浮球共用）。
 *
 * 用户 2026-10-25 口径：长按编辑崩溃后 VPN 断开、重进无法继续对局是 VPN 的固有边界，
 * 但必须「加强稳定性的引导」——不能只把开关变灰或打一行日志，要明确告诉用户：
 * ① 现在为什么没数据；② 当前对局还能不能救；③ 下一步按什么顺序操作。
 */
object ProtocolCaptureHints {

    /**
     * 返回当前最该展示的一条提示；无异常返回 null（不占版面）。
     *
     * 顺序 = 确定性从高到低：显式错误 > 游戏早于探针 > **网络切换** > 停滞 > 零流量。
     */
    fun message(
        stalled: Boolean,
        predatesProbe: Boolean,
        noTraffic: Boolean,
        protocolSilent: Boolean,
        protocolSilentSeconds: Int,
        error: String?,
        /** 本局内发生过网络切换（L1.1）：给原因，不给「再试一次」的假希望。 */
        networkChanged: Boolean = false,
    ): String? = when {
        !error.isNullOrBlank() -> "识别异常：$error"
        predatesProbe -> "本局开始早于识别服务：本局未能接管。" +
            "请完全关闭游戏 → 保持识别服务开启 → 重新打开游戏并登录。"
        // 切网排在 stalled 之前：stalled 是 30s 后才亮的现象，切网是原因。
        // 切网后游戏与服务器已换连接，本局协议流不可续采——文案必须直接给正确动作，
        // 否则用户会反复关开识别服务却永远救不回这局（L1-019 诚实降级）。
        networkChanged -> "网络已切换：本局游戏连接已重建，识别已中断且本局不可恢复。" +
            "请结束本局 → 完全关闭游戏 → 保持识别服务开启 → 重新打开游戏并登录。"
        stalled -> "识别中断（≥30s 无游戏数据）：请关闭再打开识别服务；若仍无数据，" +
            "完全关闭游戏 → 保持识别服务开启 → 重开游戏。当前对局若已断流，本局无法恢复识别。"
        noTraffic -> "未检测到游戏数据：请先打开游戏并登录；若已在对局中，" +
            "请完全关闭游戏 → 保持识别服务开启 → 重开游戏（当前对局无法继续识别）。"
        protocolSilent -> "识别静默（${protocolSilentSeconds.coerceAtLeast(30)} 秒无新动作/回合，" +
            "但仍未收到有效数据）：可能游戏连接走了其它线路。" +
            "请结束本局 → 完全关闭游戏 → 保持识别服务开启 → 重开。"
        else -> null
    }

    // ── ADR-306 W1：通道健康（三态 + 原因码，判定在 Rust 单点）────────────────

    /**
     * 通道健康视图（`protocol_wire::capture_health` 快照的展示投影）。
     *
     * [state] = `idle` / `healthy` / `degraded` / `dead`；[reason] = `capture_zero` /
     * `protocol_drift` / `battle_lag`（空 = 无异常）。缺字段 ⇒ 解析失败返回 null
     * （旧壳/旧绑定：**没有证据**，不伪造健康也不伪造死亡）。
     */
    data class ChannelHealth(
        val state: String,
        val reason: String,
        val totalFrames: Long,
        val lagSeconds: Long,
    )

    /** 解析 Rust 健康快照；非法 JSON / 缺 `state` ⇒ null（不猜）。 */
    fun parseChannelHealth(json: String): ChannelHealth? = runCatching {
        if (json.isBlank()) return null
        val o = org.json.JSONObject(json)
        val state = o.optString("state", "")
        if (state.isBlank()) return null
        ChannelHealth(
            state = state,
            reason = o.optString("reason", ""),
            totalFrames = o.optLong("totalFrames", 0L),
            lagSeconds = o.optLong("lagSeconds", 0L),
        )
    }.getOrNull()

    /**
     * 通道健康提示（**唯一文案源**；优先级高于采集停滞/静默——那是现象，这里是判定结论）。
     *
     * `dead` 必须直说「哪条链路断了 + 下一步动作」；`degraded` 说清「战报停滞 N 秒、
     * 内容可能不完整」；`idle`/`healthy` 返回 null（不占版面）。
     */
    fun channelHealthMessage(health: ChannelHealth): String? = when {
        health.state == "dead" && health.reason == "protocol_drift" ->
            "识别未生效：抓得到流量但解不出对战数据（游戏可能已更新或密钥失效）。" +
                "请更新助手到最新版本；仍无效则反馈日志。"
        health.state == "dead" && health.reason == "capture_zero" ->
            "识别通道未建立（对局中零数据）：请检查识别服务是否开启；" +
                "仍无数据 → 完全关闭游戏 → 保持识别服务开启 → 重开并登录。"
        health.state == "dead" ->
            "识别通道异常（${health.reason.ifBlank { "未知原因" }}）：请关闭再打开识别服务后重试。"
        health.state == "degraded" ->
            "识别降级：战报已 ${health.lagSeconds.coerceAtLeast(0)} 秒无更新，本局回合/动作可能不完整" +
                "（通道仍在，无需重开；设备卡顿或丢帧会自愈）。"
        else -> null
    }

    /** 悬浮球气泡/短提示版（长文案在 Toast/气泡里会被截断）。 */
    fun shortMessage(
        stalled: Boolean,
        predatesProbe: Boolean,
        noTraffic: Boolean,
        protocolSilent: Boolean,
        protocolSilentSeconds: Int,
        error: String?,
        networkChanged: Boolean = false,
    ): String? = when {
        !error.isNullOrBlank() -> "识别异常：${error.take(60)}"
        predatesProbe -> "本局早于识别服务：完全关闭游戏 → 保持识别服务开启 → 重开"
        networkChanged -> "网络已切换，本局识别不可恢复：结束本局 → 完全关闭游戏 → 重开"
        stalled -> "识别停滞：关闭再打开识别服务；仍无数据 → 完全关闭游戏 → 保持识别服务开启 → 重开"
        noTraffic -> "未检测到游戏数据：请先打开游戏；已在对局中需完全关闭游戏后重开"
        protocolSilent -> "识别静默 ${protocolSilentSeconds.coerceAtLeast(30)}s：" +
            "结束本局→完全关闭游戏→保持识别服务开启→重开"
        else -> null
    }
}
