package com.loyshowdown.app.navigation

import android.content.Intent
import android.net.Uri

/**
 * 深链解析（P2-5，2026-09-01）：把外部 VIEW intent 的 URL 映射为 NavHost 路由。
 *
 * 支持两类深链（Manifest 中已注册 intent-filter，非 verified，见 AndroidManifest.xml 注释）：
 * 1. **官方阵容分享链接**：`https://rocom.qq.com/act/a20250703array/index.html?shareData=<阵容码>&name=<队名>`
 *    → `lineup_scan_result?code=<阵容码>`（复用扫码结果页解码展示，对齐 Flutter deep_link 承接阵容分享）。
 * 2. **站内深链**：`loyshowdown://app/article/{articleId}` → `article_detail/{articleId}`；
 *    `loyshowdown://app/pets/{petId}` → `pets/{petId}`；其余路径回根页（showdown）。
 *
 * 设计约束（对齐 ADR-Web-015）：
 * - 深链**不静默劫持**服务端 HTML 分享页——AndroidManifest 不加 autoVerify，点击出选择器；
 * - 解析为**纯函数**（输入 Uri/Intent → 输出路由字符串），便于单测；
 * - 未知 scheme / host 一律返回空串（调用方回根页兜底），不抛异常。
 *
 * ✅ 符合 L1-012（跨语言契约收敛）、L1-003（解析为纯逻辑、UI 仅消费结果）
 */
object DeepLinkParser {

    /** 官方阵容分享链接 host（Manifest 同名注册）。 */
    private const val HOST_ROCOM = "rocom.qq.com"

    /** 站内深链 host（Manifest 同名注册）。 */
    private const val HOST_APP = "app"

    /** 生产站点 host（B4-8 配装分享链接入站承接；同 ServerConfig 生产裸域）。 */
    private const val HOST_SITE = "loyshowdown.com"

    /**
     * 解析 ACTION_VIEW intent 的 data Uri → NavHost 路由。
     *
     * @param intent 外部传入的 VIEW intent（onCreate / onNewIntent）。
     * @return 可 navigate 的路由字符串；无法识别时返回 null（调用方回根页）。
     */
    fun resolve(intent: Intent?): String? {
        val data = intent?.data ?: return null
        return resolveUri(data)
    }

    /**
     * 纯函数入口：Uri → 路由（分离 intent 依赖，便于单测）。
     */
    fun resolveUri(uri: Uri): String? = when {
        // 官方阵容分享链接：https://rocom.qq.com/act/a20250703array/index.html?shareData=...
        uri.scheme == "https" && uri.host == HOST_ROCOM -> {
            val shareData = uri.getQueryParameter("shareData")?.trim()
            if (shareData.isNullOrEmpty()) null
            else "lineup_scan_result?code=${Uri.encode(shareData)}"
        }
        // B4-8 配装分享链接入站：https://loyshowdown.com/app/builds/{id}
        // （Web buildShareUrl 产出的投稿详情链接；Manifest 非 autoVerify，点击出选择器）
        uri.scheme == "https" && uri.host == HOST_SITE -> {
            val segments = uri.pathSegments
            if (segments.size == 3 && segments[0] == "app" && segments[1] == "builds") {
                "plaza_pet_build/${Uri.encode(segments[2])}"
            } else null
        }
        // 站内深链：loyshowdown://app/<path>
        uri.scheme == "loyshowdown" && uri.host == HOST_APP -> {
            val segments = uri.pathSegments
            when {
                // loyshowdown://app/article/{articleId}
                segments.size == 2 && segments[0] == "article" -> {
                    "article_detail/${Uri.encode(segments[1])}"
                }
                // loyshowdown://app/pets/{petId}
                segments.size == 2 && segments[0] == "pets" -> {
                    "pets/${Uri.encode(segments[1])}"
                }
                // loyshowdown://app/builds/{buildId}（B4-8 配装投稿详情）
                segments.size == 2 && segments[0] == "builds" -> {
                    "plaza_pet_build/${Uri.encode(segments[1])}"
                }
                else -> null
            }
        }
        else -> null
    }
}
