package com.loyshowdown.core.ui.components

import android.util.Base64
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import com.loyshowdown.core.data.constants.ServerConfig

/**
 * 头像图片模型解析（Coil `model` 入参）—— 统一处理服务端 `avatar_url` 的两种形态。
 *
 * 背景（ADR-049，2026-09-20）：头像链路复刻后，服务端 `users.avatar_url` 存的是
 * **短地址**——外部 URL 原样，或由本服务托管时的服务端**相对路径**
 * `/api/social/avatars/{user_id}`（服务端绝不下发 base64，否则每个列表响应会膨胀数百 KB，
 * 见 ADR-049 AD-6 修订）。2026-10 起托管地址携带 cache-buster 版本号
 * （`/api/social/avatars/{user_id}?v={timestamp}`，换头像即换 URL），Coil 按 URL 缓存
 * 自然随之失效——本解析器**不做任何缓存键改写**，URL 即缓存键。因此该字段可能是：
 * 1. 服务端相对路径（以 `/` 开头，可能带 ?v= query）—— 需补 [ServerConfig.BASE_URL] 前缀，否则 Coil 无法解析；
 * 2. 普通 URL（http/https）—— 原样交给 Coil 的 HttpUriFetcher；
 * 3. `data:` URL（base64 内联）—— 仅旧数据 / 客户端上送口径可能残留，见下方说明。
 *
 * `data:` URL 分支说明：**Coil 2.x 不支持 `data:` scheme**（coil-base 2.7 无
 * DataUriFetcher，直接传会「Unable to create a fetcher」→ 永远走 error 兜底），
 * 故此处先解出字节数组：Coil 内置 `ByteArrayMapper` → `ByteBufferFetcher` 可直接解码显示。
 * 服务端改为托管短路径后该分支已非主路径，保留作旧数据 / 兼容兜底。
 *
 * 复用位置：AuthorAvatar（core:ui）+ :app / feature 各屏的头像 Coil 调用点
 * （禁止各屏各写一份 data URL 解析，L2-011）。
 *
 * 返回 null 表示无可用图片 → 调用方**回落首字占位**（禁止伪造头像，映射 L1-019 禁止静默近似）。
 * 结果按 [avatarUrl] 包 remember 缓存：ByteArray 作缓存键按实例比较，每次重组新建会导致重复解码（L1-011）。
 */
@Composable
fun rememberAvatarImageModel(avatarUrl: String?): Any? = remember(avatarUrl) {
    val url = avatarUrl?.trim().orEmpty()
    when {
        url.isEmpty() -> null
        url.startsWith(DATA_URL_PREFIX, ignoreCase = true) -> decodeDataUrlPayload(url)
        url.startsWith("/") -> ServerConfig.BASE_URL.trimEnd('/') + url
        else -> url
    }
}

/** `data:` URL 前缀（大小写不敏感判定，见调用处）。 */
private const val DATA_URL_PREFIX = "data:"

/**
 * 解出 base64 data URL 的字节载荷（非法 / 非 base64 / 空载荷返回 null）。
 *
 * 仅支持 `data:...;base64,<payload>` 形态（客户端上送口径）；非 base64 的
 * `data:` URL 不在契约内，交由兜底占位处理，不做静默转换。
 */
private fun decodeDataUrlPayload(dataUrl: String): ByteArray? = try {
    val commaIndex = dataUrl.indexOf(',')
    if (commaIndex <= 0) {
        null
    } else {
        // Base64.DEFAULT 容忍换行（长 base64 串可能带折行）。
        Base64.decode(dataUrl.substring(commaIndex + 1), Base64.DEFAULT).takeIf { it.isNotEmpty() }
    }
} catch (_: IllegalArgumentException) {
    null
}
