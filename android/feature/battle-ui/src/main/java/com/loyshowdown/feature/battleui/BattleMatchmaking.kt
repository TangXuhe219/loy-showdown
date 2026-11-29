package com.loyshowdown.feature.battleui

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.StartOffset
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SmartToy
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import kotlinx.coroutines.delay

/** 匹配模式（决定主题色 / 中心图标 / 文案；不决定布局 —— ADR-053 AD-2/AD-3）。 */
enum class BattleMatchmakingMode { Ai, Online }

/** 模式主题参数表（新增模式 = 新增一行，不改布局；对齐 Web `MODE_THEME`）。 */
private data class MatchmakingTheme(
    val color: Color,
    val centerIcon: ImageVector,
    val leadIcon: ImageVector,
    val statusRes: Int,
    val hintRes: Int,
)

/**
 * 匹配中视图（人人匹配 UI 集 · 三模式共用；ADR-053 AD-3 / B2-Android）。
 *
 * 对齐 Web `BattleMatchmaking.tsx` + `MatchSearchAnimation.tsx`（B2 已完成的基准实现）：
 * - 结构：雷达动画 → 状态文字 → 已等待 → 广播提示行（online）→ 玩家行 → 取消匹配 → 单条提示条
 * - **无页级标题**（页标题/选队阶段均为禁止项，调用方不得再包 HarmonyTopBar）
 * - 模式差异只走 [mode] 参数（accent 橙=AI / primary 蓝=在线），不分叉布局（L1-016/L2-011）
 * - 计时器内置（每秒递增）；广播提示行 = online 且已等待 ≥3s（对齐两页既有行为）
 * - 返回键等价于取消由调用方处理（AI=popBackStack；在线=BackHandler 走服务端离队）
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007（令牌消费）、L2-011（一套组件 + 模式参数）、ADR-053
 */
@Composable
fun BattleMatchmaking(
    mode: BattleMatchmakingMode,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
    playerName: String? = null,
) {
    val theme = when (mode) {
        BattleMatchmakingMode.Ai -> MatchmakingTheme(
            color = LoyThemeColors.Accent,
            centerIcon = Icons.Default.SmartToy,
            leadIcon = Icons.Default.SmartToy,
            statusRes = R.string.battle_matchmaking_status_ai,
            hintRes = R.string.battle_matchmaking_hint_ai,
        )
        BattleMatchmakingMode.Online -> MatchmakingTheme(
            color = LoyThemeColors.Primary,
            centerIcon = Icons.Default.Search,
            leadIcon = Icons.Default.Info,
            statusRes = R.string.online_battle_matchmaking_matching,
            hintRes = R.string.battle_matchmaking_hint_online,
        )
    }

    // 已等待秒数（计时器内置，两模式同行为；对齐 Web 页面侧每秒递增）
    var elapsedSeconds by remember { mutableIntStateOf(0) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(1000)
            elapsedSeconds++
        }
    }
    // 广播提示行（仅 online：已向在线玩家发送对战邀请，≥3s 展示）
    val showBroadcastHint = mode == BattleMatchmakingMode.Online && elapsedSeconds >= 3

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(Tokens.Spacing.Xl),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // 雷达动画（双脉冲圆环 + 90° 渐变扫描 + 中心图标，160dp）
        MatchRadarAnimation(color = theme.color, icon = theme.centerIcon)

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 状态文案（随模式主题色，h3 20sp w700）
        Text(
            text = stringResource(theme.statusRes),
            fontSize = Tokens.Text.H3Size,
            fontWeight = FontWeight.Bold,
            color = theme.color,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))

        // 已等待 {n} 秒
        Text(
            text = stringResource(R.string.online_battle_matchmaking_waited, elapsedSeconds),
            fontSize = Tokens.Text.BodySmallSize,
            color = LoyThemeColors.TextSecondary,
        )

        // 广播提示行（仅 online）
        if (showBroadcastHint) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = stringResource(R.string.online_battle_matchmaking_invite_sent),
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.Primary,
            )
        }

        // 玩家行（真实注册昵称；空则不渲染）
        if (!playerName.isNullOrBlank()) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = stringResource(R.string.battle_matchmaking_player, playerName),
                fontSize = Tokens.Text.BodySmallSize,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.Primary,
            )
        }

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 取消匹配（描边按钮：边框 DividerStrong + surface 底 + Close 16）
        OutlinedButton(
            onClick = onCancel,
            shape = RoundedCornerShape(Tokens.Radius.Md),
            colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(
                containerColor = LoyThemeColors.Surface,
                contentColor = LoyThemeColors.TextPrimary,
            ),
            border = androidx.compose.foundation.BorderStroke(1.dp, LoyThemeColors.DividerStrong),
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
        ) {
            Icon(Icons.Default.Close, contentDescription = null, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = stringResource(R.string.online_battle_matchmaking_cancel),
                fontSize = Tokens.Text.BodySmallSize,
            )
        }

        Spacer(Modifier.height(Tokens.Spacing.Sm))

        // 提示条（单条内联圆角条，非卡片；底/边/字随模式主题色 10%/30%）
        Row(
            modifier = Modifier
                .widthIn(max = 480.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Md))
                .background(theme.color.copy(alpha = 0.10f))
                .border(1.dp, theme.color.copy(alpha = 0.30f), RoundedCornerShape(Tokens.Radius.Md))
                .padding(Tokens.Spacing.Md),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center,
        ) {
            Icon(
                theme.leadIcon,
                contentDescription = null,
                tint = theme.color,
                modifier = Modifier.size(16.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Text(
                text = stringResource(theme.hintRes),
                fontSize = Tokens.Text.CaptionSize,
                color = theme.color,
                lineHeight = Tokens.Text.CaptionSize * 1.6f,
            )
        }
    }
}

/** 雷达动画（160dp：双层错相脉冲圆环 + 90° 渐变扫描 + 中心图标 40；对齐 Web MatchSearchAnimation）。 */
@Composable
private fun MatchRadarAnimation(color: Color, icon: ImageVector) {
    val transition = rememberInfiniteTransition(label = "matchRadar")
    // 脉冲 1（scale 0.5→1.0，alpha 0.4→0，1.5s ease-out）
    val pulse1 by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1500, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "pulse1",
    )
    // 脉冲 2（错相半周期：StartOffset 750ms）
    val pulse2 by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1500, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
            initialStartOffset = StartOffset(750),
        ),
        label = "pulse2",
    )
    // 扫描旋转（2s linear 一圈）
    val rotation by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 2000, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "sweepRotation",
    )

    Box(
        modifier = Modifier.size(160.dp),
        contentAlignment = Alignment.Center,
    ) {
        // 双脉冲圆环（全尺寸 inset，2dp 描边）
        Box(
            Modifier
                .size(160.dp)
                .scale(0.5f + 0.5f * pulse1)
                .border(2.dp, color.copy(alpha = 0.4f * (1f - pulse1)), CircleShape),
        )
        Box(
            Modifier
                .size(160.dp)
                .scale(0.5f + 0.5f * pulse2)
                .border(2.dp, color.copy(alpha = 0.4f * (1f - pulse2)), CircleShape),
        )
        // 90° 渐变扇形扫描（30%→0% alpha，2s 旋转；conic 对齐 Web）
        Canvas(
            Modifier
                .size(160.dp)
                .rotate(rotation),
        ) {
            val brush = Brush.sweepGradient(
                0f to color.copy(alpha = 0.30f),
                0.25f to Color.Transparent,
                1f to Color.Transparent,
            )
            drawArc(brush = brush, startAngle = -90f, sweepAngle = 360f, useCenter = true)
        }
        // 中心图标（40dp，色随主题）
        Icon(icon, contentDescription = null, tint = color, modifier = Modifier.size(40.dp))
    }
}
