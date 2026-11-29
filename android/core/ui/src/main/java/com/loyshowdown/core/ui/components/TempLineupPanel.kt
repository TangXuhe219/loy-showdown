package com.loyshowdown.core.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.outlined.CollectionsBookmark
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.PushPin
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.TempLineupStore
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 临时阵容管理面板（对齐 Flutter TempLineupPanel，列表页覆盖层 + 详情页弹窗共用）。
 *
 * 两种使用场景（用户确认 2026-07-26，Flutter 端基准）：
 * 1. **精灵图鉴列表页**：嵌入页面 Stack 覆盖层（悬浮底部），默认固定（pinned=true），
 *    显示图钉按钮 + 关闭按钮。固定时点击精灵 = 加入临时阵容（不跳详情）；
 *    未固定时点击精灵 = 跳转详情页。
 * 2. **精灵详情页**：Dialog 弹窗模式，无图钉/关闭按钮（[onPinToggle]/[onClose] 传 null）。
 *
 * 面板结构（对齐 Flutter）：
 * - 标题栏：书签图标 + 「临时阵容」+ 计数胶囊（n/6）+ 可选图钉/关闭按钮
 * - 头像行：36dp 小头像 + 上方红色删除叉；空阵容显示提示文字
 * - 底部操作：清空（危险按钮）+ 去编辑（主按钮），空阵容时均禁用
 *
 * 去编辑回调由调用方实现（本组件不持有导航依赖）：
 * 列表页/详情页均 navigate("teams?tempLineup=true")（NavType.BoolType 需显式 "true"，
 * 因 parseBoolean("1") = false），由 TeamEditViewModel 消费
 * [TempLineupStore] 预填槽位并清空（草稿消费语义，对齐 Flutter _goToEdit）。
 *
 * ✅ 符合 L1-003（组件仅渲染，写操作走回调）、L1-007（令牌化）
 */
@Composable
fun TempLineupPanel(
    lineup: List<PetForm>,
    pinned: Boolean = false,
    onPinToggle: (() -> Unit)? = null,
    onClose: (() -> Unit)? = null,
    onRemove: (String) -> Unit,
    onClear: () -> Unit,
    onGoToEdit: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val hasMembers = lineup.isNotEmpty()

    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(Tokens.Radius.Xxl),
        color = LoyThemeColors.Surface,
        shadowElevation = 8.dp,
    ) {
        Column {
            // ── 标题栏 ──
            PanelHeader(
                count = lineup.size,
                pinned = pinned,
                onPinToggle = onPinToggle,
                onClose = onClose,
            )
            // ── 分隔线 ──
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(1.dp)
                    .background(LoyThemeColors.Divider),
            )
            // ── 头像行 ──
            Row(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Lg),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (lineup.isEmpty()) {
                    Text(
                        text = "点击右下角加号添加精灵",
                        fontSize = Tokens.Text.BodySecondarySize,
                        color = LoyThemeColors.TextTertiary,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = Tokens.Spacing.Sm),
                    )
                } else {
                    lineup.forEachIndexed { i, pet ->
                        Spacer(Modifier.width(if (i == 0) 0.dp else Tokens.Spacing.Sm))
                        DeletableAvatar(
                            pet = pet,
                            onRemove = { onRemove(pet.id) },
                        )
                    }
                }
            }
            // ── 底部操作按钮 ──
            Row(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
            ) {
                PanelActionButton(
                    label = "清空",
                    icon = Icons.Filled.DeleteOutline,
                    enabled = hasMembers,
                    style = PanelActionStyle.Destructive,
                    onClick = onClear,
                    modifier = Modifier.weight(1f),
                )
                PanelActionButton(
                    label = "去编辑",
                    icon = Icons.Outlined.Edit,
                    enabled = hasMembers,
                    style = PanelActionStyle.Primary,
                    onClick = onGoToEdit,
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Md))
        }
    }
}

/** 标题栏：书签图标 + 标题 + 计数胶囊 + 可选图钉/关闭按钮（对齐 Flutter _buildHeader）。 */
@Composable
private fun PanelHeader(
    count: Int,
    pinned: Boolean,
    onPinToggle: (() -> Unit)?,
    onClose: (() -> Unit)?,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            Icons.Outlined.CollectionsBookmark,
            contentDescription = null,
            modifier = Modifier.size(20.dp),
            tint = LoyThemeColors.TextSecondary,
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = "临时阵容",
            fontSize = Tokens.Text.TitleMediumSize,
            fontWeight = FontWeight.W700,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        // 计数胶囊
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(Tokens.Radius.Pill))
                .background(LoyThemeColors.BackgroundSecondary)
                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
        ) {
            Text(
                text = "$count/${TempLineupStore.MAX_TEMP_LINEUP_SIZE}",
                fontSize = Tokens.Text.LabelMediumSize,
                fontWeight = FontWeight.W500,
                color = LoyThemeColors.TextSecondary,
            )
        }
        Spacer(Modifier.weight(1f))
        // 图钉按钮（仅列表页固定模式显示）
        if (onPinToggle != null) {
            HeaderIconButton(
                icon = if (pinned) Icons.Filled.PushPin else Icons.Outlined.PushPin,
                contentDescription = if (pinned) "取消固定" else "固定面板",
                tint = if (pinned) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                onClick = onPinToggle,
            )
        }
        // 关闭按钮（仅列表页覆盖层显示）
        if (onClose != null) {
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            HeaderIconButton(
                icon = Icons.Filled.Close,
                contentDescription = "关闭",
                tint = LoyThemeColors.TextSecondary,
                onClick = onClose,
            )
        }
    }
}

/** 标题栏图标按钮（图钉/关闭，对齐 Flutter _HeaderIconButton）。 */
@Composable
private fun HeaderIconButton(
    icon: ImageVector,
    contentDescription: String,
    tint: Color,
    onClick: () -> Unit,
) {
    IconButton(
        onClick = onClick,
        modifier = Modifier.size(32.dp),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = contentDescription,
            modifier = Modifier.size(18.dp),
            tint = tint,
        )
    }
}

/** 可删除的小头像：36dp 立绘 + 右上角红色删除叉（对齐 Flutter _buildDeletableAvatar）。 */
@Composable
private fun DeletableAvatar(
    pet: PetForm,
    onRemove: () -> Unit,
) {
    val slotSize = 36.dp
    Box(
        modifier = Modifier.size(slotSize + 8.dp),
        contentAlignment = Alignment.TopCenter,
    ) {
        // 小头像（底部对齐，留出上方空间给删除叉）
        Box(modifier = Modifier.align(Alignment.BottomCenter)) {
            PetSpriteImage(
                pinyin = pet.spritePinyin,
                petName = pet.petName,
                type = pet.primaryType,
                size = slotSize,
            )
        }
        // 上方删除叉（16dp 红色圆形，白色描边）
        Box(
            modifier = Modifier
                .align(Alignment.TopEnd)
                .size(16.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Full))
                .background(LoyThemeColors.Error)
                .clickable(onClick = onRemove),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                Icons.Filled.Close,
                contentDescription = "移除${pet.petName}",
                tint = Color.White,
                modifier = Modifier.size(10.dp),
            )
        }
    }
}

/** 面板底部操作按钮样式（对齐 Flutter _ActionButton 三种视觉态）。 */
private enum class PanelActionStyle {
    /** 主按钮（去编辑）：品牌色底 + 白字。 */
    Primary,

    /** 危险按钮（清空）：白底 + 红字 + 红边框。 */
    Destructive,
}

/** 面板底部操作按钮（统一样式，对齐 Flutter _ActionButton）。 */
@Composable
private fun PanelActionButton(
    label: String,
    icon: ImageVector,
    enabled: Boolean,
    style: PanelActionStyle,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val bgColor: Color
    val fgColor: Color
    val borderColor: Color
    when {
        !enabled -> {
            // 禁用态：灰底 + 灰字
            bgColor = LoyThemeColors.BackgroundSecondary
            fgColor = LoyThemeColors.TextFourth
            borderColor = Color.Transparent
        }
        style == PanelActionStyle.Primary -> {
            bgColor = LoyThemeColors.Primary
            fgColor = LoyThemeColors.Surface
            borderColor = Color.Transparent
        }
        else -> {
            // 危险按钮：白底 + 红字 + 红边框
            bgColor = LoyThemeColors.Surface
            fgColor = LoyThemeColors.Error
            borderColor = LoyThemeColors.ErrorBorder
        }
    }

    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = bgColor,
        border = if (borderColor == Color.Transparent) null else BorderStroke(1.dp, borderColor),
        modifier = modifier.height(40.dp),
    ) {
        Row(
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = Tokens.Spacing.Sm),
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                modifier = Modifier.size(16.dp),
                tint = fgColor,
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Text(
                text = label,
                fontSize = Tokens.Text.TitleSmallSize,
                fontWeight = FontWeight.W500,
                color = fgColor,
            )
        }
    }
}
