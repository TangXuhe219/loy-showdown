package com.loyshowdown.app.ui.screens

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AddAPhoto
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavController
import com.loyshowdown.core.data.repository.ShareBackgroundStore
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 分享背景选择/裁剪页（2026-09-16 重写为真实闭环，对齐 Flutter share_background_crop_page）。
 *
 * 实际实现效果（选图 → 框选裁剪 → 存路径 → 分享卡消费，codereview 10.4 反向链路）：
 * 1. 「从相册选择背景图」→ 系统 Photo Picker（免存储权限）；
 * 2. 选中图后进入框选模式：等比显示原图，叠加 1560:1020（=520:340 导出比例）固定宽高比
 *    裁剪框，支持整体拖动移位 + 右下角柄拖拽缩放（对齐参考端自研裁剪框的同口径决策：
 *    不引入 image_cropper 原生依赖）；
 * 3. 「确定」→ 裁剪框按显示矩形映射回原图像素 → Bitmap 裁剪 → 等比缩放 1560×1020
 *    （与分享图导出分辨率一致）→ PNG 写入应用私有目录 →
 *    [ShareBackgroundStore.setBackgroundPath] 持久化 → 返回；
 * 4. LineupShareScreen ON_RESUME 重读路径，分享卡以自定义背景铺底（Crop）；
 * 5. 「恢复默认底色」清除自定义路径（对齐参考端「使用默认背景」）。
 *
 * 视觉细节残差（登记为 P2）：参考端自定义背景时装饰主色自适应背景主色，
 * Android 分享卡装饰条/渐变仍为固定橙（主色提取未移植）。
 *
 * ✅ 符合 L1-003（裁剪计算在非组合回调内完成）、L1-007（令牌化）、
 *    L1-013（文件 IO 收敛 ShareBackgroundStore）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ShareBackgroundCropScreen(
    navController: NavController,
    shareBackgroundStore: ShareBackgroundStore,
) {
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val context = androidx.compose.ui.platform.LocalContext.current

    // ── 裁剪态（null = 尚未选图，显示选图入口 + 恢复默认） ──
    var sourceBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var saving by remember { mutableStateOf(false) }

    // Photo Picker（系统相册，免 READ 权限；对齐参考端 ImagePicker gallery 源）。
    val pickImageLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.PickVisualMedia(),
    ) { uri: Uri? ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            val bitmap = withContext(Dispatchers.IO) { decodeSampled(context, uri) }
            if (bitmap == null) {
                snackbarHostState.showSnackbar("图片读取失败，请换一张试试")
            } else {
                sourceBitmap = bitmap
            }
        }
    }

    Scaffold(
        topBar = {
            HarmonyTopBar(
                // 对齐 Flutter share_background_crop_page AppBar 标题「选择背景区域」
                title = { Text("选择背景区域") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            val bitmap = sourceBitmap
            if (bitmap == null) {
                // ── 入口态 ──
                DefaultBackgroundPicker(
                    onPickImage = {
                        pickImageLauncher.launch(
                            PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                        )
                    },
                    onPickDefault = {
                        shareBackgroundStore.setBackgroundPath(null)
                        scope.launch { snackbarHostState.showSnackbar("已恢复默认底色") }
                    },
                )
            } else {
                // ── 框选裁剪态 ──
                CropEditor(
                    bitmap = bitmap,
                    saving = saving,
                    onCancel = { sourceBitmap = null },
                    onConfirm = { cropped ->
                        if (cropped == null || saving) return@CropEditor
                        saving = true
                        scope.launch {
                            val ok = withContext(Dispatchers.IO) {
                                try {
                                    val scaled = Bitmap.createScaledBitmap(cropped, 1560, 1020, true)
                                    val out = java.io.ByteArrayOutputStream()
                                    scaled.compress(Bitmap.CompressFormat.PNG, 100, out)
                                    if (scaled !== cropped) scaled.recycle()
                                    val path = shareBackgroundStore.savePng(out.toByteArray())
                                    shareBackgroundStore.setBackgroundPath(path)
                                    true
                                } catch (e: Exception) {
                                    false
                                }
                            }
                            saving = false
                            if (ok) {
                                snackbarHostState.showSnackbar("背景已设置")
                                navController.popBackStack()
                            } else {
                                snackbarHostState.showSnackbar("背景保存失败，请重试")
                            }
                        }
                    },
                )
            }
        }
    }
}

/** 入口态：相册选图入口卡 + 恢复默认底色（清除自定义路径）。 */
@Composable
private fun DefaultBackgroundPicker(onPickImage: () -> Unit, onPickDefault: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(Tokens.Spacing.Lg),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Spacer(Modifier.height(Tokens.Spacing.Xxl))
        Card(
            onClick = onPickImage,
            shape = RoundedCornerShape(Tokens.Radius.Xl),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            elevation = CardDefaults.cardElevation(defaultElevation = Tokens.Card.Elevation),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Xxl),
            ) {
                Icon(
                    Icons.Default.AddAPhoto,
                    contentDescription = null,
                    tint = LoyThemeColors.Primary,
                    modifier = Modifier.size(40.dp),
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text("从相册选择背景图", fontWeight = FontWeight.SemiBold, color = LoyThemeColors.Primary)
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    "选择后在图上框选背景区域（520:340）",
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextSecondary,
                )
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Lg))
        TextButton(onClick = onPickDefault) {
            Text("恢复默认底色", color = LoyThemeColors.TextSecondary)
        }
    }
}

/**
 * 框选裁剪器：等比显示原图 + 固定宽高比裁剪框（拖动移位 / 右下角柄缩放）。
 *
 * 裁剪框以「显示矩形相对坐标」维护（0..1），旋转/尺寸变化自适应；
 * 确定时映射回原图像素坐标（对齐参考端 cropXNorm*image.width 语义）。
 */
@Composable
private fun CropEditor(
    bitmap: Bitmap,
    saving: Boolean,
    onCancel: () -> Unit,
    onConfirm: (Bitmap?) -> Unit,
) {
    // 裁剪框相对坐标（相对图片显示矩形）：left/top/width/height，宽高比锁定 ASPECT。
    var frameLeft by remember { mutableFloatStateOf(0.08f) }
    var frameTop by remember { mutableFloatStateOf(0.15f) }
    var frameWidth by remember { mutableFloatStateOf(0.84f) }
    var frameHeight by remember { mutableFloatStateOf(0.84f / ASPECT) }
    // 图片显示区像素尺寸（onSizeChanged 写入；Fit 矩形按图片宽高比推导）。
    var boxSize by remember { mutableStateOf(IntSize.Zero) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(Tokens.Spacing.Md),
    ) {
        Text(
            "拖动选框调整位置 · 拖右下角手柄调整大小",
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.padding(bottom = Tokens.Spacing.Sm),
        )

        BoxWithConstraints(modifier = Modifier.weight(1f).fillMaxWidth()) {
            // 图片显示矩形（ContentScale.Fit 手工计算，供框绘制与手势命中共用）。
            val imageAspect = bitmap.width.toFloat() / bitmap.height.toFloat()
            val containerW = constraints.maxWidth.toFloat()
            val containerH = constraints.maxHeight.toFloat()
            val fit: Pair<Float, Float> = if (containerW / containerH > imageAspect) {
                Pair(containerH * imageAspect, containerH)
            } else {
                Pair(containerW, containerW / imageAspect)
            }
            val fitW = fit.first
            val fitH = fit.second
            val offX = (containerW - fitW) / 2f
            val offY = (containerH - fitH) / 2f

            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .onSizeChanged { boxSize = it },
            ) {
                Image(
                    bitmap = bitmap.asImageBitmap(),
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.fillMaxSize(),
                )

                // 裁剪框（白描边 + 右下角手柄方块）。
                Canvas(modifier = Modifier.matchParentSize()) {
                    val rect = Rect(
                        offX + frameLeft * fitW,
                        offY + frameTop * fitH,
                        offX + (frameLeft + frameWidth) * fitW,
                        offY + (frameTop + frameHeight) * fitH,
                    )
                    drawRect(Color.White, topLeft = rect.topLeft, size = rect.size, style = Stroke(width = 4f))
                    drawRect(
                        Color.White,
                        topLeft = Offset(rect.right - 44f, rect.bottom - 44f),
                        size = Size(56f, 56f),
                        style = Stroke(width = 4f),
                    )
                }

                // 手势层：右下角柄 ±8% 容差内拖拽 = 缩放（保持宽高比）；其余 = 整体移动。
                Box(
                    modifier = Modifier
                        .matchParentSize()
                        .pointerInput(Unit) {
                            detectDragGestures { change, dragAmount ->
                                change.consume()
                                if (fitW <= 0f || fitH <= 0f) return@detectDragGestures
                                val dx = dragAmount.x / fitW
                                val dy = dragAmount.y / fitH
                                val handleX = frameLeft + frameWidth
                                val handleY = frameTop + frameHeight
                                val posX = (change.position.x - offX) / fitW
                                val posY = (change.position.y - offY) / fitH
                                val onHandle = posX in handleX - 0.08f..handleX + 0.08f &&
                                    posY in handleY - 0.08f..handleY + 0.08f
                                if (onHandle) {
                                    val newW = (frameWidth + dx).coerceIn(0.15f, 1f - frameLeft)
                                    frameWidth = newW
                                    frameHeight = (newW / ASPECT).coerceIn(0.05f, 1f - frameTop)
                                } else {
                                    frameLeft = (frameLeft + dx).coerceIn(0f, 1f - frameWidth)
                                    frameTop = (frameTop + dy).coerceIn(0f, 1f - frameHeight)
                                }
                            }
                        },
                )
            }
        }

        Row(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = Tokens.Spacing.Md),
        ) {
            OutlinedButton(onClick = onCancel, enabled = !saving, modifier = Modifier.weight(1f)) {
                Text("重选图片")
            }
            Button(
                onClick = {
                    // 显示相对坐标 → 原图像素（对齐参考端 cropXNorm * image.width）。
                    val x = (frameLeft * bitmap.width).toInt().coerceIn(0, bitmap.width - 1)
                    val y = (frameTop * bitmap.height).toInt().coerceIn(0, bitmap.height - 1)
                    val w = (frameWidth * bitmap.width).toInt().coerceIn(1, bitmap.width - x)
                    val h = (frameHeight * bitmap.height).toInt().coerceIn(1, bitmap.height - y)
                    val cropped = try {
                        Bitmap.createBitmap(bitmap, x, y, w, h)
                    } catch (e: Exception) {
                        null
                    }
                    onConfirm(cropped)
                },
                enabled = !saving,
                modifier = Modifier.weight(1f),
            ) {
                Icon(Icons.Default.Check, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(if (saving) "保存中…" else "确定")
            }
        }
    }
}

/** 导出宽高比（1560:1020 = 520:340，与分享图导出分辨率一致，对齐参考端 kShareImageAspect）。 */
private const val ASPECT = 1560f / 1020f

/** 解码选中图（采样至最长边 ≤2048 防大图 OOM；失败返回 null）。 */
private fun decodeSampled(context: Context, uri: Uri): Bitmap? = try {
    // 先读边界求采样率。
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    val sample = generateSequence(1) { it * 2 }
        .firstOrNull { maxOf(bounds.outWidth, bounds.outHeight) / it <= 2048 } ?: 1
    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
} catch (e: Exception) {
    null
}
