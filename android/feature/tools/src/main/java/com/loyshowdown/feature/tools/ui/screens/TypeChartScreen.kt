package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Calculate
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.outlined.Warning
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.TypeComboScore
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.util.capturePngBytes
import com.loyshowdown.core.ui.util.savePngToGallery
import com.loyshowdown.feature.tools.viewmodel.TypeChartViewModel
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.components.LoyCard
import android.widget.Toast
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 属性克制表 —— 2026-08-22 忠实复刻 Flutter type_chart_page。
 *
 * 视觉对齐：
 * - 分区标题（克制分析 / 完整克制表：18sp bold + 12sp 弱灰副标题）
 * - 属性选择器卡（HarmonyUtilityCard：标题 15sp bold + Wrap chips 图标+文字，
 *   选中品牌色实底白字 2dp 边框，未选中灰底 1dp 边框，圆角 4dp）
 * - 防守方分析卡（🛡️ 视角 + 被克制 3x/2x error / 抵抗 0.5x/0.25x success，
 *   chips 无背景仅图标+文字）
 * - 攻击方分析卡（每选中属性一张：⚔️ 视角 + 克制 2x success / 被抵抗 0.5x error）
 * - 完整克制表卡（📋 标题 + 打击面计算开关 + 清除标记 + 说明 + 攻防选择器 + 横向滚动矩阵；
 *   打击面计算器 ADR-262：开启后进攻方 = 队伍技能属性池并集，防守方自动勾选被克制 ×2 及以上的
 *   属性（派生只读）+ 列标题下方呈现被克制的属性数量，关闭回手动标记）
 * - 矩阵 cell：32dp，克制=success 30% 圆圈 ▲ / 抵抗=error 20% 圆圈 ▼，
 *   标记行/列=品牌 8% 底；表头可点击标记
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化，语义色用 Tokens.Success/Error）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TypeChartScreen(
    navController: NavController,
    embedded: Boolean = false,
) {
    val viewModel: TypeChartViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val scrollState = rememberScrollState()

    // ── 导出 PNG（对齐 Flutter _exportGridAsPng / Web exportGridAsPng）──
    // 矩阵内容经 [rememberGraphicsLayer] 录制（录制点见 TypeMatrix 内层 Row，语义对齐
    // Flutter RepaintBoundary：位于横向滚动内侧，导出含滚动区外全部 19 列），
    // 导出 = 截图 → PNG → 相册 Pictures/Loy Showdown（对齐阵容分享图同链路），
    // 结果 Toast 提示（对齐 Flutter AppMessage「已保存至 …」→ Android 相册口径）。
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var exporting by remember { mutableStateOf(false) }
    val gridLayer = rememberGraphicsLayer()

    fun exportGridAsPng() {
        if (exporting) return
        exporting = true
        scope.launch {
            val bytes = gridLayer.capturePngBytes()
            if (bytes == null) {
                Toast.makeText(context, "导出失败，请重试", Toast.LENGTH_SHORT).show()
            } else {
                val ok = withContext(Dispatchers.IO) {
                    savePngToGallery(
                        context,
                        bytes,
                        "type_chart_${System.currentTimeMillis()}.png",
                    )
                }
                Toast.makeText(
                    context,
                    if (ok) "已保存到相册（Pictures/Loy Showdown）" else "保存失败，请检查相册权限",
                    Toast.LENGTH_SHORT,
                ).show()
            }
            exporting = false
        }
    }

    // 页面主体。embedded=true（图鉴 Hub 内嵌）时跳过 Scaffold/TopAppBar 外壳
    // 直接渲染，对齐 Flutter TypeChartPage(embedded: true)。
    val content: @Composable (PaddingValues) -> Unit = { padding ->
        when {
            uiState.isLoading -> SkeletonListRows(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            uiState.error != null -> EmptyState(
                icon = Icons.Outlined.Warning,
                title = "加载失败",
                subtitle = uiState.error,
                modifier = Modifier.padding(padding),
            )

            else -> Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .verticalScroll(scrollState)
                    .padding(Tokens.Spacing.Md),
            ) {
                // ── 分区1：克制分析 ──
                SectionHeader("克制分析", "选择属性查看攻防克制关系")
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                TypeSelectorCard(
                    allTypes = viewModel.allTypes,
                    selected = uiState.selectedDefense,
                    onToggle = viewModel::toggleDefense,
                )
                if (uiState.selectedDefense.isNotEmpty()) {
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    DefenderAnalysisCard(
                        selectedTypes = uiState.selectedDefense,
                        buckets = uiState.defenseBuckets,
                        comboScore = uiState.comboScore,
                        comboTotal = uiState.comboTotal,
                    )
                }
                // 攻击方分析卡（每个选中属性一张，对齐 Flutter _buildAttackerAnalysis）。
                uiState.selectedDefense.forEach { attackType ->
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    AttackerAnalysisCard(
                        attackType = attackType,
                        strongAgainst = viewModel.attackStrongAgainst(uiState.chart, attackType),
                        resistedBy = viewModel.attackResistedBy(uiState.chart, attackType),
                    )
                }

                // ── 分区分隔 ──
                Spacer(Modifier.height(Tokens.Spacing.Lg))
                HorizontalDivider(thickness = 1.dp, color = LoyThemeColors.Divider)
                Spacer(Modifier.height(Tokens.Spacing.Md))

                // ── 分区2：完整克制表 ──
                SectionHeader("完整克制表", "18×18 属性矩阵，支持标记")
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                TypeMatrixCard(
                    chart = uiState.chart,
                    allTypes = viewModel.allTypes,
                    markedAttackers = uiState.markedAttackers,
                    markedDefenders = uiState.markedDefenders,
                    coverageMode = uiState.coverageMode,
                    coverageDefenders = uiState.coverageDefenders,
                    onToggleAttacker = viewModel::toggleAttacker,
                    onToggleDefender = viewModel::toggleDefender,
                    onToggleCoverageMode = viewModel::toggleCoverageMode,
                    onClearMarks = viewModel::clearAllMarks,
                    hasMarks = uiState.markedAttackers.isNotEmpty() ||
                        uiState.markedDefenders.isNotEmpty(),
                    gridLayer = gridLayer,
                    exporting = exporting,
                    onExport = { exportGridAsPng() },
                )

                // ── 分区3：环境指数（ADR-133；样本不足整区隐藏，拍板 4）──
                if (uiState.meta.sufficient && uiState.meta.rows.isNotEmpty()) {
                    Spacer(Modifier.height(Tokens.Spacing.Lg))
                    HorizontalDivider(thickness = 1.dp, color = LoyThemeColors.Divider)
                    Spacer(Modifier.height(Tokens.Spacing.Md))
                    SectionHeader("环境指数", "当前环境属性分值排行与分数波动（点行看趋势）")
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    TypeMetaSection(
                        state = uiState.meta,
                        onSwitchRange = viewModel::switchMetaRange,
                        onToggleExpand = viewModel::toggleMetaExpanded,
                    )
                }

                Spacer(Modifier.height(Tokens.Spacing.Lg))
            }
        }
    }

    if (embedded) {
        // 内嵌模式（图鉴 Hub Tab）：无 Scaffold/TopAppBar 外壳，直接渲染主体。
        Box(modifier = Modifier.fillMaxSize()) {
            content(PaddingValues(0.dp))
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
            BackToTopFab(
                scrollState = scrollState,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(Tokens.Spacing.Md),
            )
        }
    } else {
        Scaffold(
            modifier = Modifier.semantics { testTag = "scaffold_type_chart" },
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
            floatingActionButton = { BackToTopFab(scrollState = scrollState) },
            topBar = {
                // USS 统一标识（§4.7）：与 Flutter TypeChartPage AppBar key 同名。
                HarmonyTopBar(
                    modifier = Modifier.semantics { testTag = "appbar_type_chart" },
                    title = { Text("属性克制表") },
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
        ) { padding ->
            content(padding)
        }
    }
}

// ── 子组件 ──

/** 分区标题（对齐 Flutter _buildSectionHeader：18sp bold -0.22 + 12sp 弱灰副标题）。 */
@Composable
private fun SectionHeader(title: String, subtitle: String) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Text(
            text = title,
            fontSize = Tokens.Text.TitleLargeSize,
            fontWeight = FontWeight.Bold,
            letterSpacing = Tokens.Text.LetterSpacing.Title,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        Text(
            text = subtitle,
            fontSize = Tokens.Text.CaptionSize,
            letterSpacing = Tokens.Text.LetterSpacing.Label,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/** 属性选择器卡（对齐 Flutter _buildTypeSelector：HarmonyUtilityCard + Wrap chips）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TypeSelectorCard(
    allTypes: List<String>,
    selected: List<String>,
    onToggle: (String) -> Unit,
) {
    LoyCard(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Sm)) {
            Text(
                text = "选择属性（最多2个，模拟双属性精灵）",
                fontSize = Tokens.Text.TitleTabSize,
                fontWeight = FontWeight.Bold,
                letterSpacing = Tokens.Text.LetterSpacing.Body,
                color = LoyThemeColors.TextPrimary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                allTypes.forEach { type ->
                    val isSelected = selected.contains(type)
                    val zh = Tokens.Type.zhNames[type] ?: type
                    // 选中态：品牌色实底 + 白字 + 2dp 边框（对齐 Flutter brand 底）。
                    Surface(
                        onClick = { onToggle(type) },
                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                        color = if (isSelected) LoyThemeColors.Primary else LoyThemeColors.Background,
                        border = androidx.compose.foundation.BorderStroke(
                            width = if (isSelected) 2.dp else 1.dp,
                            color = if (isSelected) LoyThemeColors.Primary else LoyThemeColors.Divider,
                        ),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                        ) {
                            TypeIcon(type = type, zhName = zh, size = 18.dp)
                            Spacer(Modifier.width(Tokens.Spacing.Xs))
                            Text(
                                text = zh,
                                fontSize = Tokens.Text.TitleSmallSize,
                                color = if (isSelected) Color.White else LoyThemeColors.TextPrimary,
                                fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal,
                                letterSpacing = Tokens.Text.LetterSpacing.Body,
                            )
                        }
                    }
                }
            }
        }
    }
}

/** 防守方分析卡（对齐 Flutter _buildDefenderAnalysis：🛡️ 视角 + 合成倍率分组；
 *  属性分行 = ADR-131 组合宇宙预算表查表，与图鉴属性维同数同源）。 */
@Composable
private fun DefenderAnalysisCard(
    selectedTypes: List<String>,
    buckets: List<TypeChartViewModel.ModifierBucket>,
    comboScore: TypeComboScore?,
    comboTotal: Int,
) {
    LoyCard(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Sm)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "防守方视角：",
                    fontSize = Tokens.Text.TitleTabSize,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                    color = LoyThemeColors.TextPrimary,
                )
                selectedTypes.forEach { t ->
                    val zh = Tokens.Type.zhNames[t] ?: t
                    TypeIcon(type = t, zhName = zh, size = 20.dp)
                    Spacer(Modifier.width(Tokens.Spacing.Chip))
                    Text(
                        text = zh,
                        fontSize = Tokens.Text.TitleTabSize,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = Tokens.Text.LetterSpacing.Body,
                        color = LoyThemeColors.TextPrimary,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            // 属性分行（ADR-131）：模拟防守组合在宇宙预算表中的分数——
            // 与图鉴属性维同数同源；表未命中（未加载/未知属性）不渲染。
            if (comboScore != null) {
                Text(
                    text = "属性分 ${comboScore.score} · " +
                        String.format(java.util.Locale.US, "平均承伤 ×%.2f", -comboScore.raw) +
                        " · 全 $comboTotal 种属性组合第 ${comboScore.rank} 名" +
                        " · 超效 ${comboScore.stabSeCoverage.size} · 双抗缺口 ${comboScore.stabWalled.size}",
                    fontSize = Tokens.Text.CaptionSize,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                    color = LoyThemeColors.TextSecondary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }
            // 倍率分组行（对齐 Flutter：3x/2x error + 0.5x/0.25x success，空组隐藏）。
            val rows = buildList<Triple<String, List<String>, Color>> {
                buckets.firstOrNull { it.modifier >= 3.0 }?.let {
                    add(Triple("被克制 3x", it.attackTypes, LoyThemeColors.Error))
                }
                buckets.firstOrNull { it.modifier >= 2.0 && it.modifier < 3.0 }?.let {
                    add(Triple("被克制 2x", it.attackTypes, LoyThemeColors.Error))
                }
                buckets.firstOrNull { it.modifier >= 0.5 && it.modifier < 1.0 }?.let {
                    add(Triple("抵抗 0.5x", it.attackTypes, LoyThemeColors.Success))
                }
                buckets.firstOrNull { it.modifier >= 0.25 && it.modifier < 0.5 }?.let {
                    add(Triple("抵抗 0.25x", it.attackTypes, LoyThemeColors.Success))
                }
            }
            if (rows.isEmpty()) {
                Text(
                    text = "无克制或抵抗关系",
                    fontSize = Tokens.Text.CaptionSize,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                    color = LoyThemeColors.TextTertiary,
                )
            } else {
                rows.forEach { (label, types, color) ->
                    MultiplierRow(label = label, types = types, color = color)
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                }
            }
        }
    }
}

/** 攻击方分析卡（对齐 Flutter _buildAttackerAnalysis：⚔️ 视角 + 克制/被抵抗）。 */
@Composable
private fun AttackerAnalysisCard(
    attackType: String,
    strongAgainst: List<String>,
    resistedBy: List<String>,
) {
    val zh = Tokens.Type.zhNames[attackType] ?: attackType
    LoyCard(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Sm)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "攻击方视角：",
                    fontSize = Tokens.Text.TitleTabSize,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                    color = LoyThemeColors.TextPrimary,
                )
                TypeIcon(type = attackType, zhName = zh, size = 20.dp)
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = zh,
                    fontSize = Tokens.Text.TitleTabSize,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                    color = LoyThemeColors.TextPrimary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            MultiplierRow(
                label = "克制 2x",
                types = strongAgainst,
                color = LoyThemeColors.Success,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            MultiplierRow(
                label = "被抵抗 0.5x",
                types = resistedBy,
                color = LoyThemeColors.Error,
            )
        }
    }
}

/** 倍率行（对齐 Flutter _buildMultiplierRow：标签 + 属性 chips 无背景仅图标+文字）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MultiplierRow(
    label: String,
    types: List<String>,
    color: Color,
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Text(
            text = label,
            fontSize = Tokens.Text.BodySecondarySize,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = Tokens.Text.LetterSpacing.Body,
            color = color,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        if (types.isEmpty()) {
            Text(
                text = "无",
                fontSize = Tokens.Text.CaptionSize,
                letterSpacing = Tokens.Text.LetterSpacing.Body,
                color = LoyThemeColors.TextTertiary,
            )
        } else {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                types.forEach { t ->
                    val zh = Tokens.Type.zhNames[t] ?: t
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(horizontal = Tokens.Spacing.Chip, vertical = Tokens.Spacing.Chip),
                    ) {
                        TypeIcon(type = t, zhName = zh, size = 14.dp)
                        Spacer(Modifier.width(Tokens.Spacing.Chip))
                        Text(
                            text = zh,
                            fontSize = Tokens.Text.CaptionSize,
                            letterSpacing = Tokens.Text.LetterSpacing.Body,
                            color = LoyThemeColors.TextPrimary,
                        )
                    }
                }
            }
        }
    }
}

/** 完整克制表卡（对齐 Flutter _buildGrid：📋 标题 + 打击面计算 + 清除标记 + 导出 + 说明 + 攻防选择器 + 矩阵）。
 *  打击面计算器（ADR-262，2026-11-03 用户口径，与 Web TypeChartPage 同名同义契约）：
 *  开启后进攻方 chips = 队伍技能属性池（并集），防守方自动勾选「被 ≥1 个进攻方属性克制 ×2 及以上」
 *  的属性（派生只读，不可手动点击），防守方列标题下方呈现被克制的属性数量；
 *  进攻方取消勾选即同步取消；关闭开关回到手动标记（手动防守标记保留不丢失）。 */
@Composable
private fun TypeMatrixCard(
    chart: Map<String, Map<String, TypeChartViewModel.Relation>>,
    allTypes: List<String>,
    markedAttackers: Set<String>,
    markedDefenders: Set<String>,
    coverageMode: Boolean,
    coverageDefenders: Set<String>,
    onToggleAttacker: (String) -> Unit,
    onToggleDefender: (String) -> Unit,
    onToggleCoverageMode: () -> Unit,
    onClearMarks: () -> Unit,
    hasMarks: Boolean,
    gridLayer: GraphicsLayer,
    exporting: Boolean,
    onExport: () -> Unit,
) {
    // 展示用防守标记：计算器开启 = 派生集；关闭 = 手动标记
    val effectiveDefenders = if (coverageMode) coverageDefenders else markedDefenders
    LoyCard(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Sm)) {
            // ── 标题栏（📋 完整克制表 + 打击面计算 + 清除标记） ──
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "完整克制表",
                    fontSize = Tokens.Text.TitleTabSize,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                    color = LoyThemeColors.TextPrimary,
                    modifier = Modifier.weight(1f),
                )
                // 打击面计算开关（ADR-262）：开 = 品牌色 + 加粗；关 = 常规灰
                TextButton(
                    onClick = onToggleCoverageMode,
                    contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                    colors = ButtonDefaults.textButtonColors(
                        contentColor = if (coverageMode) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                    ),
                ) {
                    Icon(Icons.Filled.Calculate, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(Tokens.Spacing.Chip))
                    Text(
                        "打击面计算",
                        fontSize = Tokens.Text.BodySecondarySize,
                        fontWeight = if (coverageMode) FontWeight.Bold else FontWeight.Normal,
                    )
                }
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                // 清除/导出为纯图标按钮（2026-11-05 实机修正：360dp 下三颗文字按钮把
                // weight(1f) 标题挤成一字一行竖排；图标化释放 ~110dp，语义经
                // contentDescription 保留无障碍口径）。
                TextButton(
                    onClick = onClearMarks,
                    enabled = hasMarks,
                    contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                    modifier = Modifier.semantics { testTag = "clear_marks" },
                ) {
                    Icon(
                        Icons.Filled.Clear,
                        contentDescription = "清除标记",
                        modifier = Modifier.size(18.dp),
                    )
                }
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                // 导出按钮（对齐 Flutter _exportGridAsPng：导出中转圈 + 禁点）。
                TextButton(
                    onClick = onExport,
                    enabled = !exporting,
                    contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                    modifier = Modifier.semantics { testTag = "export_grid" },
                ) {
                    if (exporting) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(18.dp),
                            strokeWidth = 2.dp,
                        )
                    } else {
                        Icon(
                            Icons.Filled.Download,
                            contentDescription = "导出图片",
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }
            }
            Text(
                text = "行=攻击方 | 列=防守方 | 克制/抵抗 | 左右滑动",
                fontSize = Tokens.Text.CaptionSecondarySize,
                letterSpacing = Tokens.Text.LetterSpacing.Label,
                color = LoyThemeColors.TextTertiary,
            )
            // 打击面计算说明（CORR-UI-024 机制-文案同源：仅在开关开启时呈现派生行为描述）
            if (coverageMode) {
                Spacer(Modifier.height(Tokens.Spacing.Micro))
                Text(
                    text = "打击面计算器已开启：勾选进攻方（队伍技能属性的并集），" +
                        "被克制 ×2 及以上的防守方自动勾选，取消进攻方即同步取消；" +
                        "此模式下防守方为自动派生，不可手动标记。",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    letterSpacing = Tokens.Text.LetterSpacing.Label,
                    color = LoyThemeColors.Primary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 攻防选择器（⚔️进攻方 / 🛡️防守方 两列 Wrap，对齐 Flutter _buildGridSelectors） ──
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.Top,
            ) {
                GridSelectorColumn(
                    label = "进攻方",
                    allTypes = allTypes,
                    markedSet = markedAttackers,
                    onToggle = onToggleAttacker,
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                GridSelectorColumn(
                    label = "防守方",
                    allTypes = allTypes,
                    markedSet = effectiveDefenders,
                    onToggle = onToggleDefender,
                    // 打击面计算开启：防守列派生只读 + 列标题下方呈现被克制的属性数量（ADR-262）
                    readOnly = coverageMode,
                    countLabel = if (coverageMode) "被克制 ${coverageDefenders.size} 项" else null,
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 横向滚动矩阵 ──
            TypeMatrix(
                chart = chart,
                allTypes = allTypes,
                markedAttackers = markedAttackers,
                markedDefenders = effectiveDefenders,
                // 打击面计算开启：防守列表头派生只读（ADR-262）
                defHeaderReadOnly = coverageMode,
                onToggleAttacker = onToggleAttacker,
                onToggleDefender = onToggleDefender,
                gridLayer = gridLayer,
            )
        }
    }
}

/** 攻防选择器单列（对齐 Flutter _buildSelectorColumn：Wrap 自适应属性 chips）。
 *  打击面计算（ADR-262）：readOnly=true 时 chips 派生只读（点击不响应），
 *  countLabel 显示在列标题下方（防守方上方呈现被克制的属性数量）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun GridSelectorColumn(
    label: String,
    allTypes: List<String>,
    markedSet: Set<String>,
    onToggle: (String) -> Unit,
    modifier: Modifier = Modifier,
    readOnly: Boolean = false,
    countLabel: String? = null,
) {
    Column(modifier = modifier, horizontalAlignment = Alignment.Start) {
        Text(
            text = label,
            fontSize = Tokens.Text.BodySecondarySize,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = Tokens.Text.LetterSpacing.Body,
            color = LoyThemeColors.TextPrimary,
        )
        if (countLabel != null) {
            Spacer(Modifier.height(Tokens.Spacing.Micro))
            Text(
                text = countLabel,
                fontSize = Tokens.Text.CaptionSecondarySize,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = Tokens.Text.LetterSpacing.Label,
                color = LoyThemeColors.Success,
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            allTypes.forEach { type ->
                GridSelectorChip(
                    type = type,
                    marked = markedSet.contains(type),
                    enabled = !readOnly,
                    onClick = { onToggle(type) },
                )
            }
        }
    }
}

/** 攻防选择器 chip（对齐 Flutter：选中品牌 20% 底 + 边框，未选中灰底）。 */
@Composable
private fun GridSelectorChip(
    type: String,
    marked: Boolean,
    onClick: () -> Unit,
    enabled: Boolean = true,
) {
    val zh = Tokens.Type.zhNames[type] ?: type
    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(Tokens.Radius.Md),
        color = if (marked) LoyThemeColors.Primary.copy(alpha = 0.20f) else LoyThemeColors.Background,
        border = androidx.compose.foundation.BorderStroke(
            width = if (marked) 1.5.dp else 0.5.dp,
            color = if (marked) LoyThemeColors.Primary.copy(alpha = 0.4f) else LoyThemeColors.Divider,
        ),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Micro),
        ) {
            TypeIcon(type = type, zhName = zh, size = 14.dp)
            Spacer(Modifier.width(Tokens.Spacing.Chip))
            Text(
                text = zh,
                fontSize = Tokens.Text.CaptionSecondarySize,
                letterSpacing = Tokens.Text.LetterSpacing.Label,
                color = if (marked) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
                fontWeight = if (marked) FontWeight.Bold else FontWeight.Normal,
            )
        }
    }
}

/** 属性克制矩阵（对齐 Flutter _buildGrid 的 Row 列优先结构 + 32dp cell）。
 *  打击面计算（ADR-262）：defHeaderReadOnly=true 时防守列表头不可点击（派生只读）。 */
@Composable
private fun TypeMatrix(
    chart: Map<String, Map<String, TypeChartViewModel.Relation>>,
    allTypes: List<String>,
    markedAttackers: Set<String>,
    markedDefenders: Set<String>,
    defHeaderReadOnly: Boolean,
    onToggleAttacker: (String) -> Unit,
    onToggleDefender: (String) -> Unit,
    gridLayer: GraphicsLayer,
) {
    // 网格 cell 尺寸：28.dp（ADR-284 D4 压缩批定值，360dp 屏横向行程收敛）；
    // 表头触控目标由 GridHeaderCell 内 40dp 命中区扩展保证，不随视觉格子缩小。
    val cellSize = 28.dp
    Box(
        modifier = Modifier
            // USS 统一标识（2026-08-20，对齐报告 00_全量对比汇总.md §4 type_chart）：
            // 属性克制表主体打 key grid_type_table，与 Flutter Key('grid_type_table') 同名配对。
            .semantics { testTag = "grid_type_table" }
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
    ) {
        // 内层 Row 挂录制（对齐 Flutter RepaintBoundary 位于 SingleChildScrollView 内侧）：
        // 横向裁剪发生在外层 Box，录制层覆盖完整 19 列内容，滚动位置不影响导出图。
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .drawWithContent {
                    gridLayer.record { this@drawWithContent.drawContent() }
                    drawLayer(gridLayer)
                },
        ) {
            // 第一列：攻击方表头（空角 + 18 个攻击方图标，可点击标记）。
            Column {
                GridHeaderCell(text = "", cellSize = cellSize, isCorner = true)
                allTypes.forEach { attack ->
                    GridHeaderCell(
                        type = attack,
                        cellSize = cellSize,
                        isMarked = markedAttackers.contains(attack),
                        isAttackerColumn = true,
                        onClick = { onToggleAttacker(attack) },
                        // USS 统一标识（§4.7）：攻击方表头 key，与 Flutter header_<type> 同名配对。
                        testTag = "header_$attack",
                    )
                }
            }
            // 后续列：每个防守方一列（防守方图标 + 18 个效果单元格）。
            allTypes.forEach { defend ->
                Column {
                    GridHeaderCell(
                        type = defend,
                        cellSize = cellSize,
                        isMarked = markedDefenders.contains(defend),
                        isAttackerColumn = false,
                        onClick = if (defHeaderReadOnly) null else ({ onToggleDefender(defend) }),
                        // USS 统一标识（§4.7）：防守方表头 key，与 Flutter header_<type> 同名配对。
                        testTag = "header_$defend",
                    )
                    allTypes.forEach { attack ->
                        val relation = chart[attack]?.get(defend)
                            ?: TypeChartViewModel.Relation.NORMAL
                        val isHighlighted = markedAttackers.contains(attack) ||
                            markedDefenders.contains(defend)
                        GridCell(
                            relation = relation,
                            cellSize = cellSize,
                            isHighlighted = isHighlighted,
                            // USS 统一标识（§4.7）：cell 级 key，与 Flutter cell_<attack>_<defend> 同名配对。
                            testTag = "cell_${attack}_$defend",
                        )
                    }
                }
            }
        }
    }
}

/** 表头单元格（对齐 Flutter：攻击方白底/防守方灰底，标记 = 品牌 12% 底）。 */
@Composable
private fun GridHeaderCell(
    type: String? = null,
    text: String = "",
    cellSize: androidx.compose.ui.unit.Dp,
    isMarked: Boolean = false,
    isAttackerColumn: Boolean = true,
    isCorner: Boolean = false,
    onClick: (() -> Unit)? = null,
    testTag: String? = null,
) {
    val zh = type?.let { Tokens.Type.zhNames[it] ?: it } ?: text
    Box(
        modifier = Modifier
            .then(if (testTag != null) Modifier.semantics { this.testTag = testTag } else Modifier)
            .size(cellSize),
        contentAlignment = Alignment.Center,
    ) {
        // 视觉背景（28dp 格子几何，不随触控目标放大）。
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    when {
                        isCorner -> LoyThemeColors.Background
                        isMarked -> LoyThemeColors.Primary.copy(alpha = 0.12f)
                        isAttackerColumn -> MaterialTheme.colorScheme.surface
                        else -> LoyThemeColors.Background
                    },
                ),
        )
        if (type != null) {
            TypeIcon(type = type, zhName = zh, size = 20.dp)
        } else if (text.isNotEmpty()) {
            Text(
                text = text,
                fontSize = Tokens.Text.TinySize,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.Primary,
                textAlign = TextAlign.Center,
            )
        }
        // 40dp 最小触控命中区（2026-11-05 P1，HarmonyOS 触控目标规范 +
        // Tokens.Dimensions.MinTouchTarget）：中心对齐，四周各扩 (40-28)/2=6dp；
        // Box 默认不裁剪子内容，28dp 网格几何不变。置于最后绘制顺序（叠加在
        // 视觉内容之上），相邻表头命中区重叠段按绘制序就近生效。
        if (onClick != null) {
            Box(
                modifier = Modifier
                    .size(Tokens.Dimensions.MinTouchTarget)
                    .clickable(onClick = onClick),
            )
        }
    }
}

/** 效果单元格（对齐 Flutter：克制=success 30% 圆 ▲ / 抵抗=error 20% 圆 ▼，标记 8% 底）。 */
@Composable
private fun GridCell(
    relation: TypeChartViewModel.Relation,
    cellSize: androidx.compose.ui.unit.Dp,
    isHighlighted: Boolean,
    testTag: String? = null,
) {
    val markColor = when (relation) {
        TypeChartViewModel.Relation.WEAK -> LoyThemeColors.Success
        TypeChartViewModel.Relation.RESIST -> LoyThemeColors.Error
        TypeChartViewModel.Relation.NORMAL -> Color.Transparent
    }
    Box(
        modifier = Modifier
            .then(if (testTag != null) Modifier.semantics { this.testTag = testTag } else Modifier)
            .size(cellSize)
            .background(
                if (isHighlighted) LoyThemeColors.Primary.copy(alpha = 0.08f) else Color.Transparent,
            ),
        contentAlignment = Alignment.Center,
    ) {
        when (relation) {
            TypeChartViewModel.Relation.WEAK -> {
                // 克制：success 30% 圆圈 + ▲。
                Box(
                    modifier = Modifier
                        .size(cellSize - 4.dp)
                        .clip(CircleShape)
                        .background(LoyThemeColors.Success.copy(alpha = 0.30f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Text("▲", fontSize = Tokens.Text.TinySize, fontWeight = FontWeight.SemiBold, color = markColor)
                }
            }
            TypeChartViewModel.Relation.RESIST -> {
                // 抵抗：error 20% 圆圈 + ▼。
                Box(
                    modifier = Modifier
                        .size(cellSize - 4.dp)
                        .clip(CircleShape)
                        .background(LoyThemeColors.Error.copy(alpha = 0.20f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Text("▼", fontSize = Tokens.Text.TinySize, fontWeight = FontWeight.SemiBold, color = markColor)
                }
            }
            TypeChartViewModel.Relation.NORMAL -> Unit
        }
    }
}

/** 2026-10-28（B5 尾批）：私有壳删除，调用点改共享 LoyCard。 */
