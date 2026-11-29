package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import com.loyshowdown.core.common.utils.formatIsoTime
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ChatBubbleOutline
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Pets
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.SubcomposeAsyncImage
import com.loyshowdown.core.data.model.SharedLineup
import com.loyshowdown.core.data.model.SharedLineupAvatarSlot
import com.loyshowdown.core.data.model.avatarSlots
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 阵容广场卡片（对齐 Flutter lib/widgets/shared_lineup_card.dart）。
 *
 * 视觉规范（对齐 Flutter 广场 v1.2 PRD）：
 * - 第 1 行：作者头像 + 用户名 + 发布时间（左）+ 共鸣魔法名 Pill（右，与顶部对齐）
 * - 第 2 行：标题（1 行，粗体）
 * - 第 3 行：描述正文（最多 2 行）+ 标签（"#文字" 带底色，同字号同一区域）
 * - 第 4 行：6 只精灵小头像横向排列（空槽位爪子占位）
 * - 第 5 行：互动计数（复制/评论/点赞，0 不显示数字，已点赞高亮主色）
 *
 * 实际实现效果（2026-08-21）：
 * - [onClick] 点击卡片跳转详情页；[onAuthorClick] 传入时头像/用户名可点击跳作者主页
 *   （点击区域仅限自身，不覆盖整行空白，对齐 Flutter 2026-08-06 收窄）；
 * - [onMemberClick] 传入时每个已配置精灵头像可点击（参数为成员索引），供详情页切换精灵；
 * - 共鸣魔法图标 Flutter 端为 DB 图标/金色皇冠，Android 端无对应资源，
 *   改用主色淡底 Pill + 魔法名（与 PlazaLineupDetailScreen 详情页风格一致）；
 * - 头像优先网络图（Coil），缺失时主色淡底 + 首字符兜底（对齐 Flutter _AuthorAvatar）；
 * - 精灵头像按成员 petName + formName 经 [PetHeadImage] 加载 assets 小头像
 *   （head_big → head → 立绘 → 爪子；与队伍卡同图种，2026-11-06 用户口径「统一用小头像」）；
 *   members 为空时回退 petNames（无形态信息，按 default 兜底，兼容旧数据）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L2-011（组件复用）
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SharedLineupCard(
    lineup: SharedLineup,
    onClick: () -> Unit,
    onAuthorClick: (() -> Unit)? = null,
    onMemberClick: ((Int) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    // 广场阵容卡（B54 W3）：M3 Card → LoyCard(Elevated, onClick)
    LoyCard(
        variant = LoyCardVariant.Elevated,
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Card),
        contentPadding = PaddingValues(0.dp),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // ── 第 1 行：作者信息（左）+ 共鸣魔法（右，顶部对齐） ──
            Row(verticalAlignment = Alignment.Top) {
                Row(
                    modifier = Modifier.weight(1f),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    AuthorAvatar(
                        avatarUrl = lineup.authorAvatarUrl,
                        name = lineup.authorName,
                        size = 32.dp,
                        onClick = onAuthorClick,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = lineup.authorName,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.W500,
                            color = LoyThemeColors.TextPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = if (onAuthorClick != null) {
                                Modifier.clickable(onClick = onAuthorClick)
                            } else {
                                Modifier
                            },
                        )
                        Spacer(Modifier.height(Tokens.Spacing.Chip))
                        Text(
                            // 统一时间格式（与 Web/管理端同形 `yyyy年MM月dd日 HH:mm`）与 createdAt 绑定，包 remember 缓存（列表滚动时避免重复解析）。
                            text = remember(lineup.createdAt) { formatIsoTime(lineup.createdAt) },
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                }
                // 共鸣魔法名 Pill（与左侧顶部对齐；Flutter 端为图标，Android 无资源改文本）。
                if (lineup.resonanceMagicName.isNotBlank()) {
                    Surface(
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                        color = LoyThemeColors.PrimarySoft,
                    ) {
                        Text(
                            text = lineup.resonanceMagicName,
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.Primary,
                            modifier = Modifier.padding(
                                horizontal = Tokens.Spacing.Sm,
                                vertical = Tokens.Spacing.Xs,
                            ),
                        )
                    }
                }
            }

            // ── 第 2 行：标题（1 行粗体） ──
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = lineup.title,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.W600,
                color = LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )

            // ── 第 3 行：描述（2 行）+ 标签（同一区域同字号，Wrap 自动换行） ──
            if (!lineup.description.isNullOrEmpty() || lineup.tags.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                ) {
                    val description = lineup.description
                    if (!description.isNullOrEmpty()) {
                        Text(
                            // 描述发布时为 Delta JSON（对齐 Web 发布链路），卡面取纯文本摘要；
                            // 非 Delta JSON（旧数据纯文本）原样展示（2026-10-27 修复裸 JSON 乱码）。
                            text = remember(description) { deltaToPlainText(description) ?: description },
                            style = MaterialTheme.typography.bodyMedium,
                            color = LoyThemeColors.TextSecondary,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    lineup.tags.forEach { tag ->
                        DisplayTagChip(label = tag)
                    }
                }
            }

            // ── 第 4 行：6 只精灵小头像（空槽位爪子占位；2026-11-01 起随机槽也按原槽位渲染
            //    「小爪子 + 属性角标」——此前随机位被整段丢弃，6 人阵容只看得到固定位几只） ──
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            PetAvatarRowSlots(
                slots = remember(lineup) { lineup.avatarSlots() },
                slotSize = 36.dp,
                onMemberClick = onMemberClick,
            )

            // ── 第 5 行：互动计数（复制/评论/点赞，0 不显示数字） ──
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            InteractionBar(
                copyCount = lineup.copyCount,
                commentCount = lineup.commentCount,
                likeCount = lineup.likeCount,
                likedByMe = lineup.likedByMe,
            )
        }
    }
}

/** 队伍槽位上限（游戏 6 人位；与数据层 `SharedLineup.avatarSlots` 同口径）。 */
private const val LINEUP_SLOT_COUNT = 6

/**
 * 6 个精灵头像槽位行（对齐 Flutter PetAvatarRow）。
 *
 * 总是渲染 6 个位置：固定位画精灵小头像、随机槽画「小爪子 + 属性角标」、
 * 其余显示淡色爪子占位（保持 6 槽位视觉节奏）。
 * [onMemberClick] 传入时每个固定位槽位可点击（参数为**成员下标**，与
 * [SharedLineupAvatarSlot.Member] 一致）。
 *
 * 图种（2026-11-06 用户口径「统一用小头像」）：固定位与队伍卡 [PetAvatarRow] 同图种——
 * [PetHeadImage]（head_big → head → 立绘 → 爪子），不再用 36dp 立绘 [PetSpriteImage]。
 * 形态由 [SharedLineupAvatarSlot.Member.formName] 带入（快照只有 form_name、无 form_type，
 * 由 [PetHeadImage] 内部走跨形态类型索引），避免变体被画成默认形态（CORR-LINEUP-028）。
 *
 * 槽位映射由数据层 [SharedLineup.avatarSlots] 提供（UI 只渲染，L1-003）。
 */
@Composable
internal fun PetAvatarRowSlots(
    slots: List<SharedLineupAvatarSlot?>,
    slotSize: Dp = 36.dp,
    spacing: Dp = Tokens.Spacing.Xs,
    onMemberClick: ((Int) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier,
        horizontalArrangement = Arrangement.spacedBy(spacing),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (i in 0 until LINEUP_SLOT_COUNT) {
            when (val entry = slots.getOrNull(i)) {
                is SharedLineupAvatarSlot.Member -> {
                    if (onMemberClick != null) {
                        Box(
                            modifier = Modifier
                                .size(slotSize)
                                .clickable { onMemberClick(entry.memberIndex) },
                        ) {
                            PetHeadImage(
                                petName = entry.name,
                                formName = entry.formName,
                                size = slotSize,
                            )
                        }
                    } else {
                        PetHeadImage(
                            petName = entry.name,
                            formName = entry.formName,
                            size = slotSize,
                        )
                    }
                }
                is SharedLineupAvatarSlot.Random -> {
                    // 随机槽：共享小头像实现（主色淡底 + 小爪子 + 右上属性/「?」角标）
                    RandomPetAvatarTile(randomType = entry.randomType, size = slotSize)
                }
                null -> {
                    // 空槽位：淡色爪子占位（对齐 Flutter _pawPlaceholder；颜色取 TextTertiary 令牌）。
                    Box(
                        modifier = Modifier.size(slotSize),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = Icons.Default.Pets,
                            contentDescription = null,
                            tint = LoyThemeColors.TextTertiary,
                            modifier = Modifier.size(slotSize * 0.5f),
                        )
                    }
                }
            }
        }
    }
}

/**
 * 作者头像（对齐 Flutter _AuthorAvatar）。
 *
 * 有 [avatarUrl] 时加载真实头像（走 [rememberAvatarImageModel]：http(s) URL 直传 Coil，
 * `data:` URL（ADR-049 客户端无图床上送口径）解 base64 后交给 Coil 字节解码）；
 * 缺失 / 解码失败时主色淡底 + 首字符兜底（null = 未设置头像或已删除账号，禁止伪造）。
 * [onClick] 传入时头像可点击（跳作者主页），点击区域仅限头像自身。
 *
 * 复用位置：SharedLineupCard / PetBuildShareCard / CommentEntryTile / FollowListScreen 等
 * （:app 屏幕亦消费）。原为 internal（单模块可见）；M1 模块抽离后跨模块使用，提升为公共 API。
 */
@Composable
fun AuthorAvatar(
    avatarUrl: String?,
    name: String,
    size: Dp = 32.dp,
    onClick: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .size(size)
            .clip(CircleShape)
            .let { if (onClick != null) it.clickable(onClick = onClick) else it },
    ) {
        val model = rememberAvatarImageModel(avatarUrl)
        if (model != null) {
            SubcomposeAsyncImage(
                model = model,
                contentDescription = name,
                contentScale = ContentScale.Crop,
                modifier = Modifier.size(size).clip(CircleShape),
                error = { AuthorAvatarFallback(name = name, size = size) },
                loading = { AuthorAvatarFallback(name = name, size = size) },
            )
        } else {
            AuthorAvatarFallback(name = name, size = size)
        }
    }
}

/** 作者头像首字符兜底：主色淡底 + 名称首字（无名称时显示 ?）。 */
@Composable
private fun AuthorAvatarFallback(
    name: String,
    size: Dp,
) {
    Box(
        modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .background(LoyThemeColors.PrimarySoft),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = name.take(1).ifEmpty { "?" },
            fontSize = (size.value * 0.44f).sp,
            fontWeight = FontWeight.W500,
            color = LoyThemeColors.Primary,
        )
    }
}

/**
 * 互动计数栏（复制/评论/点赞，对齐 Flutter _InteractionBar）。
 *
 * 用户确认规则：
 * - 0 不显示数字（只显示图标），大于 0 显示数字
 * - 点踩永远不显示数字（不在卡片上展示点踩）
 * - 点赞状态：已点赞时图标高亮（主色）
 *
 * 复用位置：SharedLineupCard / PetBuildShareCard。
 */
@Composable
internal fun InteractionBar(
    copyCount: Int,
    commentCount: Int,
    likeCount: Int,
    likedByMe: Boolean,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
    ) {
        // 复制阵容码/培养配置。
        Icon(
            imageVector = Icons.Default.ContentCopy,
            contentDescription = "复制",
            tint = LoyThemeColors.TextTertiary,
            modifier = Modifier.size(16.dp),
        )
        if (copyCount > 0) InteractionCountText(count = copyCount)

        // 评论。
        Icon(
            imageVector = Icons.Default.ChatBubbleOutline,
            contentDescription = "评论",
            tint = LoyThemeColors.TextTertiary,
            modifier = Modifier.size(16.dp),
        )
        if (commentCount > 0) InteractionCountText(count = commentCount)

        // 点赞（已点赞高亮主色）。
        Icon(
            imageVector = if (likedByMe) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
            contentDescription = "点赞",
            tint = if (likedByMe) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
            modifier = Modifier.size(16.dp),
        )
        if (likeCount > 0) {
            InteractionCountText(count = likeCount, highlighted = likedByMe)
        }
    }
}

/** 互动计数数字文本（labelSmall，三级文本色；点赞高亮时主色）。 */
@Composable
private fun InteractionCountText(count: Int, highlighted: Boolean = false) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Spacer(Modifier.width(Tokens.Spacing.Chip))
        Text(
            text = "$count",
            style = MaterialTheme.typography.labelSmall,
            color = if (highlighted) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
        )
    }
}

