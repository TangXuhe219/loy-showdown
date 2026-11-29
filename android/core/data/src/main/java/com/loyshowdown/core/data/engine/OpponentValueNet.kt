package com.loyshowdown.core.data.engine

import android.content.Context
import android.util.Log
import uniffi.loy_showdown_ffi.advisorCellNetLoad
import uniffi.loy_showdown_ffi.advisorLeafNetLoad
import uniffi.loy_showdown_ffi.opponentValueNetClear
import uniffi.loy_showdown_ffi.opponentValueNetLoad
import uniffi.loy_showdown_ffi.opponentValueNetLoaded
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

/**
 * ADR-179：对局价值网安装与加载（两资产岗位分离，ADR-175）。
 *
 * 实际实现效果：
 * - [ensureLoaded] 每进程首次调用把 APK 内两个 ONNX 拷到 `filesDir/models/`
 *   （assets 压缩资源无真实路径，Rust 需真实文件路径，同 PetRepository.ensureSeedDb
 *   惯例；每进程覆盖一次 = 与 APK 版本恒同步）并挂载：
 *   ① `value_net_v2_3008.onnx`（omniscient）→ **AI 对手（side 1）MCTS 叶评估**
 *      （对弈闸配对 p=0.0003 边）；
 *   ② `value_net_v2_3008_observed.onnx`（**observed 口径**）→ **军师五区块 nash
 *      覆盖层格子估值**（红线合规：曝光快照驱动哨兵滤镜，features_observed 同源）；
 * - 任一失败不抛出（各自回退旧行为：AI 纯 rollout 叶 / 军师 rollout 格子），
 *   允许下次调用重试；二者独立成败。
 * - [clear] 卸载对手网（军师网随进程生命周期，提供 isLoaded 查询）。
 */
object OpponentValueNet {
    private const val TAG = "OpponentValueNet"
    private const val DIR_NAME = "models"
    private const val OPPONENT_FILE = "value_net_v2_3008.onnx"
    private const val ADVISOR_CELL_FILE = "value_net_v2_3008_observed_cell.onnx"
    private const val ADVISOR_LEAF_FILE = "value_net_v2_3008_observed.onnx"

    private val attempted = AtomicBoolean(false)

    /** 确保两张价值网已挂载（每进程一次；失败允许后续调用重试）。返回对手网是否已挂载。 */
    fun ensureLoaded(context: Context): Boolean {
        if (opponentValueNetLoaded()) return true
        if (!attempted.compareAndSet(false, true)) return opponentValueNetLoaded()
        val dir = File(context.applicationContext.filesDir, DIR_NAME).apply { mkdirs() }
        var opponentOk = false
        try {
            val target = copyAsset(context, dir, OPPONENT_FILE)
            opponentOk = opponentValueNetLoad(target.absolutePath)
            if (opponentOk) {
                Log.i(TAG, "对手价值网已挂载: ${target.absolutePath}")
            } else {
                Log.w(TAG, "对手价值网加载被拒；AI 回退 rollout 叶评估")
            }
        } catch (e: Exception) {
            Log.w(TAG, "对手价值网挂载失败（AI 回退 rollout）: $e")
        }
        // ADR-179 A+B：军师两岗两网独立成败（格子岗 cell-net 治换人虚高；叶岗 student
        // 治随机 rollout artifact；失败 = 各岗回退旧行为，不阻塞）。
        for ((file, label, loader) in listOf(
            Triple(ADVISOR_CELL_FILE, "军师格子网(cell)", ::advisorCellNetLoad),
            Triple(ADVISOR_LEAF_FILE, "军师叶网(student)", ::advisorLeafNetLoad),
        )) {
            try {
                val target = copyAsset(context, dir, file)
                if (loader(target.absolutePath)) {
                    Log.i(TAG, "$label 已挂载: ${target.absolutePath}")
                } else {
                    Log.w(TAG, "$label 加载被拒；该岗回退旧行为")
                }
            } catch (e: Exception) {
                Log.w(TAG, "$label 挂载失败（该岗回退旧行为）: $e")
            }
        }
        if (!opponentOk) attempted.set(false) // 对手网失败允许下次重试（军师网幂等覆盖）
        return opponentOk
    }

    private fun copyAsset(context: Context, dir: File, name: String): File {
        val target = File(dir, name)
        context.applicationContext.assets.open("$DIR_NAME/$name").use { input ->
            target.outputStream().use { output -> input.copyTo(output) }
        }
        return target
    }

    /** 卸载对手价值网（对局 AI 回退纯 rollout 叶评估）。 */
    fun clear() {
        try {
            opponentValueNetClear()
        } catch (e: Exception) {
            Log.w(TAG, "对手价值网卸载失败: $e")
        }
        attempted.set(false)
    }

    /** 当前是否已挂载（供 UI 呈现 AI 增强状态）。 */
    fun isLoaded(): Boolean = try {
        opponentValueNetLoaded()
    } catch (e: Exception) {
        false
    }
}
