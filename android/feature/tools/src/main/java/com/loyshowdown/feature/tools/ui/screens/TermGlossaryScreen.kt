package com.loyshowdown.feature.tools.ui.screens

import android.util.Log
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import coil.compose.SubcomposeAsyncImage
import com.loyshowdown.core.data.model.TermGlossary
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.components.TermRichText
import com.loyshowdown.core.ui.components.TermTransmissionAction
import com.loyshowdown.core.ui.navigation.TransmissionSourcePages
import com.loyshowdown.core.ui.navigation.transmissionRoute
import com.loyshowdown.feature.tools.viewmodel.TermGlossaryViewModel
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow

/** 5 分类 Tab 定义（顺序对齐 Flutter _termGlossaryGroups：印记→增益→减益→天气→其他）。 */
private data class TabDef(val key: String, val label: String, val desc: String)

private val termTabs = listOf(
    TabDef("mark", "印记", "常驻全队的状态效果，满足触发条件后产生持续影响，部分印记可被消耗。"),
    TabDef("buff", "增益", "提升己方精灵能力的正面状态，通常由技能或特性施加，下场后清除（永久增益除外）。"),
    TabDef("debuff", "减益", "削弱目标能力的负面状态，包括属性降低、持续伤害、控制等，可被驱散或下场清除。"),
    TabDef("weather", "天气", "影响全场所有精灵的环境状态，改变技能属性与机制判定，有固定持续回合。"),
    TabDef("other", "其他", "不属于上述分类的战斗机制名词，如选择、明、暗等高级机制。"),
)

/**
 * 效果名词页面 —— 5 分类 Tab + AppBar 搜索。
 *
 * 视觉复刻（2026-08-22，对齐 Flutter term_glossary_page）：
 * - 搜索框上移至 AppBar 右上角（对齐 Flutter SearchAppBarField：pill 圆角 + surface 填充 +
 *   搜索/清除图标，testTag 保留 search_field_global）
 * - Tab 栏改为品牌色药丸选中态（对齐 Flutter HarmonyTabBar isScrollable，替代原 M3 下划线 TabRow）
 * - 列表顶部分类说明卡：二级背景色卡片 + info 图标 18dp 分组色 + 分类标签 11sp + 描述
 *   （对齐 Flutter _TabDescriptionHeader）
 * - 术语卡片：HarmonyUtilityCard 模式（白底 16dp 圆角 + 右下中性阴影 0x1A000000，0 elevation）
 *   + leading 图标 40dp（分组色淡底 + 首字兜底，对齐 BuffIcon）+ 标题 titleMedium w600 -0.22
 *   + 描述 bodySmall 完整展示（对齐 Flutter _TermCard；原 PVE/别名 chip 不在 Flutter 基准内，已移除）
 *
 * 数据来源：TermGlossaryViewModel → PetRepository → Rust Core（UniFFI）→ 种子库 seed.db。
 * 5 个 Tab 对应 display_group：mark（印记）/ buff（增益）/ debuff（减益）/
 * weather（天气）/ other（其他）。
 *
 * ✅ 符合 L1-006（数据驱动 LazyColumn）、L1-007（令牌化）
 * ✅ 符合 L2-007（ViewModel+StateFlow 单向数据流）
 * ✅ 符合 L2-015~018（Kotlin 编码：ViewModel + StateFlow、非阻塞协程）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TermGlossaryScreen(
    navController: NavController,
    // 修复（2026-08-20）：TermGlossaryViewModel 为 @HiltViewModel + @Inject
    // 带参构造器，必须用 hiltViewModel()（原 viewModel() 找无参构造器会崩溃）。
    viewModel: TermGlossaryViewModel = hiltViewModel(),
) {

    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val filteredTerms = remember(uiState) { viewModel.filteredTerms() }
    val currentTab = termTabs.getOrElse(uiState.selectedTab) { termTabs[0] }
    val listState = rememberLazyListState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_terms" },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(listState = listState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_terms" },
                title = { Text("效果名词") },
                // 搜索框：AppBar 右上角常驻（对齐 Flutter SearchAppBarField）。
                actions = {
                    TermSearchField(
                        query = uiState.searchQuery,
                        onQueryChange = { query ->
                            Log.d("LoyShowdown", "[TermGlossaryScreen] 搜索: $query")
                            viewModel.onSearchQueryChanged(query)
                        },
                    )
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // ── Tab 栏（品牌色药丸选中态，对齐 Flutter HarmonyTabBar isScrollable） ──
            HarmonyPillTabRow(
                tabs = termTabs.map { it.label },
                selectedIndex = uiState.selectedTab,
                onSelect = { index ->
                    Log.d("LoyShowdown", "[TermGlossaryScreen] 切换 Tab: $index")
                    viewModel.onTabSelected(index)
                },
            )

            // ── 术语列表（顶部固定分类说明卡 + 术语卡片，对齐 Flutter _TermListTab） ──
            if (uiState.isLoading) {
                SkeletonListRows(modifier = Modifier.fillMaxSize())
            } else if (uiState.error != null) {
                EmptyState(
                    icon = Icons.Outlined.ErrorOutline,
                    title = "加载失败",
                    subtitle = uiState.error,
                    actionLabel = "重试",
                    onAction = { viewModel.loadTerms() },
                    modifier = Modifier.fillMaxSize(),
                )
            } else if (filteredTerms.isEmpty()) {
                EmptyState(
                    icon = Icons.Filled.Search,
                    title = if (uiState.searchQuery.isNotBlank()) "未找到匹配的术语" else "该分类暂无术语",
                    modifier = Modifier.fillMaxSize(),
                )
            } else {
                LazyColumn(
                    state = listState,
                    contentPadding = PaddingValues(
                        horizontal = Tokens.Spacing.Lg,
                        vertical = Tokens.Spacing.Md,
                    ),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                ) {
                    // 第一项：分类说明卡（对齐 Flutter _TabDescriptionHeader）
                    item(key = "tab_description") {
                        TabDescriptionCard(tab = currentTab)
                    }
                    items(filteredTerms, key = { it.uid }) { term ->
                        TermCard(term = term, navController = navController, onClick = {
                            // 路由前缀必须与 LoyShowdownApp 注册的 "terms/{termId}" 一致（原 "term/..." 未注册 → 崩溃）。
                            navController.navigate("terms/${term.uid}")
                        })
                    }
                }
            }
        }
    }
}

/**
 * AppBar 右上角紧凑搜索框（对齐 Flutter SearchAppBarField）。
 *
 * - pill 圆角 + surface 填充 + 搜索/清除图标（18dp）
 * - 宽度 200dp（对齐 Flutter 移动端 180~220dp 自适应区间）
 * - testTag 保留 "search_field_global"（USS 统一标识，与 Flutter key 同名配对）
 */
@Composable
private fun TermSearchField(
    query: String,
    onQueryChange: (String) -> Unit,
) {
    OutlinedTextField(
        value = query,
        onValueChange = onQueryChange,
        placeholder = {
            Text(
                text = "支持多词、模糊搜索",
                color = LoyThemeColors.TextTertiary,
                maxLines = 1,
            )
        },
        leadingIcon = {
            Icon(
                Icons.Default.Search,
                contentDescription = "搜索",
                tint = LoyThemeColors.TextSecondary,
                modifier = Modifier.size(18.dp),
            )
        },
        trailingIcon = {
            if (query.isNotEmpty()) {
                IconButton(onClick = { onQueryChange("") }) {
                    Icon(
                        Icons.Default.Clear,
                        contentDescription = "清除搜索",
                        tint = LoyThemeColors.TextSecondary,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
        },
        singleLine = true,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        shape = RoundedCornerShape(Tokens.Radius.Pill),
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = LoyThemeColors.Primary,
            unfocusedBorderColor = LoyThemeColors.Divider,
            cursorColor = LoyThemeColors.Primary,
            focusedContainerColor = LoyThemeColors.Surface,
            unfocusedContainerColor = LoyThemeColors.Surface,
        ),
        textStyle = MaterialTheme.typography.bodyMedium,
        // USS 统一标识（§4.7）：与 Flutter SearchAppBarField（search_field_global）同名配对。
        modifier = Modifier
            .semantics { testTag = "search_field_global" }
            .width(200.dp)
            .heightIn(min = 38.dp)
            .padding(vertical = Tokens.Spacing.Xs),
    )
}

/**
 * 药丸式 Tab 栏（对齐 Flutter HarmonyTabBar isScrollable，替代原 M3 下划线 TabRow）。
 *
 * - 行高 48dp，水平 padding 16，Tab 间距 12
 * - 选中 = 品牌色药丸填充 + 白字 15sp；未选中 = 透明底 + 次级文字色
 * - 横向可滚动（5 个 Tab 窄屏不溢出）
 */
@Composable
private fun HarmonyPillTabRow(
    tabs: List<String>,
    selectedIndex: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .height(48.dp)
            .padding(horizontal = Tokens.Spacing.Lg),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // 内层 Row 承载横向滚动（horizontalScroll 是 Modifier 扩展，须挂在 Row 的 modifier 上）。
        Row(
            modifier = Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
        ) {
            tabs.forEachIndexed { index, title ->
                val selected = selectedIndex == index
                Surface(
                    onClick = { onSelect(index) },
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    color = if (selected) LoyThemeColors.Primary else Color.Transparent,
                ) {
                    Text(
                        text = title,
                        style = MaterialTheme.typography.titleSmall,
                        fontSize = Tokens.Text.TitleTabSize,
                        color = if (selected) Color.White else LoyThemeColors.TextSecondary,
                        modifier = Modifier.padding(
                            horizontal = Tokens.Spacing.Lg,
                            vertical = Tokens.Spacing.Sm,
                        ),
                    )
                }
            }
        }
    }
}

/**
 * 分类说明卡（对齐 Flutter _TabDescriptionHeader）。
 *
 * - 二级背景色卡片（HarmonyUtilityCard 模式，与白色术语卡片视觉区分）
 * - 左侧 info 图标 18dp 分组色 + 分类标签（11sp w600 -0.1 分组色）+ 描述（bodySmall 1.5 行高）
 */
@Composable
private fun TabDescriptionCard(tab: TabDef) {
    val accent = termGroupColor(tab.key)
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = LoyThemeColors.SurfaceSecondary,
    ) {
        Row(
            modifier = Modifier.padding(
                horizontal = Tokens.Spacing.Md,
                vertical = Tokens.Spacing.Sm + Tokens.Spacing.Chip,
            ),
        ) {
            Icon(
                Icons.Default.Info,
                contentDescription = null,
                tint = accent,
                modifier = Modifier.size(18.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = tab.label,
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = Tokens.Text.LetterSpacing.Label,
                    color = accent,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Text(
                    text = tab.desc,
                    style = MaterialTheme.typography.bodySmall,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                    lineHeight = (Tokens.Text.CaptionSize.value * 1.5f).sp,
                    color = LoyThemeColors.TextSecondary,
                )
            }
        }
    }
}

/**
 * 术语卡片（HarmonyUtilityCard 模式，对齐 Flutter _TermCard）。
 *
 * - 白底 16dp 圆角 + 右下中性阴影 0x1A000000，0 elevation
 * - leading 图标 40dp（对齐 Flutter BuffIcon：加载 icons/buffs/{iconPath}，失败兜底分组色底 + 首字）
 * - 标题 titleMedium w600 letterSpacing -0.22 + 描述完整展示（不截断）
 *
 * 描述渲染（2026-09-14 · R-2）：由纯 `Text` 改为 [TermRichText]，解析 `<desc_id=N>名词</>` /
 * `<term_uid=uid>名词</>` 标记 —— 当前实际实现效果：命中术语表的名词渲染为主色 + 下划线，
 * 点击弹出术语解释弹窗；未命中弱化为主色半透明、不可点击；描述内无标记时内部短路，
 * 等价于原纯文本渲染（对齐 Flutter `term_glossary_page.dart:380` 的 `TermDescriptionText`）。
 *
 * `termAction`（弹窗标题行右侧「跳转到传动模拟」按钮）为 Android / Web 新增特性：
 * 参考端 `TermDescriptionText` 构造签名无动作槽，故此项非 Flutter 基准元素，属新增实现。
 * 来源页 key = 名词图鉴（[TransmissionSourcePages.TERM_GLOSSARY]，不带精灵上下文）。
 */
@Composable
private fun TermCard(
    term: TermGlossary,
    navController: NavController,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Row(
            modifier = Modifier.padding(Tokens.Spacing.Md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TermLeadingIcon(term = term)
            Spacer(Modifier.width(Tokens.Spacing.Md))
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.Center,
            ) {
                Text(
                    text = term.term,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = Tokens.Text.LetterSpacing.Title,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                // 描述：TermRichText 解析名词标记（无标记时内部短路为纯文本渲染）。
                // 保留原样式（letterSpacing -0.14 / lineHeight 1.5），并按参考端「完整展示不截断」
                // 不传 maxLines（对齐 Flutter term_glossary_page.dart:380 `TermDescriptionText`）。
                // 「传动」名词弹窗内追加「跳转到传动模拟」按钮，来源页 key = 名词图鉴。
                TermRichText(
                    text = term.definition,
                    style = MaterialTheme.typography.bodySmall.copy(
                        letterSpacing = Tokens.Text.LetterSpacing.Body,
                        lineHeight = (Tokens.Text.CaptionSize.value * 1.5f).sp,
                        color = LoyThemeColors.TextSecondary,
                    ),
                    termAction = { actionTerm ->
                        TermTransmissionAction(
                            term = actionTerm,
                            onClick = {
                                navController.navigate(
                                    transmissionRoute(from = TransmissionSourcePages.TERM_GLOSSARY),
                                )
                            },
                        )
                    },
                )
            }
        }
    }
}

/**
 * 术语 leading 图标（40dp，对齐 Flutter BuffIcon）。
 *
 * 加载优先级：
 * 1. assets 预置图标 `icons/buffs/{iconPath}`（iconPath 非空时）
 * 2. 加载失败 / 无 iconPath → 分组色淡底 + 术语首字
 */
@Composable
private fun TermLeadingIcon(term: TermGlossary) {
    val color = termGroupColor(term.displayGroup)
    val assetPath = if (term.iconPath.isNotEmpty()) "icons/buffs/${term.iconPath}" else null
    Box(
        modifier = Modifier
            .size(40.dp)
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(color.copy(alpha = 0.15f)),
        contentAlignment = Alignment.Center,
    ) {
        if (assetPath != null) {
            SubcomposeAsyncImage(
                model = assetPath,
                contentDescription = term.term,
                contentScale = ContentScale.Fit,
                modifier = Modifier.size(40.dp),
                error = { TermIconFallback(term = term, color = color) },
                loading = { Box(modifier = Modifier.size(40.dp)) },
            )
        } else {
            TermIconFallback(term = term, color = color)
        }
    }
}

/** 术语图标兜底：分组色底 + 首字（对齐 Flutter BuffIcon fallback）。 */
@Composable
private fun TermIconFallback(term: TermGlossary, color: Color) {
    Box(
        modifier = Modifier.size(40.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = term.term.take(1),
            color = color,
            fontSize = Tokens.Text.TitleLargeSize,
            fontWeight = FontWeight.Bold,
        )
    }
}

/**
 * 按 displayGroup 返回分组色（对齐 Flutter _TabDescriptionHeader._groupColor）：
 * - mark（印记）→ 品牌色（Flutter brand #5E7EA2）
 * - buff（增益）→ 成功绿（Flutter confirm #64BB5C）
 * - debuff（减益）→ 错误红（Flutter warning #E84026 红系 → Android Error #C46964）
 * - weather（天气）→ 警示橙（Flutter alert #ED6F21）
 * - other（其他）→ 三级文本灰（Flutter fontTertiary）
 */
@Composable
private fun termGroupColor(group: String): Color = when (group) {
    "buff" -> LoyThemeColors.Success
    "debuff" -> LoyThemeColors.Error
    "weather" -> LoyThemeColors.Warning
    "other" -> LoyThemeColors.TextTertiary
    else -> LoyThemeColors.Primary
}
