package com.loyshowdown.core.ui.util

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.provider.MediaStore
// Compose 1.7（BOM 2024.12.01）GraphicsLayer 位于 ui.graphics.layer 包（1.8 才升顶层）。
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File

/**
 * 位图导出公共工具：GraphicsLayer 截图 → PNG 字节 → 相册保存 / 系统分享。
 *
 * L2-011 提取自 feature/team LineupShareScreen（原私有函数逐字上移，行为不变），
 * 供阵容分享图（lineup_share）与属性克制表导出（type_chart）等共用。
 *
 * 权限口径：API 29+ 走 MediaStore RELATIVE_PATH 免存储权限；分享走 FileProvider
 * （authority = "${packageName}.fileprovider"，paths 需覆盖 cacheDir/share_images，
 * app 模块 AndroidManifest + res/xml/file_paths.xml 已登记）。
 *
 * ✅ 符合 L1-013（IO 收敛在工具层，UI 仅调用）、L2-011（公共逻辑提取）
 */

/**
 * 截取 [GraphicsLayer] 已录制内容为 PNG 字节。
 *
 * 调用方须先经 `Modifier.drawWithContent { layer.record { drawContent() }; drawLayer(layer) }`
 * 完成录制（录制时机见各页面）；失败（图层未录制 / 位图转换异常）返回 null。
 */
suspend fun GraphicsLayer.capturePngBytes(): ByteArray? = withContext(Dispatchers.Default) {
    try {
        val image = toImageBitmap()
        val bitmap = image.asAndroidBitmap()
        try {
            ByteArrayOutputStream().use { out ->
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
                out.toByteArray()
            }
        } finally {
            bitmap.recycle()
        }
    } catch (e: Exception) {
        null
    }
}

/** 保存 PNG 到系统相册（MediaStore；API 29+ 走 RELATIVE_PATH 免权限，落 Pictures/Loy Showdown）。 */
fun savePngToGallery(context: Context, bytes: ByteArray, fileName: String): Boolean {
    return try {
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Loy Showdown")
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
        }
        val uri = context.contentResolver.insert(
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
            values,
        ) ?: return false
        context.contentResolver.openOutputStream(uri)?.use { it.write(bytes) } ?: return false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            values.clear()
            values.put(MediaStore.Images.Media.IS_PENDING, 0)
            context.contentResolver.update(uri, values, null, null)
        }
        true
    } catch (e: Exception) {
        false
    }
}

/** 写 cacheDir/share_images 临时文件后经 FileProvider 拉起系统分享（对齐 Flutter _onShareImage）。 */
fun sharePngFile(context: Context, bytes: ByteArray, fileName: String, chooserTitle: String) {
    val dir = File(context.cacheDir, "share_images")
    if (!dir.exists()) dir.mkdirs()
    val file = File(dir, fileName)
    file.writeBytes(bytes)
    val uri = FileProvider.getUriForFile(
        context,
        "${context.packageName}.fileprovider",
        file,
    )
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = "image/png"
        putExtra(Intent.EXTRA_STREAM, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    context.startActivity(Intent.createChooser(intent, chooserTitle))
}
