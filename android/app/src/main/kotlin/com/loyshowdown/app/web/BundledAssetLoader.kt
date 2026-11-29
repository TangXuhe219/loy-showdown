package com.loyshowdown.app.web

import android.content.res.AssetManager
import android.net.Uri
import android.util.Log
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.io.FileNotFoundException

/**
 * 壳内打包资源加载器（ADR-385 P1.5 · 2026-11-22）。
 *
 * 壳以 `https://appassets.androidplatform.net/app/` 作为页面 origin，由
 * `WebViewClient.shouldInterceptRequest` 把 `/app/…` 映射到 APK `assets/web/…`。
 * 这样页面仍在「https 正常 origin」下运行（localStorage / fetch / module / wasm 均正常），
 * 又不依赖网络加载 UI。
 *
 * 约定：
 * - 资源由 `syncWebShellAssets` 从 `web-app/dist` 复制到 `assets/web/`；
 * - 无扩展名的站内路由回落到 `web/index.html`（SPA）；
 * - 只服务本 host 的 GET，路径禁止 `..` / `\`，其余一律 404。
 *
 * ✅ 符合 L1-013（前端 IO 经统一接口；此处仅静态资源）/ L1-019（缺失显式 404，不静默）
 */
class BundledAssetLoader(private val assets: AssetManager) {

    fun load(uri: Uri): WebResourceResponse? {
        if (uri.scheme != "https" || uri.host != HOST) return null
        val path = uri.path ?: return notFound()
        if (!path.startsWith(PATH_PREFIX)) return notFound()

        var relative = path.removePrefix(PATH_PREFIX)
        if (relative.contains("..") || relative.contains('\\')) return notFound()
        // 无扩展名 = SPA 路由（/app/、/app/articles/123…）→ index.html
        if (relative.isEmpty() || !relative.substringAfterLast('/').contains('.')) {
            relative = "index.html"
        }

        val assetPath = "web/$relative"
        return try {
            val stream = assets.open(assetPath, AssetManager.ACCESS_STREAMING)
            WebResourceResponse(
                mimeOf(relative),
                encodingOf(relative),
                200,
                "OK",
                headersFor(relative),
                stream,
            )
        } catch (e: FileNotFoundException) {
            Log.w(TAG, "打包资源缺失：$assetPath")
            notFound()
        } catch (e: Exception) {
            Log.w(TAG, "打包资源读取失败：$assetPath", e)
            notFound()
        }
    }

    private fun notFound(): WebResourceResponse = WebResourceResponse(
        "text/plain",
        "utf-8",
        404,
        "Not Found",
        mapOf("Cache-Control" to "no-cache"),
        ByteArrayInputStream("Not Found".toByteArray()),
    )

    private fun headersFor(relative: String): Map<String, String> {
        val cache = when {
            relative == "index.html" ||
                relative.startsWith("data/") ||
                relative == "manifest.webmanifest" -> "no-cache"
            // Vite 产物 name-HASH.ext：内容寻址，可长缓存
            HASHED_ASSET.containsMatchIn(relative) ->
                "public, max-age=31536000, immutable"
            else -> "public, max-age=604800"
        }
        return mapOf("Cache-Control" to cache)
    }

    private fun encodingOf(relative: String): String? = when (extensionOf(relative)) {
        "html", "js", "mjs", "css", "json", "webmanifest", "svg", "txt", "map" -> "utf-8"
        else -> null
    }

    private fun mimeOf(relative: String): String = when (extensionOf(relative)) {
        "html" -> "text/html"
        "js", "mjs" -> "application/javascript"
        "css" -> "text/css"
        "json" -> "application/json"
        "webmanifest" -> "application/manifest+json"
        "wasm" -> "application/wasm"
        "webp" -> "image/webp"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "svg" -> "image/svg+xml"
        "ico" -> "image/x-icon"
        "woff2" -> "font/woff2"
        "woff" -> "font/woff"
        "ttf" -> "font/ttf"
        "otf" -> "font/otf"
        "mp3" -> "audio/mpeg"
        "mp4" -> "video/mp4"
        "webm" -> "video/webm"
        "bin", "onnx", "tflite" -> "application/octet-stream"
        "txt", "map" -> "text/plain"
        else -> "application/octet-stream"
    }

    private fun extensionOf(relative: String): String =
        relative.substringAfterLast('.', "").lowercase()

    companion object {
        const val HOST = "appassets.androidplatform.net"
        const val PATH_PREFIX = "/app/"
        const val BASE_URL = "https://$HOST$PATH_PREFIX"
        private const val TAG = "BundledAssets"
        private val HASHED_ASSET = Regex("-[A-Za-z0-9_-]{8}\\.[A-Za-z0-9]+$")
    }
}
