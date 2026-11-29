package com.loyshowdown.app.capture

import org.json.JSONArray

/**
 * `battle_replay/v1` meta 的**对局类型标签**（ADR-414 AD-4 / ADR-409 AD-3 · 欠账清单 B65 落地）。
 *
 * 判据（与 ADR-409 AD-2 `battle_kind` 同表，**正交两维**）：
 * - `mode` 单源 = 结算块 `battleConfId`（`0x132c f1.f7`）：
 *   `340005` = 天梯排位（含低段 AI 填充局——`realPve=1` 仍是排位）／
 *   `307001` = 好友对战（非排位 PVP）／其他 id = PVE／**缺 = `unknown`（不猜）**。
 * - `view` 单源 = 既有身份判定结果（Rust `protocol_judge_identity` 的 `mode`，含角标裁决回写），
 *   本层不重算；`participate` / `spectate` 原样透传，其余（空串 / `unknown` / 未判定）= `unknown`。
 *
 * 口径纪律（L1-019）：
 * - **缺来源写 `unknown`，禁止冒充**——不拿 `realPvp` / `matched` / `matchKind` 替代 `battleConfId`；
 * - 「其他 id ⇒ pve」是 ADR-409 AD-2 已登记的**近似债 DBT-PROTO-082**（新 PVP 模式会错标），
 *   收敛路径在服务端 conf 表落地后改查表；本端跟随该口径，不另立一套。
 * - 本对象只产出**标签字符串**，不解析帧、不写盘（写盘在 `persistBattleReplay`）。
 *
 * 与 Rust `spectate_corpus::mode` 的关系：同一张映射表的**客户端消费副本**——Rust 侧未通过
 * FFI 暴露 `battle_kind` 派生函数（本批不改 core），故此处按 ADR-409 表逐值镜像；
 * 服务端入库仍以自己那份判定为准，本标签只作**客户端语料自描述**，不参与聚合判权。
 *
 * ✅ 符合 L1-016（映射表单一出处 ADR-409 AD-2）、L1-019（缺 = unknown、近似显性登记）
 */
internal object BattleReplayMeta {

    /** 天梯排位（含低段 AI 填充局）：`battleConfId` 实测值。 */
    private const val CONF_LADDER = 340_005L

    /** 好友对战（非排位 PVP）：`battleConfId` 实测值。 */
    private const val CONF_FRIEND = 307_001L

    const val MODE_LADDER = "ladder"
    const val MODE_FRIEND = "friend"
    const val MODE_PVE = "pve"
    const val MODE_UNKNOWN = "unknown"

    const val VIEW_PARTICIPATE = "participate"
    const val VIEW_SPECTATE = "spectate"
    const val VIEW_UNKNOWN = "unknown"

    /**
     * `battleConfId` → `battle_mode`。
     *
     * @param confId 结算块原始 id；`null` = 本局无结算块 / 字段缺失（**不猜**）
     */
    fun modeOfConfId(confId: Long?): String = when (confId) {
        null -> MODE_UNKNOWN
        CONF_LADDER -> MODE_LADDER
        CONF_FRIEND -> MODE_FRIEND
        // 其他 id ⇒ pve（ADR-409 AD-2；近似债 DBT-PROTO-082，新 PVP 模式会错标）。
        else -> MODE_PVE
    }

    /**
     * `protocol_settle_json()` 原文 → `battle_mode`（取**最新一条**记录的结算块）。
     *
     * 入参 = FFI `protocolSettleJson` 的数组串（有界最近 4 局）；空串 / 解析失败 = unknown。
     */
    fun modeOfSettleJson(settleJson: String): String = modeOfConfId(latestBattleConfId(settleJson))

    /**
     * 既有身份判定结果 → `battle_view`。
     *
     * @param judgeMode `ProtocolCaptureProbe.State.viewMode`（`participate` / `spectate` /
     *   `unknown` / 空串）；`unknown` 与空串都**如实**记为 `unknown`
     */
    fun viewOf(judgeMode: String): String = when (judgeMode) {
        VIEW_PARTICIPATE -> VIEW_PARTICIPATE
        VIEW_SPECTATE -> VIEW_SPECTATE
        else -> VIEW_UNKNOWN
    }

    /**
     * 取最新一条结算记录的 `settle.battleConfId`（无 = null）。
     *
     * `optLong` 对 JSON `null` 返回 0，会把「字段缺失」误读成「id=0」⇒ 显式判空（L1-019）。
     */
    internal fun latestBattleConfId(settleJson: String): Long? {
        if (settleJson.isBlank()) return null
        val array = runCatching { JSONArray(settleJson) }.getOrNull() ?: return null
        if (array.length() == 0) return null
        val settle = array.optJSONObject(array.length() - 1)?.optJSONObject("settle") ?: return null
        if (!settle.has("battleConfId") || settle.isNull("battleConfId")) return null
        return settle.optLong("battleConfId").takeIf { it > 0L }
    }
}
