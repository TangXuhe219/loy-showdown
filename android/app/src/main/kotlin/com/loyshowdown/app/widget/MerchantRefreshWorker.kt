package com.loyshowdown.app.widget

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters

/**
 * 远行商人桌面小部件后台刷新 Worker（2026-08-07）。
 *
 * 实际实现效果（规范：远行商人桌面小部件_实施规范_v1.md §7.4）：
 * - 由 MerchantWidgetProvider 手动刷新/周期刷新 enqueue，WorkManager 持久化
 *   保证执行——即使主 App 进程被系统杀死，任务仍会被调度
 * - doWork 流程：
 *   ① 原生 HTTP 拉取 GET /widget/merchant/current（Bearer ticket）
 *   ② 200 → 写共享存储 + 渲染新快照 → Result.success()
 *   ③ 401 → 清本地 ticket + 渲染"请打开 App 刷新" → Result.success()
 *     （返回 success 而非 retry：凭证失效重试无意义，避免无限重试打爆端点）
 *   ④ 网络错误 → 保留缓存 + 状态行"上次刷新 HH:mm" → Result.retry()
 *     （WorkManager 自动退避，最多重试 3 次，由调用方 enqueue 配置兜底）
 *
 * 分层：原生 widget 包，数据层在 MerchantWidgetApi，渲染在 MerchantWidgetProvider。
 */
class MerchantRefreshWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val context = applicationContext
        val result = MerchantWidgetApi.fetchCurrent(context)
        return when (result) {
            is MerchantWidgetApi.FetchResult.Success -> {
                // 渲染新快照（fresh=true 覆盖数据）
                MerchantWidgetProvider.render(context, fresh = true)
                Result.success()
            }
            MerchantWidgetApi.FetchResult.TicketInvalid -> {
                // 凭证失效：清票 + 提示打开 App 重签（非失败，避免无限重试）
                MerchantWidgetApi.clearTicket(context)
                MerchantWidgetProvider.render(context, fresh = false)
                Result.success()
            }
            is MerchantWidgetApi.FetchResult.NetworkError -> {
                // 网络错误：保留缓存 + 显示上次刷新时间；退避重试（最多 3 次）
                MerchantWidgetProvider.render(context, fresh = false)
                if (runAttemptCount >= MAX_RETRY) Result.failure() else Result.retry()
            }
        }
    }

    private companion object {
        /** 网络错误最大重试次数（WorkManager runAttemptCount 从 0 起）。 */
        const val MAX_RETRY = 3
    }
}
