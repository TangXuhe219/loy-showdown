package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AutoFixHigh
import androidx.compose.material.icons.filled.FlashOn
import androidx.compose.material.icons.filled.HelpOutline
import androidx.compose.material.icons.filled.Psychology
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.Feedback
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillLearnMethod
import com.loyshowdown.core.data.model.SkillLearner
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.DexCommentSectionHost
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.SkeletonDetailPage
import com.loyshowdown.core.ui.components.SkillIcon
import com.loyshowdown.core.ui.components.TermRichText
import com.loyshowdown.core.ui.components.TermTransmissionAction
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.components.WebContentEntryCard
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.navigation.TransmissionSourcePages
import com.loyshowdown.core.ui.navigation.transmissionRoute
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.viewmodel.DexCommentViewModel
import com.loyshowdown.feature.tools.viewmodel.SkillDetailViewModel
import com.loyshowdown.feature.tools.viewmodel.filterHighestStage
import kotlin.math.roundToInt
// 指定评价（ADR-130）：入口按钮 + 自发反馈弹窗（source=spontaneous）
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.ui.components.SkillFeedbackSpontaneousDialog

/**
 * 技能详情 —— 忠实复刻 Flutter skill_detail_page（2026-08-22 逐页复刻）。
 *
 * 视觉规范（对齐 Flutter 2026-07 HarmonyOS Design 重构）：
 * - 头部 [SkillDetailHeaderCard]：居中 96dp 技能图标 + 居中名称 titleLarge bold +
 *   深色四属性卡（inverseSurface 底 + 12dp 圆角 + 耗能⭐/分类/系别/威力 4 等宽列 + 竖向分隔线）
 *   + 技能描述（bodyMedium，剥离 <desc_id>/<term_uid> 标记）
 * - 次要信息（防御效果/应对效果）用 **[InfoGroup]** parchment 灰底区块
 *   （#F2F3F5 + 12dp 圆角 + 无边框 + 16dp padding，弱化层级），标题 titleSmall w600 -0.22 弱灰
 * - 学习精灵区回到 **[SkillLearnersCard]** 白卡（HarmonyUtilityCard：白底 16dp 圆角 +
 *   右下中性阴影 + 0 elevation），标题 titleSmall w600 -0.22 近黑 + 最高阶 Switch +
 *   分组 ChoiceChip（Wrap 自动换行，label「基础技能 N」空格分隔）+ 灰底瓦片网格
 *   （parchment + 4dp 圆角 + 1dp hairline 边框 + padding 8 + 64dp 宽 PetFormTile）
 * - 分隔线（防御/应对存在时 + 学习精灵区前）用 hairline Divider 分隔
 *
 * 功能（既有保留）：学习精灵按学习方式分组（全部/基础技能/技能石技能/血脉技能）
 * + 仅显示最高阶开关、图鉴评论区（targetType='skill'）、AppBar 数据反馈按钮。
 *
 * ✅ 符合 L1-003（UI 零业务，数据经 ViewModel → Repository → Rust Core）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SkillDetailScreen(
    skillId: Int,
    navController: NavController,
    /**
     * 打开薄壳 Web 内容页（ADR-463 S4：技能标签 / 引用卡 / 完整评论在 `web-app`，
     * Android 不另写一份 Compose UI，ADR-385 §6.8）。null = 不渲染入口（预览/测试）。
     */
    onOpenWebPage: ((String) -> Unit)? = null,
) {
    val viewModel: SkillDetailViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()
    /** 指定评价（ADR-130）：入口仅当本地公式分存在（feedbackUiState.score != null）。 */
    val feedbackState by viewModel.feedbackUiState.collectAsStateWithLifecycle()
    var feedbackOpen by remember { mutableStateOf(false) }

    // 图鉴评论区（对齐 Flutter DexCommentSectionWidget：targetType='skill'，targetId=技能稳定键）
    val dexCommentViewModel: DexCommentViewModel = hiltViewModel()
    val dexUiState by dexCommentViewModel.uiState.collectAsStateWithLifecycle()
    LaunchedEffect(skillId) {
        dexCommentViewModel.loadComments("skill", skillId.toString())
    }

    // 评论区操作结果提示（发评/点赞成功失败 SnackBar，对齐 PetDetailScreen）
    val snackbarHostState = remember { SnackbarHostState() }
    LaunchedEffect(dexUiState.actionMessage) {
        dexUiState.actionMessage?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            dexCommentViewModel.consumeActionMessage()
        }
    }

    Scaffold(
        // USS 统一标识（§4.7）：与 Flutter SkillDetailPage scaffold_skill_detail key 同名配对。
        modifier = Modifier.semantics { testTag = "scaffold_skill_detail" },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(listState = listState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_skill_detail" },
                title = { Text(uiState.skill?.name ?: "技能详情") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = {
                    // 数据反馈（对齐 Flutter SkillDetailPage AppBar feedback 图标 → ProposalSubmitPage）。
                    // 2026-08-23：带目标参数导航（targetType/targetId/targetName + 数据包族/版本），
                    // ProposalViewModel 从 SavedStateHandle 恢复目标；packFamilyId/packVersion 走默认值。
                    IconButton(
                        onClick = {
                            val skill = uiState.skill
                            if (skill != null) {
                                navController.navigate(
                                    "proposal_submit?targetType=skill&targetId=$skillId" +
                                        "&targetName=${android.net.Uri.encode(skill.name)}",
                                )
                            } else {
                                navController.navigate("proposal_submit")
                            }
                        },
                    ) {
                        Icon(Icons.Outlined.Feedback, contentDescription = "数据反馈")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        when {
            uiState.isLoading -> SkeletonDetailPage(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            uiState.error != null || uiState.skill == null -> Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
                contentAlignment = Alignment.Center,
            ) {
                EmptyState(
                    icon = Icons.Outlined.ErrorOutline,
                    title = uiState.error ?: "技能不存在",
                    actionLabel = "返回",
                    onAction = { navController.popBackStack() },
                )
            }

            else -> {
                val skill = uiState.skill!!

                // 学习精灵分组 tab + 最高阶开关（对齐 Flutter _SkillLearnersSection）。
                // onlyHighest 默认开（ADR-019 需求 4）；分组随数据/开关变化，选中索引越界时收敛。
                var selectedTab by remember { mutableIntStateOf(0) }
                var onlyHighest by remember { mutableStateOf(true) }
                val learnerTabs = remember(uiState.learners, uiState.learnerForms, uiState.highestStageNos, onlyHighest) {
                    buildLearnerTabs(
                        uiState.learners,
                        uiState.learnerForms,
                        uiState.highestStageNos,
                        onlyHighest,
                    )
                }
                val safeTabIndex = selectedTab.coerceIn(0, learnerTabs.lastIndex.coerceAtLeast(0))

                // 分隔线显示条件（对齐 Flutter：防御或应对存在时头部后加分隔线）。
                val isDefense = skill.category == "defense"
                val hasCounter = skill.counterType != "none"

                LazyColumn(
                    state = listState,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                    contentPadding = PaddingValues(Tokens.Spacing.Lg),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Lg),
                ) {
                    // ── 头部信息区（图标 / 名称 / 四属性 / 描述，对齐 SkillDetailHeader） ──
                    item {
                        SkillDetailHeaderCard(skill = skill, navController = navController)
                    }

                    // ── 指定评价入口（ADR-130 口径⑤/⑥）：公式分存在才显示（键=skill_id
                    // 防重名串档）；source=spontaneous 服务端不校验当日队列 ──
                    if (feedbackState.score != null) {
                        item {
                            Button(
                                onClick = { feedbackOpen = true },
                                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = LoyThemeColors.Primary,
                                    contentColor = MaterialTheme.colorScheme.onPrimary,
                                ),
                                modifier = Modifier.semantics { testTag = "skill_feedback_entry_$skillId" },
                            ) {
                                Text(
                                    text = stringResource(R.string.skill_feedback_entry),
                                    fontSize = Tokens.Text.BodySmallSize,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                        }
                    }

                    // ── 防御/应对分隔线 + 次要信息区（parchment 灰底，对齐 _InfoGroup） ──
                    if (isDefense || hasCounter) {
                        item {
                            HairlineDivider()
                        }
                        if (isDefense) {
                            item {
                                InfoGroup(title = "防御效果") {
                                    InfoRow(
                                        label = "减伤率",
                                        // 对齐 Flutter：(defenseDamageReduction * 100).toStringAsFixed(0) + '%'
                                        value = "${(skill.defenseDamageReduction * 100).roundToInt()}%",
                                    )
                                }
                            }
                        }
                        if (hasCounter) {
                            item {
                                InfoGroup(title = "应对效果") {
                                    InfoRow(label = "应对类型", value = counterTypeZh(skill.counterType))
                                    if (skill.counterDamageMultiplier != 1.0) {
                                        InfoRow(label = "应对伤害倍率", value = "${skill.counterDamageMultiplier}x")
                                    }
                                    if (skill.counterPowerBonus != 0) {
                                        InfoRow(label = "应对威力加成", value = "+${skill.counterPowerBonus}")
                                    }
                                    if (skill.counterHitMultiplier != 1.0) {
                                        InfoRow(label = "应对连击倍率", value = "${skill.counterHitMultiplier}x")
                                    }
                                    skill.counterHitOverride?.let { InfoRow(label = "应对连击数", value = "$it") }
                                }
                            }
                        }
                    }

                    // ── 学习精灵区（白卡 + 灰底瓦片网格，对齐 _SectionCard + _LearnerGrid） ──
                    item {
                        HairlineDivider()
                    }
                    item {
                        SkillLearnersCard(
                            tabs = learnerTabs,
                            selectedIndex = safeTabIndex,
                            onlyHighest = onlyHighest,
                            onSelectTab = { selectedTab = it },
                            onToggleHighest = { onlyHighest = it },
                            onClickPet = { formUid -> navController.navigate("pets/$formUid") },
                        )
                    }

                    // ── 图鉴评论区（对齐 Flutter DexCommentSectionWidget：targetType='skill'） ──
                    item {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = Tokens.Spacing.Md),
                        ) {
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            // ADR-463 S4：技能标签 / 引用卡 / 完整评论走 Web 单源页
                            //（ADR-385 §6.8），原生页只放入口，不另写一份 Compose UI。
                            if (onOpenWebPage != null) {
                                WebContentEntryCard(
                                    title = stringResource(R.string.dex_web_entry_title),
                                    subtitle = stringResource(R.string.dex_web_entry_subtitle),
                                    onClick = { onOpenWebPage("/skills/$skillId") },
                                )
                                Spacer(Modifier.height(Tokens.Spacing.Sm))
                            }
                            SectionTitle(title = "评论（${dexUiState.comments.size}）")
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            DexCommentSectionHost(
                                dexComments = dexUiState.comments,
                                onCommentRequireLogin = { dexCommentViewModel.isLoggedIn() },
                                onOpenLogin = { navController.navigate("login") },
                            onSend = { content -> dexCommentViewModel.postComment(content) },
                            onToggleLike = { id -> dexCommentViewModel.toggleLike(id) },
                            // B4-8 全操作面：回复（parent 解析在 Host 内）/点踩/删除（作者本人）。
                            onReplyTo = { content, parentCommentId ->
                                dexCommentViewModel.postComment(content, parentCommentId)
                            },
                            onToggleDislike = { id -> dexCommentViewModel.toggleDislike(id) },
                            onDelete = { id -> dexCommentViewModel.deleteComment(id) },
                            canDeleteComment = { comment ->
                                comment.authorAccountId == dexCommentViewModel.currentAccountId()
                            },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
                }

                // ── 指定评价弹窗（ADR-130）：纯净反馈面 + 提交揭晓（组件注释为准） ──
                if (feedbackOpen) {
                    SkillFeedbackSpontaneousDialog(
                        skill = skill,
                        viewModel = viewModel,
                        onDismiss = { feedbackOpen = false },
                    )
                }
            }
        }
    }
}

// ── 子组件 ──

/** hairline 分隔线（对齐 Flutter Divider height1/thickness0.5 compDivider）。 */
@Composable
private fun HairlineDivider() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(1.dp)
            .background(LoyThemeColors.Divider),
    )
}

/**
 * 头部信息区（对齐 Flutter widgets/skill_detail_header.dart 的 SkillDetailHeader）。
 *
 * 布局规则（对齐 Flutter）：
 * - 图标居中 96dp，下方名称居中 titleLarge bold
 * - 四属性卡用 inverseSurface 深色底 + 12dp 圆角，每列标签在上、图标+数值在下
 * - 列间 40dp 竖向分隔线（outlineVariant）
 * - 描述（TermRichText 解析名词标记）在四属性卡下方
 */
@Composable
private fun SkillDetailHeaderCard(
    skill: Skill,
    // 「传动」名词弹窗内跳转按钮需要导航能力（2026-09-14 新增，来源页 key = 技能详情）。
    navController: NavController,
) {
    val onInverse = MaterialTheme.colorScheme.inverseOnSurface

    Column(modifier = Modifier.fillMaxWidth()) {
        // 居中技能图标（96dp，对齐 Flutter SkillIcon size 96）。
        Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            SkillIcon(
                pinyin = SkillAssetMap.getPinyin(skill.name),
                skillName = skill.name,
                type = skill.type,
                size = 96.dp,
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Text(
            text = skill.name,
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.Bold,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(Tokens.Spacing.Xl))

        // 四属性卡（深色底：耗能 / 分类 / 系别 / 威力，对齐 Flutter _StatsCard）。
        Surface(
            color = MaterialTheme.colorScheme.inverseSurface,
            shape = RoundedCornerShape(Tokens.Radius.Lg),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Lg),
                verticalAlignment = Alignment.Top,
            ) {
                StatColumn(label = "耗能", onInverse = onInverse) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            Icons.Filled.Star,
                            contentDescription = null,
                            tint = EnergyStarGold,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Text("${skill.cost}", style = StatValueTextStyle.copy(color = onInverse))
                    }
                }
                StatDivider(onInverse)
                StatColumn(label = "分类", onInverse = onInverse) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        CategoryIcon(category = skill.category, tint = onInverse)
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Text(categoryZh(skill.category), style = StatValueTextStyle.copy(color = onInverse))
                    }
                }
                StatDivider(onInverse)
                StatColumn(label = "系别", onInverse = onInverse) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        TypeIcon(
                            type = skill.type,
                            zhName = Tokens.Type.zhNames[skill.type] ?: skill.type,
                            size = 18.dp,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Text(
                            text = Tokens.Type.zhNames[skill.type] ?: skill.type,
                            style = StatValueTextStyle.copy(color = onInverse),
                        )
                    }
                }
                StatDivider(onInverse)
                StatColumn(label = "威力", onInverse = onInverse) {
                    // 对齐 Flutter _PowerRow：FixedPower=数值 / VariablePower=base+ / null=—
                    // Android Skill.power 为 Int，>0 显示数值，否则「—」。
                    Text(
                        text = if (skill.power > 0) "${skill.power}" else "—",
                        style = StatValueTextStyle.copy(color = onInverse),
                    )
                }
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Xl))

        // 技能描述（2026-09-14 · p3-2c）：改用 TermRichText 解析 `<desc_id=N>名词</>` 标记。
        // 当前实际实现效果：命中术语表的名词渲染为主色 + 下划线，点击弹出术语解释弹窗；
        // 未命中（库中无对应记录）弱化为主色半透明、不可点击；无标记时内部短路，
        // 等价于原纯文本渲染（对齐 Flutter TermDescriptionText bodyMedium）。
        if (skill.description.isNotBlank()) {
            TermRichText(
                text = skill.description,
                modifier = Modifier.fillMaxWidth(),
                // TermRichText 无独立 color 参数，颜色并入 style（原 LoyThemeColors.TextPrimary）
                style = MaterialTheme.typography.bodyMedium.copy(color = LoyThemeColors.TextPrimary),
                // 「传动」名词弹窗内追加「跳转到传动模拟」按钮（2026-09-14 · p3-3）。
                // 技能详情来源：直接跳页（不带精灵），来源页 key = 技能详情。
                termAction = { term ->
                    TermTransmissionAction(
                        term = term,
                        onClick = {
                            navController.navigate(
                                transmissionRoute(from = TransmissionSourcePages.SKILL_DETAIL),
                            )
                        },
                    )
                },
            )
        }
    }
}

/** 四属性卡单列（标签在上、内容在下；对齐 Flutter _StatColumn）。 */
@Composable
private fun RowScope.StatColumn(
    label: String,
    onInverse: Color,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier = Modifier.weight(1f),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.CaptionSize,
            color = onInverse.copy(alpha = 0.7f),
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        content()
    }
}

/** 四属性卡列间竖向分隔线（40dp，outlineVariant；对齐 Flutter _VerticalDivider）。 */
@Composable
private fun StatDivider(onInverse: Color) {
    Box(
        modifier = Modifier
            .width(1.dp)
            .height(40.dp)
            .background(MaterialTheme.colorScheme.outlineVariant),
    )
}

/** 四属性卡数值样式（14sp bold；对齐 Flutter _IconValueRow value 14 bold）。 */
private val StatValueTextStyle = TextStyle(
    fontSize = Tokens.Text.TitleSmallSize,
    fontWeight = FontWeight.Bold,
)

/** 耗能星形图标金色（Tokens.BattleState.Gold；对齐 Flutter AppColors.energyStar #FFC107）。 */
private val EnergyStarGold = Tokens.BattleState.Gold

/** 技能分类图标（对齐 Flutter skill_category_icon.dart：physical→闪电/magical→闪光/defense→盾牌/status→心智）。 */
@Composable
private fun CategoryIcon(category: String, tint: Color) {
    val icon = when (category) {
        "physical" -> Icons.Filled.FlashOn
        "magical" -> Icons.Filled.AutoFixHigh
        "defense" -> Icons.Filled.Shield
        "status" -> Icons.Filled.Psychology
        else -> Icons.Filled.HelpOutline
    }
    Icon(
        imageVector = icon,
        contentDescription = null,
        tint = tint,
        modifier = Modifier.size(18.dp),
    )
}

/**
 * 次要信息区块（parchment 灰底、无边框、弱化层级；对齐 Flutter _InfoGroup）。
 *
 * HarmonyOS Design 规范：parchment 背景（#F2F3F5）+ 12dp 圆角 + 无 hairline + 16dp padding。
 * 标题 titleSmall w600 字距-0.22 弱灰（fontSecondary）。
 */
@Composable
private fun InfoGroup(
    title: String,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Lg))
            .background(LoyThemeColors.Background)
            .padding(Tokens.Spacing.Lg),
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = Tokens.Text.LetterSpacing.Title,
            color = LoyThemeColors.TextSecondary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        content()
    }
}

/** 信息行（label 固定宽 80 / 13sp 弱灰，value 13sp 展开；对齐 Flutter _InfoRow）。 */
@Composable
private fun InfoRow(label: String, value: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Micro),
        verticalAlignment = Alignment.Top,
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.BodySecondarySize,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.width(80.dp),
        )
        Text(
            text = value,
            fontSize = Tokens.Text.BodySecondarySize,
            modifier = Modifier.weight(1f),
        )
    }
}

/**
 * 学习精灵区（对齐 Flutter _SectionCard + _SkillLearnersSection）。
 *
 * 白卡（HarmonyUtilityCard：白底 16dp 圆角 + 右下中性阴影 0x1A000000 + 0 elevation）：
 * - 标题「学习该技能的精灵」titleSmall w600 -0.22 近黑（Apple 文字层级，不用蓝色）
 * - 最高阶 Switch + 「仅显示最高阶」
 * - 分组 ChoiceChip（Wrap 自动换行，label「基础技能 N」空格分隔，无对勾语义）
 * - 灰底瓦片网格（parchment + 4dp 圆角 + 1dp hairline 边框 + padding 8 + 64dp 宽瓦片）
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SkillLearnersCard(
    tabs: List<Pair<String, List<SkillLearner>>>,
    selectedIndex: Int,
    onlyHighest: Boolean,
    onSelectTab: (Int) -> Unit,
    onToggleHighest: (Boolean) -> Unit,
    onClickPet: (String) -> Unit,
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Lg)) {
            Text(
                text = "学习该技能的精灵",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = Tokens.Text.LetterSpacing.Title,
                color = LoyThemeColors.TextPrimary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // 最高阶开关（对齐 Flutter Switch + labelMedium 文字，默认开）。
            Row(verticalAlignment = Alignment.CenterVertically) {
                Switch(checked = onlyHighest, onCheckedChange = onToggleHighest)
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = "仅显示最高阶",
                    style = MaterialTheme.typography.labelMedium,
                    color = LoyThemeColors.TextPrimary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // 分组切换器（ChoiceChip Wrap 自动换行；label「{title} {count}」空格分隔，对齐 Flutter）。
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                tabs.forEachIndexed { i, (title, list) ->
                    FilterChip(
                        selected = i == selectedIndex,
                        onClick = { onSelectTab(i) },
                        label = { Text("$title ${list.size}") },
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // 灰底瓦片网格（对齐 Flutter _LearnerGrid：parchment 底 + sm 圆角 + hairline 边框 + 8dp padding）。
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(LoyThemeColors.Background)
                    .border(
                        width = 1.dp,
                        color = LoyThemeColors.Divider,
                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                    )
                    .padding(Tokens.Spacing.Sm),
            ) {
                if (tabs.isEmpty() || selectedIndex >= tabs.size) {
                    Text(
                        text = "暂无精灵可学习此技能",
                        fontSize = Tokens.Text.BodySecondarySize,
                        color = LoyThemeColors.TextTertiary,
                    )
                } else {
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    ) {
                        tabs[selectedIndex].second.forEach { learner ->
                            PetFormTile(
                                learner = learner,
                                onClick = { onClickPet(learner.formUid) },
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * 学习精灵瓦片（对齐 Flutter widgets/pet_form_tile.dart 的 PetFormTile）。
 *
 * 固定宽 64（Wrap 自动计算每行数量）+ 立绘 56×56 + 精灵名单行省略居中。
 * 2026-09-13（用户裁定「保留形态级 + 显示形态名」）：formName 非空时在精灵名下以次要色展示，
 * 让学习面与速度线等形态级工具能对上号（原不显示形态名会掩盖「同家族仅部分形态学习」）。
 */
@Composable
private fun PetFormTile(
    learner: SkillLearner,
    onClick: () -> Unit,
) {
    Column(
        modifier = Modifier
            .width(64.dp)
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .clickable(onClick = onClick)
            .padding(vertical = Tokens.Spacing.Chip),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        PetSpriteImage(
            // 形态级优先（2026-11-06，CORR-LINEUP-029）：技能学习面按形态记录（formUid/formName），
            // 只按名字取图会把变体形态画成默认形态。
            pinyin = PetAssetMap.getPinyinByFormName(learner.petName, learner.formName)
                ?: PetAssetMap.getPinyin(learner.petName),
            petName = learner.petName,
            type = learner.primaryType,
            size = 56.dp,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = learner.petName,
            style = MaterialTheme.typography.bodySmall,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
        )
        if (learner.formName.isNotEmpty()) {
            Text(
                text = learner.formName,
                fontSize = Tokens.Text.CaptionSize,
                fontWeight = FontWeight(Tokens.Text.CaptionWeight),
                color = LoyThemeColors.TextTertiary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                textAlign = TextAlign.Center,
            )
        }
    }
}

/**
 * 学习精灵分组 tab（仅非空组；对齐 Flutter _SkillLearnersSection「全部/基础技能/技能石技能/血脉技能」）。
 *
 * - 全部：三组合并去重（按 formUid），legend 等未归类方式仅出现在此组
 * - 基础技能：learnMethod ∈ {base, level_up}
 * - 技能石技能：learnMethod == stone
 * - 血脉技能：learnMethod == bloodline
 * - [onlyHighest] 为 true 时每组经 [filterHighestStage] 过滤（对齐 Flutter _filterByStage）
 *
 * @param learnerForms 学习者 formUid → PetForm（形态级最高阶判定用）
 * @param highestStageNos 全量图鉴预计算的最高阶物种 pokedexNo 集合（物种级最高阶判定用）
 * @return 分组标题 → 学习者列表（顺序固定：全部/基础技能/技能石技能/血脉技能）
 */
private fun buildLearnerTabs(
    learners: List<SkillLearner>,
    learnerForms: Map<String, PetForm>,
    highestStageNos: Set<Int>,
    onlyHighest: Boolean,
): List<Pair<String, List<SkillLearner>>> {
    fun List<SkillLearner>.dedup(): List<SkillLearner> = distinctBy { it.formUid }
    fun List<SkillLearner>.filtered(): List<SkillLearner> =
        if (onlyHighest) filterHighestStage(this, learnerForms, highestStageNos) else this
    return buildList {
        val all = learners.dedup().filtered()
        if (all.isNotEmpty()) add("全部" to all)
        // 2026-08-24 learnMethod 兼容映射（base/level_up/level 与 stone/skill_stone/machine、
        // bloodline/blood）见 SkillLearnMethod。
        val base = learners
            .filter { SkillLearnMethod.isBase(it.learnMethod) }
            .dedup().filtered()
        if (base.isNotEmpty()) add("基础技能" to base)
        val stone = learners
            .filter { SkillLearnMethod.isStone(it.learnMethod) }
            .dedup().filtered()
        if (stone.isNotEmpty()) add("技能石技能" to stone)
        val bloodline = learners
            .filter { SkillLearnMethod.isBloodline(it.learnMethod) }
            .dedup().filtered()
        if (bloodline.isNotEmpty()) add("血脉技能" to bloodline)
    }
}

private fun categoryZh(category: String): String = when (category) {
    "physical" -> "物理"
    "magical" -> "魔法"
    "status" -> "变化"
    "defense" -> "防御"
    else -> category
}

/** 应对类型中文（对齐 Flutter CounterType.label）。 */
private fun counterTypeZh(type: String): String = when (type) {
    "counter_defense" -> "应对防御"
    "counter_status" -> "应对状态"
    else -> "无"
}
