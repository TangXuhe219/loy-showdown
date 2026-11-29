package com.loyshowdown.app.data

import android.content.Context
import android.util.Log
import com.google.gson.Gson
import com.google.gson.reflect.TypeToken
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 样本队列存储 — SharedPreferences JSON 索引 + App 私有目录截图文件（ADR-028）。
 *
 * 实际实现效果（对齐旧 Dart drift `SampleQueues` 表语义，但用 JSON 索引，
 * 与既有 `TempLineupStore` 模式一致，不引入 Room 依赖）：
 * - 截图 JPEG 落 App 私有目录 `files/sample_contrib/{id}.jpg`；
 * - 元数据（scene/bucket/platform/宽高/labelsJson/metaJson/发送状态）存
 *   SharedPreferences 有序 JSON 数组；
 * - 每条记录两个发送状态位：sentToServer（推送标识 /floating/samples）、
 *   sentToR2（样本贡献 Worker）——两个目的地独立记账，避免重复上传；
 * - 撤回（开关关闭）时 [clearAll] 删除全部截图文件 + 索引。
 *
 * ✅ 符合 L1-013（本地存储收敛数据层）、L2-004（纯存储可单测）
 */
@Singleton
class SampleQueueStore @Inject constructor(
    @ApplicationContext private val context: Context,
) {
    companion object {
        private const val TAG = "SampleQueueStore"
        private const val PREFS_NAME = "sample_queue"
        private const val KEY_INDEX = "queue_index_v1"
        private const val DIR_NAME = "sample_contrib"
        /** 设备存储安全上限（条数，对齐 Dart maxPendingCount）。 */
        const val MAX_PENDING = 200
    }

    /**
     * 队列条目。
     *
     * B 批（2026-09-10）新增 4 个**可空**字段（`regionsUsedJson`/`platformFamily`/`frameRole`/
     * `sessionId`）：声明为可空以保证旧持久化 JSON（缺这些键时 Gson 写 null）反序列化安全，
     * 读取方统一按 `?: ""` 兜底。
     */
    data class Entry(
        val id: String,
        val screenshotPath: String,
        val scene: String,
        val bucket: String,
        val platform: String,
        val imageWidth: Int,
        val imageHeight: Int,
        val labelsJson: String,
        val metaJson: String,
        val createdAtMs: Long,
        /** 本次实际生效的标定区域 JSON（`regions_used.json` 全文；旧条目为 null）。 */
        val regionsUsedJson: String? = null,
        /** 平台家族标记（pc / mobile；旧条目为 null）。 */
        val platformFamily: String? = null,
        /** 帧角色（代表帧 = representative；旧条目为 null）。 */
        val frameRole: String? = null,
        /** 对局会话 id（一局一 id；旧条目为 null）。 */
        val sessionId: String? = null,
        /** 已成功发往推送标识（/floating/samples）。 */
        val sentToServer: Boolean = false,
        /** 已成功发往样本贡献（Worker / R2）。 */
        val sentToR2: Boolean = false,
    ) {
        fun toJson(): String = gson.toJson(this)

        companion object {
            private val gson = Gson()
            fun fromJson(raw: String): Entry = gson.fromJson(raw, Entry::class.java)
        }
    }

    private val gson = Gson()
    private val prefs by lazy {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    /** 截图目录（App 私有，跨进程不共享）。 */
    val sampleDir: File by lazy { File(context.filesDir, DIR_NAME).apply { mkdirs() } }

    private fun readIndex(): MutableList<Entry> {
        val raw = prefs.getString(KEY_INDEX, null) ?: return mutableListOf()
        return try {
            val type = object : TypeToken<MutableList<Entry>>() {}.type
            gson.fromJson<MutableList<Entry>>(raw, type) ?: mutableListOf()
        } catch (e: Exception) {
            Log.w(TAG, "队列索引损坏，重置: ${e.message}")
            mutableListOf()
        }
    }

    private fun writeIndex(list: List<Entry>) {
        prefs.edit().putString(KEY_INDEX, gson.toJson(list)).apply()
    }

    /** 入队：截图文件落盘 + 索引追加。返回条目 ID；超过上限时丢弃最旧。 */
    fun enqueue(
        screenshotJpeg: ByteArray,
        scene: String,
        bucket: String,
        platform: String,
        imageWidth: Int,
        imageHeight: Int,
        labelsJson: String,
        metaJson: String,
        regionsUsedJson: String = "",
        platformFamily: String = "",
        frameRole: String = "",
        sessionId: String = "",
    ): String {
        val id = "${System.currentTimeMillis()}_${(0..0xffff).random().toString(16).padStart(4, '0')}"
        val file = File(sampleDir, "$id.jpg")
        file.writeBytes(screenshotJpeg)

        val list = readIndex()
        list.add(
            Entry(
                id = id,
                screenshotPath = file.absolutePath,
                scene = scene,
                bucket = bucket,
                platform = platform,
                imageWidth = imageWidth,
                imageHeight = imageHeight,
                labelsJson = labelsJson,
                metaJson = metaJson,
                createdAtMs = System.currentTimeMillis(),
                regionsUsedJson = regionsUsedJson,
                platformFamily = platformFamily,
                frameRole = frameRole,
                sessionId = sessionId,
            ),
        )
        // 存储上限：超过则删最旧（防磁盘膨胀）。
        while (list.size > MAX_PENDING) {
            deleteEntryFile(list.removeAt(0))
        }
        writeIndex(list)
        return id
    }

    /** 待发送条目（按创建时间升序，优先发旧的）。 */
    fun pending(): List<Entry> = readIndex()

    /** 标记一批条目在指定目的地发送成功。 */
    fun markSent(ids: List<String>, destination: Destination) {
        val list = readIndex()
        var changed = false
        for (i in list.indices) {
            val e = list[i]
            if (ids.contains(e.id)) {
                val updated = when (destination) {
                    Destination.SERVER -> e.copy(sentToServer = true)
                    Destination.R2 -> e.copy(sentToR2 = true)
                }
                if (updated != e) {
                    list[i] = updated
                    changed = true
                }
            }
        }
        if (changed) writeIndex(list)
    }

    /** 清理已完全发送（所有启用目的地均完成）的条目：删文件 + 移除索引。 */
    fun purgeFullySent(enabledDests: Set<Destination>) {
        val list = readIndex().filter { e ->
            val fullySent = enabledDests.all { d ->
                when (d) {
                    Destination.SERVER -> e.sentToServer
                    Destination.R2 -> e.sentToR2
                }
            }
            if (fullySent) deleteEntryFile(e)
            !fullySent
        }
        writeIndex(list)
    }

    /** 撤回清理：删除全部截图文件 + 清空索引（开关关闭时调用）。 */
    fun clearAll() {
        sampleDir.listFiles()?.forEach { it.delete() }
        prefs.edit().remove(KEY_INDEX).apply()
    }

    private fun deleteEntryFile(e: Entry) {
        try {
            val f = File(e.screenshotPath)
            if (f.exists()) f.delete()
        } catch (ex: Exception) {
            Log.w(TAG, "截图文件删除失败: ${e.id} ${ex.message}")
        }
    }

    /** 目的地枚举。 */
    enum class Destination { SERVER, R2 }
}
