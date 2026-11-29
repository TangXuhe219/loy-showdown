package com.loyshowdown.app.service

import com.loyshowdown.core.data.constants.ServerConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * 技能名候选上报（2026-11-04，CORR-BATTLE-051 ①）。
 *
 * ## 为什么不复用一个通用 ApiClient
 *
 * 这是一条**极低频、尽力而为**的上报（每次改名一次），失败必须完全静默；
 * 走最小实现（HttpURLConnection + JSON）避免把社交/鉴权栈引入探针链路
 * （探针在 VpnService 线程里跑，任何异常都不能影响采集）。
 *
 * ## 安全口径
 *
 * - 只上报「证据校验通过」的改名（调用方闸门），未验证的猜测不出本机（L1-019）；
 * - 上报内容 = skill_id + 名字（不含对局数据/账号信息）；
 * - 失败不重试、不落盘、不影响本机显示。
 */
object SkillNameCandidateReporter {

    /**
     * 上报一条候选（fire-and-forget；调用方已确保 token 非空）。
     *
     * 返回是否成功仅用于日志，不向用户暴露（改名已在本地生效）。
     */
    suspend fun report(token: String, skillId: Long, name: String): Boolean =
        withContext(Dispatchers.IO) {
            if (skillId <= 0L || name.isBlank()) return@withContext false
            runCatching {
                val body = JSONObject()
                    .put("skill_id", skillId)
                    .put("name", name)
                    .toString()
                val conn = (URL("${ServerConfig.BASE_URL}/api/social/skill-name-candidates")
                    .openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 5_000
                    readTimeout = 5_000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    setRequestProperty("Authorization", "Bearer $token")
                }
                try {
                    conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                    val code = conn.responseCode
                    if (code in 200..299) {
                        android.util.Log.i("LoyFloating", "技能名候选已上报：$skillId → $name")
                        true
                    } else {
                        android.util.Log.i("LoyFloating", "技能名候选上报被拒：HTTP $code")
                        false
                    }
                } finally {
                    conn.disconnect()
                }
            }.getOrDefault(false)
        }
}
