package com.loyshowdown.app.service

import android.content.Context
import android.os.Build
import android.util.Log
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.app.BuildConfig
import com.loyshowdown.core.data.api.LogUploadApi
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.util.ReportSanitizer
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.toRequestBody
import uniffi.loy_showdown_ffi.battleDecisionStampJson

/**
 * 一键日志包上传（ADR-365）——Android 侧。
 *
 * 实际实现效果：
 * 1. **采集**（全部本机 `filesDir`，服务端不解析）：
 *    - `logs/assistant.log` + `logs/assistant.1.log`（采集服务事件，约 ≤2MB）
 *    - `protocol_settle_roster.jsonl`（结算名单，尾 2MB）
 *    - 最近一局 `battle_replay/<game>/`（`meta.json` + `frames.jsonl` 尾 8MB）
 *    - 最近一份 `acceptance/epoch-<N>.json`（面板取证快照）
 * 2. **脱敏**：自由文本统一走 [ReportSanitizer]（与自动诊断同源；显示名/精灵名保留）。
 * 3. **打包**：`ZipOutputStream` → `cacheDir/log_upload_<id>.zip`（不进公共目录）。
 * 4. **上传**：`POST log-uploads`（multipart `archive` + `meta`，Bearer）；401 刷新重试一次。
 * 5. **失败保留本地 zip** 并把路径写进错误串（可 `adb pull` 或下次重试），不静默丢证据。
 *
 * 隐私（与 Windows 同口径）：不含账号令牌、不含 raw 协议帧原文（replay 的 frames 只带尾部
 * 且过脱敏）；包内 `meta.redacted=true` 明示。
 *
 * ✅ 符合 L1-013（IO 走 API 层）、L2-017（Dispatchers.IO 非阻塞）
 */
@Singleton
class LogBundleUploader @Inject constructor(
    @ApplicationContext private val context: Context,
    private val logUploadApi: LogUploadApi,
    private val authRepository: AuthRepository,
    private val petRepository: PetRepository,
) {
    companion object {
        private const val TAG = "LoyLogUpload"
        private const val ZIP_MEDIA = "application/zip"
        private const val ROSTER_TAIL_BYTES = 2L * 1024 * 1024
        private const val REPLAY_TAIL_BYTES = 8L * 1024 * 1024
        private const val SNAPSHOT_MAX_BYTES = 5L * 1024 * 1024
    }

    /** 上传结果（UI 只看编号/错误码，不关心包内细节）。 */
    sealed class Result {
        data class Ok(val uploadId: String, val size: Long, val files: Int) : Result()
        data class Failed(val code: String, val message: String) : Result()
    }

    suspend fun upload(note: String): Result = withContext(Dispatchers.IO) {
        val token = authRepository.getAccessTokenValue()
        if (token.isNullOrBlank()) {
            return@withContext Result.Failed("no_token", "未登录（上传日志需要登录）")
        }
        val bundle = runCatching { pack(note) }
            .getOrElse { e ->
                Log.w(TAG, "打包失败: ${e.message}")
                return@withContext Result.Failed("pack_failed", "打包失败：${e.message}")
            }
        try {
            val created = uploadArchive(bundle)
            if (created == null) {
                Result.Failed("network", "上传失败：网络不可用（本地包已保留：${bundle.zip.absolutePath}）")
            } else if (created.first !in 200..299) {
                val code = created.first
                val mapped = when (code) {
                    401 -> "http_401"
                    403 -> "http_403"
                    413 -> "http_413"
                    else -> "http_$code"
                }
                Result.Failed(mapped, "上传失败 HTTP $code（本地包已保留：${bundle.zip.absolutePath}）")
            } else {
                bundle.zip.delete()
                Result.Ok(bundle.uploadId, bundle.size, bundle.files)
            }
        } catch (e: Exception) {
            Log.w(TAG, "上传异常: ${e.message}")
            Result.Failed("network", "上传失败：${e.message}（本地包已保留：${bundle.zip.absolutePath}）")
        }
    }

    // ── 打包 ──────────────────────────────────────────────────────────

    private data class Bundle(
        val zip: File,
        val uploadId: String,
        val size: Long,
        val sha256: String,
        val files: Int,
        val metaJson: String,
    )

    private suspend fun pack(note: String): Bundle {
        val uploadId = newUploadId()
        val filesDir = context.filesDir
        val logsDir = File(filesDir, "logs")
        val logText = buildString {
            append(readTail(File(logsDir, "assistant.1.log"), Long.MAX_VALUE)?.first?.let(ReportSanitizer::sanitizeText).orEmpty())
            append(readTail(File(logsDir, "assistant.log"), Long.MAX_VALUE)?.first?.let(ReportSanitizer::sanitizeText).orEmpty())
        }
        val roster = readTail(File(filesDir, "protocol_settle_roster.jsonl"), ROSTER_TAIL_BYTES)
        val replay = latestBattleReplay(filesDir)
        val snapshot = latestAcceptance(filesDir)
        val stamp = runCatching { JsonParser.parseString(battleDecisionStampJson()).asJsonObject }.getOrNull()
        val (dataVersion, dataBuildId, _) = petRepository.getDataVersionInfo()

        val zipFile = File(context.cacheDir, "log_upload_$uploadId.zip")
        var entries = 0
        val logBytes = logText.toByteArray().size
        val truncated = (roster?.second ?: false) || (replay?.framesTruncated ?: false)
        val meta = JsonObject().apply {
            addProperty("schema", "log_upload/v1")
            addProperty("upload_id", uploadId)
            addProperty("note", note.take(500))
            addProperty("source", "settings")
            addProperty("platform", "android")
            addProperty("app_version", BuildConfig.VERSION_NAME)
            addProperty("build_id", dataBuildId)
            addProperty("data_rev", dataVersion)
            addProperty("engine_rev", stamp?.get("engine_rev")?.asString ?: "")
            addProperty("parser_rev", stamp?.get("parser_rev")?.asString ?: "")
            addProperty("ledger_id", replay?.gameId ?: "")
            add("includes", JsonObject().apply {
                addProperty("logs", logBytes > 0)
                addProperty("ledger", replay != null)
                addProperty("snapshot", snapshot != null)
            })
            addProperty("ledger_kind", "battle_replay")
            addProperty("redacted", true)
            addProperty("log_bytes", logBytes)
            addProperty("truncated", truncated)
            addProperty("created_at", java.time.OffsetDateTime.now().toString())
            add("device", JsonObject().apply {
                addProperty("model", Build.MODEL)
                addProperty("os", "Android ${Build.VERSION.RELEASE}")
                addProperty("sdk", Build.VERSION.SDK_INT)
            })
        }

        ZipOutputStream(zipFile.outputStream().buffered()).use { zos ->
            fun put(name: String, bytes: ByteArray) {
                zos.putNextEntry(ZipEntry(name))
                zos.write(bytes)
                zos.closeEntry()
                entries++
            }
            put("logs/assistant.log", logText.toByteArray())
            roster?.let { put("logs/protocol_settle_roster.jsonl", it.first.toByteArray()) }
            replay?.let {
                put("battle_ledger/${it.gameId}/meta.json", it.metaRaw.toByteArray())
                if (it.framesTail != null) {
                    put("battle_ledger/${it.gameId}/frames.jsonl", it.framesTail.toByteArray())
                }
            }
            snapshot?.let { put("snapshot/${it.name}", it.bytes) }
            put("meta/report_meta.json", meta.toString().toByteArray())
        }
        val digest = MessageDigest.getInstance("SHA-256").digest(zipFile.readBytes())
        val sha = digest.joinToString("") { "%02x".format(it) }
        return Bundle(zipFile, uploadId, zipFile.length(), sha, entries, meta.toString())
    }

    private data class Replay(
        val gameId: String,
        val metaRaw: String,
        val framesTail: String?,
        val framesTruncated: Boolean,
    )

    private data class Snapshot(val name: String, val bytes: ByteArray)

    /** 读文件尾部 `limit` 字节并脱敏；返回 (文本, 是否截断)。 */
    private fun readTail(file: File, limit: Long): Pair<String, Boolean>? {
        if (!file.isFile) return null
        val len = file.length()
        if (len <= 0) return null
        val start = (len - limit).coerceAtLeast(0)
        return runCatching {
            file.inputStream().use { input ->
                input.skip(start)
                val bytes = input.readBytes()
                ReportSanitizer.sanitizeText(String(bytes, Charsets.UTF_8)) to (start > 0)
            }
        }.getOrNull()
    }

    /** 最近一局回放目录（按 lastModified；ADR-308 D7 目录结构 `battle_replay/<game>/{meta,frames}.jsonl`）。 */
    private fun latestBattleReplay(filesDir: File): Replay? {
        val root = File(filesDir, "battle_replay")
        val dirs = root.listFiles { f -> f.isDirectory && f.name != "." && f.name != ".." } ?: return null
        val latest = dirs.maxByOrNull { it.lastModified() } ?: return null
        val metaText = readTail(File(latest, "meta.json"), Long.MAX_VALUE)?.first ?: return null
        val frames = readTail(File(latest, "frames.jsonl"), REPLAY_TAIL_BYTES)
        return Replay(latest.name, metaText, frames?.first, frames?.second ?: false)
    }

    /** 最近一份面板取证快照（`acceptance/epoch-<N>.json`，≤5MB）。 */
    private fun latestAcceptance(filesDir: File): Snapshot? {
        val root = File(filesDir, "acceptance")
        val files = root.listFiles { f -> f.isFile && f.name.startsWith("epoch-") && f.name.endsWith(".json") }
            ?: return null
        val latest = files.maxByOrNull { it.lastModified() } ?: return null
        if (latest.length() > SNAPSHOT_MAX_BYTES) return null
        val text = readTail(latest, SNAPSHOT_MAX_BYTES)?.first ?: return null
        return Snapshot(latest.name, text.toByteArray())
    }

    // ── 上传 ──────────────────────────────────────────────────────────

    /** 返回 (HTTP code, body)；网络异常返回 null。401 时刷新令牌重试一次。 */
    private suspend fun uploadArchive(bundle: Bundle): Pair<Int, JsonObject?>? {
        val metaBody = bundle.metaJson.toRequestBody("application/json".toMediaType())
        suspend fun attempt(token: String): Pair<Int, JsonObject?>? = runCatching {
            val zipPart = MultipartBody.Part.createFormData(
                "archive",
                "${bundle.uploadId}.zip",
                bundle.zip.readBytes().toRequestBody(ZIP_MEDIA.toMediaType()),
            )
            val resp = logUploadApi.uploadLogBundle(zipPart, metaBody, "Bearer $token")
            val body = runCatching {
                resp.body() ?: JsonParser.parseString(resp.errorBody()?.string().orEmpty()).asJsonObject
            }.getOrNull()
            resp.code() to body
        }.onFailure { Log.w(TAG, "日志包上传异常: ${it.message}") }.getOrNull()

        var token = authRepository.getAccessTokenValue()
        if (token.isNullOrBlank()) return null
        var result = attempt(token)
        if (result?.first == 401) {
            val fresh = authRepository.refreshAccessToken()
            if (fresh != null && fresh != token) {
                token = fresh
                result = attempt(token)
            }
        }
        return result
    }

    private fun newUploadId(): String =
        "${System.currentTimeMillis()}_${UUID.randomUUID().toString().replace("-", "").take(6)}"
}
