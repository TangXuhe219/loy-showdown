package com.loyshowdown.feature.tools.ui.screens

import android.graphics.Bitmap
import android.widget.Toast
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.SaveAlt
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.loyshowdown.core.ui.components.TraitIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.util.capturePngBytes
import com.loyshowdown.core.ui.util.savePngToGallery
import com.loyshowdown.core.ui.util.sharePngFile
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.ui.components.TraitRatingBoard
import com.loyshowdown.feature.tools.viewmodel.TraitRatingViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 特性评级分享图导出（B4-4 2b，对齐 Web TraitRatingPage exportShareImage）。
 *
 * 实际实现效果：
 * - 固定 900×1200 竖版分享卡（录制层 GraphicsLayer record → capturePngBytes）：
 *   标题「我的特性评级」+ 副行「已解锁 X/Y · 我的评价」+ 档区瓦片墙（只含已评瓦片，
 *   恒按 MINE 分档，对齐 Web shareBoard 语义）+ 页脚（品牌 loyshowdown.com + QR 指向站点首页）；
 * - 保存到相册（MediaStore）/ 系统分享，双动作 + busy 态（对齐 LineupShareScreen 先例）；
 * - [names] 非空 = 勾选子集分享（仅含勾选瓦片）；空 = 全量已评；
 * - 分享图配色为图片设计（静态实值），非 UI 令牌（对齐 Web SHARE_COLORS 先例）。
 * ✅ 符合 L1-003（仅渲染+导出）、L2-011（导出工具复用 ImageExportUtils）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TraitRatingShareScreen(
    navController: NavController,
    /** 勾选子集（URL 编码逗号分隔特性名；空 = 全量已评）。 */
    names: String?,
    viewModel: TraitRatingViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val graphicsLayer = rememberGraphicsLayer()
    var busy by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        if (uiState.rows.isEmpty()) viewModel.load()
    }

    // 分享板：MINE 分档，names 非空过滤子集（对齐 Web shareBoard = buildRatingBoard(rows.filter(选中), "mine")）。
    val selected: Set<String>? = names
        ?.split(",")
        ?.map { it.trim() }
        ?.filter { it.isNotBlank() }
        ?.toSet()
    val shareRows = uiState.rows.filter { it.myTier != null && (selected == null || it.traitName in selected) }
    val board = remember(shareRows) {
        TraitRatingBoard.buildRatingBoard(shareRows, TraitRatingBoard.RatingBoardMode.MINE)
    }

    suspend fun export(save: Boolean) {
        busy = true
        try {
            val bytes = graphicsLayer.capturePngBytes()
            if (bytes == null) {
                Toast.makeText(context, context.getString(R.string.trait_board_share_failed), Toast.LENGTH_SHORT).show()
                return
            }
            val fileName = "trait_ratings_${System.currentTimeMillis()}.png"
            if (save) {
                val ok = withContext(Dispatchers.IO) { savePngToGallery(context, bytes, fileName) }
                Toast.makeText(
                    context,
                    context.getString(if (ok) R.string.trait_board_share_saved else R.string.trait_board_share_failed),
                    Toast.LENGTH_SHORT,
                ).show()
            } else {
                sharePngFile(context, bytes, fileName, context.getString(R.string.trait_board_share_title))
            }
        } finally {
            busy = false
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.trait_board_share_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = null)
                    }
                },
                actions = {
                    // 保存到相册
                    IconButton(onClick = { scope.launch { export(save = true) } }, enabled = !busy && shareRows.isNotEmpty()) {
                        Icon(Icons.Outlined.SaveAlt, contentDescription = stringResource(R.string.trait_board_share_save))
                    }
                    // 系统分享
                    IconButton(onClick = { scope.launch { export(save = false) } }, enabled = !busy && shareRows.isNotEmpty()) {
                        Icon(Icons.Outlined.Share, contentDescription = stringResource(R.string.trait_board_share_action))
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
            contentAlignment = Alignment.TopCenter,
        ) {
            if (busy) {
                CircularProgressIndicator(modifier = Modifier.size(48.dp))
            }
            // 预览：按可用宽度缩放（录制层恒 900×1200 满分辨率）。
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(900f / 1200f)
                    .padding(Tokens.Spacing.Md),
            ) {
                ShareCardContent(
                    graphicsLayer = graphicsLayer,
                    board = board,
                    total = uiState.rows.count { it.myTier != null },
                )
            }
        }
    }
}

/** 分享卡内容（录制对象；固定 900×1200，静态实值配色对齐 Web SHARE_COLORS）。 */
@Composable
private fun ShareCardContent(
    graphicsLayer: GraphicsLayer,
    board: TraitRatingBoard.RatingBoard,
    total: Int,
) {
    // 简化瓦片布局：>24 块切纯图标模式（对齐 Web computeShareTileLayout 的两档语义）。
    val dense = board.ratedCount > 24
    val qrBitmap = remember { generateSiteQrBitmap(size = 220) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .drawWithContent {
                graphicsLayer.record { this@drawWithContent.drawContent() }
                drawLayer(graphicsLayer)
            }
            .background(ShareCardBackground),
    ) {
        Column(modifier = Modifier.padding(36.dp)) {
            Text(
                text = stringResource(R.string.trait_board_share_title),
                fontSize = 40.sp,
                fontWeight = FontWeight.ExtraBold,
                color = ShareCardText,
            )
            Text(
                text = stringResource(R.string.trait_board_share_subtitle, board.ratedCount, total),
                fontSize = 20.sp,
                color = ShareCardTextSecondary,
            )
            Spacer(Modifier.height(24.dp))
            // 档区瓦片墙（权重铺满；每区 header + LazyVerticalGrid 内嵌不可滚动态网格）。
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                board.sections.forEach { section ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(12.dp))
                                .background(TierShareColor(section.tier)),
                        ) {}
                        Spacer(Modifier.width(10.dp))
                        Text(
                            text = "${section.tier}档 · ${section.entries.size}",
                            fontSize = 22.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = ShareCardText,
                        )
                    }
                    LazyVerticalGrid(
                        columns = GridCells.Fixed(if (dense) 8 else 5),
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                        userScrollEnabled = false,
                        modifier = Modifier.height(((section.entries.size / (if (dense) 8 else 5) + 1) * 96).dp),
                    ) {
                        items(section.entries) { row ->
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                TraitIcon(traitName = row.traitName, size = if (dense) 60.dp else 84.dp)
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.height(20.dp))
            // 页脚：品牌 + QR（指向站点首页，对齐 Web；生成失败回落纯文字不阻断）。
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.trait_board_share_footer_brand),
                        fontSize = 24.sp,
                        fontWeight = FontWeight.Bold,
                        color = ShareCardText,
                    )
                    Text(
                        text = "loyshowdown.com",
                        fontSize = 18.sp,
                        color = ShareCardTextSecondary,
                    )
                }
                val qr = qrBitmap
                if (qr != null) {
                    Image(
                        bitmap = qr.asImageBitmap(),
                        contentDescription = null,
                        modifier = Modifier.size(66.dp),
                    )
                }
            }
        }
    }
}

/** 站点首页 QR（对齐 Web QRCode.toDataURL("https://loyshowdown.com")；失败 null 回落纯文字）。 */
private fun generateSiteQrBitmap(size: Int): Bitmap? = try {
    val hints = mapOf(
        EncodeHintType.MARGIN to 1,
        EncodeHintType.CHARACTER_SET to "UTF-8",
    )
    val matrix = QRCodeWriter().encode("https://loyshowdown.com", BarcodeFormat.QR_CODE, size, size, hints)
    val pixels = IntArray(size * size)
    for (y in 0 until size) {
        for (x in 0 until size) {
            pixels[y * size + x] = if (matrix.get(x, y)) 0xFF1A1F36.toInt() else 0xFFFFFFFF.toInt()
        }
    }
    Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888).apply { setPixels(pixels, 0, size, 0, 0, size, size) }
} catch (e: Exception) {
    null
}

// ── 分享图静态实值配色（对齐 Web SHARE_COLORS；图片设计非 UI 令牌先例）──
// @theme-fixed: 分享图是「导出图片」的固定画板，不随 App 主题切换（对齐 Web SHARE_COLORS 先例，
// 图片产物要在任何主题下保持同一视觉），故刻意不取 LoyThemeColors。
private val ShareCardBackground = androidx.compose.ui.graphics.Color(0xFFFBF8F3) // @theme-fixed
private val ShareCardText = androidx.compose.ui.graphics.Color(0xE3000000) // @theme-fixed
private val ShareCardTextSecondary = androidx.compose.ui.graphics.Color(0x99000000) // @theme-fixed

/** 分享档色（speedTier 前四静态 hex + tier1 primary + tier0 灰，对齐 Web SHARE_TIER_COLORS）。 */
private fun TierShareColor(tier: Int) = when (tier) {
    // @theme-fixed: 档位色是数据语义色板（同 speedTier 规则），暗色不变
    5 -> androidx.compose.ui.graphics.Color(0xFFE84026) // @theme-fixed
    4 -> androidx.compose.ui.graphics.Color(0xFFED6F21) // @theme-fixed
    3 -> androidx.compose.ui.graphics.Color(0xFFFF9800) // @theme-fixed
    2 -> androidx.compose.ui.graphics.Color(0xFF64BB5C) // @theme-fixed
    1 -> androidx.compose.ui.graphics.Color(0xFF5E7EA2) // @theme-fixed
    else -> androidx.compose.ui.graphics.Color(0x40000000) // @theme-fixed
}
