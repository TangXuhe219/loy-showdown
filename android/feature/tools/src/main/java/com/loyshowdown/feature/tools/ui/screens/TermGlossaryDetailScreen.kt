package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.CenterFocusStrong
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Layers
import androidx.compose.material.icons.outlined.LinkOff
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import coil.compose.SubcomposeAsyncImage
import com.loyshowdown.core.data.model.TermGlossary
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.SkeletonDetailPage
import com.loyshowdown.core.ui.components.SkillIcon
import com.loyshowdown.core.ui.components.TermRichText
import com.loyshowdown.core.ui.components.TermTransmissionAction
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.components.TypeLabel
import com.loyshowdown.core.ui.components.UtilityCard
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.navigation.TransmissionSourcePages
import com.loyshowdown.core.ui.navigation.transmissionRoute
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.viewmodel.TermGlossaryDetailViewModel

/**
 * 术语详情页。
 *
 * 展示术语完整描述 + 关联精灵/技能反向查找（P0-7 2026-09-01，R-2 2026-09-14 对齐 Flutter
 * `term_glossary_detail_page.dart`）：
 *
 * ## 页面结构（对齐 Flutter `_buildContent` L93-191，共四分区 + 描述卡 + 空态）
 * 1. **术语描述卡片**：leading 图标 56dp（对齐 Flutter BuffIcon 56vp）+ 分组标签 +
 *    别名预览（别名：a / b / c …）+ 术语名 titleLarge w700 + 完整描述；
 *    描述经 [TermRichText] 渲染，其中「传动」名词弹窗附「跳传动模拟页」按钮。
 * 2. **多效果特性命中**（`matchedEffect != null` 的精灵）：小标题 [ContainerHitsHeader]
 *    （`Icons.Outlined.Layers` 14dp + 标题 + 数量 + 副标题）+ 多列卡片网格。
 * 3. **关联精灵**（`matchedEffect == null` 的精灵）：标准分区标题 + （buff/debuff 术语）
 *    特性匹配提示条 + 多列卡片网格。
 * 4. **多效果技能命中 / 关联技能**：与精灵分区对称（Flutter v51 修订）。
 * 5. 精灵与技能两分区均空 → 「暂无关联实体」空态。
 *
 * ## 卡片结构（对齐 Flutter `_RelatedPetCard` / `_RelatedSkillCard` 双行结构）
 * - 顶行：`TypeLabel`（「精灵」/「技能」）+ 名称（12sp w600 -0.2）
 * - 底行：左侧 48dp 立绘/图标 + 属性标注（[PetTypeIndicator] / [SkillTypeIndicator]）；
 *   右侧特性名 + 形态名（精灵）/ 技能描述预览（技能）
 * - 容器命中时卡片底部追加 [MatchedEffectBlock]（「命中效果」微标签 + 该条效果文本）
 *
 * ## 网格布局（对齐 Flutter `_buildPetGrid` / `_buildSkillGrid`）
 * `BoxWithConstraints` 按 `maxCardWidth = 180dp` 折算列数（`floor` 向下取整，
 * 至少 1 列），`FlowRow` 排布，`Spacing.Sm`(8dp) 为列/行间距；窄屏约 2 列，宽屏自动扩展。
 * 相较原单列 `LazyColumn items` 另消除了「同一 uid 多条命中 → 重复 key 崩溃」隐患。
 *
 * ## 「传动」跳转（Android/Web 新增特性，非 Flutter 基准元素）
 * Flutter 的 `TermDescriptionText` 仅渲染术语弹窗、无 `termAction` 概念；本页为 Android 侧
 * 新增：描述卡 / 技能描述预览 / 命中效果文本三处的 [TermRichText] 均注入 `termAction`，
 * 「传动」名词弹窗内追加跳转按钮 → `transmissionRoute(from = TERM_DETAIL)`，
 * 传动页据此显示「返回名词详情」浮球。
 *
 * 数据来源：TermGlossaryDetailViewModel → PetRepository → Rust Core（UniFFI）→ 种子库 seed.db。
 *
 * ✅ 符合 L1-006（数据驱动 LazyColumn）、L1-007 / L2-018（令牌化）
 * ✅ 符合 L2-007（ViewModel+StateFlow 单向数据流）
 * ✅ 符合 L2-015~017（Kotlin 编码：ViewModel + StateFlow、非阻塞协程）
 * ✅ 符合 codereview 10.6（行清单从参考端源码递归生成，非 ✅ 项显式标注）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TermGlossaryDetailScreen(
    uid: String,
    navController: NavController,
    // 修复（2026-08-20）：TermGlossaryDetailViewModel 为 @HiltViewModel +
    // @Inject 带参构造器，必须用 hiltViewModel()（原 viewModel() 会崩溃）。
    viewModel: TermGlossaryDetailViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()

    // 首次加载时设置 uid 并加载数据
    LaunchedEffect(uid) {
        viewModel.loadTerm(uid)
    }

    Scaffold(
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(listState = listState) },
        topBar = {
            HarmonyTopBar(
                title = { Text(uiState.term?.term ?: "术语详情") },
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
        if (uiState.isLoading) {
            SkeletonDetailPage(modifier = Modifier.fillMaxSize().padding(padding))
        } else if (uiState.error != null) {
            EmptyState(
                icon = Icons.Outlined.ErrorOutline,
                title = "加载失败",
                subtitle = uiState.error,
            )
        } else if (uiState.term == null) {
            EmptyState(
                icon = Icons.Outlined.Search,
                title = "未找到该术语",
            )
        } else {
            val t = uiState.term!!

            // ── 四分区派发（对齐 Flutter _buildContent L99-169）──
            // 容器命中（matchedEffect != null）：该术语由「稀兽花宝」「契约的形状」「折射」
            // 等多效果容器的**单条效果**命中；普通命中（matchedEffect == null）：
            // 按 trait/skill description 整条匹配。两者分区独立、标题样式不同。
            val containerPets = uiState.relatedPets.filter { it.matchedEffect != null }
            val regularPets = uiState.relatedPets.filter { it.matchedEffect == null }
            val containerSkills = uiState.relatedSkills.filter { it.matchedEffect != null }
            val regularSkills = uiState.relatedSkills.filter { it.matchedEffect == null }

            // 「传动」名词弹窗内的跳转按钮（Android/Web 新增特性，见文件头 KDOC）：
            // 来源页 key = 名词详情，无形态上下文 → 不携带 `form` 参数。
            val termAction: @Composable (TermGlossary) -> Unit = { term ->
                TermTransmissionAction(
                    term = term,
                    onClick = {
                        navController.navigate(
                            transmissionRoute(from = TransmissionSourcePages.TERM_DETAIL),
                        )
                    },
                )
            }

            LazyColumn(
                state = listState,
                contentPadding = PaddingValues(
                    start = Tokens.Spacing.Lg,
                    end = Tokens.Spacing.Lg,
                    top = Tokens.Spacing.Md,
                    bottom = Tokens.Spacing.Md,
                ),
                // 已知偏离（2026-09-14 用户拍板）：参考端各 sliver 独立 Padding
                // （fromLTRB(Lg, isFirst ? Lg : Md, Lg, Sm)），Android 保留统一
                // contentPadding + spacedBy(Md)，间距语义差异登记为已知偏离，不逐 sliver 复刻。
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            ) {
                // ── 分区 1：术语描述卡片（对齐 Flutter _buildDescriptionSliver）──
                item(key = "description") {
                    TermDescriptionCard(term = t, termAction = termAction)
                }

                // ── 分区 1.5：相关术语（B4-8 · 对齐 Web TermGlossaryDetailPage「相关术语」；
                // VM relatedUids 已算未渲染的存量缺口。登记差异：Android 无 Tab 结构，
                // 以分区 + 计数呈现（Tab 计数徽标项不适用），点击跳对应术语详情。） ──
                if (uiState.relatedTerms.isNotEmpty()) {
                    item(key = "related_terms_header") {
                        RelatedSectionHeader(label = "相关术语", count = uiState.relatedTerms.size)
                    }
                    item(key = "related_terms_grid") {
                        RelatedCardFlow(items = uiState.relatedTerms) { related ->
                            UtilityCard(
                                onClick = { navController.navigate("terms/${related.uid}") },
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column(modifier = Modifier.padding(Tokens.Spacing.Sm)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        TermGroupBadge(group = related.displayGroup)
                                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                                        Text(
                                            text = related.term,
                                            style = MaterialTheme.typography.labelLarge.copy(
                                                fontSize = Tokens.Text.LabelMediumSize,
                                                fontWeight = FontWeight.SemiBold,
                                                letterSpacing = Tokens.Text.LetterSpacing.Title,
                                                color = LoyThemeColors.TextPrimary,
                                            ),
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f),
                                        )
                                    }
                                    Spacer(Modifier.height(Tokens.Spacing.Micro))
                                    Text(
                                        text = related.definition,
                                        style = MaterialTheme.typography.bodySmall.copy(
                                            fontWeight = FontWeight.W500,
                                            letterSpacing = Tokens.Text.LetterSpacing.Label,
                                            color = LoyThemeColors.TextTertiary,
                                        ),
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }

                // ── 分区 2：多效果特性命中（对齐 Flutter containerHits 分支 L112-115）──
                if (containerPets.isNotEmpty()) {
                    item(key = "pets_container_header") {
                        ContainerHitsHeader(
                            title = "多效果特性命中",
                            subtitle = "通过\"稀兽花宝\"/\"契约的形状\"等多效果特性的单条效果命中",
                            count = containerPets.size,
                        )
                    }
                    item(key = "pets_container_grid") {
                        RelatedCardFlow(items = containerPets) { pet ->
                            RelatedPetCard(
                                pet = pet,
                                navController = navController,
                                termAction = termAction,
                            )
                        }
                    }
                }

                // ── 分区 3：关联精灵（对齐 Flutter regularHits 分支 L118-134）──
                if (regularPets.isNotEmpty()) {
                    item(key = "pets_header") {
                        RelatedSectionHeader(
                            label = "关联精灵",
                            count = regularPets.size,
                        )
                    }
                    // 增益/减益术语的精灵关联说明（对齐 Flutter _buildTraitMatchHintSliver）。
                    if (t.displayGroup == "buff" || t.displayGroup == "debuff") {
                        item(key = "trait_hint") {
                            TraitMatchHint(isBuff = t.displayGroup == "buff")
                        }
                    }
                    item(key = "pets_grid") {
                        RelatedCardFlow(items = regularPets) { pet ->
                            RelatedPetCard(
                                pet = pet,
                                navController = navController,
                                termAction = termAction,
                            )
                        }
                    }
                }

                // ── 分区 4a：多效果技能命中（对齐 Flutter L150-158）──
                if (containerSkills.isNotEmpty()) {
                    item(key = "skills_container_header") {
                        ContainerHitsHeader(
                            title = "多效果技能命中",
                            subtitle = "通过\"折射\"等多效果技能的单条效果命中",
                            count = containerSkills.size,
                        )
                    }
                    item(key = "skills_container_grid") {
                        RelatedCardFlow(items = containerSkills) { skill ->
                            RelatedSkillCard(
                                skill = skill,
                                navController = navController,
                                termAction = termAction,
                            )
                        }
                    }
                }

                // ── 分区 4b：关联技能（对齐 Flutter L161-168）──
                if (regularSkills.isNotEmpty()) {
                    item(key = "skills_header") {
                        RelatedSectionHeader(
                            label = "关联技能",
                            count = regularSkills.size,
                        )
                    }
                    item(key = "skills_grid") {
                        RelatedCardFlow(items = regularSkills) { skill ->
                            RelatedSkillCard(
                                skill = skill,
                                navController = navController,
                                termAction = termAction,
                            )
                        }
                    }
                }

                // ── 空状态（对齐 Flutter entities.isEmpty 分支 L172-183）──
                if (uiState.relatedPets.isEmpty() && uiState.relatedSkills.isEmpty()) {
                    item(key = "no_related") {
                        NoRelatedEntities()
                    }
                }
            }
        }
    }
}

/**
 * 关联卡片多列网格（对齐 Flutter `_buildPetGrid` / `_buildSkillGrid`）。
 *
 * 列数折算：`columns = floor(maxWidth / 180dp)`，至少 1 列；
 * 卡片宽 `cardWidth = (maxWidth - spacing * (columns - 1)) / columns`，
 * 与参考端算法逐行一致（`maxCardWidth = 180.0` / `spacing = Spacing.sm`）。
 *
 * 参考端的 `Wrap` 在 Compose 侧对应 `FlowRow`（项目内已广泛使用，`ExperimentalLayoutApi`）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun <T> RelatedCardFlow(
    items: List<T>,
    card: @Composable (T) -> Unit,
) {
    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
        val spacing = Tokens.Spacing.Sm
        // Dp / Dp → Float，toInt() 对正数等价于参考端的 floor()。
        val columns = (maxWidth / MaxRelatedCardWidth).toInt().coerceAtLeast(1)
        val cardWidth = (maxWidth - spacing * (columns - 1)) / columns
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(spacing),
            verticalArrangement = Arrangement.spacedBy(spacing),
        ) {
            items.forEach { item ->
                Box(modifier = Modifier.width(cardWidth)) {
                    card(item)
                }
            }
        }
    }
}

/** 关联卡片最大宽度（对齐 Flutter `_buildPetGrid` 的 `maxCardWidth = 180.0`）。 */
private val MaxRelatedCardWidth = 180.dp

/**
 * 容器命中分区小标题（对齐 Flutter `_buildContainerHitsHeader` L201-259）。
 *
 * 与标准分区标题 [RelatedSectionHeader]（titleSmall w600）形成视觉层级差异：
 * 此处更轻量 —— `Icons.Outlined.Layers` 14dp + 12sp w600 标题 + 数量（12sp 三级灰）+
 * 第二行副标题（12sp 三级灰，行高 1.4）。
 *
 * 字号折算（参考端 → Android，已按 Theme.kt 实际可用样式折算）：
 * - 标题：参考端 labelMedium 12vp w500 → Android labelMedium 12sp W400 + W600 覆写
 * - 数量 / 副标题：参考端 labelSmall 12vp w500 → Android labelSmall 落回 M3 默认 11sp，
 *   显式 `fontSize = 12.sp` 校正
 */
@Composable
private fun ContainerHitsHeader(
    title: String,
    subtitle: String,
    count: Int,
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(
                imageVector = Icons.Outlined.Layers,
                contentDescription = null,
                tint = LoyThemeColors.TextSecondary,
                modifier = Modifier.size(14.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = title,
                style = MaterialTheme.typography.labelMedium.copy(
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = Tokens.Text.LetterSpacing.Label,
                    color = LoyThemeColors.TextSecondary,
                ),
            )
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = "$count",
                style = MaterialTheme.typography.labelSmall.copy(
                    fontSize = Tokens.Text.LabelMediumSize,
                    fontWeight = FontWeight.W500,
                    color = LoyThemeColors.TextTertiary,
                ),
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        Text(
            text = subtitle,
            style = MaterialTheme.typography.labelSmall.copy(
                fontSize = Tokens.Text.LabelMediumSize,
                fontWeight = FontWeight.W500,
                letterSpacing = Tokens.Text.LetterSpacing.Label,
                lineHeight = (Tokens.Text.CaptionSize.value * 1.4f).sp,
                color = LoyThemeColors.TextTertiary,
            ),
        )
    }
}

/**
 * 特性匹配说明条（对齐 Flutter _buildTraitMatchHintSliver）：
 * buff/debuff 术语的关联精灵通过特性描述匹配（效果来自特性而非独立 buff 实体），
 * 标注「属于特性增益/减益，仅匹配效果」避免误解。
 */
@Composable
private fun TraitMatchHint(isBuff: Boolean) {
    val label = if (isBuff) "特性增益" else "特性减益"
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(
                LoyThemeColors.TextTertiary.copy(alpha = 0.08f),
                RoundedCornerShape(Tokens.Radius.Sm),
            )
            .border(
                width = 0.5.dp,
                color = LoyThemeColors.TextTertiary.copy(alpha = 0.2f),
                shape = RoundedCornerShape(Tokens.Radius.Sm),
            )
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(
            imageVector = Icons.Outlined.Info,
            contentDescription = null,
            tint = LoyThemeColors.TextTertiary,
            modifier = Modifier.size(14.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = "以下精灵通过特性描述匹配，属于$label，仅匹配效果",
            style = MaterialTheme.typography.labelSmall,
            fontSize = Tokens.Text.CaptionSecondarySize,
            letterSpacing = Tokens.Text.LetterSpacing.Label,
            lineHeight = 15.sp,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/** 无关联实体空态（对齐 Flutter _buildEmptyState：link_off + 文案）。 */
@Composable
private fun NoRelatedEntities() {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = Tokens.Spacing.Xl),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(
            imageVector = Icons.Outlined.LinkOff,
            contentDescription = null,
            tint = LoyThemeColors.TextTertiary.copy(alpha = 0.5f),
            modifier = Modifier.size(48.dp),
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Text(
            text = "暂无关联实体",
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = "没有精灵特性或技能引用了该术语",
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/**
 * 关联精灵卡片（对齐 Flutter `_RelatedPetCard` L586-712 双行结构）。
 *
 * 顶行：`TypeLabel("精灵")` + 名称（12sp w600 -0.2 一级文本，单行省略）
 * 底行：左 48dp 立绘 + 属性标注；右「特性：xxx」（2 行省略）+「形态：xxx」（1 行省略）
 * 容器命中时底部追加 [MatchedEffectBlock]（具体命中的单条效果）。
 *
 * 名称口径（对齐 Flutter L605-610）：
 * - 首领形态（`formType.endsWith("leader")`，注意是 endsWith 而非 ==）：
 *   有形态名 → `"{petName} {formName}"`（半角空格拼接）；无形态名 → `petName`
 * - 普通形态：参考端展示**物种名** `pet.name`；⚠️ Android `RelatedPetUi` 未携带物种名，
 *   此处折算为 `petName`（形态名），形态名与物种名不同的场景下文案会有偏差，登记为已知偏离。
 *
 * 形态行条件：参考端 `!isLeader && form.formName != null`；Android `formName` 为非空
 * `String`，折算为 `!isLeader && formName.isNotBlank()`（已知偏离）。
 */
@Composable
private fun RelatedPetCard(
    pet: TermGlossaryDetailViewModel.RelatedPetUi,
    navController: NavController,
    termAction: (@Composable (TermGlossary) -> Unit)?,
) {
    val isLeader = pet.formType.endsWith("leader")
    val hasFormName = pet.formName.isNotBlank()
    val displayName = if (isLeader) {
        if (hasFormName) "${pet.petName} ${pet.formName}" else pet.petName
    } else {
        pet.petName
    }
    val traitName = pet.traitName?.takeIf { it.isNotBlank() } ?: "未知特性"
    val types = buildList {
        if (pet.primaryType.isNotBlank()) add(pet.primaryType)
        pet.secondaryType?.takeIf { it.isNotBlank() }?.let { add(it) }
    }

    UtilityCard(
        onClick = { navController.navigate("pets/${pet.uid}") },
        modifier = Modifier.fillMaxWidth(),
    ) {
        // 参考端 HarmonyUtilityCard 自带 padding: EdgeInsets.all(Spacing.sm)；
        // Android UtilityCard 无 padding 参数（KDOC 明示调用方负责内部布局）→ 内联补齐。
        Column(modifier = Modifier.padding(Tokens.Spacing.Sm)) {
            // 顶行：类型标签 + 精灵名称（首领形态展示完整名字）
            Row(verticalAlignment = Alignment.CenterVertically) {
                TypeLabel(label = "精灵")
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = displayName,
                    // 参考端 labelLarge 12vp w500 → Android labelLarge 14sp，需校正到 12sp。
                    style = MaterialTheme.typography.labelLarge.copy(
                        fontSize = Tokens.Text.LabelMediumSize,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = Tokens.Text.LetterSpacing.Title,
                        color = LoyThemeColors.TextPrimary,
                    ),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Micro))
            // 底行：左立绘 + 属性标注 / 右特性名 + 形态名
            // 参考端 `Row(crossAxisAlignment: CrossAxisAlignment.start)` ⇒ Compose 对应
            // `verticalAlignment = Alignment.Top`（Compose 的交叉轴 = 垂直方向）。
            Row(verticalAlignment = Alignment.Top) {
                // 参考端此处为 IntrinsicWidth（左侧列按内容自然收窄，不占满）；
                // Compose 无直接等价，改用无 weight 的 Column —— 其宽度即内容宽度。
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    PetSpriteImage(
                        pinyin = pet.spritePinyin,
                        petName = pet.petName,
                        type = pet.primaryType,
                        size = 48.dp,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Micro))
                    PetTypeIndicator(types = types)
                }
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Column(modifier = Modifier.weight(1f)) {
                    // 特性名（关键信息：哪个特性引用了该术语）。
                    // 参考端 labelSmall 12vp w500 → Android bodySmall 12sp W400 + W500 覆写。
                    Text(
                        text = "特性：$traitName",
                        style = MaterialTheme.typography.bodySmall.copy(
                            fontWeight = FontWeight.W500,
                            letterSpacing = Tokens.Text.LetterSpacing.Label,
                            lineHeight = (Tokens.Text.CaptionSize.value * 1.3f).sp,
                            color = LoyThemeColors.TextSecondary,
                        ),
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    // 形态名（非首领形态且 formName 非空时显示；首领形态的 formName 已并入标题）。
                    if (!isLeader && hasFormName) {
                        Spacer(Modifier.height(Tokens.Spacing.Chip))
                        Text(
                            text = "形态：${pet.formName}",
                            style = MaterialTheme.typography.bodySmall.copy(
                                fontWeight = FontWeight.W500,
                                letterSpacing = Tokens.Text.LetterSpacing.Label,
                                lineHeight = (Tokens.Text.CaptionSize.value * 1.3f).sp,
                                color = LoyThemeColors.TextTertiary,
                            ),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
            // 容器命中：卡片底部展示具体命中的单条效果文本（对齐 Flutter L704-707）。
            pet.matchedEffect?.let { effect ->
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                MatchedEffectBlock(effectText = effect.effectText, termAction = termAction)
            }
        }
    }
}

/**
 * 关联技能卡片（对齐 Flutter `_RelatedSkillCard` L810-899 双行结构）。
 *
 * 顶行：`TypeLabel("技能")` + 技能名（12sp w600 -0.2 一级文本，单行省略）
 * 底行：左 48dp 技能图标 + 属性/分类标注；右技能描述预览（3 行省略，经 [TermRichText]
 * 渲染，其中的术语可点击，「传动」附跳转按钮）
 * 容器命中时底部追加 [MatchedEffectBlock]。
 */
@Composable
private fun RelatedSkillCard(
    skill: TermGlossaryDetailViewModel.RelatedSkillUi,
    navController: NavController,
    termAction: (@Composable (TermGlossary) -> Unit)?,
) {
    UtilityCard(
        onClick = { navController.navigate("skill/${skill.id}") },
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Sm)) {
            // 顶行：类型标签 + 技能名
            Row(verticalAlignment = Alignment.CenterVertically) {
                TypeLabel(label = "技能")
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = skill.name,
                    style = MaterialTheme.typography.labelLarge.copy(
                        fontSize = Tokens.Text.LabelMediumSize,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = Tokens.Text.LetterSpacing.Title,
                        color = LoyThemeColors.TextPrimary,
                    ),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Micro))
            // 底行：左图标 + 属性/分类标注 / 右描述预览
            Row(verticalAlignment = Alignment.Top) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    SkillIcon(
                        pinyin = skill.skillPinyin,
                        skillName = skill.name,
                        type = skill.type,
                        size = 48.dp,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Micro))
                    SkillTypeIndicator(
                        type = skill.type,
                        categoryLabel = skillCategoryZh(skill.category),
                    )
                }
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                TermRichText(
                    text = skill.description,
                    // 参考端 labelSmall 12vp w500 → Android bodySmall 12sp W400 + W500 覆写。
                    style = MaterialTheme.typography.bodySmall.copy(
                        fontWeight = FontWeight.W500,
                        letterSpacing = Tokens.Text.LetterSpacing.Label,
                        lineHeight = (Tokens.Text.CaptionSize.value * 1.3f).sp,
                        color = LoyThemeColors.TextTertiary,
                    ),
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                    termAction = termAction,
                    modifier = Modifier.weight(1f),
                )
            }
            // 容器命中：卡片底部展示具体命中的单条效果文本。
            skill.matchedEffect?.let { effect ->
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                MatchedEffectBlock(effectText = effect.effectText, termAction = termAction)
            }
        }
    }
}

/**
 * 命中效果区块（对齐 Flutter `_MatchedEffectBlock` / `_MatchedSkillEffectBlock` L723-982）。
 *
 * 参考端有 TraitEffect / SkillEffect 两个私有类，但**结构完全一致**（差异仅接受类型），
 * 故 Android 侧抽取为单一组件（L2-011 禁止复制粘贴），入参仅取 `effectText`。
 *
 * 样式：6% 三级灰底 + 15% 三级灰 0.5dp 描边 + 「命中效果」9sp w600 微标签（含
 * `Icons.Outlined.CenterFocusStrong` 10dp）+ 效果文本 12sp w500 二级灰 1.4 行高最多 4 行。
 *
 * 已知偏离（2026-09-14 用户拍板）：
 * - 参考端圆角 6dp；`Tokens.Radius` 无 6dp 令牌 → 取 `Tokens.Radius.Sm`(4dp)，
 *   不引字面量、不加新令牌。
 * - 「命中效果」标签 9sp 低于《UI 规范》§4.2 最小 12vp，属参考端既有设计的放宽例外，
 *   严格对齐参考端取 9sp。
 */
@Composable
private fun MatchedEffectBlock(
    effectText: String,
    termAction: (@Composable (TermGlossary) -> Unit)?,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(LoyThemeColors.TextTertiary.copy(alpha = 0.06f))
            .border(
                width = 0.5.dp,
                color = LoyThemeColors.TextTertiary.copy(alpha = 0.15f),
                shape = RoundedCornerShape(Tokens.Radius.Sm),
            )
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(
                imageVector = Icons.Outlined.CenterFocusStrong,
                contentDescription = null,
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(10.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Micro))
            Text(
                text = "命中效果",
                style = MaterialTheme.typography.labelSmall.copy(
                    fontSize = Tokens.Text.TinySize,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = Tokens.Text.LetterSpacing.Label,
                    color = LoyThemeColors.TextTertiary,
                ),
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        // 效果文本可能含术语标记（如「传动」），经 TermRichText 递归渲染支持点击。
        TermRichText(
            text = effectText,
            style = MaterialTheme.typography.bodySmall.copy(
                fontWeight = FontWeight.W500,
                letterSpacing = Tokens.Text.LetterSpacing.Label,
                lineHeight = (Tokens.Text.CaptionSize.value * 1.4f).sp,
                color = LoyThemeColors.TextSecondary,
            ),
            maxLines = 4,
            overflow = TextOverflow.Ellipsis,
            termAction = termAction,
        )
    }
}

/**
 * 精灵属性标注（对齐 Flutter `_PetTypeIndicator` L987-1000）：
 * 主/副属性逐个渲染为紧凑标签「图标 + 中文属性名」，横向排版、居中；无属性时整体不渲染。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PetTypeIndicator(types: List<String>) {
    if (types.isEmpty()) return
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip, Alignment.CenterHorizontally),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Hairline),
    ) {
        types.forEach { type ->
            CompactTypeLabel(type = type)
        }
    }
}

/**
 * 技能属性 + 分类标注（对齐 Flutter `_SkillTypeIndicator` L1046-1072）：
 * `属性图标 10dp + 2dp + 属性中文名 + 3dp + 分类中文名`。
 */
@Composable
private fun SkillTypeIndicator(type: String, categoryLabel: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        TypeIcon(
            type = type,
            zhName = Tokens.Type.zhNames[type.lowercase()] ?: type,
            size = 10.dp,
        )
        Spacer(Modifier.width(Tokens.Spacing.Chip))
        Text(
            text = Tokens.Type.zhNames[type.lowercase()] ?: type,
            style = MaterialTheme.typography.labelSmall.copy(
                fontSize = Tokens.Text.TinySize,
                fontWeight = FontWeight.W500,
                color = LoyThemeColors.TextSecondary,
            ),
        )
        Spacer(Modifier.width(Tokens.Spacing.Micro))
        Text(
            text = categoryLabel,
            style = MaterialTheme.typography.labelSmall.copy(
                fontSize = Tokens.Text.TinySize,
                fontWeight = FontWeight.W500,
                letterSpacing = Tokens.Text.LetterSpacing.Label,
                color = LoyThemeColors.TextTertiary,
            ),
        )
    }
}

/**
 * 紧凑属性标签（对齐 Flutter `_CompactTypeLabel` L1005-1043）：
 * `TypeIcon 10dp + 2dp + 属性中文名 9sp w500`。
 *
 * 已知偏离（2026-09-14 用户拍板）：属性图标 10dp **低于**《UI 规范》§3.3「最小 14dp」，
 * 但参考端明确使用 10dp（宽仅 180dp 的关联卡片需单行容纳「图标 + 属性名」），
 * 属「明显需要单行容纳」的放宽例外，严格对齐参考端取 10dp。
 * 文字色 `onSurface α0.6` → Android `TextSecondary`(= 0x99000000 = 一级文本 α0.6，等价)。
 */
@Composable
private fun CompactTypeLabel(type: String) {
    val zhName = Tokens.Type.zhNames[type.lowercase()] ?: type
    Row(verticalAlignment = Alignment.CenterVertically) {
        TypeIcon(type = type, zhName = zhName, size = 10.dp)
        Spacer(Modifier.width(Tokens.Spacing.Chip))
        Text(
            text = zhName,
            style = MaterialTheme.typography.labelSmall.copy(
                fontSize = Tokens.Text.TinySize,
                fontWeight = FontWeight.W500,
                color = LoyThemeColors.TextSecondary,
            ),
        )
    }
}

/** 技能分类英文 → 中文（对齐 PetDetailScreen.skillCategoryZh）。 */
private fun skillCategoryZh(category: String): String = when (category) {
    "physical" -> "物理"
    "magical" -> "魔法"
    "status" -> "变化"
    "defense" -> "防御"
    else -> category
}

/**
 * 术语描述卡片（HarmonyUtilityCard 模式，对齐 Flutter _buildDescriptionSliver L332-399）：
 * leading 图标 56dp + 分组标签/别名预览行 + 术语名 titleLarge w700 + 完整描述（1.6 行高）。
 *
 * 描述经 [TermRichText] 渲染术语标记（对齐参考端 `TermDescriptionText`），
 * 并注入 `termAction` —— 「传动」名词弹窗内附「跳传动模拟页」按钮（Android/Web 新增特性）。
 */
@Composable
private fun TermDescriptionCard(
    term: TermGlossary,
    termAction: (@Composable (TermGlossary) -> Unit)?,
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Row(
            modifier = Modifier.padding(Tokens.Spacing.Md),
            verticalAlignment = Alignment.Top,
        ) {
            // leading：术语图标 56dp（对齐 Flutter BuffIcon 56vp）
            TermDetailLeadingIcon(term = term)
            Spacer(Modifier.width(Tokens.Spacing.Md))
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.Top,
            ) {
                // 第一行：分组标签 + 别名预览（最多 3 个，超出省略，对齐 Flutter）
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TermGroupBadge(group = term.displayGroup)
                    if (term.alias.isNotEmpty()) {
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Text(
                            text = "别名：${term.alias.take(3).joinToString(" / ")}" +
                                if (term.alias.size > 3) " …" else "",
                            style = MaterialTheme.typography.labelSmall.copy(
                                fontSize = Tokens.Text.LabelMediumSize,
                                fontWeight = FontWeight.W500,
                                letterSpacing = Tokens.Text.LetterSpacing.Label,
                            ),
                            color = LoyThemeColors.TextTertiary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                // 术语名称（大标题）
                Text(
                    text = term.term,
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = Tokens.Text.LetterSpacing.Title,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                // 完整描述（术语标记经 TermRichText 渲染，「传动」弹窗附跳转按钮）
                TermRichText(
                    text = term.definition,
                    style = MaterialTheme.typography.bodyMedium.copy(
                        letterSpacing = Tokens.Text.LetterSpacing.Body,
                        lineHeight = (Tokens.Text.BodySmallSize.value * 1.6f).sp,
                        color = LoyThemeColors.TextSecondary,
                    ),
                    termAction = termAction,
                )
            }
        }
    }
}

/**
 * 术语 leading 图标（56dp，对齐 Flutter BuffIcon 56vp）。
 *
 * 加载优先级：
 * 1. assets 预置图标 `icons/buffs/{iconPath}`（iconPath 非空时）
 * 2. 加载失败 / 无 iconPath → 分组色淡底 + 术语首字
 */
@Composable
private fun TermDetailLeadingIcon(term: TermGlossary) {
    val color = termGroupColor(term.displayGroup)
    val assetPath = if (term.iconPath.isNotEmpty()) "icons/buffs/${term.iconPath}" else null
    Box(
        modifier = Modifier
            .size(56.dp)
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(color.copy(alpha = 0.15f)),
        contentAlignment = Alignment.Center,
    ) {
        if (assetPath != null) {
            SubcomposeAsyncImage(
                model = assetPath,
                contentDescription = term.term,
                contentScale = ContentScale.Fit,
                modifier = Modifier.size(56.dp),
                error = { TermDetailIconFallback(term = term, color = color) },
                loading = { Box(modifier = Modifier.size(56.dp)) },
            )
        } else {
            TermDetailIconFallback(term = term, color = color)
        }
    }
}

/** 术语图标兜底：分组色底 + 首字（对齐 Flutter BuffIcon fallback）。 */
@Composable
private fun TermDetailIconFallback(term: TermGlossary, color: Color) {
    Box(
        modifier = Modifier.size(56.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = term.term.take(1),
            color = color,
            fontSize = Tokens.Text.H2Size,
            fontWeight = FontWeight.Bold,
        )
    }
}

/**
 * 术语分组标签（对齐 Flutter `_GroupBadge` L536-562）。
 *
 * 配色为**中性灰**：`TextTertiary α0.12` 底 + `TextSecondary` 文字、11sp w600 -0.1、
 * 内边距 h8/v2。⚠️ 原实现误用「分组色底 + 分组色字」并标注「对齐 Flutter」，
 * 与参考端不符（参考端分组标签与分组语义色无关），2026-09-14 已按用户拍板改正。
 *
 * 已知偏离：参考端圆角 6dp；`Tokens.Radius` 无 6dp 令牌 → 取 `Tokens.Radius.Sm`(4dp)。
 */
@Composable
private fun TermGroupBadge(group: String) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = LoyThemeColors.TextTertiary.copy(alpha = 0.12f),
    ) {
        Text(
            text = termGroupLabel(group),
            style = MaterialTheme.typography.labelSmall.copy(
                fontSize = Tokens.Text.CaptionSecondarySize,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = Tokens.Text.LetterSpacing.Label,
                color = LoyThemeColors.TextSecondary,
            ),
            modifier = Modifier.padding(
                horizontal = Tokens.Spacing.Sm,
                vertical = Tokens.Spacing.Chip,
            ),
        )
    }
}

/**
 * 关联分区标准标题（对齐 Flutter `_buildSectionHeader` L404-439：
 * titleSmall w600 -0.15 fontPrimary + 数量 labelSmall fontTertiary）。
 *
 * 参考端的 `isFirst` 仅用于决定分区上边距（Lg / Md）；Android 统一使用
 * `LazyColumn.contentPadding` + `spacedBy(Md)` 承担分区间距，故不需要 `isFirst`。
 */
@Composable
private fun RelatedSectionHeader(label: String, count: Int) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            text = label,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = Tokens.Text.LetterSpacing.Body,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        Text(
            text = "$count",
            style = MaterialTheme.typography.labelSmall.copy(
                fontSize = Tokens.Text.LabelMediumSize,
                fontWeight = FontWeight.W500,
            ),
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/**
 * 按 displayGroup 返回中文标签（与 TermGlossaryScreen 分组一致）。
 */
private fun termGroupLabel(group: String): String = when (group) {
    "mark" -> "印记"
    "buff" -> "增益"
    "debuff" -> "减益"
    "weather" -> "天气"
    "other" -> "其他"
    else -> group
}

/**
 * 按 displayGroup 返回分组色（与 TermGlossaryScreen termGroupColor 一致）：
 * mark → 品牌色 / buff → 成功绿 / debuff → 错误红 / weather → 警示橙 / other → 三级文本灰。
 *
 * 仅用于 leading 图标底色 / 兜底首字（分组语义标识），不再用于分组标签文字（已改中性灰）。
 */
@Composable
private fun termGroupColor(group: String): Color = when (group) {
    "buff" -> LoyThemeColors.Success
    "debuff" -> LoyThemeColors.Error
    "weather" -> LoyThemeColors.Warning
    "other" -> LoyThemeColors.TextTertiary
    else -> LoyThemeColors.Primary
}
