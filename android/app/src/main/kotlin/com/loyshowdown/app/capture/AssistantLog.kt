package com.loyshowdown.app.capture

import android.content.Context
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 悬浮助手**持久化日志**（2026-11-08 事故后补）。
 *
 * ## 为什么必须有
 *
 * 采集一旦起来就会建立 VPN，而 adb（Tailscale）随之断开——**实时 logcat 拿不到**。
 * 之前只能靠 logcat 环形缓冲（实测 14 分钟就被系统噪声冲掉），
 * 结果每次"打完一局回来看日志"都落空，只能猜。
 *
 * 本对象把关键事件同步落盘（`filesDir/logs/`，两个 1MB 文件轮转），
 * 事后用 `adb shell run-as com.loyshowdown.app cat files/logs/assistant.log` 即可取证——
 * 不依赖 logcat、不依赖进程存活。
 *
 * ## 纪律
 *
 * - **只记事件与计数**，不记游戏内容/账号/密钥（隐私边界，与"不上传画面"一致）；
 * - 同步 append 只在低频事件（启动/停止/密钥/每 5 秒摘要）上调用，**不在热路径**；
 * - 写失败静默（日志不能反过来影响功能）。
 */
object AssistantLog {

    private const val MAX_BYTES = 1L * 1024 * 1024
    private const val FILE_NAME = "assistant.log"
    private const val FILE_OLD = "assistant.1.log"

    private val fmt = SimpleDateFormat("MM-dd HH:mm:ss.SSS", Locale.US)

    @Volatile
    private var dir: File? = null

    /** 服务/探针启动时绑定目录（幂等）。 */
    fun bind(context: Context) {
        if (dir != null) return
        dir = File(context.applicationContext.filesDir, "logs").also {
            runCatching { it.mkdirs() }
        }
    }

    /** 落一条事件。`tag` 建议固定几个（START/CAP/STOP/KEY/STATE），便于抓取时过滤。 */
    fun event(tag: String, message: String) {
        val d = dir ?: return
        val line = "${fmt.format(Date())} [$tag] $message\n"
        runCatching {
            val f = File(d, FILE_NAME)
            if (f.length() > MAX_BYTES) {
                val old = File(d, FILE_OLD)
                runCatching { old.delete() }
                runCatching { f.renameTo(old) }
            }
            f.appendText(line)
        }
    }

    /** 供诊断页/反馈直接读取（返回当前与上一份日志的拼接，最多约 2MB）。 */
    fun readAll(): String {
        val d = dir ?: return ""
        val old = runCatching { File(d, FILE_OLD).takeIf { it.exists() }?.readText() }.getOrNull()
        val cur = runCatching { File(d, FILE_NAME).takeIf { it.exists() }?.readText() }.getOrNull()
        return buildString {
            old?.let { append(it) }
            cur?.let { append(it) }
        }
    }
}
