package com.loyshowdown.app.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.RemoteViews
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequest
import androidx.work.WorkManager
import com.loyshowdown.app.MainActivity
import com.loyshowdown.app.R
import org.json.JSONObject

/**
 * 远行商人桌面小部件 Provider（2026-08-07）。
 *
 * 实际实现效果（规范：远行商人桌面小部件_实施规范_v1.md §7）：
 * - onUpdate：系统周期刷新（updatePeriodMillis=30 分钟）→ 渲染共享缓存快照，
 *   随后交给 Worker 后台拉取最新数据（新鲜度短路，非每次请求）
 * - onReceive：拦截手动刷新广播 ACTION_MANUAL_REFRESH（刷新按钮 PendingIntent）：
 *   ① 5 分钟防抖（重复点击直接忽略）
 *   ② 30 分钟数据新鲜度短路（缓存足够新 → 直接渲染不发请求）
 *   ③ enqueue MerchantRefreshWorker 后台拉取——进程被系统杀死也能由 WorkManager
 *     持久化保证执行，独立刷新不依赖主 App 前台/后台
 * - 点击主区域 → PendingIntent 拉起 MainActivity（深链到商人页）
 * - exported=false：仅接受系统广播 + 本应用显式 PendingIntent
 *
 * 分层：原生 widget 包，仅负责广播接收与 RemoteViews 渲染，数据层在 MerchantWidgetApi。
 */
class MerchantWidgetProvider : AppWidgetProvider() {

    companion object {
        /** 手动刷新广播 Action（刷新按钮 PendingIntent 触发）。 */
        const val ACTION_MANUAL_REFRESH = "com.loyshowdown.app.widget.MANUAL_REFRESH"

        /** 手动刷新防抖时间戳键（毫秒，存于 FlutterSharedPreferences）。 */
        private const val KEY_LAST_MANUAL = "merchant_widget_last_manual_ts"

        /** 工作名（ExistingWorkPolicy.KEEP 防并发重复拉取）。 */
        private const val WORK_NAME = "merchant_widget_refresh"

        private fun componentName(context: Context) =
            ComponentName(context, MerchantWidgetProvider::class.java)

        /**
         * 渲染共享缓存快照到全部小部件实例（入口统一走此方法）。
         *
         * [fresh] 为 true 时覆盖渲染新数据；为 false 时保留旧数据仅更新
         * 状态行（刷新中 / 上次刷新时间）——避免刷新失败时商品列表闪空。
         */
        fun render(context: Context, fresh: Boolean) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(componentName(context))
            if (ids.isEmpty()) return

            val snapshotRaw = MerchantWidgetApi.readSnapshotJson(context)
            val hasSnapshot = snapshotRaw != null && snapshotRaw.isNotBlank()
            val snapshot = if (hasSnapshot) JSONObject(snapshotRaw) else null

            val views = RemoteViews(context.packageName, R.layout.widget_merchant)
            if (fresh && snapshot != null) {
                renderSnapshot(views, snapshot)
            } else if (snapshot != null) {
                // 保留缓存数据 + 追加状态行
                renderSnapshot(views, snapshot)
                setStatusLine(views, context, isRefreshing = true)
            } else {
                // 无任何缓存 → 引导提示
                views.setTextViewText(R.id.tv_title, "远行商人")
                views.setViewVisibility(R.id.tv_goods_1, View.GONE)
                views.setViewVisibility(R.id.tv_goods_2, View.GONE)
                views.setViewVisibility(R.id.tv_goods_3, View.GONE)
                views.setTextViewText(R.id.tv_status, "数据准备中，请打开 App")
                views.setViewVisibility(R.id.tv_status, View.VISIBLE)
            }

            // 刷新按钮：PendingIntent 广播（防抖由 onReceive 处理）
            val refreshIntent = Intent(context, MerchantWidgetProvider::class.java)
                .setAction(ACTION_MANUAL_REFRESH)
            val refreshPi = PendingIntent.getBroadcast(
                context,
                0,
                refreshIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            views.setOnClickPendingIntent(R.id.btn_refresh, refreshPi)

            // 主区域：点击拉起 App 商人页
            val openIntent = Intent(context, MainActivity::class.java).apply {
                action = Intent.ACTION_MAIN
                addCategory(Intent.CATEGORY_LAUNCHER)
                putExtra("open_merchant", true)
            }
            val openPi = PendingIntent.getActivity(
                context,
                1,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            views.setOnClickPendingIntent(R.id.widget_root, openPi)

            manager.updateAppWidget(ids, views)
        }

        /** 把快照字段渲染进 RemoteViews（标题/轮次/商品 3 行/状态行）。 */
        private fun renderSnapshot(views: RemoteViews, snapshot: JSONObject) {
            val round = MerchantWidgetApi.int(snapshot, "round", 0)
            val closed = snapshot.optBoolean("closed", false) || round == 0
            val remaining = MerchantWidgetApi.int(snapshot, "remaining_seconds", 0)
            val goodsNames = MerchantWidgetApi.goodsNames(snapshot, max = 3)

            views.setTextViewText(R.id.tv_title, if (closed) "远行商人 · 休息中" else "远行商人 · 第${round}轮")
            views.setTextViewText(R.id.tv_status, if (closed) "商人休息中，08:00 开业" else remainingLabel(remaining))

            val goodsViews = listOf(R.id.tv_goods_1, R.id.tv_goods_2, R.id.tv_goods_3)
            for (i in goodsViews.indices) {
                if (i < goodsNames.size) {
                    views.setTextViewText(goodsViews[i], goodsNames[i])
                    views.setViewVisibility(goodsViews[i], View.VISIBLE)
                } else {
                    views.setViewVisibility(goodsViews[i], View.GONE)
                }
            }
        }

        /** 状态行文案：剩余时间（HH小时MM分）。 */
        private fun remainingLabel(seconds: Int): String {
            val h = seconds / 3600
            val m = (seconds % 3600) / 60
            return if (h > 0) "剩余 ${h}小时${m}分" else "剩余 ${m}分"
        }

        /** 追加状态行（不覆盖商品数据）。 */
        private fun setStatusLine(views: RemoteViews, context: Context, isRefreshing: Boolean) {
            views.setTextViewText(
                R.id.tv_status,
                if (isRefreshing) "刷新中…" else "上次刷新 ${lastTime(context)}",
            )
        }

        /** 上次成功刷新时间（HH:mm）。 */
        private fun lastTime(context: Context): String {
            val ts = MerchantWidgetApi.lastSuccessTs(context)
            if (ts <= 0) return "--:--"
            val cal = java.util.Calendar.getInstance()
            cal.timeInMillis = ts
            return String.format("%02d:%02d", cal.get(java.util.Calendar.HOUR_OF_DAY), cal.get(java.util.Calendar.MINUTE))
        }
    }

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        // 系统周期刷新：先用缓存渲染（立即有内容），再后台拉取最新
        render(context, fresh = true)
        enqueueRefresh(context, isManual = false)
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == ACTION_MANUAL_REFRESH) {
            handleManualRefresh(context)
            return
        }
        super.onReceive(context, intent)
    }

    /** 手动刷新：防抖 → 新鲜度短路 → 渲染旧数据 + Worker 后台拉取。 */
    private fun handleManualRefresh(context: Context) {
        val now = System.currentTimeMillis()
        val prefs = context.getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE)

        // ① 5 分钟防抖：重复点击直接忽略（打爆服务端端点）
        val lastManual = prefs.getLong(KEY_LAST_MANUAL, 0L)
        if (now - lastManual < MerchantWidgetApi.MANUAL_DEBOUNCE_MS) {
            return
        }
        prefs.edit().putLong(KEY_LAST_MANUAL, now).apply()

        // ② 30 分钟新鲜度短路：缓存足够新 → 直接渲染，不发请求
        val lastSuccess = MerchantWidgetApi.lastSuccessTs(context)
        if (lastSuccess > 0 && now - lastSuccess < MerchantWidgetApi.FRESHNESS_MS) {
            render(context, fresh = true)
            return
        }

        // ③ 渲染旧数据（状态行显示"刷新中"）+ Worker 后台拉取
        render(context, fresh = false)
        enqueueRefresh(context, isManual = true)
    }

    /** 入队后台刷新（KEEP：已排队则跳过，防并发重复拉取）。 */
    private fun enqueueRefresh(context: Context, isManual: Boolean) {
        val request = OneTimeWorkRequest.Builder(MerchantRefreshWorker::class.java).build()
        WorkManager.getInstance(context).enqueueUniqueWork(
            WORK_NAME,
            ExistingWorkPolicy.KEEP,
            request,
        )
    }
}
