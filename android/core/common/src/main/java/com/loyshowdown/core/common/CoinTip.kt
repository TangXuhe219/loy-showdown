package com.loyshowdown.core.common

import android.content.Context
import android.widget.Toast

/**
 * 洛奕币统一轻提示（2026-08-25 用户要求：所有获取/消费都弹统一轻提示）。
 *
 * 统一使用 Toast（轻量、悬浮服务上下文可用、不打断操作），文案固定格式：
 * - 获取：[earn] → 「洛奕币 +N」
 * - 消费：[spend] → 「洛奕币 -N」
 * - 余额不足：[insufficient] → 「洛奕币余额不足」
 *
 * 调用方职责：仅在服务端确认到账/扣费成功后调用（数值取自服务端响应，禁止本地臆造）。
 *
 * ✅ 符合 L1-003（UI 仅渲染，不参与业务）、L2-018（提示文案不硬编码令牌无关值）
 */
object CoinTip {

    /** 获取洛奕币轻提示（amount<=0 静默，防当日额度耗尽时打扰）。 */
    fun earn(context: Context, amount: Int) {
        if (amount <= 0) return
        Toast.makeText(context, "洛奕币 +$amount", Toast.LENGTH_SHORT).show()
    }

    /** 消费洛奕币轻提示（amount<=0 静默）。 */
    fun spend(context: Context, amount: Int) {
        if (amount <= 0) return
        Toast.makeText(context, "洛奕币 -$amount", Toast.LENGTH_SHORT).show()
    }

    /** 余额不足提示（禁用浮窗助手等消费场景）。 */
    fun insufficient(context: Context) {
        Toast.makeText(context, "洛奕币余额不足", Toast.LENGTH_SHORT).show()
    }
}
