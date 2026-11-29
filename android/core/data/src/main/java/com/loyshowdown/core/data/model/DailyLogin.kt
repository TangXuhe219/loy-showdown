package com.loyshowdown.core.data.model

import com.google.gson.JsonObject

/**
 * 每日登录洛奕币奖励数据模型（对齐 Flutter lib/models/daily_login.dart）。
 *
 * [DailyLoginCoinResult]：POST /social/coins/daily-login 的响应模型
 * （awarded + balance + alreadyClaimed），不可变纯数据模型。
 *
 * 服务端幂等发放：当日首次调用 awarded=5 并更新余额；当日重复调用 awarded=0
 * （不重复发放），客户端据此区分「首次领取（弹提示）」与「今日已领（静默）」。
 *
 * 解析采用 Gson JsonObject 手动解析（与 SharedLineup.kt 风格一致，
 * 复用同包 internal 安全读取辅助函数）。
 * 纯数据模型，不依赖 Drift / Riverpod / UI，无副作用。
 */
data class DailyLoginCoinResult(
    /** 本次实际发放的洛奕币（0 = 当日已领取过，未重复发放）。 */
    val awarded: Int,
    /** 领取后的洛奕币余额。 */
    val balance: Int,
    /** 是否为当日重复领取（awarded == 0 时为 true）。 */
    val alreadyClaimed: Boolean,
) {
    companion object {
        /** 从服务端 JSON 解析（字段与 /social/coins/daily-login 响应对齐，对齐 Flutter fromJson）。 */
        fun fromJson(json: JsonObject): DailyLoginCoinResult = DailyLoginCoinResult(
            awarded = json.getIntOr("awarded", 0),
            balance = json.getIntOr("balance", 0),
            alreadyClaimed = json.getBooleanOr("already_claimed", false),
        )
    }
}
