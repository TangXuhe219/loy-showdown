package com.loyshowdown.feature.team.ui.screens

import android.content.Context
import android.graphics.Bitmap
import android.widget.Toast
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Save
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import coil.compose.SubcomposeAsyncImage
import com.loyshowdown.core.data.model.ResonanceMagics
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.ResonanceMagicIcon
import com.loyshowdown.core.ui.components.SkillIcon
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.util.capturePngBytes
import com.loyshowdown.core.ui.util.savePngToGallery
import com.loyshowdown.core.ui.util.sharePngFile
import com.loyshowdown.feature.team.R
import com.loyshowdown.feature.team.viewmodel.LineupShareViewModel
import com.loyshowdown.feature.team.viewmodel.LineupShareViewModel.SharePet
import com.loyshowdown.feature.team.viewmodel.LineupShareViewModel.ShareSkill
import com.loyshowdown.feature.team.viewmodel.LineupShareViewModel.UiState
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// 分享图画布散件色（模板排版常量，ADR-072 C6；改动即变分享图）
private val ShareSubtitleWhite = Color(0xE0FFFFFF)
private val ShareSiteLinkWhite = Color(0xCCFFFFFF) // 底部站点链接白（80%，弱于提示文案）
private val ShareCardShadow = Color(0x1F000000)
private val ShareSoftShadow = Color(0x14000000)

private val ShareSloganSize = 9.5.sp // 分享图画布：宣传语小字（画布排版常量）

/**
 * 阵容分享页 —— 对齐 Flutter lineup_share_page（官方风格横版分享图 780×480）。
 *
 * 实际实现效果（2026-08-23）：
 * - [LineupShareViewModel] 将阵容码解码并解析出精灵/性格/IV/技能/血脉数据；
 * - 页面主体 = 780×480 横版分享图预览（左侧 74%：队伍标题 + 共鸣魔法 + 2×3 精灵卡；
 *   右侧 26%：品牌渐变区 + QR 码），经 FittedBox 等比缩放预览；
 * - 顶栏 actions「保存图片 / 分享」：分享图内容在固定 780×480 层上录制
 *   （[rememberGraphicsLayer]），截图为 PNG 保存到相册（MediaStore）/ 经 FileProvider
 *   系统分享（对齐 Flutter _onSaveImage / _onShareImage）。
 *
 * 分享图散件排版为官方风格常量（对齐 Flutter lineup_share_page / Web lineupShareCanvas），
 * 属图片本身设计而非应用 UI 令牌，故本地常量维护。
 * 主题色为智能配色（2026-10-25 用户口径）：依据队伍属性色自动派生（本文件
 * [deriveSmartAccent]，与 Web lineupShareCanvas.deriveAccentFromTypes 同口径），
 * Android 无主题色选择器，智能配色始终生效；AccentColor 仅作空队兜底。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-013（数据经 ViewModel）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LineupShareScreen(
    lineupCode: String,
    teamName: String = "未命名阵容",
    navController: NavController,
    viewModel: LineupShareViewModel = hiltViewModel(),
) {
    val context = LocalContext.current
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    // 分享图录制层：内容固定 780×480 录制，预览经 FittedBox 缩放，截图取全分辨率。
    val graphicsLayer = rememberGraphicsLayer()
    // 页面滚动状态（供回到顶部浮球判定显隐）。
    val scrollState = rememberScrollState()

    LaunchedEffect(lineupCode, teamName) {
        viewModel.resolve(lineupCode, teamName)
    }

    // 从背景裁剪页返回时重读自定义背景路径（ON_RESUME 刷新，模式同 TeamListScreen）。
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) viewModel.refreshBackground()
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    Scaffold(
        topBar = {
            HarmonyTopBar(
                title = { Text("分享阵容", fontSize = Tokens.Text.TitleLargeSize, fontWeight = FontWeight.Bold) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = {
                    // 对齐 Flutter AppBar actions：保存图片 / 分享（原生平台）。
                    if (busy) {
                        Box(
                            modifier = Modifier
                                .padding(horizontal = Tokens.Spacing.Md)
                                .fillMaxHeight(),
                            contentAlignment = Alignment.Center,
                        ) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(20.dp),
                                strokeWidth = 2.5.dp,
                            )
                        }
                    } else {
                        IconButton(
                            onClick = {
                                scope.launch {
                                    busy = true
                                    try {
                                        val bytes = graphicsLayer.capturePngBytes()
                                        if (bytes == null) {
                                            toast(context, "图片生成失败，请重试")
                                            return@launch
                                        }
                                        val ok = withContext(Dispatchers.IO) {
                                            savePngToGallery(context, bytes, shareImageFileName())
                                        }
                                        toast(context, if (ok) "已保存到相册" else "保存失败，请检查相册权限")
                                    } finally {
                                        busy = false
                                    }
                                }
                            },
                            enabled = uiState.pets.isNotEmpty() && !uiState.loading,
                        ) {
                            Icon(
                                Icons.Filled.Save,
                                contentDescription = "保存图片",
                                tint = LoyThemeColors.TextPrimary,
                            )
                        }
                        IconButton(
                            onClick = {
                                scope.launch {
                                    busy = true
                                    try {
                                        val bytes = graphicsLayer.capturePngBytes()
                                        if (bytes == null) {
                                            toast(context, "图片生成失败，请重试")
                                            return@launch
                                        }
                                        withContext(Dispatchers.IO) {
                                            sharePngFile(context, bytes, shareImageFileName(), "分享阵容图")
                                        }
                                    } finally {
                                        busy = false
                                    }
                                }
                            },
                            enabled = uiState.pets.isNotEmpty() && !uiState.loading,
                        ) {
                            Icon(
                                Icons.Filled.Share,
                                contentDescription = "分享",
                                tint = LoyThemeColors.TextPrimary,
                            )
                        }
                    }
                },
            )
        },
        floatingActionButton = {
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
            BackToTopFab(scrollState = scrollState)
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(scrollState)
                .padding(Tokens.Spacing.Md),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // ── 自定义背景行（对齐 Flutter lineup_share_page 自定义背景入口：
            // 「选择背景图」跳裁剪页（选图→框选裁剪 520:340→保存）；已设置时提供恢复默认）──
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = if (uiState.backgroundImagePath != null) "已使用自定义背景" else "当前使用默认底色",
                    fontSize = Tokens.Text.BodySecondarySize,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.weight(1f),
                )
                if (uiState.backgroundImagePath != null) {
                    TextButton(onClick = viewModel::clearBackground) {
                        Text("恢复默认", fontSize = Tokens.Text.BodySecondarySize)
                    }
                }
                TextButton(onClick = { navController.navigate("share_background_crop") }) {
                    Text("自定义背景", fontSize = Tokens.Text.BodySecondarySize, fontWeight = FontWeight.SemiBold)
                }
            }

            // ── 分享图预览（16dp 圆角 + 阴影；内部固定 780×480 经 graphicsLayer 等比缩放显示）──
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .shadow(
                        elevation = 8.dp,
                        shape = RoundedCornerShape(Tokens.Radius.Xl),
                        ambientColor = ShareCardShadow,
                        spotColor = ShareCardShadow,
                    )
                    .clip(RoundedCornerShape(Tokens.Radius.Xl)),
            ) {
                BoxWithConstraints(
                    modifier = Modifier
                        .fillMaxWidth()
                        .aspectRatio(780f / 480f),
                ) {
                    // 预览缩放（仅影响显示，不影响录制层分辨率）。
                    val scale = if (maxWidth.value > 0f) maxWidth.value / 780f else 1f
                    Box(
                        modifier = Modifier
                            .size(780.dp, 480.dp)
                            .graphicsLayer {
                                scaleX = scale
                                scaleY = scale
                            },
                    ) {
                        ShareImageHost(graphicsLayer = graphicsLayer, state = uiState)
                    }
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Md))

            // 提示文案（对齐 Flutter 原生平台文案）。
            Text(
                text = when {
                    uiState.error != null -> "阵容解析失败：${uiState.error}"
                    uiState.loading -> "阵容解析中…"
                    else -> "点击右上角按钮保存或分享图片"
                },
                fontSize = Tokens.Text.BodySecondarySize,
                color = LoyThemeColors.TextSecondary,
                textAlign = TextAlign.Center,
            )
        }
    }
}

/** 分享图录制宿主：固定 780×480 内容区，绘制时同步录制进 [graphicsLayer]。 */
@Composable
private fun ShareImageHost(
    graphicsLayer: GraphicsLayer,
    state: UiState,
) {
    Box(
        modifier = Modifier
            .size(ShareImageWidth, ShareImageHeight)
            .drawWithContent {
                graphicsLayer.record {
                    this@drawWithContent.drawContent()
                }
                drawLayer(graphicsLayer)
            },
    ) {
        ShareImageContent(state = state)
    }
}

// ════════════════════════════════════════════════════════════════
// 分享图内容（780×480 官方风格，对齐 Flutter lineup_share_page）
// ════════════════════════════════════════════════════════════════

/** 分享图宽（dp）。 */
private val ShareImageWidth = 780.dp

/** 分享图高（dp）。 */
private val ShareImageHeight = 480.dp

// 官方风格固定色板（对齐 Flutter lineup_share_page 常量）。
private val CreamBg = Color(0xFFF5F0E6)
private val AccentColor = Color(0xFFC67B47) // 智能配色空队兜底（与 Web DEFAULT_ACCENT 一致）
private val CardBg = Color(0xFFFAF6EE)
private val CardBorder = Color(0xFFE8DCC8)
private val TextPrimaryColor = Color(0xFF3D3229)
private val StatIncColor = Tokens.BattleState.Positive  // 属性↑（tokens.json battleState）
private val StatDecColor = Tokens.BattleState.Danger    // 属性↓（tokens.json battleState）
private val SkillNameBg = Color(0xFF2D2D2D)

// 智能配色：属性主色计权平均饱和度低于该阈值（互补属性互混出脏灰）时向最高频属性色回融 50%。
private const val SmartAccentSaturationFloor = 0.15f

/**
 * 智能主题色派生（2026-10-25 用户口径：分享图主题色依据队伍属性色自动配色）。
 *
 * 算法：队伍全部属性主色（Tokens.Type.fromName，tokens 属性品牌色）按出现次数计权平均；
 * 平均结果饱和度过低时向最高频属性色回融 50%；无属性（空队）回退默认暖橙。
 * 与 Web lineupShareCanvas.deriveAccentFromTypes 同口径（跨端一致性）。
 */
private fun deriveSmartAccent(types: List<String>): Color {
    if (types.isEmpty()) return AccentColor
    val counts = types.groupingBy { it }.eachCount()
    var r = 0f
    var g = 0f
    var b = 0f
    var total = 0
    for ((type, n) in counts) {
        val c = Tokens.Type.fromName(type)
        r += c.red * n
        g += c.green * n
        b += c.blue * n
        total += n
    }
    val avgR = r / total
    val avgG = g / total
    val avgB = b / total
    val max = maxOf(avgR, avgG, avgB)
    val min = minOf(avgR, avgG, avgB)
    val sat = if (max == 0f) 0f else (max - min) / max
    if (sat >= SmartAccentSaturationFloor) return Color(avgR, avgG, avgB)
    val topType = counts.entries.maxByOrNull { it.value }?.key ?: return Color(avgR, avgG, avgB)
    val base = Tokens.Type.fromName(topType)
    return Color((avgR + base.red) / 2f, (avgG + base.green) / 2f, (avgB + base.blue) / 2f)
}

/** WCAG 相对亮度对比度（≥4.5 视为白字/奶油底可读，Flutter ensureContrast 最小移植）。 */
private fun contrastRatio(a: Color, b: Color): Float {
    val la = a.luminance()
    val lb = b.luminance()
    val lighter = maxOf(la, lb)
    val darker = minOf(la, lb)
    return (lighter + 0.05f) / (darker + 0.05f)
}

/** 品牌渐变顶色：向黑调整直至与白字对比 ≥4.5（Web ensureBackdropForWhite 同口径）。 */
private fun ensureBackdropForWhite(base: Color): Color {
    var out = base
    var t = 0f
    while (contrastRatio(out, Color.White) < 4.5f && t < 1f) {
        t += 0.05f
        out = lerp(base, Color.Black, t)
    }
    return out
}

/** 奶油底上的标签强调色：向黑调整直至对比 ≥4.5（Web ensureContrastOnCream 同口径）。 */
private fun ensureContrastOnCream(base: Color): Color {
    var out = base
    var t = 0f
    while (contrastRatio(out, CardBg) < 4.5f && t < 1f) {
        t += 0.05f
        out = lerp(base, Color.Black, t)
    }
    return out
}

@Composable
private fun ShareImageContent(state: UiState) {
    val magic = state.magicName?.let { name ->
        ResonanceMagics.ALL.firstOrNull { it.name == name }
    }

    // 智能配色（2026-10-25 用户口径：主题色随队伍属性色；Web lineupShareCanvas 同口径）。
    // 计算量极小（≤12 属性 + ≤20 次对比度迭代），无需 remember 缓存。
    val accent = deriveSmartAccent(state.pets.flatMap { listOfNotNull(it.primaryType, it.secondaryType) })
    val brandTop = ensureBackdropForWhite(accent)
    val brandBottom = lerp(accent, Color.White, 0.35f)
    val accentText = ensureContrastOnCream(accent)

    // 背景（2026-09-16 对齐 Flutter _buildCustomBackgroundContent）：自定义背景图
    // （本地文件经 Coil 加载，Crop 铺满）优先；未设置/加载失败回退默认奶油底色。
    // Web 端参考实现降级为纯色（无文件系统），Android 原生有文件系统能力故完整支持。
    Box(
        modifier = Modifier
            .size(ShareImageWidth, ShareImageHeight)
            .background(CreamBg),
    ) {
        state.backgroundImagePath?.let { path ->
            SubcomposeAsyncImage(
                model = java.io.File(path),
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.matchParentSize(),
                loading = {},
                error = {},
            )
        }
        Row(modifier = Modifier.fillMaxSize()) {
            // 左侧装饰条（4dp 主色，对齐 Flutter Container(width: 4)；智能配色派生）。
            Box(
                modifier = Modifier
                    .width(4.dp)
                    .fillMaxHeight()
                    .background(accent),
            )

            // 左侧主内容区：队伍标题 + 精灵卡片网格（74%）。
            Box(
                modifier = Modifier
                    .weight(74f)
                    .fillMaxHeight()
                    .padding(start = Tokens.Spacing.Md, top = Tokens.Spacing.Md, end = Tokens.Spacing.Sm, bottom = Tokens.Spacing.Md),
            ) {
                Column(modifier = Modifier.fillMaxSize()) {
                    ShareTeamHeader(state = state, magic = magic)
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    SharePetGrid(
                        pets = state.pets,
                        accent = accent,
                        accentText = accentText,
                        modifier = Modifier.weight(1f).fillMaxWidth(),
                    )
                }
            }

            // 右侧面板：品牌 + QR（26%；品牌渐变随智能配色派生，Web 同口径）。
            Box(
                modifier = Modifier
                    .weight(26f)
                    .fillMaxHeight()
                    .background(
                        Brush.verticalGradient(
                            listOf(brandTop, brandBottom),
                        ),
                    ),
            ) {
                Column(modifier = Modifier.fillMaxSize()) {
                    ShareBrandArea()
                    Spacer(Modifier.weight(1f))
                    ShareQrArea(state = state)
                }
            }
        }
    }
}

/** 顶部队伍信息栏（名称 + 共鸣魔法图标，对齐 Flutter _buildTeamHeader）。 */
@Composable
private fun ShareTeamHeader(
    state: UiState,
    magic: com.loyshowdown.core.data.model.ResonanceMagic?,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = state.teamName.ifBlank { "未命名阵容" },
            fontSize = Tokens.Text.TitleLargeSize,
            fontWeight = FontWeight.Bold,
            color = TextPrimaryColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        if (magic != null) {
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            ResonanceMagicIcon(magic = magic, size = 32.dp)
        }
    }
}

/**
 * 精灵卡片网格（2 列 × 3 行，固定布局，对齐 Flutter _buildPetCards）。
 *
 * 2026-11-02 用户口径（ADR-254 D7）：**列优先**落位——左列上→下 = 槽位 1/2/3，
 * 右列上→下 = 槽位 4/5/6（对齐游戏布阵读图顺序，与 Web lineupShareCanvas 同口径）。
 */
@Composable
private fun SharePetGrid(
    pets: List<SharePet>,
    accent: Color,
    accentText: Color,
    modifier: Modifier = Modifier,
) {
    BoxWithConstraints(modifier = modifier) {
        val cellWidth = (maxWidth - 8.dp) / 2
        val cellHeight = (maxHeight - 16.dp) / 3
        Column(
            modifier = Modifier.fillMaxSize(),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            for (row in 0 until 3) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    for (col in 0 until 2) {
                        val index = col * 3 + row
                        SharePetCard(
                            pet = pets.getOrNull(index),
                            accent = accent,
                            accentText = accentText,
                            modifier = Modifier
                                .width(cellWidth)
                                .height(cellHeight),
                        )
                    }
                }
            }
        }
    }
}

/** 单只精灵卡片（横向布局：左侧立绘 + 右侧信息列，对齐 Flutter _buildPetCard）。 */
@Composable
private fun SharePetCard(
    pet: SharePet?,
    accent: Color,
    accentText: Color,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .background(CardBg, RoundedCornerShape(Tokens.Radius.Md))
            .border(
                width = 0.5.dp,
                color = if (pet == null) CardBorder.copy(alpha = 0.5f) else CardBorder,
                shape = RoundedCornerShape(Tokens.Radius.Md),
            )
            .padding(Tokens.Spacing.Xs),
    ) {
        if (pet == null) return@Box

        Row(modifier = Modifier.fillMaxSize()) {
            // 左侧：精灵立绘（90dp）。
            PetSpriteImage(
                pinyin = pet.spritePinyin,
                petName = pet.petName,
                size = 90.dp,
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))

            // 右侧：信息列。
            Column(
                modifier = Modifier.weight(1f).fillMaxHeight(),
                verticalArrangement = Arrangement.Top,
            ) {
                // 第一行：名称 + 属性图标 + 血脉。
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = pet.petName,
                        fontSize = Tokens.Text.BodySecondarySize,
                        fontWeight = FontWeight.Bold,
                        color = TextPrimaryColor,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (pet.primaryType.isNotBlank()) {
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        TypeIcon(
                            type = pet.primaryType,
                            zhName = Tokens.Type.zhNames[pet.primaryType] ?: pet.primaryType,
                            size = 16.dp,
                        )
                    }
                    pet.secondaryType?.let { secondary ->
                        Spacer(Modifier.width(Tokens.Spacing.Chip))
                        TypeIcon(
                            type = secondary,
                            zhName = Tokens.Type.zhNames[secondary] ?: secondary,
                            size = 16.dp,
                        )
                    }
                    pet.bloodlineName?.let { bloodline ->
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Text(
                            text = bloodline,
                            fontSize = Tokens.Text.TinySize,
                            color = TextPrimaryColor,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Chip))

                // 第二行：性格（含增减箭头）。
                ShareNatureRow(pet = pet, accent = accent, accentText = accentText)
                Spacer(Modifier.height(Tokens.Spacing.Chip))

                // 第三行：个性资质（IV 加点）。
                ShareIvRow(pet = pet, accent = accent, accentText = accentText)
                Spacer(Modifier.height(Tokens.Spacing.Xs))

                // 第四行：技能。
                ShareSkillRow(skills = pet.skills)
            }
        }
    }
}

/** 性格行：「性格」标签 + 性格名 + 增减属性箭头（对齐 Flutter _buildNatureRow）。 */
@Composable
private fun ShareNatureRow(
    pet: SharePet,
    accent: Color,
    accentText: Color,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ShareTag(text = "性格", accent = accent, accentText = accentText)
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        Text(
            text = pet.natureName,
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.SemiBold,
            color = TextPrimaryColor,
        )
        pet.posStat?.let { stat ->
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            ShareStatArrow(stat = stat, increased = true)
        }
        pet.negStat?.let { stat ->
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            ShareStatArrow(stat = stat, increased = false)
        }
    }
}

/** 单个属性箭头（如「速度↑」/「物攻↓」，对齐 Flutter _buildStatArrow）。 */
@Composable
private fun ShareStatArrow(stat: String, increased: Boolean) {
    val color = if (increased) StatIncColor else StatDecColor
    val arrow = if (increased) "↑" else "↓"
    Text(
        text = "$stat$arrow",
        fontSize = Tokens.Text.TinySize,
        fontWeight = if (increased) FontWeight.Medium else FontWeight.Bold,
        color = color,
    )
}

/** 个性资质行：「个体」标签 + 加点属性（对齐 Flutter _buildIvRow）。 */
@Composable
private fun ShareIvRow(
    pet: SharePet,
    accent: Color,
    accentText: Color,
) {
    if (pet.ivStats.isEmpty()) return
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ShareTag(text = "个体", accent = accent, accentText = accentText)
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = pet.ivStats.joinToString("  "),
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.SemiBold,
            color = StatIncColor,
            maxLines = 1,
            overflow = TextOverflow.Visible,
        )
    }
}

/** 技能行（32dp 图标 + 深色名标签，对齐 Flutter _buildSkillRow）。 */
@Composable
private fun ShareSkillRow(skills: List<ShareSkill>) {
    if (skills.isEmpty()) return
    Row(modifier = Modifier.fillMaxWidth()) {
        skills.forEach { skill ->
            Column(
                modifier = Modifier.padding(end = Tokens.Spacing.Chip),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                SkillIcon(
                    pinyin = skill.pinyin,
                    skillName = skill.name,
                    size = 32.dp,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Box(
                    modifier = Modifier
                        .width(36.dp)
                        .background(SkillNameBg, RoundedCornerShape(Tokens.Radius.Sm))
                        .padding(vertical = Tokens.Spacing.Hairline),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = skill.name.take(4),
                        fontSize = Tokens.Text.TinySize,
                        color = Color.White,
                        maxLines = 1,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        }
    }
}

/** 强调色小标签（性格/个体共用，对齐 Flutter tag 容器；颜色随智能配色派生）。 */
@Composable
private fun ShareTag(
    text: String,
    accent: Color,
    accentText: Color,
) {
    Box(
        modifier = Modifier
            .background(accent.copy(alpha = 0.12f), RoundedCornerShape(Tokens.Radius.Sm))
            .padding(horizontal = Tokens.Spacing.Micro, vertical = Tokens.Spacing.Hairline),
    ) {
        Text(
            text = text,
            fontSize = if (text == "性格") 10.sp else 9.sp,
            fontWeight = FontWeight.Bold,
            color = accentText,
        )
    }
}

/**
 * 右侧品牌区（logo + slogan，对齐 Flutter _buildBrandArea）。
 * 2026-10-25 用户口径：补真应用图标（drawable/share_app_logo = Web public/icons/app_logo.png
 * 同源资产），不再放「Loy Showdown」大文字，仅保留宣传语。
 */
@Composable
private fun ShareBrandArea() {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Lg),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // 应用图标（真品牌图标；资源缺失于编译期即暴露，无运行时兜底需求）。
        Image(
            painter = painterResource(R.drawable.share_app_logo),
            contentDescription = null,
            modifier = Modifier.size(48.dp),
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Text(
            text = "做最专业的第三方\n洛克王国PVP工具",
            fontSize = ShareSloganSize,
            color = Color.White,
            lineHeight = 13.sp,
            textAlign = TextAlign.Center,
        )
    }
}

/** 右侧 QR 区（白卡 QR + 提示文案，对齐 Flutter _buildQrArea）。 */
@Composable
private fun ShareQrArea(state: UiState) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = Tokens.Spacing.Md, end = Tokens.Spacing.Md, bottom = Tokens.Spacing.Md),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        val qrBitmap = remember(state.lineupCode, state.teamName) {
            if (state.lineupCode.isNotBlank()) {
                generateQrBitmap(shareQrContent(state.lineupCode, state.teamName), size = 440)
            } else {
                null
            }
        }
        Box(
            modifier = Modifier
                .background(Color.White, RoundedCornerShape(Tokens.Radius.Md))
                .padding(Tokens.Spacing.Sm)
                .shadow(6.dp, RoundedCornerShape(Tokens.Radius.Md), ambientColor = ShareSoftShadow, spotColor = ShareSoftShadow),
        ) {
            if (qrBitmap != null) {
                Image(
                    bitmap = qrBitmap.asImageBitmap(),
                    contentDescription = "阵容二维码",
                    modifier = Modifier.size(110.dp),
                    contentScale = ContentScale.Fit,
                )
            } else {
                Box(
                    modifier = Modifier.size(110.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(24.dp),
                        strokeWidth = 2.dp,
                        color = Color.White,
                    )
                }
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Text(
            text = "长按二维码\n用同款阵容",
            fontSize = Tokens.Text.TinySize,
            color = ShareSubtitleWhite,
            lineHeight = 12.sp,
            textAlign = TextAlign.Center,
        )
        // 底部站点链接（2026-10-25 用户口径：下方品牌文字改为网站链接展示；二维码内容格式不变）。
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        Text(
            text = "www.loyshowdown.com",
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.SemiBold,
            color = ShareSiteLinkWhite,
            textAlign = TextAlign.Center,
        )
    }
}

// ════════════════════════════════════════════════════════════════
// 截图 / 保存 / 分享（截图→PNG→相册/分享已提取至 core/ui util/ImageExportUtils，
// L2-011：与属性克制表导出共用；本页仅保留文件名 / QR 内容 / Toast）
// ════════════════════════════════════════════════════════════════

/** 分享图文件名（loyshowdown_yyyyMMdd_HHmmss.png，对齐 Flutter _generateFileName）。 */
private fun shareImageFileName(): String {
    val now = Date()
    val fmt = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.getDefault())
    return "loyshowdown_${fmt.format(now)}.png"
}

/** QR 内容（分享落地页 URL + 阵容码 + 队名，对齐 Flutter _buildQrContent）。 */
private fun shareQrContent(lineupCode: String, teamName: String): String {
    val encodedCode = URLEncoder.encode(lineupCode, "UTF-8")
    val encodedName = URLEncoder.encode(teamName, "UTF-8")
    return "https://rocom.qq.com/act/a20250703array/index.html" +
        "?shareData=$encodedCode&name=$encodedName"
}

/** Toast 快捷封装。 */
private fun toast(context: Context, message: String) {
    Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
}

/**
 * 用 ZXing 生成阵容码 QR 位图（白底黑像素，MARGIN=1 紧凑边距）。
 * @param content 二维码内容
 * @param size 输出边长（像素）
 * @return 生成失败返回 null
 */
private fun generateQrBitmap(content: String, size: Int = 440): android.graphics.Bitmap? {
    return try {
        val hints = mapOf(
            com.google.zxing.EncodeHintType.MARGIN to 1,
            com.google.zxing.EncodeHintType.CHARACTER_SET to "UTF-8",
        )
        val matrix = com.google.zxing.qrcode.QRCodeWriter()
            .encode(content, com.google.zxing.BarcodeFormat.QR_CODE, size, size, hints)
        val pixels = IntArray(size * size)
        for (y in 0 until size) {
            for (x in 0 until size) {
                pixels[y * size + x] =
                    if (matrix.get(x, y)) android.graphics.Color.BLACK else android.graphics.Color.WHITE
            }
        }
        android.graphics.Bitmap.createBitmap(size, size, android.graphics.Bitmap.Config.ARGB_8888)
            .apply { setPixels(pixels, 0, size, 0, 0, size, size) }
    } catch (e: Exception) {
        null
    }
}
