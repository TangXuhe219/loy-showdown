package com.loyshowdown.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.battleui.ChallengeViewModel

/**
 * 神秘人挑战弹窗（C3）—— 匿名挑战 + 倒计时 + 关闭/接受 + 不再弹出。
 *
 * 对齐 Flutter `match_challenge_popup.dart`：
 * - 匿名提示「神秘人正在发起对战」（不暴露发起者身份）；
 * - 倒计时（expires_in_seconds 线性递减，归零自动关闭）；
 * - 「关闭」/「接受挑战」按钮 + 「不再弹出」勾选（持久化键与设置页
 *   accept_challenge 共用，勾选后不再弹）。
 *
 * 接受成功由上层（LoyShowdownApp Overlay）监听 [ChallengeViewModel.acceptResult]
 * 导航到在线对战页。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007（令牌化）、L3-005（无障碍文案）
 */
@Composable
internal fun MatchChallengePopup(
    viewModel: ChallengeViewModel,
) {
    val challenge by viewModel.challenge.collectAsStateWithLifecycle()
    val notice by viewModel.notice.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val current = challenge ?: return

    Dialog(
        onDismissRequest = { viewModel.close() },
        properties = DialogProperties(
            dismissOnBackPress = true,
            dismissOnClickOutside = false,
            usePlatformDefaultWidth = false,
        ),
    ) {
        // 对齐 HarmonyOS 对话框最大宽 400dp（ui.md 设计规范）。
        Surface(
            shape = RoundedCornerShape(Tokens.Radius.Lg),
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = Tokens.Card.Elevation,
            modifier = Modifier
                .widthIn(max = 400.dp)
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Xxl),
        ) {
            Column(
                modifier = Modifier.padding(Tokens.Spacing.Xxl),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                // 匿名图标
                Box(
                    modifier = Modifier
                        .size(56.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Pill))
                        .background(LoyThemeColors.Primary.copy(alpha = 0.12f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Default.VisibilityOff,
                        contentDescription = null,
                        tint = LoyThemeColors.Primary,
                        modifier = Modifier.size(28.dp),
                    )
                }

                Spacer(Modifier.height(Tokens.Spacing.Lg))

                Text(
                    text = "神秘人正在发起对战",
                    fontSize = Tokens.Text.TitleLargeSize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                )

                Spacer(Modifier.height(Tokens.Spacing.Sm))

                Text(
                    text = "一位神秘玩家邀请你进行对战",
                    fontSize = Tokens.Text.BodySecondarySize,
                    color = LoyThemeColors.TextSecondary,
                    textAlign = TextAlign.Center,
                )

                Spacer(Modifier.height(Tokens.Spacing.Lg))

                // 倒计时
                Text(
                    text = "${current.remainingSeconds.coerceAtLeast(0)} 秒后失效",
                    fontSize = Tokens.Text.TitleSmallSize,
                    fontWeight = FontWeight.SemiBold,
                    color = if (current.remainingSeconds <= 5) Tokens.BattleState.Negative else LoyThemeColors.Primary,
                )

                // 提示区（接受中 / 错误文案）
                if (!notice.isNullOrBlank()) {
                    Spacer(Modifier.height(Tokens.Spacing.Md))
                    Text(
                        text = notice!!,
                        fontSize = Tokens.Text.CaptionSize,
                        color = if (notice!!.contains("失败") || notice!!.contains("请先")) {
                            MaterialTheme.colorScheme.error
                        } else {
                            LoyThemeColors.TextSecondary
                        },
                        textAlign = TextAlign.Center,
                    )
                }

                Spacer(Modifier.height(Tokens.Spacing.Xl))

                // 按钮行：关闭 / 接受
                Row(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    OutlinedButton(
                        onClick = { viewModel.close() },
                        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                        modifier = Modifier
                            .weight(1f)
                            .height(44.dp),
                    ) {
                        Text("关闭", fontSize = Tokens.Text.BodySmallSize)
                    }
                    Button(
                        onClick = { viewModel.accept() },
                        enabled = notice == null || !notice!!.contains("正在"),
                        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = LoyThemeColors.Primary,
                        ),
                        modifier = Modifier
                            .weight(1f)
                            .height(44.dp),
                    ) {
                        Text(
                            text = if (notice?.contains("正在") == true) "接受中..." else "接受挑战",
                            fontSize = Tokens.Text.TitleSmallSize,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }

                Spacer(Modifier.height(Tokens.Spacing.Sm))

                // 不再弹出
                TextButton(onClick = { viewModel.setNeverAgain(context) }) {
                    Text("不再弹出", fontSize = Tokens.Text.CaptionSize, color = LoyThemeColors.TextTertiary)
                }
            }
        }
    }
}
