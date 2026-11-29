package com.loyshowdown.core.data.repository

import com.loyshowdown.core.data.api.ServerApi
import com.loyshowdown.core.data.constants.ServerConfig
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 应用/数据包更新检查仓库（2026-09-16，对齐 Flutter update_check_provider）。
 *
 * 实际实现效果：
 * - POST /check-update（platform / version / pack_family_id / pack_version /
 *   data_version / data_build_id，与 SettingsViewModel.checkUpdate 同参同源）；
 * - 返回解析后的 [CheckUpdateResult]（action/message/grayLevel），**不外泄
 *   retrofit Response**（core:data 对 retrofit 为 implementation 依赖，feature
 *   模块无该 classpath——关于页页内检查更新经本仓库消费，映射 L1-013 网络收敛）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 Repository）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class AppUpdateRepository @Inject constructor(
    private val serverApi: ServerApi,
    private val petRepository: PetRepository,
) {

    /** 检查更新结果（已数据提取，feature 模块可直接消费）。 */
    data class CheckUpdateResult(
        /** 服务端动作：forceUpdate / hotUpdate / none（HTTP 失败时为 "error"）。 */
        val action: String,
        /** 服务器 message（可能为空串；空或「所有数据包均为最新版本」= 无更新）。 */
        val message: String,
        /** 灰度标识（canonical / gray；null = 未返回）。 */
        val grayLevel: String?,
        /** 非 2xx 时的 HTTP 状态码（成功为 null）。 */
        val httpCode: Int?,
    )

    /**
     * 检查更新。
     *
     * @param appVersion 当前 App 版本号（PackageManager versionName）
     */
    suspend fun checkUpdate(appVersion: String): CheckUpdateResult = withContext(Dispatchers.IO) {
        // 上报 data_version + data_build_id + pack_version（app_meta 版本键链路，
        // 服务端据此识别客户端数据新旧并关联热更判定）。
        val (dataVersion, dataBuildId, packVersion) = petRepository.getDataVersionInfo()
        val body = mapOf(
            "platform" to ServerConfig.DEVICE_PLATFORM,
            "version" to appVersion,
            "pack_family_id" to ServerConfig.PACK_FAMILY_ID,
            "pack_version" to packVersion,
            "data_version" to dataVersion,
            "data_build_id" to dataBuildId,
        )
        val resp = serverApi.checkUpdate(body)
        if (resp.isSuccessful && resp.body() != null) {
            val json = resp.body()!!
            CheckUpdateResult(
                action = json.get("action")?.asString ?: "none",
                message = json.get("message")?.asString.orEmpty(),
                grayLevel = json.get("gray_level")?.takeIf { !it.isJsonNull }?.asString,
                httpCode = null,
            )
        } else {
            CheckUpdateResult(action = "error", message = "", grayLevel = null, httpCode = resp.code())
        }
    }
}
