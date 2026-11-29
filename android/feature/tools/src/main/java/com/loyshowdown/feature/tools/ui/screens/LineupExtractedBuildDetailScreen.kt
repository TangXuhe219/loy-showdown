package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.Pets
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.SharedLineupMember
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.SkeletonDetailPage
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.viewmodel.LineupExtractedBuildDetailViewModel

/**
 * 阵容拆分配置详情页（对齐 Flutter LineupExtractedPetBuildDetailPage；P1-7）。
 *
 * 实际实现效果：
 * - 入口：精灵详情页「配置」Tab → 养成子 Tab →「阵容拆分」分区卡片；
 * - 从来源阵容（team_snapshot.members）提取目标精灵配置并完整展示：
 *   精灵名 + 属性 + 性格/血脉/个体加点 + 技能列表 + 来源阵容（标题/作者/互动数）；
 * - 「查看来源阵容」跳转阵容广场详情（plaza_lineup/{lineupId}）。
 *
 * ✅ 符合 L1-003（UI 仅渲染，数据经 ViewModel/Repository 收口）、L2-007（单向数据流）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LineupExtractedBuildDetailScreen(
    lineupId: String,
    petName: String,
    navController: NavController,
    viewModel: LineupExtractedBuildDetailViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    LaunchedEffect(lineupId, petName) {
        viewModel.load(lineupId, petName)
    }

    // 列表滚动状态（回到顶部浮球与列表共用同一 state）
    val listState = rememberLazyListState()

    // 本页无 Scaffold：用根 Box 承载内容 + 右下角回到顶部浮球
    Box(modifier = Modifier.fillMaxSize()) {
        Column(modifier = Modifier.fillMaxSize()) {
            HarmonyTopBar(
                title = { Text(text = "拆分配置", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
            )

            when {
                // ADR-253 批 C：详情页加载态统一走结构化骨架（ADR-239 `SkeletonDetailPage`），
                // 不再用页面级裸转圈（B1 加载态双轨尾项）。
                uiState.loading -> SkeletonDetailPage(modifier = Modifier.fillMaxSize())
                uiState.error -> EmptyState(
                    icon = Icons.Filled.ErrorOutline,
                    title = "加载失败",
                    subtitle = "请稍后重试",
                    actionLabel = "重试",
                    onAction = { viewModel.load(lineupId, petName) },
                )
                uiState.member == null -> EmptyState(
                    icon = Icons.Filled.Pets,
                    title = "未找到配置",
                    subtitle = "该阵容中未找到「$petName」的配置",
                )
                else -> {
                    val member = uiState.member!!
                    LazyColumn(
                        state = listState,
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(horizontal = Tokens.Spacing.Md),
                    ) {
                        item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }

                        // ── 精灵配置卡片 ──
                        item {
                            Card(
                                shape = androidx.compose.foundation.shape.RoundedCornerShape(Tokens.Radius.Lg),
                                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                elevation = CardDefaults.cardElevation(defaultElevation = Tokens.Card.Elevation),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column(
                                    modifier = Modifier.padding(Tokens.Spacing.Lg),
                                ) {
                                    // 精灵名 + 属性
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(
                                            text = member.petName,
                                            style = MaterialTheme.typography.titleMedium,
                                            fontWeight = FontWeight.SemiBold,
                                        )
                                        Spacer(Modifier.size(Tokens.Spacing.Sm))
                                        member.types.forEach { type ->
                                            TypeIcon(
                                                type = type,
                                                zhName = Tokens.Type.zhNames[type.lowercase()] ?: type,
                                                size = 16.dp,
                                            )
                                            Spacer(Modifier.size(Tokens.Spacing.Xs))
                                        }
                                    }
                                    Spacer(Modifier.height(Tokens.Spacing.Md))

                                    // 性格 / 血脉 / 个体加点
                                    ChipRow(
                                        items = buildList {
                                            add("性格：${member.natureName.ifEmpty { "—" }}")
                                            add(
                                                member.bloodlineType?.let {
                                                    when (it) {
                                                        "leader" -> "首领血脉"
                                                        // 血脉名 = 属性中文名 +「系血脉」（血脉由属性衍生）；
                                                        // 元素英文名经 Tokens.Type.zhNames 归一，禁止英文枚举直出。
                                                        "type" -> {
                                                            val element = member.bloodlineElement.orEmpty()
                                                            "${Tokens.Type.zhNames[element.lowercase()] ?: element.ifEmpty { "?" }}系血脉"
                                                        }
                                                        // 游戏不存在「无血脉」：未设置 = 默认（首个系别）
                                                        else -> "默认（首个系别）"
                                                    }
                                                } ?: "默认（首个系别）",
                                            )
                                            addAll(member.ivBoostedStats)
                                        },
                                    )
                                    Spacer(Modifier.height(Tokens.Spacing.Md))

                                    // 技能列表
                                    Text(
                                        text = "技能",
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                                    val skillNames =
                                        member.skillNames.filterNotNull().filter { it.isNotEmpty() }
                                    if (skillNames.isEmpty()) {
                                        Text(
                                            text = "未记录技能",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = LoyThemeColors.TextTertiary,
                                        )
                                    } else {
                                        Text(
                                            text = skillNames.joinToString(" / "),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = LoyThemeColors.TextSecondary,
                                            modifier = Modifier.padding(bottom = Tokens.Spacing.Sm),
                                        )
                                    }
                                }
                            }
                        }

                        item { Spacer(Modifier.height(Tokens.Spacing.Lg)) }

                        // ── 来源阵容 ──
                        item { SectionTitle(title = "来源阵容") }
                        item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }
                        uiState.lineup?.let { lineup ->
                            item {
                                Card(
                                    onClick = { navController.navigate("plaza_lineup/${lineup.id}") },
                                    shape = androidx.compose.foundation.shape.RoundedCornerShape(Tokens.Radius.Lg),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    elevation = CardDefaults.cardElevation(defaultElevation = Tokens.Card.Elevation),
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Column(
                                        modifier = Modifier.padding(Tokens.Spacing.Md),
                                    ) {
                                        Text(
                                            text = lineup.title,
                                            style = MaterialTheme.typography.titleSmall,
                                            fontWeight = FontWeight.SemiBold,
                                            maxLines = 1,
                                            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                                        )
                                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                                        Text(
                                            text = "${lineup.authorName} · 赞 ${lineup.likeCount} · 评论 ${lineup.commentCount}",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = LoyThemeColors.TextSecondary,
                                        )
                                    }
                                }
                            }
                        }

                        item { Spacer(Modifier.height(Tokens.Spacing.Xl)) }
                    }
                }
            }
        }

        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        BackToTopFab(
            listState = listState,
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(Tokens.Spacing.Md),
        )
    }
}

/** 简洁标签行（性格/血脉/个体加点，wrap 自适应）。 */
@Composable
private fun ChipRow(items: List<String>) {
    if (items.isEmpty()) return
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        items.forEach { label ->
            Card(
                shape = CircleShape,
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.surfaceVariant,
                ),
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Micro),
                )
            }
        }
    }
}
