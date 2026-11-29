package com.loyshowdown.core.data.repository

import android.util.Log
import com.loyshowdown.core.data.api.SamplesApi
import com.loyshowdown.core.data.model.SampleConfig
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 样本管线配置仓库 — 拉取并缓存 GET /api/config（ADR-028）。
 *
 * 实际实现效果：
 * - 内存缓存 + 300s TTL；TTL 内命中直接返回，不重复请求；
 * - 网络失败/非 2xx 时回退上次成功缓存（无缓存则返回全默认 [SampleConfig]，即全部关闭）；
 * - 服务端下发的 sample_* 字段是「远端总开关/密钥/间隔/端点」，客户端不硬编码（L1-008）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 Repository 层）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class SampleConfigRepository @Inject constructor(
    private val samplesApi: SamplesApi,
) {
    companion object {
        private const val TAG = "SampleConfigRepo"
        /** 配置缓存 TTL（毫秒，对齐 Dart cache_ttl_seconds=300）。 */
        private const val TTL_MS = 300_000L
    }

    @Volatile
    private var cached: SampleConfig? = null

    @Volatile
    private var lastFetchMs = 0L

    /**
     * 获取样本配置（优先缓存，TTL 内不请求；失败回退缓存/默认）。
     *
     * @param forceRefresh 强制刷新（忽略 TTL）。
     */
    suspend fun get(forceRefresh: Boolean = false): SampleConfig = withContext(Dispatchers.IO) {
        val now = System.currentTimeMillis()
        if (!forceRefresh && cached != null && now - lastFetchMs < TTL_MS) {
            return@withContext cached!!
        }
        try {
            val resp = samplesApi.getAppConfig()
            if (resp.isSuccessful && resp.body() != null) {
                SampleConfig.fromJson(resp.body()!!).also {
                    cached = it
                    lastFetchMs = now
                    Log.i(TAG, "配置已刷新: contributor=${it.contributorEnabled} push=${it.pushEnabled}")
                }
            } else {
                Log.w(TAG, "配置拉取非 2xx（HTTP ${resp.code()}），回退缓存/默认")
                cached ?: SampleConfig()
            }
        } catch (e: Exception) {
            Log.w(TAG, "配置拉取失败，回退缓存/默认: ${e.message}")
            cached ?: SampleConfig()
        }
    }

    /** 清空缓存（配置变更/登出时调用）。 */
    fun invalidate() {
        cached = null
        lastFetchMs = 0L
    }
}
