package com.loyshowdown.spectate.core.upload

import android.util.Log
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * 观战语料上传（ADR-416 D4 · 2026-11-26）。
 *
 * 通道复用服务端既有 `POST /ledger-uploads`（Bearer + multipart zip + meta，单包 ≤64MB，
 * 同账号同 ledger 幂等）——**不新造上传协议**：下游消费方（另一对话在做的观战数据方案）
 * 只需要按同一套 ledger 归档取数。
 *
 * 语料结构（`battle_replay/v1`）：`frames.jsonl`（首行 meta + 每行一帧）+ `meta.json`。
 * 本客户端做三件事：打包（可多局一包）→ 上传 → 成功后删除本地已上传目录（省空间）。
 *
 * 与主应用的关系：同一通道、同一 zip 形态；主应用 harvest 侧上传（`/ledger-uploads`）
 * 已存在实现，本类为监控应用侧实现（独立应用不能依赖 :app，故各自持有轻量客户端；
 * `[TODO-416-P4]` 可抽到共享库完全合并）。
 *
 * ✅ L1-013（IO 收口）、L1-019（失败原因显式回传、不清本地文件）、L2-015（零 panic）
 */
class SpectateUploader(
    private val tokenProvider: () -> String?,
    private val baseUrl: String,
) {

    /** 上传结果（UI/看板消费）。 */
    sealed interface Outcome {
        data class Uploaded(val ledgerId: String, val bytes: Long, val battles: Int) : Outcome
        data object NothingToUpload : Outcome
        data class Failed(val reason: String) : Outcome
    }

    /**
     * 把 `files/battle_replay/<gameUid>/<battle>/` 下的语料打成一个 zip 上传。
     *
     * @param root 语料根（调用方传 `context.filesDir/battle_replay`）
     * @param accountId 平台账号 id（作为 ledgerId 命名空间，服务端按账号隔离）
     * @return 上传成功时**删除已上传目录**；失败保留（下次重试），并显式返回原因
     */
    fun uploadPending(root: File, accountId: String, appVersion: String): Outcome {
        if (!root.isDirectory) return Outcome.NothingToUpload
        val battleDirs = root.listFiles()?.flatMap { uidDir ->
            uidDir.listFiles()?.filter { it.isDirectory && File(it, "frames.jsonl").isFile }
                ?.map { uidDir.name to it } ?: emptyList()
        }.orEmpty()
        if (battleDirs.isEmpty()) return Outcome.NothingToUpload

        val token = tokenProvider()
        if (token.isNullOrEmpty()) return Outcome.Failed("not_logged_in")

        val ledgerId = "spec_${accountId}_${System.currentTimeMillis()}"
        val zipFile = File(root.parentFile, "$ledgerId.zip")
        try {
            ZipOutputStream(zipFile.outputStream().buffered()).use { zos ->
                for ((gameUid, dir) in battleDirs) {
                    for (name in listOf("frames.jsonl", "meta.json")) {
                        val f = File(dir, name)
                        if (!f.isFile) continue
                        zos.putNextEntry(ZipEntry("$gameUid/${dir.name}/$name"))
                        f.inputStream().use { it.copyTo(zos) }
                        zos.closeEntry()
                    }
                }
            }
            if (zipFile.length() > MAX_ZIP_BYTES) {
                return Outcome.Failed("zip_too_large:${zipFile.length()}")
            }
            val meta = JSONObject()
                .put("schema", "battle_replay/v1")
                .put("source", "spectate_monitor")
                .put("app_version", appVersion)
                .put("battles", battleDirs.size)
                .put("created_at", System.currentTimeMillis())
                .toString()

            val body = MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart(
                    "archive",
                    "$ledgerId.zip",
                    zipFile.asRequestBody("application/zip".toMediaType()),
                )
                .addFormDataPart("meta", "meta.json", meta.toRequestBody(JSON))
                .build()
            val req = Request.Builder()
                .url("$baseUrl/ledger-uploads")
                .header("Authorization", "Bearer $token")
                .post(body)
                .build()
            com.loyshowdown.spectate.core.net.SpectateServer.http.newCall(req).execute().use { resp ->
                val text = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    Log.w(TAG, "上传失败 http=${resp.code}")
                    return Outcome.Failed("http_${resp.code}")
                }
                // 成功后删本地（服务端幂等 + 返回 duplicate 也算成功）
                battleDirs.forEach { (_, dir) -> dir.deleteRecursively() }
                Log.i(TAG, "上传成功 ledger=$ledgerId battles=${battleDirs.size} bytes=${zipFile.length()}")
                return Outcome.Uploaded(ledgerId, zipFile.length(), battleDirs.size)
            }
        } catch (t: Throwable) {
            Log.w(TAG, "上传异常: ${t.javaClass.simpleName}")
            return Outcome.Failed("io:${t.javaClass.simpleName}")
        } finally {
            runCatching { zipFile.delete() }
        }
    }

    private companion object {
        const val TAG = "LoySpectateUpload"
        const val MAX_ZIP_BYTES = 64L * 1024 * 1024
        val JSON = "application/json; charset=utf-8".toMediaType()
    }
}
