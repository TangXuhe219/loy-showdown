package com.loyshowdown.app.overlay

import android.content.Context
import android.graphics.BitmapFactory
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap

/**
 * 官方效果图标（ADR-199 图集；ADR-255 D3 接入）。
 *
 * 资产：`assets/icons/effects/frame_<buffId>.png`（223 帧，随 APK 打包——
 * `android/app/build.gradle.kts` 的 `assets.srcDir("../../assets")`）。
 *
 * 口径（与桌面 `statusIcons.ts::effectIconUrl` 同源）：
 * - **按 buffId 精确命中**，不做名字模糊匹配；
 * - 未命中 ⇒ 返回 null，**渲染层不占位**（桌面 2026-11-02 实机：旧实现取 label 前两字当文字图标，
 *   导致「最好 最好的伙伴」重复上屏）；
 * - 结果进程内缓存（同 id 只解码一次）。
 */
internal object EffectIcons {
    private val cache = HashMap<Long, ImageBitmap?>()

    fun forBuff(context: Context, buffId: Long): ImageBitmap? {
        if (buffId <= 0L) return null
        cache[buffId]?.let { return it }
        if (cache.containsKey(buffId)) return null
        val bitmap = runCatching {
            context.assets.open("icons/effects/frame_$buffId.png").use { input ->
                BitmapFactory.decodeStream(input)?.asImageBitmap()
            }
        }.getOrNull()
        cache[buffId] = bitmap
        return bitmap
    }
}
