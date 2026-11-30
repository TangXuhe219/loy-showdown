package com.loyshowdown.spectate.core.harvest

import android.util.Log
import com.loyshowdown.spectate.core.a11y.SpectateA11yService
import com.loyshowdown.spectate.core.capture.SlimCaptureService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import java.io.File

/**
 * 羁绊采集执行层（ADR-431 D1）。
 *
 * 只做「按 [RankHarvestPlan] 发手势 / 等响应 / 取快照 / 上传」，不含页面推进决策。
 * 依赖全部复用监控 app 既有原语：
 * - 手势：[SpectateA11yService.tap]
 * - 协议帧与排行响应计数：[SlimCaptureService.exportReplaySnapshot] / `rankResponseCount`
 * - 上传：[RankUploader]
 *
 * 成功判据不是「点完了」，而是**每个分块都上传成功**；未登录/取不到令牌会立刻显式失败
 * （L1-019，禁止静默跳过——主应用 2026-11-29 事故）。
 */
class RankHarvestRunner(
    private val plan: RankHarvestPlan,
    private val uploader: RankUploader,
    private val onProgress: (families: Int) -> Unit = {},
    private val onStatus: (text: String) -> Unit = {},
) {

    sealed interface Result {
        data class Completed(val families: Int, val rounds: Int, val note: String?) : Result
        data class Failed(val reason: String) : Result
    }

    /** 最近一次失败原因（UI 显式展示）。 */
    @Volatile
    var lastError: String? = null
        private set

    private val seen = HashSet<Int>()
    private val failedChunks = LinkedHashSet<String>()

    suspend fun run(scope: CoroutineScope): Result {
        val capture = SlimCaptureService.instance
            ?: return failed("采集未启动（请先授权并启动 VPN 采集）")
        capture.setHarvestMode(true)
        try {
            if (!tap(plan.tabAllPoint(), "tab_all")) throw IllegalStateException("无障碍手势不可用")
            delay(OPEN_TAB_DELAY_MS)
            plan.onTabAllDone()

            while (scope.isActive) {
                when (plan.phase) {
                    RankHarvestPlan.Phase.CELL, RankHarvestPlan.Phase.TAIL -> {
                        val cell = plan.currentCell()
                            ?: return failed("状态机异常：phase=${plan.phase} 无当前格")
                        val got = tapCellOnce(cell, scope)
                        plan.onCellResult(got)
                    }

                    RankHarvestPlan.Phase.ROUND_END -> {
                        val label = "r${plan.round}"
                        val path = snapshot(label)
                        val fresh = if (path.startsWith("/")) {
                            RankFrames.countNewFamilies(File(path), seen)
                        } else {
                            0
                        }
                        upload(path)
                        Log.i(TAG, "round=${plan.round + 1} fresh=$fresh total=${seen.size} path=$path")
                        plan.onRoundSnapshot(fresh)
                        onProgress(seen.size)
                        onStatus("采集中 ${seen.size} 族系")
                    }

                    RankHarvestPlan.Phase.TAIL_END -> {
                        // 尾部可能没有新帧（空族系）：无帧不算失败
                        upload(snapshot("tail"), allowNoFrames = true)
                        plan.onTailSnapshot()
                    }

                    RankHarvestPlan.Phase.FAILED ->
                        return failed(plan.failReason ?: "采集失败")

                    RankHarvestPlan.Phase.ENDED -> break

                    // 防御：正常由 run() 开头调用；万一进来直接推进
                    RankHarvestPlan.Phase.TAB_ALL -> plan.onTabAllDone()
                }
            }

            upload(snapshot("end"), allowNoFrames = true)
            retryFailedChunks()

            lastError?.let { return Result.Failed(it) }
            return Result.Completed(seen.size, plan.round, plan.note)
        } catch (t: Throwable) {
            return failed(t.message ?: t.javaClass.simpleName)
        } finally {
            capture.setHarvestMode(false)
            Log.i(TAG, "采集结束 total=${seen.size} rounds=${plan.round} phase=${plan.phase}")
        }
    }

    /** 单次「开选择器 → 点格子 → 确定 → 等响应」；返回是否收到榜单响应。 */
    private suspend fun tapCellOnce(cell: RankHarvestPlan.Cell, scope: CoroutineScope): Boolean {
        if (!tap(plan.selectorPoint(), "selector")) throw IllegalStateException("无障碍手势不可用")
        delay(OPEN_DELAY_MS)
        val before = SlimCaptureService.instance?.rankResponseCount() ?: -1L
        if (!tap(cell.x to cell.y, "cell_${cell.pos}")) throw IllegalStateException("无障碍手势不可用")
        delay(CELL_DELAY_MS)
        if (!tap(plan.okPoint(), "ok")) throw IllegalStateException("无障碍手势不可用")

        val deadline = System.currentTimeMillis() + RESPONSE_TIMEOUT_MS
        var got = false
        while (System.currentTimeMillis() < deadline) {
            if (!scope.isActive) return false
            delay(RESPONSE_POLL_MS)
            val now = SlimCaptureService.instance?.rankResponseCount() ?: -1L
            if (before >= 0 && now > before) {
                got = true
                break
            }
        }
        if (!got) Log.w(TAG, "cell_${cell.pos} 超时 ${RESPONSE_TIMEOUT_MS}ms 未收到榜单响应")
        // 响应已到 ≠ 画面渲染完（百人榜更慢）：给下一击留沉降
        delay(SETTLE_MS)
        return got
    }

    private fun snapshot(label: String): String {
        val path = SlimCaptureService.instance?.exportReplaySnapshot(label) ?: "ERR:NO_CAPTURE"
        if (!path.startsWith("/")) Log.w(TAG, "快照失败 label=$label -> $path")
        return path
    }

    private suspend fun upload(path: String, allowNoFrames: Boolean = false) {
        if (!path.startsWith("/")) {
            // 尾部/收尾快照「无帧」是正常收尾（帧已被上一块取完），不算失败
            if (allowNoFrames && path.endsWith("NO_FRAMES")) {
                Log.i(TAG, "快照无新帧，跳过上传（正常收尾）")
                return
            }
            lastError = "快照失败：$path"
            onStatus(lastError!!)
            return
        }
        when (val outcome = withContext(Dispatchers.IO) { uploader.upload(File(path)) }) {
            is RankUploader.Outcome.Uploaded -> {
                Log.i(
                    TAG,
                    "upload ok period=${outcome.period} families=${outcome.familyCount} " +
                        "entries=${outcome.entryCount} file=${File(path).name}",
                )
                onStatus("已上传 ${outcome.period}（${outcome.familyCount} 族系）")
            }

            RankUploader.Outcome.NotLoggedIn -> {
                lastError = "未登录，无法上传（采集数据已保留）"
                onStatus(lastError!!)
            }

            is RankUploader.Outcome.Failed -> {
                // 尾部/收尾快照的空块：服务端「无族系」回 400，属正常收尾，不算失败
                if (allowNoFrames && outcome.reason.startsWith("http_400")) {
                    Log.i(TAG, "收尾空块被服务端拒收（正常），跳过")
                    return
                }
                // 4xx（令牌/参数/期次问题）重试无用；只有 5xx/IO 才进补传队列
                if (outcome.retryable) failedChunks += path
                lastError = "上传失败：${outcome.reason}"
                onStatus(lastError!!)
            }
        }
    }

    /** 结尾把失败分块再补一次；仍失败则保留原因（文件留在设备，可下次补传）。 */
    private suspend fun retryFailedChunks() {
        if (failedChunks.isEmpty()) return
        val retry = failedChunks.toList()
        for (path in retry) {
            val outcome = withContext(Dispatchers.IO) { uploader.upload(File(path)) }
            if (outcome is RankUploader.Outcome.Uploaded) {
                failedChunks -= path
                Log.i(TAG, "补传成功 ${File(path).name}")
            }
        }
        if (failedChunks.isNotEmpty()) {
            lastError = "仍有 ${failedChunks.size} 个分块未上传（已保留在设备）"
            onStatus(lastError!!)
        }
    }

    private fun tap(p: Pair<Int, Int>, tag: String): Boolean {
        val ok = SpectateA11yService.tap(p.first.toFloat(), p.second.toFloat())
        if (!ok) Log.w(TAG, "tap($tag) 未被受理（无障碍未就绪）")
        return ok
    }

    private fun failed(reason: String): Result.Failed {
        lastError = reason
        onStatus("采集失败：$reason")
        Log.w(TAG, "采集失败：$reason")
        return Result.Failed(reason)
    }

    private companion object {
        const val TAG = "LoyRankHarvest"

        /** 点「全服」页签后等榜单刷新。 */
        const val OPEN_TAB_DELAY_MS = 1_200L

        /** 点选择器图标 → 弹窗展开（900ms 偶尔没弹出就点格子会误点头像）。 */
        const val OPEN_DELAY_MS = 1_100L

        /** 点格子 → 点确定。 */
        const val CELL_DELAY_MS = 450L

        /** 确定后的渲染沉降。 */
        const val SETTLE_MS = 200L

        /** 单格等榜单响应超时（正常 200~800ms）。 */
        const val RESPONSE_TIMEOUT_MS = 8_000L

        /** 响应轮询间隔。 */
        const val RESPONSE_POLL_MS = 120L
    }
}
