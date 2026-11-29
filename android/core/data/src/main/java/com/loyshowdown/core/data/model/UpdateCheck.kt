package com.loyshowdown.core.data.model

import com.google.gson.JsonObject

/**
 * POST /check-update 协议契约（对齐 Flutter battle_protocol update_check.dart，2026-09-16 S1）。
 *
 * 契约来源与兼容口径（重要）：
 * - 契约真源 = 参考端 `packages/battle_protocol/lib/src/models/update_check.dart`
 *   （新格式：`data_update` + `app_update` 拆分决策；snake_case 字段）；
 * - 现网服务端（core/battle-server routes/server_info.rs check_update）仅返回
 *   旧扁平格式 `{action: "hotUpdate"|"none", message, latest_pack_version, gray_level}`
 *   （注意 action 为 camelCase，与参考端旧契约的 snake_case 并存）；
 * - 本模型按「新格式优先 → 旧扁平格式兜底」容错解析（对齐参考端
 *   UpdateCheckResponse.fromJson 的兼容策略），三种 action 书写均接受
 *   （force_update/forceUpdate、hot_update/hotUpdate）。
 *
 * 容错反序列化：缺失字段用默认值兜底，不抛异常（对齐参考端设计原则）。
 */

/// ── 动作归一化 ──────────────────────────────────────────────

/** 应用更新动作（新格式 app_update.action；force_update / optional_update / none）。 */
enum class AppUpdateAction {
    FORCE_UPDATE,
    OPTIONAL_UPDATE,
    NONE;

    companion object {
        fun fromJson(value: String?): AppUpdateAction = when (value) {
            "force_update", "forceUpdate" -> FORCE_UPDATE
            "optional_update", "optionalUpdate" -> OPTIONAL_UPDATE
            else -> NONE
        }
    }
}

/** 数据包更新动作（新格式 data_update.action；hot_update / none）。 */
enum class DataUpdateAction {
    HOT_UPDATE,
    NONE;

    companion object {
        fun fromJson(value: String?): DataUpdateAction = when (value) {
            "hot_update", "hotUpdate" -> HOT_UPDATE
            else -> NONE
        }
    }
}

/**
 * 响应顶层动作的归一化（旧扁平格式 action 字段；兼容 snake_case 与现网 camelCase）。
 */
fun normalizedLegacyAction(value: String?): String = when (value) {
    "force_update", "forceUpdate" -> "force_update"
    "hot_update", "hotUpdate" -> "hot_update"
    else -> "none"
}

private fun JsonObject.str(key: String): String? =
    get(key)?.takeIf { it.isJsonPrimitive }?.asString

private fun JsonObject.intOrNull(key: String): Int? =
    get(key)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt

/// ── 新格式：AppUpdateInfo（APK 更新决策） ────────────────────

/**
 * APK 更新详情（对齐参考端 AppUpdateInfo，2026-07-25 阶段 0.3 字段口径）。
 *
 * minAppVersion 语义：此更新要求的最低 App 版本（服务端填充 globalMinAppVersion），
 * 弹窗「要求版本」展示用——禁止误用 minDataVersion（参考端历史 bug 教训）。
 */
data class AppUpdateInfo(
    val action: AppUpdateAction = AppUpdateAction.NONE,
    val version: String = "",
    val versionCode: Int = 0,
    /** APK 下载 URL（R2 公开 URL 或商店链接）。 */
    val apkUrl: String = "",
    /** APK 文件 SHA256（64 位十六进制小写；空 = 服务端未提供，跳过校验直装）。 */
    val apkSha256: String = "",
    /** APK 文件大小（字节；0 = 未提供）。 */
    val apkSize: Long = 0,
    /** 此更新要求的最低 App 版本（弹窗「要求版本」；空时兜底 globalMinAppVersion）。 */
    val minAppVersion: String = "",
    val minDataVersion: String = "",
    val platform: String = "android",
    /** 更新日志（多行文本；空时弹窗兜底文案）。 */
    val releaseNotes: String = "",
    /** 灰度级别（canonical / gray / whitelist；埋点与弹窗提示用）。 */
    val grayLevel: String = "canonical",
) {
    companion object {
        fun fromJson(json: JsonObject): AppUpdateInfo = AppUpdateInfo(
            action = AppUpdateAction.fromJson(json.str("action")),
            version = json.str("version").orEmpty(),
            versionCode = json.intOrNull("version_code") ?: 0,
            apkUrl = json.str("apk_url").orEmpty(),
            apkSha256 = json.str("apk_sha256").orEmpty(),
            apkSize = json.intOrNull("apk_size")?.toLong() ?: 0L,
            minAppVersion = json.str("min_app_version").orEmpty(),
            minDataVersion = json.str("min_data_version").orEmpty(),
            platform = json.str("platform") ?: "android",
            releaseNotes = json.str("release_notes").orEmpty(),
            grayLevel = json.str("gray_level") ?: "canonical",
        )
    }
}

/// ── 新格式：DataUpdateInfo（数据包热更决策） ─────────────────

/** 数据包热更文件清单条目（对齐参考端 FileEntry）。 */
data class UpdateFileEntry(
    val path: String = "",
    val sha256: String = "",
    val size: Long = 0,
    val category: String = "data",
) {
    companion object {
        fun fromJson(json: JsonObject): UpdateFileEntry = UpdateFileEntry(
            path = json.str("path").orEmpty(),
            sha256 = json.str("sha256").orEmpty(),
            size = json.intOrNull("size")?.toLong() ?: 0L,
            category = json.str("category") ?: "data",
        )
    }
}

/**
 * 数据包热更详情（对齐参考端 DataUpdateInfo）。
 *
 * Android 现状（2026-09-16）：数据经 APK 内置种子库分发，文件级热更应用管线
 * 未落地（依赖 Rust Core 数据包管线，见 ServerConfig.DATA_BUILD_ID 注释）；
 * 本模型先行对齐契约，决策层据此弹出热更提示。
 */
data class DataUpdateInfo(
    val action: DataUpdateAction = DataUpdateAction.NONE,
    val version: String = "",
    val buildId: String = "",
    /** R2 公开 URL 前缀（客户端拼接 {download_base_url}/{filename} 下载）。 */
    val downloadBaseUrl: String = "",
    /** 所有 JSON 文件合并 SHA256（64 位十六进制小写；空 = 未提供）。 */
    val dataSha256: String = "",
    val minAppVersion: String = "",
    val grayLevel: String = "canonical",
    /** 文件级清单；null = 服务端未提供。 */
    val files: List<UpdateFileEntry>? = null,
) {
    /** 是否支持增量更新（files 非空，对齐参考端 supportsIncremental）。 */
    val supportsIncremental: Boolean get() = !files.isNullOrEmpty()

    companion object {
        fun fromJson(json: JsonObject): DataUpdateInfo {
            val filesJson = json.get("files")?.takeIf { it.isJsonArray }?.asJsonArray
            val files = filesJson?.mapNotNull { entry ->
                (entry as? JsonObject)?.let { UpdateFileEntry.fromJson(it) }
            }
            return DataUpdateInfo(
                action = DataUpdateAction.fromJson(json.str("action")),
                version = json.str("version").orEmpty(),
                buildId = json.str("build_id").orEmpty(),
                downloadBaseUrl = json.str("download_base_url").orEmpty(),
                dataSha256 = json.str("data_sha256").orEmpty(),
                minAppVersion = json.str("min_app_version").orEmpty(),
                grayLevel = json.str("gray_level") ?: "canonical",
                files = files,
            )
        }
    }
}

/// ── 旧扁平格式：ForceUpdateInfo / HotUpdateInfo（兼容期） ────

/** 旧格式强更详情（新客户端仅在新格式未命中时回退读取，对齐参考端）。 */
data class ForceUpdateInfo(
    val minAppVersion: String = "0.0.0",
    val reason: String = "",
    val storeUrl: String = "",
) {
    companion object {
        fun fromJson(json: JsonObject): ForceUpdateInfo = ForceUpdateInfo(
            minAppVersion = json.str("min_app_version") ?: "0.0.0",
            reason = json.str("reason").orEmpty(),
            storeUrl = json.str("store_url").orEmpty(),
        )
    }
}

/// ── 响应顶层 ────────────────────────────────────────────────

/**
 * POST /check-update 响应（新格式 app_update/data_update 优先，旧扁平字段兜底）。
 *
 * 解析优先级（对齐参考端 main.dart _maybeShowUpdateDialog）：
 * appUpdate.forceUpdate > dataUpdate.hotUpdate > appUpdate.optionalUpdate
 * > 旧扁平 force_update / hot_update / action 归一化。
 */
data class UpdateCheckResponse(
    /** 旧扁平 action（归一化为 snake_case；新客户端不直接消费，仅兜底分支读）。 */
    val action: String = "none",
    /** 全局最低 App 版本（客户端兜底校验用；空 = 服务端未设置）。 */
    val globalMinAppVersion: String = "",
    val forceUpdate: ForceUpdateInfo? = null,
    val grayLevel: String = "canonical",
    /** 人类可读提示信息（现网服务端的主信息载体，如「数据包有新版本：…」）。 */
    val message: String = "",
    /**
     * 服务端活跃数据包版本（旧扁平格式 `latest_pack_version`）。
     *
     * 2026-11-10（ADR-330）新增：供客户端**防降级自检**——服务端活跃包可能落后于
     * APK 内置包（现网即此态），此时 hotUpdate 决策不应弹给用户。
     */
    val latestPackVersion: String = "",
    val dataUpdate: DataUpdateInfo? = null,
    val appUpdate: AppUpdateInfo? = null,
) {
    /**
     * 客户端兜底校验：本地 appVersion 低于服务端声明的 globalMinAppVersion。
     * 双重保险：即使服务端决策出错，客户端也应主动判定强更（对齐参考端）。
     */
    fun isLocalAppVersionTooLow(localAppVersion: String): Boolean =
        globalMinAppVersion.isNotEmpty() && Semver.isLessThan(localAppVersion, globalMinAppVersion)

    companion object {
        fun fromJson(json: JsonObject): UpdateCheckResponse {
            fun obj(key: String): JsonObject? =
                json.get(key)?.takeIf { it.isJsonObject }?.asJsonObject
            return UpdateCheckResponse(
                action = normalizedLegacyAction(json.str("action")),
                globalMinAppVersion = json.str("global_min_app_version").orEmpty(),
                forceUpdate = obj("force_update")?.let { ForceUpdateInfo.fromJson(it) },
                grayLevel = json.str("gray_level") ?: "canonical",
                message = json.str("message").orEmpty(),
                latestPackVersion = json.str("latest_pack_version").orEmpty(),
                dataUpdate = obj("data_update")?.let { DataUpdateInfo.fromJson(it) },
                appUpdate = obj("app_update")?.let { AppUpdateInfo.fromJson(it) },
            )
        }
    }
}

/**
 * 语义化版本（X.Y.Z）比较工具（对齐参考端 version_compare.dart 的 semver 语义）。
 *
 * 解析容错：非数字段按 0；段数不足按 0 补齐（"1.2" == "1.2.0"）。
 */
object Semver {

    /** 解析 "X.Y.Z" 为 Long（每段 12 位封顶，防溢出）；null/空 → 0。 */
    private fun parse(version: String?): Long {
        if (version.isNullOrBlank()) return 0L
        val parts = version.trim().split(".")
        var result = 0L
        for (i in 0 until 3) {
            val n = parts.getOrNull(i)?.filter { it.isDigit() }?.toLongOrNull() ?: 0L
            result = result * 1_000_000_000_000L + n.coerceIn(0, 999_999_999_999L)
        }
        return result
    }

    /** a < b。 */
    fun isLessThan(a: String, b: String): Boolean = parse(a) < parse(b)

    /** a >= b。 */
    fun isGreaterOrEqual(a: String, b: String): Boolean = parse(a) >= parse(b)
}
