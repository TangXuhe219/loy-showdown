package com.loyshowdown.app.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.material.icons.filled.Adjust
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.VpnKey
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.app.FeatureFlags
import com.loyshowdown.app.R
import com.loyshowdown.core.ui.components.UtilityCard
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 悬浮助手入口卡（ADR-201 D2 修订 · 2026-10-27）。
 *
 * 状态机（仅描述文案与尾槽；**点击行为统一 = 进「悬浮助手权限检查页」**）：
 * - 未获内测资格 → 显示「封闭内测中」，点击进权限页（资格行有「去申请」；申请动作不再放卡片）；
 * - 权限未齐备 → 显示「还需开启 N 项权限」，点击进权限页（逐项开启）；
 * - 权限已就绪 → 显示「权限已就绪」，右侧独立开关可启停（Switch 命中区独立，点卡片其余区域 = 进页）；
 * - VPN 采集中 → 卡片底色/描边变主色，显示采集健康提示；点击卡片仍进权限页。
 *
 * 修订记录：原「权限齐备后整卡 = 开关（点卡片任意位置启停）」由用户 2026-10-27 拍板移除
 *（ADR-196 对应条款同步修订）——整卡开关的误触代价是直接停服务（含 VPN）。
 *
 * ✅ L1-003（UI 仅渲染，权限查询在 FloatingAssistantGate）/ L1-007（令牌化）
 */
@Composable
fun FloatingAssistantCard(
    gate: AssistantGate,
    capabilityAllowed: Boolean,
    running: Boolean,
    ballRunning: Boolean,
    starting: Boolean,
    healthHint: String?,
    /** 启动失败/采集异常提示（未运行时也显示，避免「点了开关没反应」）。 */
    errorHint: String?,
    onToggle: (Boolean) -> Unit,
    /** 点卡片（开关以外的任意区域）→ 进悬浮助手权限检查页（唯一入口语义）。 */
    onOpenPage: () -> Unit,
    modifier: Modifier = Modifier,
) {
    // 发布版隐藏（ADR-385）：悬浮助手尚未通过测试，不留任何入口。
    if (!FeatureFlags.floatingAssistant) return
    val missingNonBeta =
        (if (!gate.overlayGranted) 1 else 0) +
            (if (gate.accessibilitySupported && !gate.accessibilityGranted) 1 else 0)
    val missingSpecific = when {
        missingNonBeta == 1 && !gate.overlayGranted ->
            stringResource(R.string.showdown_floating_desc_no_overlay)
        missingNonBeta == 1 && gate.accessibilitySupported && !gate.accessibilityGranted ->
            stringResource(R.string.showdown_floating_desc_no_a11y)
        else -> null
    }
    val desc = when {
        !capabilityAllowed -> stringResource(R.string.showdown_floating_desc_beta_required)
        running -> healthHint ?: stringResource(R.string.showdown_floating_desc_running)
        // 启动失败/采集异常优先显示原因，避免「点开关没反应」。
        errorHint != null -> errorHint
        // 缺权限优先于「悬浮球在跑」：否则无障碍未开时会误显示「可开启 VPN」。
        !gate.ready -> missingSpecific
            ?: stringResource(R.string.showdown_floating_desc_permissions, missingNonBeta)
        // 旧版本/外部启动过悬浮球但 VPN 未开：给出明确的一步动作，而不是「就绪」误导。
        ballRunning -> stringResource(R.string.showdown_floating_desc_ball_only)
        else -> stringResource(R.string.showdown_floating_desc_ready)
    }
    val descColor = when {
        running && healthHint != null -> LoyThemeColors.Warning
        errorHint != null -> LoyThemeColors.Warning
        !capabilityAllowed || gate.ready || running -> LoyThemeColors.TextTertiary
        else -> LoyThemeColors.Warning
    }

    UtilityCard(
        // ADR-201 D2：整卡 = 入口（进权限检查页）；启停只走右侧独立 Switch / 标题行药丸。
        onClick = onOpenPage,
        modifier = modifier
            .fillMaxWidth()
            .semantics { testTag = "hub_floating_assistant_card" },
        containerColor = if (running) LoyThemeColors.PrimarySoft else MaterialTheme.colorScheme.surface,
        border = if (running) {
            BorderStroke(1.dp, LoyThemeColors.Primary.copy(alpha = 0.45f))
        } else {
            null
        },
    ) {
        Row(
            modifier = Modifier.padding(
                start = Tokens.Spacing.Lg,
                top = Tokens.Spacing.Lg,
                end = Tokens.Spacing.Md,
                bottom = Tokens.Spacing.Lg,
            ),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = stringResource(R.string.showdown_floating_assistant),
                    fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = FontWeight.W600,
                    letterSpacing = Tokens.Text.LetterSpacing.Title,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = desc,
                    fontSize = Tokens.Text.CaptionSize,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                    color = descColor,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            when {
                starting -> CircularProgressIndicator(
                    modifier = Modifier.size(22.dp),
                    strokeWidth = 2.dp,
                    color = LoyThemeColors.Primary,
                )
                // ADR-235 AD-6：运行中必可关——权限缺失只阻止「开」，不阻止「关」。
                // 旧行为在权限翻转缺失（如无障碍被关）时 Switch 消失，主页失去唯一关闭入口。
                //
                // 实机 2026-11-02「开关点不动」：①switch 的命中区只有轨道本身，且轨道色与卡片
                // 底色相同时用户根本看不出可点范围；②`starting` 若被卡住，开关会变成
                // 「看得见但点了没反应」。现改为——
                //   1) Switch 自身不再吃点击（onCheckedChange = null），由外层 48dp 行统一处理，
                //      整行可点（视觉可小、命中区 ≥48dp 的平台口径）；
                //   2) `starting` 超过 8s 由 [onToggleTimeout] 自动复位（页面侧兜底），避免死态。
                running || (gate.ready && capabilityAllowed) -> Row(
                    modifier = Modifier
                        .minimumInteractiveComponentSize()
                        .clickable(enabled = !starting) { onToggle(!running) },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Switch(
                        checked = running,
                        onCheckedChange = null,
                        enabled = !starting,
                        colors = SwitchDefaults.colors(
                            checkedThumbColor = Color.White,
                            checkedTrackColor = LoyThemeColors.Primary,
                            uncheckedThumbColor = Color.White,
                            uncheckedTrackColor = LoyThemeColors.Divider,
                            uncheckedBorderColor = LoyThemeColors.Divider,
                        ),
                    )
                }
                !capabilityAllowed -> Icon(
                    Icons.Default.ChevronRight,
                    contentDescription = null,
                    tint = LoyThemeColors.TextTertiary,
                    modifier = Modifier.size(22.dp),
                )
                else -> Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        Icons.Default.Warning,
                        contentDescription = null,
                        tint = LoyThemeColors.Warning,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Icon(
                        Icons.Default.ChevronRight,
                        contentDescription = null,
                        tint = LoyThemeColors.TextTertiary,
                        modifier = Modifier.size(22.dp),
                    )
                }
            }
        }
    }
}

/**
 * 标题行 VPN 快捷开关（与入口卡同一状态机，便于「消息框 + VPN 开关」一排容纳）。
 *
 * 关闭态为中性灰；开启态淡主色底 + 主色图标，点击走与入口卡相同的确认流程。
 */
@Composable
fun FloatingAssistantVpnPill(
    running: Boolean,
    starting: Boolean,
    onClick: () -> Unit,
) {
    // 发布版隐藏（ADR-385）。
    if (!FeatureFlags.floatingAssistant) return
    Row(
        modifier = Modifier
            .semantics { testTag = "hub_vpn_switch" }
            .clip(RoundedCornerShape(Tokens.Radius.Full))
            .background(if (running) LoyThemeColors.PrimarySoft else Color.Transparent)
            .clickable(enabled = !starting, onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        if (starting) {
            CircularProgressIndicator(
                modifier = Modifier.size(12.dp),
                strokeWidth = 1.5.dp,
                color = LoyThemeColors.Primary,
            )
        } else {
            Icon(
                Icons.Default.VpnKey,
                contentDescription = stringResource(R.string.showdown_floating_vpn_toggle),
                tint = if (running) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
                modifier = Modifier.size(14.dp),
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        Text(
            text = stringResource(
                if (running) R.string.showdown_floating_vpn_pill_on else R.string.showdown_floating_vpn_pill_off,
            ),
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.SemiBold,
            color = if (running) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
        )
    }
}
