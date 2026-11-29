package com.loyshowdown.app.notifications

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.widget.RemoteViews
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.loyshowdown.app.R
import com.loyshowdown.core.ui.theme.loyPaletteForIsDark

/**
 * 通知栏卡片渲染（2026-10-26）。
 *
 * 形态：一行紧凑 RemoteViews（左图标 + 标题/状态 + 右侧开关图形），
 * 卡片底色/文字色随开关态变化（关闭=表面色，开启=淡主色）。
 *
 * 通知归属：
 * - VPN 关闭：本类以 [OFF_CARD_ID] 发普通通知（可滑掉）；
 * - VPN 开启：由 [com.loyshowdown.app.capture.ProtocolCaptureVpnService] 以前台服务
 *   通知复用同一套 RemoteViews（同一个 ID 之外的常驻通知），避免多一条重复卡片。
 *
 * 复用：`notification_assistant_card` 是通用一行消息卡壳（标题/正文/尾部槽位），
 * 后续「远行商人」可复用同一布局与 [CardContent.contentIntent]，把尾部开关换成图标/箭头。
 *
 * ✅ L1-007（颜色取 Tokens，不反向硬编码）
 */
object AssistantNotificationCardRenderer {

    /** 通知渠道（通用「通知栏卡片」，后续远行商人可复用）。 */
    const val CHANNEL_ID = "assistant_card"

    /** 悬浮助手通知分组：卡片 + 悬浮球常驻通知同组，通知栏更紧凑。 */
    const val GROUP_KEY = "loy_assistant"

    /** VPN 关闭时的普通卡片通知 ID（与前台服务通知 ID 区分）。 */
    const val OFF_CARD_ID = 0x4C595010

    private const val REQUEST_CODE_TOGGLE = 0x4C595011

    /** 卡片内容（标题/正文/开关态/自定义点击；不传则默认打开助手开关确认窗）。 */
    data class CardContent(
        val title: String,
        val text: String,
        val on: Boolean,
        val contentIntent: PendingIntent? = null,
    )

    /** 创建/更新通知渠道（幂等）。 */
    fun ensureChannel(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            context.getString(R.string.assistant_notification_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = context.getString(R.string.assistant_notification_channel_desc)
            setShowBadge(false)
            setSound(null, null)
            enableVibration(false)
            lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        }
        manager.createNotificationChannel(channel)
    }

    /** VPN 开启态卡片（由协议采集前台服务使用）。 */
    fun buildOnCard(context: Context): Notification = build(
        context = context,
        content = CardContent(
            title = context.getString(R.string.assistant_notification_title),
            text = context.getString(R.string.assistant_notification_on),
            on = true,
        ),
        ongoing = true,
    )

    /** VPN 关闭态卡片（普通通知，可滑掉）。 */
    fun buildOffCard(context: Context, content: CardContent): Notification = build(
        context = context,
        content = content,
        ongoing = false,
    )

    /** 发布/更新关闭态卡片。 */
    fun postOffCard(context: Context, content: CardContent) {
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) return
        runCatching { manager.notify(OFF_CARD_ID, buildOffCard(context, content)) }
    }

    /** 取消关闭态卡片（VPN 开启后由前台服务卡片接管）。 */
    fun cancelOffCard(context: Context) {
        runCatching { NotificationManagerCompat.from(context).cancel(OFF_CARD_ID) }
    }

    private fun build(
        context: Context,
        content: CardContent,
        ongoing: Boolean,
    ): Notification {
        ensureChannel(context)
        val palette = palette(context)
        val views = RemoteViews(context.packageName, R.layout.notification_assistant_card).apply {
            setTextViewText(R.id.notif_card_title, content.title)
            setTextViewText(R.id.notif_card_text, content.text)
            // setTextColor 直调方法 API 31+；统一走 setInt 兼容 minSdk 26。
            setInt(R.id.notif_card_title, "setTextColor", palette.textPrimary)
            setInt(R.id.notif_card_text, "setTextColor", palette.textTertiary)
            setInt(
                R.id.notif_card_root,
                "setBackgroundColor",
                if (content.on) palette.backgroundOn else palette.backgroundOff,
            )
            setInt(R.id.notif_card_icon, "setColorFilter", palette.icon)
            setImageViewBitmap(
                R.id.notif_card_switch,
                switchBitmap(context, content.on, palette),
            )
            val intent = content.contentIntent ?: togglePendingIntent(context)
            setOnClickPendingIntent(R.id.notif_card_root, intent)
            setOnClickPendingIntent(R.id.notif_card_switch, intent)
        }
        return NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(palette.accent)
            .setContentTitle(content.title)
            .setContentText(content.text)
            .setCustomContentView(views)
            .setCustomBigContentView(views)
            .setContentIntent(content.contentIntent ?: togglePendingIntent(context))
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(
                if (ongoing) NotificationCompat.CATEGORY_SERVICE
                else NotificationCompat.CATEGORY_STATUS,
            )
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setOngoing(ongoing)
            .setAutoCancel(false)
            .setGroup(GROUP_KEY)
            .build()
    }

    private fun togglePendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, AssistantVpnToggleActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        return PendingIntent.getActivity(
            context,
            REQUEST_CODE_TOGGLE,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /** 生成开关图形（轨道 + 圆点；避免 RemoteViews 不支持真实 Switch）。 */
    private fun switchBitmap(context: Context, on: Boolean, palette: Palette): Bitmap {
        val density = context.resources.displayMetrics.density
        val width = (44f * density).toInt().coerceAtLeast(1)
        val height = (24f * density).toInt().coerceAtLeast(1)
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val radius = height / 2f
        val track = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = if (on) palette.switchOn else palette.switchOff
        }
        canvas.drawRoundRect(
            RectF(0f, 0f, width.toFloat(), height.toFloat()),
            radius,
            radius,
            track,
        )
        val knobRadius = radius - 2f * density
        val knobX = if (on) width - radius else radius
        val knob = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = palette.switchKnob
        }
        canvas.drawCircle(knobX, radius, knobRadius, knob)
        return bitmap
    }

    /** 通知卡片配色（跟随系统深浅色，取主题调色板同名字段；原生渲染无组合环境）。 */
    private data class Palette(
        val backgroundOff: Int,
        val backgroundOn: Int,
        val textPrimary: Int,
        val textTertiary: Int,
        val icon: Int,
        val accent: Int,
        val switchOn: Int,
        val switchOff: Int,
        val switchKnob: Int,
    )

    private fun palette(context: Context): Palette {
        val dark = (context.resources.configuration.uiMode and
            Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        // 原生 View 渲染（无 Compose 组合上下文）→ 用 loyPaletteForIsDark 取同名字段，
        // 深浅两档一次取全（原 Colors / ColorsDark 双分支合并，等价）。
        val p = loyPaletteForIsDark(dark)
        return Palette(
            backgroundOff = p.surface.toArgb(),
            backgroundOn = p.primarySoft.toArgb(),
            textPrimary = p.textPrimary.toArgb(),
            textTertiary = p.textTertiary.toArgb(),
            icon = p.primary.toArgb(),
            accent = p.primary.toArgb(),
            switchOn = p.primary.toArgb(),
            switchOff = p.divider.toArgb(),
            switchKnob = Color.White.toArgb(),
        )
    }
}
