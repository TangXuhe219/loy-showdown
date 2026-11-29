package com.loyshowdown.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.SmartToy
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.navigation.NavController
import com.loyshowdown.core.data.SettingsDataStore
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import kotlinx.coroutines.launch

/**
 * 样本贡献引导弹窗（方案2 落地，2026-08-24）。
 *
 * 背景与决策（用户拍板 2026-08-24）：
 * - 合规前提：样本贡献 / 推送标识属 PIPL「同意项」，必须默认关闭 + 单独授权，禁止默认开启；
 * - 产品目标：在合规前提下提高 opt-in 转化率 —— **首场完整对局流程结束（battle_result 结算写完历史）后**
 *   弹出一次引导；对局中途的单次识别不弹（不打断对局体验）；
 * - 授权粒度：单一勾选「二合一」（同时开启样本贡献 + 推送标识），设置页仍保留两个独立撤回开关。
 *
 * 展示条件（全部满足才弹，任何一项不满足即静默不弹）：
 * 1. [eligible]：LineupRecognitionViewModel 首场完整对局结束（Sticky 信号）；
 * 2. 本引导从未展示过（[SettingsDataStore.sampleOnboardingShownFlow]，一次性）；
 * 3. 两项功能当前均未开启（已开启过则用户已知情，不重复引导）。
 *
 * 交互约定：
 * - 「暂不开启」→ 仅标记已展示（不再弹），功能保持关闭，用户仍可去设置页自行开启；
 * - 「开启贡献」→ 同时写入 sample_contribution 与 sample_push = true（二合一），并标记已展示；
 *   写入后由 SampleContributor 双重门禁（本地开关 × 远端总开关）控制实际上传，默认不上传。
 *
 * 实际实现效果（注释即文档）：
 * - 弹窗本身不写任何采集逻辑，仅持久化两个开关（与设置页同一 DataStore key）；
 * - 撤回/删除存量仍走设置页与 SettingsViewModel.setSampleContribution/setSamplePush。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007（令牌化）、L1-014（状态在 DataStore/ViewModel）、
 *    L1-012（跨语言边界不受影响，采样链路仍在 SampleContributor）
 */
@Composable
internal fun SampleContributionOnboardingOverlay(
    navController: NavController,
    eligible: Boolean,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    // 一次性展示标记（展示过即不再弹，无论开启/暂不开启）。
    val shown by SettingsDataStore.sampleOnboardingShownFlow(context).collectAsState(initial = false)
    // 已开启过任一功能 → 用户已知情并决策过，不重复引导。
    val sampleContribution by SettingsDataStore.sampleContributionFlow(context).collectAsState(initial = false)
    val samplePush by SettingsDataStore.samplePushFlow(context).collectAsState(initial = false)

    if (!eligible || shown || sampleContribution || samplePush) return

    // 单一勾选「二合一」：默认不勾选，勾选后按钮才可用（PIPL：自愿、明确，禁止默认同意）。
    var checked by remember { mutableStateOf(false) }

    Dialog(
        onDismissRequest = { /* 必须先明确选择，禁止点外部关闭 */ },
        properties = DialogProperties(
            dismissOnBackPress = false,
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
            ) {
                // 标题行：AI 图标 + 标题
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                ) {
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(RoundedCornerShape(Tokens.Radius.Pill))
                            .background(LoyThemeColors.Primary.copy(alpha = 0.12f)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Default.SmartToy,
                            contentDescription = null,
                            tint = LoyThemeColors.Primary,
                            modifier = Modifier.size(22.dp),
                        )
                    }
                    Text(
                        text = "贡献战斗样本，助力 AI 对战",
                        fontSize = Tokens.Text.TitleLargeSize,
                        fontWeight = FontWeight.Bold,
                        color = LoyThemeColors.TextPrimary,
                    )
                }

                Spacer(Modifier.height(Tokens.Spacing.Lg))

                Text(
                    text = "您已完成一场完整对局。开启后，战斗画面的识别帧与识别结果将脱敏上传，" +
                        "帮助我们持续改进 AI 对战水平与识别准确率。",
                    fontSize = Tokens.Text.BodySecondarySize,
                    color = LoyThemeColors.TextSecondary,
                    lineHeight = 21.sp,
                )

                Spacer(Modifier.height(Tokens.Spacing.Md))

                // 说明条目（采集范围 / 撤回方式 / 默认不上传）
                CategoryNote(
                    icon = "•",
                    body = "仅采集战斗画面，不涉及身份、聊天等其他内容",
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                CategoryNote(
                    icon = "•",
                    body = "随时可在 设置 → 隐私设置 中撤回，撤回即停止采集并删除已存样本",
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                CategoryNote(
                    icon = "•",
                    body = "默认关闭；还需服务端放行才会实际上传，不会静默上传",
                )

                Spacer(Modifier.height(Tokens.Spacing.Md))

                // 单一勾选「二合一」：同时授权样本贡献 + 推送标识（与政策七/八对应）。
                Surface(
                    shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                    color = LoyThemeColors.Primary.copy(alpha = 0.06f),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        // 整行可点击翻转勾选态（无涟漪，避免与 Checkbox 自带点击叠加双层波纹）。
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(
                                interactionSource = remember { MutableInteractionSource() },
                                indication = null,
                            ) { checked = !checked }
                            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Md),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Checkbox(
                            checked = checked,
                            onCheckedChange = { checked = it },
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            text = "开启样本贡献与推送标识（同时启用两项）",
                            fontSize = Tokens.Text.TitleSmallSize,
                            fontWeight = FontWeight.Medium,
                            color = LoyThemeColors.TextPrimary,
                        )
                    }
                }

                Spacer(Modifier.height(Tokens.Spacing.Md))

                // 隐私政策链接 → 文档路由
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md)) {
                    TextButton(
                        onClick = { navController.navigate("legal/privacy") },
                        contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                        modifier = Modifier.height(36.dp),
                    ) {
                        Text("《隐私政策》", fontSize = Tokens.Text.BodySecondarySize, color = LoyThemeColors.Primary)
                    }
                }

                Spacer(Modifier.height(Tokens.Spacing.Md))

                // 按钮行：暂不开启 / 开启贡献（未勾选时禁用，防止默认同意）
                Row(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    OutlinedButton(
                        onClick = {
                            // 暂不开启：仅标记已展示（仍可去设置页自行开启）。
                            scope.launch { SettingsDataStore.setSampleOnboardingShown(context, true) }
                        },
                        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                        modifier = Modifier
                            .weight(1f)
                            .height(44.dp),
                    ) {
                        Text("暂不开启", fontSize = Tokens.Text.BodySmallSize)
                    }
                    Button(
                        onClick = {
                            // 开启贡献（二合一）：同时写入样本贡献 + 推送标识，并标记已展示。
                            // 实际上传仍受 SampleContributor 双重门禁（本地开关 × 远端总开关）控制。
                            scope.launch {
                                SettingsDataStore.setSampleContribution(context, true)
                                SettingsDataStore.setSamplePush(context, true)
                                SettingsDataStore.setSampleOnboardingShown(context, true)
                            }
                        },
                        enabled = checked,
                        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                        colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                        modifier = Modifier
                            .weight(1f)
                            .height(44.dp),
                    ) {
                        Text(
                            text = "开启贡献",
                            fontSize = Tokens.Text.TitleSmallSize,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }

                Spacer(Modifier.height(Tokens.Spacing.Sm))

                Text(
                    text = "完整收集清单、用途与存储位置详见《隐私政策》；开启后可在设置页随时撤回。",
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                    lineHeight = 18.sp,
                )
            }
        }
    }
}

/**
 * 引导说明单条（• 圆点 + 正文）。
 */
@Composable
private fun CategoryNote(icon: String, body: String) {
    Row {
        Text(
            text = icon,
            fontSize = Tokens.Text.BodySecondarySize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.Primary,
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = body,
            fontSize = Tokens.Text.BodySecondarySize,
            color = LoyThemeColors.TextSecondary,
            lineHeight = 20.sp,
        )
    }
}
