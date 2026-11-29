package com.loyshowdown.app.web

import android.content.Context
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.widget.CompoundButton
import android.widget.LinearLayout
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import androidx.compose.ui.graphics.toArgb
import com.loyshowdown.app.R
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 首页「悬浮助手」原生卡（2026-11-27 · 用户拍板 B：原生孤岛；同日二次反馈后改卡片形态）。
 *
 * 为什么是原生：Android 强调离线可用，但薄壳首页是打包/远程 web —— web 版本落后
 * 就会把开关「变回网页版入口」。助手开关与权限入口属于**平台能力**，必须在 APK 内
 * 自带、离线可用、不随 web 版本漂移（ADR-385 §6.8 永久原生边界的延伸）。
 *
 * 形态（2026-11-27 用户反馈「顶部通栏太突兀，应该在页面内部」）：
 * - 视觉上按**页面内容卡片**渲染：圆角 + 左右/上下留白 + 表面色 + 1dp 描边，
 *   与首页文章/对局卡同风格（令牌取 `Tokens.Colors.Surface` / `Radius.Card` / `Divider`）；
 * - **无内测资格整卡不渲染**（用户 2026-11-25 口径「没有资格的要权限检查看什么」的延伸：
 *   没有资格就不该占首屏），普通用户零打扰；
 * - 技术仍是原生（离线/不漂移不变），只是外观融入内容流。
 *
 * 口径（与 HostBridgeV1 同一实现，禁止双份逻辑）：
 * - 开/关都走 [HostBridgeV1.setAssistantEnabledNative]（门禁 CapabilityGate fail-closed）；
 * - 状态显示与 `assistantStatus` 同源（running / vpnRunning / powerIntent / capabilityAllowed）；
 * - 权限入口由壳层提供（系统设置跳转），不依赖 web 路由。
 */
class AssistantHomeBar(
    context: Context,
    private val bridge: HostBridgeV1,
    private val dark: Boolean,
) : LinearLayout(context) {

    private val statusView: TextView
    private val permsView: TextView
    private val toggle: Switch
    private var suppress = false

    /** 点「权限」：由壳层弹原生权限清单（离线可用）。 */
    var onPermissions: (() -> Unit)? = null

    private val surfaceColor =
        (if (dark) Tokens.ColorsDark.Surface else Tokens.Colors.Surface).toArgb()
    private val dividerColor =
        (if (dark) Tokens.ColorsDark.Divider else Tokens.Colors.Divider).toArgb()
    private val textPrimary =
        (if (dark) Tokens.ColorsDark.TextPrimary else Tokens.Colors.TextPrimary).toArgb()
    private val textSecondary =
        (if (dark) Tokens.ColorsDark.TextSecondary else Tokens.Colors.TextSecondary).toArgb()
    private val linkColor =
        (if (dark) Tokens.ColorsDark.Primary else Tokens.Colors.Primary).toArgb()

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(16), dp(12), dp(12), dp(12))
        // 卡片形态（2026-11-27 用户反馈：顶部通栏太突兀）——圆角/表面色/描边全部取令牌，
        // 与首页内容卡同风格（L1-007/008：禁止硬编码视觉值）。
        background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(if (dark) Tokens.Radius.Xl.value.toInt() else Tokens.Radius.Card.value.toInt()).toFloat()
            setColor(surfaceColor)
            setStroke(dp(1), dividerColor)
        }

        val column = LinearLayout(context).apply {
            orientation = VERTICAL
            layoutParams = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
        }
        column.addView(
            TextView(context).apply {
                setText(R.string.assistant_home_title)
                setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 13f)
                setTextColor(textPrimary)
                typeface = Typeface.DEFAULT_BOLD
            },
        )
        statusView = TextView(context).apply {
            setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 11f)
            setTextColor(textSecondary)
        }
        column.addView(statusView)
        addView(column)

        permsView = TextView(context).apply {
            setText(R.string.assistant_home_permission)
            setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 12f)
            setPadding(dp(10), dp(6), dp(10), dp(6))
            setTextColor(linkColor)
            isClickable = true
            setOnClickListener { onPermissions?.invoke() }
        }
        addView(permsView)

        toggle = Switch(context).apply {
            layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
            setPadding(dp(4), 0, 0, 0)
            setOnCheckedChangeListener(CompoundButton.OnCheckedChangeListener { _, checked ->
                if (suppress) return@OnCheckedChangeListener
                val (accepted, message) = bridge.setAssistantEnabledNative(checked)
                if (!accepted) {
                    Toast.makeText(context, message ?: "", Toast.LENGTH_SHORT).show()
                    refresh()
                    return@OnCheckedChangeListener
                }
                // 启停是异步的（先采集后球 / 关闭有 0.4–1.5s 尾巴）⇒ 两次回读收敛状态
                postDelayed({ refresh() }, 900)
                postDelayed({ refresh() }, 2500)
            })
        }
        addView(toggle)

        refresh()
    }

    /** 从原生状态面刷新（与桥 `assistantStatus` 同源）。 */
    fun refresh() {
        val status = runCatching { bridge.assistantStatusJson() }.getOrNull() ?: return
        val beta = status.optBoolean("capabilityAllowed", false)
        val running = status.optBoolean("running", false)
        val vpn = status.optBoolean("vpnRunning", false)
        val power = status.optBoolean("powerIntent", false)

        suppress = true
        toggle.isChecked = running || power
        suppress = false
        toggle.isEnabled = beta
        // 用户 2026-11-25 纠偏：「没有资格的要权限检查看什么？」⇒ 无资格不渲染权限入口
        // （ADR-406 §4）。有资格但未授权时，点权限可跳系统设置逐项开。
        permsView.visibility = if (beta) View.VISIBLE else View.GONE

        statusView.text = when {
            !beta -> context.getString(R.string.assistant_home_status_no_beta)
            running && vpn -> context.getString(R.string.assistant_home_status_running)
            running && !vpn -> context.getString(R.string.assistant_home_status_ball_only)
            // 2026-11-27 实机首验：`!running && vpn` 有两种语义，必须按意图位分开——
            // ①关开关后残留（power=false）= 「采集已停，VPN 正在断开」；
            // ②只授权了 VPN 但球没起（power=true）= 采集确实在跑，旧实现同样显示
            //   「采集已停」与实际相反（实测采集 packets 持续增长）。
            !running && vpn && !power -> context.getString(R.string.assistant_home_status_vpn_leak)
            !running && vpn && power -> context.getString(R.string.assistant_home_status_capture_only)
            // 缺悬浮窗/VPN 授权时服务会异步失败，旧实现落到 else 显示「未开启」，
            // 与绿色开关（powerIntent=开）矛盾且不说明原因（L1-019）。
            power -> context.getString(R.string.assistant_home_status_not_running)
            else -> context.getString(R.string.assistant_home_status_idle)
        }
        // 无内测资格整卡不显示（用户 2026-11-27 反馈：不该占首屏）；有资格才进内容流。
        visibility = if (beta) View.VISIBLE else View.GONE
    }

    private fun dp(v: Int): Int =
        (v * resources.displayMetrics.density + 0.5f).toInt()
}
