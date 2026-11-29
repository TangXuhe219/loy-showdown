package com.loyshowdown.core.data.repository

import android.app.Application
import android.content.Context
import android.util.Log
import java.io.File
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 分享图自定义背景存储（2026-09-16，对齐 Flutter shareSettings.backgroundImagePath）。
 *
 * 实际实现效果：
 * - 背景图路径持久化于 SharedPreferences（key=background_image_path；null=使用默认底色），
 *   写入方为 ShareBackgroundCropScreen（选图→框选裁剪→PNG 落盘后回写路径）
 * - 消费方为 LineupShareScreen（分享卡渲染自定义背景，缺省回退奶油底色）
 * - [savePng] 把裁剪产物写 filesDir/share_backgrounds/（应用私有目录，免存储权限），
 *   返回绝对路径
 *
 * ✅ 符合 L1-013（文件 IO 收敛 Repository）、L2-017（同步轻量 IO：prefs + 小文件写）
 */
@Singleton
class ShareBackgroundStore @Inject constructor(
    private val application: Application,
) {

    private val prefs = application.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    /** 当前自定义背景图绝对路径（null = 未设置，分享卡用默认奶油底色）。 */
    fun getBackgroundPath(): String? =
        prefs.getString(KEY_BACKGROUND_PATH, null)?.takeIf { File(it).exists() }

    /** 写入/清除（[path]=null）背景路径。 */
    fun setBackgroundPath(path: String?) {
        prefs.edit().apply {
            if (path == null) remove(KEY_BACKGROUND_PATH) else putString(KEY_BACKGROUND_PATH, path)
        }.apply()
        Log.i("LoyShowdown", "[ShareBackgroundStore] 背景路径更新: $path")
    }

    /** 保存 PNG 字节到应用私有目录，返回绝对路径。 */
    fun savePng(bytes: ByteArray): String {
        val dir = File(application.filesDir, DIR_NAME).apply { if (!exists()) mkdirs() }
        val file = File(dir, "bg_${System.currentTimeMillis()}.png")
        file.writeBytes(bytes)
        Log.i("LoyShowdown", "[ShareBackgroundStore] 背景图已保存: ${file.absolutePath} (${bytes.size}B)")
        return file.absolutePath
    }

    private companion object {
        const val PREFS_NAME = "share_background_prefs"
        const val KEY_BACKGROUND_PATH = "background_image_path"
        const val DIR_NAME = "share_backgrounds"
    }
}
