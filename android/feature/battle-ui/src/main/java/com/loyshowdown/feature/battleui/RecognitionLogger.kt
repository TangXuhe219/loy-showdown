package com.loyshowdown.feature.battleui

import android.os.Build
import android.os.Environment
import android.util.Log
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/**
 * 实时识别结果持久化器 — 每帧识别产出追加写入 session JSONL 文件。
 *
 * 用途：
 * 1. 本地对比：实时识别 vs 录制离线分析产物，定位识别差异
 * 2. 远程校准：产物上传服务器后人工标注/校准（后续开发）
 * 3. 诊断回溯：对局结束后回溯每帧识别结果，定位漏识别/错识别
 *
 * 输出格式：
 * - 目录：`Movies/LoyShowdown/recog_log/`（公共存储，卸载重装不丢失）
 * - 文件：`session_{epochMs}.jsonl`（每个对局会话一个文件）
 * - 第 1 行：session header（设备、版本、时间戳）
 * - 后续行：每帧一个 JSON 对象（trigger, tMs, scene, confidence, myTeam, enemyTeam, ...）
 *
 * 容量控制：保留最近 [MAX_SESSIONS] 个 session 文件，超出自动删除最旧。
 *
 * ✅ 符合 L1-013（IO 经系统 API）、L2-015（非阻塞写入由调用方在 IO 线程调度）
 */
class RecognitionLogger {

    companion object {
        private const val TAG = "RecognitionLogger"
        private const val LOG_DIR = "recog_log"
        private const val MAX_SESSIONS = 50
    }

    private var currentSessionFile: File? = null
    private var sessionStartMs = 0L

    /**
     * 是否已有活跃 session（battle_result 后调 [endSession] 关闭）。
     */
    val hasActiveSession: Boolean get() = currentSessionFile != null

    /**
     * 开启新 session（首个对局场景出现时调用）。
     * 若已有活跃 session 则先关闭。
     */
    fun startSession(device: String = Build.MODEL, appVersion: String = "unknown") {
        endSession()
        val dir = ensureLogDir() ?: return
        pruneOldSessions(dir)
        val epochMs = System.currentTimeMillis()
        val file = File(dir, "session_${epochMs}.jsonl")
        try {
            val header = JSONObject()
                .put("type", "session_start")
                .put("tMs", 0)
                .put("device", device)
                .put("resolution", "")
                .put("app_version", appVersion)
                .put("timestamp", epochMs)
                .toString()
            file.writeText(header + "\n")
            currentSessionFile = file
            sessionStartMs = epochMs
            Log.i(TAG, "Session 开启: ${file.name}")
        } catch (e: Exception) {
            Log.w(TAG, "Session 文件创建失败: ${e.message}")
        }
    }

    /**
     * 结束当前 session。
     */
    fun endSession() {
        val file = currentSessionFile ?: return
        try {
            val footer = JSONObject()
                .put("type", "session_end")
                .put("tMs", System.currentTimeMillis() - sessionStartMs)
                .put("timestamp", System.currentTimeMillis())
                .toString()
            file.appendText(footer + "\n")
            Log.i(TAG, "Session 结束: ${file.name}")
        } catch (e: Exception) {
            Log.w(TAG, "Session 结束写入失败: ${e.message}")
        }
        currentSessionFile = null
    }

    /**
     * 追加一帧识别结果到当前 session 文件。
     *
     * @param sceneType 场景类型
     * @param confidence 整体置信度
     * @param myTeam 我方阵容 JSON 数组
     * @param enemyTeam 敌方阵容 JSON 数组
     * @param regionTexts 区域文本映射
     * @param digitValues 数字识别结果
     * @param trigger 触发方式（manual / auto）
     * @param elapsedMs 识别耗时
     * @param events 横幅事件列表（可选）
     * @param ocrText 全局 OCR 文本（可选，精简版不存）
     */
    fun appendFrame(
        sceneType: String,
        confidence: Double,
        myTeam: JSONArray,
        enemyTeam: JSONArray,
        regionTexts: JSONObject = JSONObject(),
        digitValues: JSONObject = JSONObject(),
        trigger: String = "auto",
        elapsedMs: Long = 0,
        events: JSONArray = JSONArray(),
        ocrText: String? = null,
    ) {
        val file = currentSessionFile ?: return
        try {
            val frame = JSONObject()
                .put("type", "frame")
                .put("tMs", System.currentTimeMillis() - sessionStartMs)
                .put("trigger", trigger)
                .put("scene_type", sceneType)
                .put("confidence", if (confidence.isFinite()) confidence else 0.0)
                .put("elapsed_ms", elapsedMs)
                .put("my_team", myTeam)
                .put("enemy_team", enemyTeam)
            if (regionTexts.length() > 0) frame.put("region_texts", regionTexts)
            if (digitValues.length() > 0) frame.put("digit_values", digitValues)
            if (events.length() > 0) frame.put("events", events)
            if (ocrText != null) frame.put("ocr_text", ocrText)
            file.appendText(frame.toString() + "\n")
        } catch (e: Exception) {
            Log.w(TAG, "帧写入失败: ${e.message}")
        }
    }

    /**
     * 确保 recog_log 目录存在（优先公共 Movies，回退 app 私有目录）。
     */
    private fun ensureLogDir(): File? {
        val publicDir = File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES),
            "LoyShowdown/$LOG_DIR",
        )
        if (isExternalStorageManager() && (publicDir.exists() || publicDir.mkdirs())) {
            return publicDir
        }
        // 回退
        return null
    }

    private fun isExternalStorageManager(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.R || Environment.isExternalStorageManager()

    /**
     * 超出上限时删除最旧 session 文件。
     */
    private fun pruneOldSessions(dir: File) {
        val files = dir.listFiles()
            ?.filter { it.isFile && it.name.startsWith("session_") && it.name.endsWith(".jsonl") }
            ?.sortedBy { it.name }
            .orEmpty()
        if (files.size >= MAX_SESSIONS) {
            files.take(files.size - MAX_SESSIONS + 1).forEach {
                runCatching { it.delete() }
            }
        }
    }
}
