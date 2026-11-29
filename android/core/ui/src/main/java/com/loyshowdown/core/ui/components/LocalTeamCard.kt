package com.loyshowdown.core.ui.components

import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.ChatBubbleOutline
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.ResonanceMagic
import com.loyshowdown.core.data.model.SharedLineup
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 卡头尺寸（2026-11-02 用户口径，单位 dp）：标题行 24 + 标题与头像之间的间隙 16 = 右栏动作带 40
 * （= 共鸣魔法直径）。动作带顶部对齐标题顶部、底部对齐间隙底部 ⇒ 魔法比小头像（36）大，
 * 且不跨入头像行；改这三个值即改「中间多出来的行」的高度（魔法随之变化）。
 */
private val CARD_TITLE_H = 24.dp
private val CARD_HEAD_GAP = 16.dp
private val CARD_ACTION_H = CARD_TITLE_H + CARD_HEAD_GAP

/**
 * 本地队伍卡片（对齐 Flutter local_team_card.dart 的 LocalTeamCard）。
 *
 * 作为全端唯一的本地队伍卡片实现（L2-011 组件复用 / L1-016 单一实现）：
 * - 独立页 TeamListScreen（feature/team）与内嵌 Tab PartyHub 阵容配置（app）共用，
 *   与 Flutter 端「配置 Hub 内嵌的 TeamListPage 复用同一 LocalTeamCard」语义一致。
 *
 * 视觉复刻：
 * - HarmonyUtilityCard：白底 16dp 圆角 + 右下定向中性阴影（offset4/blur10/alpha0.10）+ 按压 scale(0.96)
 * - 卡头（2026-11-02 用户口径）：左栏 = 标题行（角标 + 队名）+ 间隙 + 6 只头像；右栏 = 40dp 动作带
 *   （删除 + 共鸣魔法），顶部对齐标题顶部、底部对齐间隙底部
 * - 标签：team.tags 非空时渲染 #标签 Wrap（对齐 Flutter _TagWrap）
 * - 互动栏：仅已分享阵容且 sharedLineupId 非空时显示；计数取自关联 SharedLineup，
 *   数据未加载时显示仅图标占位，对齐 Flutter _LocalInteractionBar / _LocalInteractionBarPlaceholder
 *
 * @param team 队伍数据
 * @param allPets 精灵图鉴（槽位 petFormId → 精灵名/主属性 反查，未配置槽位自动补空占位）
 * @param onClick 点击卡片回调（导航到编辑页）
 * @param onDelete 删除回调（可选；null 时不渲染删除按钮，供内嵌 Tab 复用）
 * @param sharedLineup 关联的分享阵容互动数据（team.isShared 时由调用方按 sharedLineupId 查询传入；
 *   null 且已分享时显示占位互动栏，对齐 Flutter sharedLineupMap 未命中）
 * @param onInteractionTap 互动栏点击回调（跳转广场详情页；null 时不可点击，对齐 Flutter onInteractionTap）
 *
 * ✅ 符合 L1-003（纯渲染，业务映射由调用方完成）、L1-007（令牌化）、L2-011（组件复用）
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LocalTeamCard(
    team: Team,
    allPets: List<PetForm>,
    onClick: () -> Unit,
    onDelete: (() -> Unit)? = null,
    sharedLineup: SharedLineup? = null,
    onInteractionTap: (() -> Unit)? = null,
    /** B23 二批：发布失败卡「重试」回调（null = 不显按钮；对账页自动补发时可不传）。 */
    onPublishRetry: (() -> Unit)? = null,
    /**
     * 队伍携带的共鸣魔法（ADR-278 D3：由调用方从种子库 7 条全量注入；
     * null 且 team.resonanceMagicItemId 非空 = 该 itemId 已不在库内，按空占位处理）。
     */
    resonanceMagic: ResonanceMagic? = null,
    /** 互动数据加载中（true 才渲染占位图标；加载完无数据不渲染，对齐 Web）。 */
    interactionsLoading: Boolean = false,
    /** 是否重复家族（非法阵容；由调用方按 allPets.familyId 计算，对齐 Web 红角标）。 */
    duplicateFamily: Boolean = false,
) {
    // 按压交互源（ADR-342）：clickable 与 pressScale 共用，缺一即动画空转。
    val pressSource = remember { MutableInteractionSource() }
    // 已配置槽位 → 头像 key 列表（未配置槽位不传，PetAvatarRow 内部自动补空占位到 6 格）。
    // 随机槽位（2026-08-22）：无绑定精灵 → 小爪子占位 + 指定属性图标。
    val members = remember(team, allPets) {
        team.slots.mapNotNull { slot ->
            when {
                slot.slotType == "random" -> PetAvatarKey(
                    petName = "随机精灵",
                    isRandom = true,
                    randomType = slot.randomType,
                )
                else -> slot.petFormId
                    ?.let { id -> allPets.firstOrNull { it.id == id } }
                    ?.let { PetAvatarKey.fromPetForm(it) }
            }
        }
    }

    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
        // 右下定向中性阴影（对齐 Flutter HarmonyUtilityCard boxShadow offset(0,4) blur10 color 0x1A000000）。
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl))
            // 按压微交互（ADR-342）：clickable 与 pressScale 必须共用同一 interactionSource，
            // 否则 isPressed 恒 false、动画静默空转（旧实现即此缺陷）。
            .clickable(
                interactionSource = pressSource,
                indication = LocalIndication.current,
                onClick = onClick,
            )
            .pressScale(pressSource),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Lg)) {
            // ── 卡头（2026-11-02 用户口径，全端统一；对齐 Web `TeamListPage` 队伍卡）：
            //    左栏 = 标题行（24dp）+ 间隙（16dp）+ 6 只小头像行（间距 2dp）；
            //    右栏 = 一条 40dp 高的动作带（删除 + 共鸣魔法），顶部对齐标题顶部、底部对齐间隙底部。
            //    ⇒ 魔法高 = 24+16 = 40dp，比小头像 36dp 大，且不跨入头像行（间隙就是用来调魔法高度的）。
            Row(verticalAlignment = Alignment.Top) {
                Column(modifier = Modifier.weight(1f)) {
                    // 标题行（固定 24dp：队名超长省略，不换行，保证右栏动作带底部与间隙底部对齐）
                    Row(
                        modifier = Modifier.height(CARD_TITLE_H),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        // 已共享角标（橙色「共享」，对齐 Flutter _SharedBadge：warning 12% 底 + 图标 + 文字）。
                        if (team.isShared) {
                            SharedBadge()
                            // 发布失败（B23 二批 · ADR-234）：改读显式 publishState（Rust 真值），
                            // 不再按 `sharedLineupId == null` 派生推断——旧口径把「从未发布」
                            // 与「发布失败」混为一谈，且失败原因/时间不可见（Web/Windows 有）。
                            // 旧数据（publish_state 列迁移前）无 failed 痕 ⇒ 不误报，天然兼容。
                            if (team.publishState == "failed") {
                                Spacer(Modifier.width(Tokens.Spacing.Xs))
                                PublishFailedBadge()
                            }
                            // 重复家族（非法阵容）红角标，对齐 Web duplicate_family_badge
                            if (duplicateFamily) {
                                Spacer(Modifier.width(Tokens.Spacing.Xs))
                                DuplicateFamilyBadge()
                            }
                            Spacer(Modifier.width(Tokens.Spacing.Xs))
                        }
                        Text(
                            text = team.name,
                            // 对齐 Web TeamListPage 队名：16px/600（此前 14sp 使卡内层级被压平）
                            style = MaterialTheme.typography.bodyLarge,
                            fontWeight = FontWeight.SemiBold,
                            color = LoyThemeColors.TextPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                    }

                    Spacer(Modifier.height(CARD_HEAD_GAP))

                    // 6 只精灵小头像（间距 4→2 收紧）
                    PetAvatarRow(
                        members = members,
                        slotSize = 36.dp,
                        spacing = 2.dp,
                    )
                }
                // 右栏动作带（40dp）：删除在左、共鸣魔法在右
                Row(
                    modifier = Modifier.height(CARD_ACTION_H),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    // 删除：用 Box + clickable（IconButton 的最小触控目标 48dp 会把动作带撑破）
                    if (onDelete != null) {
                        Box(
                            modifier = Modifier
                                .size(32.dp)
                                .clickable(onClick = onDelete),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                Icons.Default.DeleteOutline,
                                contentDescription = "删除",
                                tint = LoyThemeColors.TextSecondary,
                                modifier = Modifier.size(20.dp),
                            )
                        }
                    }
                    // 共鸣魔法图标（ADR-278 D3：由调用方注入全量 7 条 + 真实 webp 图标）
                    ResonanceMagicIcon(magic = resonanceMagic, size = CARD_ACTION_H)
                }
            }

            // ── 发布失败详情行（B23 二批 · ADR-234，2026-11-02；与 Web 同语义） ──
            // 失败原因 + 时刻（`yyyy年MM月dd日 HH:mm` 单点格式化）+ 重试回调（有则显按钮）。
            // 徽标在卡头；本行只在显式 failed 时渲染，旧数据无痕不误报。
            if (team.publishState == "failed") {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(
                            color = LoyThemeColors.Error.copy(alpha = 0.08f),
                            shape = RoundedCornerShape(Tokens.Radius.Sm),
                        )
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = team.lastPublishError?.takeIf { it.isNotBlank() } ?: "发布失败",
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.Error,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        team.lastPublishAtMs?.let { ms ->
                            Text(
                                text = com.loyshowdown.core.common.utils.formatEpochMillisTime(ms),
                                style = MaterialTheme.typography.labelSmall,
                                color = LoyThemeColors.TextTertiary,
                            )
                        }
                    }
                    onPublishRetry?.let { retry ->
                        androidx.compose.material3.TextButton(onClick = retry) {
                            Text("重试", style = MaterialTheme.typography.labelSmall)
                        }
                    }
                }
            }

            // ── 标签（team.tags 非空时渲染，对齐 Web 队伍卡：primarySoft 药丸、无 # 前缀） ──
            if (team.tags.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                ) {
                    team.tags.forEach { tag ->
                        Text(
                            text = tag,
                            fontSize = Tokens.Text.CaptionSecondarySize,
                            color = LoyThemeColors.Primary,
                            modifier = Modifier
                                .background(
                                    color = LoyThemeColors.PrimarySoft,
                                    shape = RoundedCornerShape(Tokens.Radius.Full),
                                )
                                .padding(
                                    horizontal = Tokens.Spacing.Sm,
                                    vertical = Tokens.Spacing.Chip,
                                ),
                        )
                    }
                }
            }

            // ── 第 4 行：互动栏（仅已分享阵容且服务端有对应记录，对齐 Web） ──
            // 发布失败（isShared 但 sharedLineupId=null）不显示：服务端无记录、无互动数据。
            if (team.isShared && team.sharedLineupId != null &&
                (sharedLineup != null || interactionsLoading)
            ) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                // 1px 分割线（对齐 Web `border + margin 10/8`；此前 Android 只有空白，互动区像悬空）
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(1.dp)
                        .background(LoyThemeColors.Divider),
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                if (sharedLineup != null) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .then(
                                if (onInteractionTap != null) {
                                    Modifier.clickable(onClick = onInteractionTap)
                                } else Modifier
                            ),
                    ) {
                        InteractionBar(
                            copyCount = sharedLineup.copyCount,
                            commentCount = sharedLineup.commentCount,
                            likeCount = sharedLineup.likeCount,
                            likedByMe = sharedLineup.likedByMe,
                            modifier = Modifier.weight(1f),
                        )
                        // 「查看详情」箭头（对齐 Flutter _LocalInteractionBar 尾部 chevron）。
                        Icon(
                            Icons.Default.ChevronRight,
                            contentDescription = "查看详情",
                            tint = LoyThemeColors.TextTertiary,
                            modifier = Modifier.size(16.dp),
                        )
                    }
                } else {
                    // 数据未加载占位（仅图标无数值，对齐 Flutter _LocalInteractionBarPlaceholder）。
                    Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md)) {
                        Icon(Icons.Default.ContentCopy, contentDescription = null, tint = LoyThemeColors.TextFourth, modifier = Modifier.size(16.dp))
                        Icon(Icons.Default.ChatBubbleOutline, contentDescription = null, tint = LoyThemeColors.TextFourth, modifier = Modifier.size(16.dp))
                        Icon(Icons.Default.FavoriteBorder, contentDescription = null, tint = LoyThemeColors.TextFourth, modifier = Modifier.size(16.dp))
                    }
                }
            }
        }
    }
}

/**
 * 已共享角标（橙色「共享」标签，对齐 Flutter _SharedBadge）。
 *
 * 视觉：warning 12% 淡底 + cloud_done 图标 + 「共享」文字（warning 色），
 * 仅 team.isShared = true 时显示（公开模式发布成功）。
 */
@Composable
private fun SharedBadge() {
    Box(
        modifier = Modifier
            .background(
                color = LoyThemeColors.Warning.copy(alpha = 0.12f),
                shape = RoundedCornerShape(Tokens.Radius.Sm),
            )
            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(
                imageVector = Icons.Filled.CloudDone,
                contentDescription = null,
                tint = LoyThemeColors.Warning,
                modifier = Modifier.size(12.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Chip))
            Text(
                text = "共享",
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.Medium,
                color = LoyThemeColors.Warning,
            )
        }
    }
}

/** 重复家族角标（红色「重复家族」，对齐 Web `duplicate_family_badge`）。 */
@Composable
private fun DuplicateFamilyBadge() {
    Box(
        modifier = Modifier
            .background(
                color = LoyThemeColors.Error.copy(alpha = 0.10f),
                shape = RoundedCornerShape(Tokens.Radius.Sm),
            )
            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = "重复家族",
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Medium,
            color = LoyThemeColors.Error,
        )
    }
}

/**
 * 发布失败角标（红色「发布失败」标签，对齐 Flutter _PublishFailedBadge）。
 *
 * 场景：team.isShared = true（用户切到公开模式）但 sharedLineupId = null（发布到广场失败，
 * 服务端无对应记录）。在共享角标旁追加，避免用户误以为发布成功。
 *
 * 视觉：error 10% 淡底 + error 色文字（对齐 Flutter appColors.error 0x0F 底）。
 */
@Composable
private fun PublishFailedBadge() {
    Box(
        modifier = Modifier
            .background(
                color = LoyThemeColors.Error.copy(alpha = 0.10f),
                shape = RoundedCornerShape(Tokens.Radius.Sm),
            )
            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = "发布失败",
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Medium,
            color = LoyThemeColors.Error,
        )
    }
}
