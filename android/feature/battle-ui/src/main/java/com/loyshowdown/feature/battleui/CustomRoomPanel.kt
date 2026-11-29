package com.loyshowdown.feature.battleui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.MeetingRoom
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 自建房间浮窗（C2）—— 对齐 Flutter CustomRoomBanner 四态。
 *
 * 形态：ModalBottomSheet（ShowdownHub「自建房间」模式选中创建后弹出）：
 * - 房主：房间码 + 复制 + 「等待对手加入... / 对手 XXX 已加入」+ 开始对战 + 离开；
 * - 客端：输入 6 位房间码加入 / 加入后「等待房主开始对战...」+ 离开；
 * - 加载/错误态。
 *
 * 开始对战（starting）由 ShowdownHub 监听并导航在线对战（matchType=pvp_room）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CustomRoomPanel(
    viewModel: CustomRoomViewModel,
    team: com.loyshowdown.core.data.model.Team?,
    onDismiss: () -> Unit,
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val clipboard = LocalClipboardManager.current
    var joinCode by remember { mutableStateOf("") }
    var copied by remember { mutableStateOf(false) }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Md)
                .padding(bottom = Tokens.Spacing.Xxl),
        ) {
            Text(
                text = "自建房间",
                fontSize = Tokens.Text.TitleMediumSize,
                fontWeight = FontWeight.Medium,
                color = LoyThemeColors.TextPrimary,
            )

            Spacer(Modifier.height(Tokens.Spacing.Md))

            when {
                // 加载中
                uiState.isLoading -> {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text("正在创建/加入房间...", fontSize = Tokens.Text.BodySecondarySize, color = LoyThemeColors.TextSecondary)
                    }
                }

                // 错误
                uiState.error != null -> {
                    Text(
                        text = uiState.error!!,
                        fontSize = Tokens.Text.BodySecondarySize,
                        color = MaterialTheme.colorScheme.error,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    OutlinedButton(
                        onClick = { viewModel.dismissError() },
                        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                    ) {
                        Text("关闭", fontSize = Tokens.Text.BodySecondarySize)
                    }
                }

                // 房间进行中
                uiState.roomActive -> {
                    if (uiState.isHost) {
                        // ── 房主态 ──
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("房间码", fontSize = Tokens.Text.BodySecondarySize, color = LoyThemeColors.TextSecondary)
                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                            Text(
                                text = uiState.roomCode,
                                fontSize = Tokens.Text.H2Size,
                                fontWeight = FontWeight.Bold,
                                color = LoyThemeColors.Primary,
                                letterSpacing = Tokens.Text.LetterSpacing.Code,
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                            TextButton(
                                onClick = {
                                    clipboard.setText(AnnotatedString(uiState.roomCode))
                                    copied = true
                                },
                                contentPadding = PaddingValues(horizontal = Tokens.Spacing.Xs),
                            ) {
                                Icon(
                                    Icons.Default.ContentCopy,
                                    contentDescription = null,
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(Modifier.width(Tokens.Spacing.Chip))
                                Text(if (copied) "已复制" else "复制", fontSize = Tokens.Text.CaptionSize)
                            }
                        }
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                        Text(
                            text = if (uiState.opponentJoined) {
                                "对手「${uiState.opponentName}」已加入"
                            } else {
                                "等待对手加入...（将房间码分享给好友）"
                            },
                            fontSize = Tokens.Text.BodySecondarySize,
                            color = if (uiState.opponentJoined) LoyThemeColors.TextPrimary else LoyThemeColors.TextSecondary,
                        )
                        Spacer(Modifier.height(Tokens.Spacing.Lg))
                        // 开始对战（对手已加入才可点，对齐 Flutter）。
                        Button(
                            onClick = { viewModel.startBattle() },
                            enabled = uiState.opponentJoined,
                            shape = RoundedCornerShape(Tokens.Radius.Pill),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = LoyThemeColors.Primary,
                                disabledContainerColor = LoyThemeColors.Primary.copy(alpha = 0.38f),
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp),
                        ) {
                            Text("开始对战", fontSize = Tokens.Text.TitleSmallSize, fontWeight = FontWeight.SemiBold)
                        }
                    } else {
                        // ── 客端态 ──
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                Icons.Default.MeetingRoom,
                                contentDescription = null,
                                tint = LoyThemeColors.Primary,
                                modifier = Modifier.size(18.dp),
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                            Text(
                                text = if (uiState.opponentName != null) {
                                    "已加入房间（房主：${uiState.opponentName}）"
                                } else {
                                    "已加入房间，等待房主开始对战..."
                                },
                                fontSize = Tokens.Text.BodySecondarySize,
                                color = LoyThemeColors.TextPrimary,
                            )
                        }
                    }

                    Spacer(Modifier.height(Tokens.Spacing.Md))

                    // 离开房间
                    OutlinedButton(
                        onClick = { viewModel.leave() },
                        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                        colors = ButtonDefaults.outlinedButtonColors(
                            contentColor = LoyThemeColors.TextSecondary,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text("离开房间", fontSize = Tokens.Text.BodySecondarySize)
                    }
                }

                // 空闲：按码加入入口
                else -> {
                    Text(
                        text = "输入好友的房间码加入对战",
                        fontSize = Tokens.Text.BodySecondarySize,
                        color = LoyThemeColors.TextSecondary,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    OutlinedTextField(
                        value = joinCode,
                        onValueChange = { joinCode = it.filter { c -> c.isDigit() }.take(6) },
                        placeholder = { Text("6 位数字房间码", fontSize = Tokens.Text.BodySecondarySize) },
                        singleLine = true,
                        shape = RoundedCornerShape(Tokens.Radius.Md),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    // 加入按钮（回调由 ShowdownHub 提供当前出战阵容）。
                    Button(
                        onClick = {
                            if (team != null) {
                                viewModel.joinByCode(joinCode, team)
                            }
                        },
                        enabled = joinCode.length == 6 && team != null,
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = LoyThemeColors.Primary,
                            disabledContainerColor = LoyThemeColors.Primary.copy(alpha = 0.38f),
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(44.dp),
                    ) {
                        Text("加入房间", fontSize = Tokens.Text.TitleSmallSize, fontWeight = FontWeight.SemiBold)
                    }
                    if (team == null) {
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        Text(
                            text = "请先在 Showdown 中选择一支出战阵容",
                            fontSize = Tokens.Text.CaptionSecondarySize,
                            color = LoyThemeColors.Warning,
                        )
                    }
                }
            }
        }
    }
}
