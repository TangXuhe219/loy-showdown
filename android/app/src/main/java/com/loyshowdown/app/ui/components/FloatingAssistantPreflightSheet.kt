package com.loyshowdown.app.ui.components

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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.app.R
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 悬浮助手分层环境预检（2026-10-26 · 2026-10-28 按用户反馈补「怎么开」细节）。
 *
 * 2026-10-28 修订（用户反馈「权限检查引导不够细致」）：
 * - 每一项都可展开「怎么开」：作用 / 系统内步骤 / 本机（按 ROM）路径 / 开了仍不行怎么办；
 * - 补齐通知权限与两项保活（电池优化 / 自启动）——此前完全缺失，只解释了权限没解释「被系统杀掉」；
 * - VPN 行补「去授权」动作（此前只有文字说明，用户不知道在哪授权）；
 * - 新增「遇到问题怎么处理」全局排查顺序与「重新检测」；
 * - [guided] = 首次使用引导态：顶部展示引导徽标，全部说明默认展开。
 *
 * 分组（按功能深度，不是一次性全要）：
 * - 基础能力：内测资格 / 悬浮窗
 * - 协议真值：VPN 采集授权
 * - 视觉增强：无障碍截屏
 * - 通知与保活：通知 / 电池优化 / 自启动
 * - 自动化（可选）：使用情况访问
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FloatingAssistantPreflightSheet(
    gate: AssistantGate,
    running: Boolean,
    environment: AssistantEnvironment,
    guided: Boolean,
    onDismiss: () -> Unit,
    onRefresh: () -> Unit,
    onOpenOverlay: () -> Unit,
    onOpenAccessibility: () -> Unit,
    onOpenUsageAccess: () -> Unit,
    onOpenNotification: () -> Unit,
    onAuthorizeVpn: () -> Unit,
    onFixBattery: () -> Unit,
    onOpenAutostart: () -> Unit,
    onApplyBeta: () -> Unit,
    onOpenFullPage: () -> Unit,
    onEnable: () -> Unit,
    onFinishGuide: () -> Unit,
    onReplayGuide: () -> Unit,
) {
    var showGlobalTrouble by rememberSaveable { mutableStateOf(false) }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .semantics { testTag = "floating_assistant_preflight_sheet" }
                // 小屏/大字号下分层检查项会超过一屏：允许滚动，保证 Footer 的
                // 「完整检查页 / 权限已就绪，开启识别服务」始终可达。
                .verticalScroll(rememberScrollState())
                .padding(horizontal = Tokens.Spacing.Lg)
                .padding(bottom = Tokens.Spacing.Xxl),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = stringResource(R.string.showdown_floating_preflight_title),
                    fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.weight(1f))
                Text(
                    text = stringResource(
                        R.string.showdown_floating_preflight_ready_count,
                        gate.requiredPassed,
                        gate.requiredTotal,
                    ),
                    fontSize = Tokens.Text.CaptionSize,
                    fontWeight = FontWeight.SemiBold,
                    color = if (gate.ready) LoyThemeColors.Success else LoyThemeColors.Warning,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = stringResource(R.string.showdown_floating_preflight_subtitle),
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextSecondary,
                lineHeight = 18.sp,
            )

            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(
                    onClick = onReplayGuide,
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(0.dp),
                ) {
                    Text(
                        text = stringResource(R.string.assistant_onboarding_replay),
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.Primary,
                    )
                }
            }
            // 首次使用引导态：明确告诉用户「按顺序开启」，并说明返回后会自动打勾。
            if (guided) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(Tokens.Radius.Md))
                        .background(LoyThemeColors.PrimarySoft)
                        .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                ) {
                    Text(
                        text = stringResource(R.string.assistant_onboarding_guided_badge),
                        fontSize = Tokens.Text.CaptionSize,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.Primary,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Text(
                        text = stringResource(R.string.assistant_guide_auto_refresh),
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.TextSecondary,
                        lineHeight = 16.sp,
                    )
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Lg))
            GateGroupLabel(stringResource(R.string.showdown_floating_preflight_group_base))
            GateCheckRow(
                ok = gate.capabilityAllowed,
                title = stringResource(R.string.showdown_floating_preflight_beta),
                detail = stringResource(
                    if (gate.capabilityAllowed) R.string.showdown_floating_preflight_beta_ok
                    else R.string.showdown_floating_preflight_beta_missing,
                ),
                actionText = if (gate.capabilityAllowed) null else stringResource(R.string.showdown_floating_preflight_apply),
                onAction = if (gate.capabilityAllowed) null else onApplyBeta,
            )
            GateCheckRow(
                ok = gate.overlayGranted,
                title = stringResource(R.string.showdown_floating_preflight_overlay),
                detail = stringResource(
                    if (gate.overlayGranted) R.string.showdown_floating_preflight_overlay_ok
                    else R.string.showdown_floating_preflight_overlay_missing,
                ),
                guide = overlayGuide(),
                actionText = if (gate.overlayGranted) null else stringResource(R.string.showdown_floating_preflight_open_settings),
                onAction = if (gate.overlayGranted) null else onOpenOverlay,
                defaultExpanded = guided && !gate.overlayGranted,
            )

            Spacer(Modifier.height(Tokens.Spacing.Md))
            GateGroupLabel(stringResource(R.string.showdown_floating_preflight_group_protocol))
            GateCheckRow(
                ok = gate.vpnConsentGranted,
                neutral = !gate.vpnConsentGranted,
                title = stringResource(R.string.showdown_floating_preflight_vpn),
                detail = stringResource(
                    if (gate.vpnConsentGranted) R.string.showdown_floating_preflight_vpn_ok
                    else R.string.showdown_floating_preflight_vpn_missing,
                ),
                guide = vpnGuide(),
                actionText = if (gate.vpnConsentGranted) null else {
                    stringResource(R.string.showdown_floating_preflight_open_settings)
                },
                onAction = if (gate.vpnConsentGranted) null else onAuthorizeVpn,
                defaultExpanded = guided && !gate.vpnConsentGranted,
            )
            GateNote(stringResource(R.string.showdown_floating_preflight_vpn_note))

            Spacer(Modifier.height(Tokens.Spacing.Md))
            GateGroupLabel(stringResource(R.string.showdown_floating_preflight_group_visual))
            GateCheckRow(
                ok = gate.accessibilityGranted,
                neutral = !gate.accessibilitySupported,
                title = stringResource(R.string.showdown_floating_preflight_a11y),
                detail = when {
                    !gate.accessibilitySupported ->
                        stringResource(R.string.showdown_floating_preflight_a11y_unsupported)
                    gate.accessibilityGranted ->
                        stringResource(R.string.showdown_floating_preflight_a11y_ok)
                    else -> stringResource(R.string.showdown_floating_preflight_a11y_missing)
                },
                guide = accessibilityGuide(),
                actionText = if (gate.accessibilityGranted || !gate.accessibilitySupported) null else {
                    stringResource(R.string.showdown_floating_preflight_open_settings)
                },
                onAction = if (gate.accessibilityGranted || !gate.accessibilitySupported) null else onOpenAccessibility,
                defaultExpanded = guided && gate.accessibilitySupported && !gate.accessibilityGranted,
            )
            GateNote(stringResource(R.string.showdown_floating_preflight_a11y_note))

            Spacer(Modifier.height(Tokens.Spacing.Md))
            GateGroupLabel(stringResource(R.string.showdown_floating_preflight_group_keepalive))
            GateCheckRow(
                ok = environment.notificationGranted,
                neutral = !environment.notificationGranted,
                title = stringResource(R.string.showdown_floating_preflight_notification),
                detail = stringResource(
                    if (environment.notificationGranted) R.string.showdown_floating_preflight_notification_ok
                    else R.string.showdown_floating_preflight_notification_missing,
                ),
                guide = notificationGuide(),
                actionText = if (environment.notificationGranted) null else {
                    stringResource(R.string.showdown_floating_preflight_open_settings)
                },
                onAction = if (environment.notificationGranted) null else onOpenNotification,
            )
            GateCheckRow(
                ok = !environment.batteryOptimized,
                neutral = environment.batteryOptimized,
                title = stringResource(R.string.showdown_floating_preflight_battery),
                detail = stringResource(
                    if (environment.batteryOptimized) R.string.showdown_floating_preflight_battery_missing
                    else R.string.showdown_floating_preflight_battery_ok,
                ),
                guide = batteryGuide(),
                actionText = if (environment.batteryOptimized) {
                    stringResource(R.string.showdown_floating_preflight_open_settings)
                } else {
                    null
                },
                onAction = if (environment.batteryOptimized) onFixBattery else null,
            )
            GateCheckRow(
                ok = false,
                neutral = true,
                title = stringResource(R.string.showdown_floating_preflight_autostart),
                detail = stringResource(R.string.showdown_floating_preflight_autostart_detail),
                guide = autostartGuide(),
                actionText = stringResource(R.string.showdown_floating_preflight_open_settings),
                onAction = onOpenAutostart,
            )

            Spacer(Modifier.height(Tokens.Spacing.Md))
            GateGroupLabel(stringResource(R.string.showdown_floating_preflight_group_automation))
            GateCheckRow(
                ok = gate.usageAccessGranted,
                neutral = !gate.usageAccessGranted,
                title = stringResource(R.string.showdown_floating_preflight_usage),
                detail = stringResource(
                    if (gate.usageAccessGranted) R.string.showdown_floating_preflight_usage_ok
                    else R.string.showdown_floating_preflight_usage_missing,
                ),
                guide = usageAccessGuide(),
                actionText = if (gate.usageAccessGranted) null else {
                    stringResource(R.string.showdown_floating_preflight_open_settings)
                },
                onAction = if (gate.usageAccessGranted) null else onOpenUsageAccess,
            )
            GateNote(stringResource(R.string.showdown_floating_preflight_usage_note))

            // ── 全局排查（用户口径：除了问题怎么处理） ──
            Spacer(Modifier.height(Tokens.Spacing.Lg))
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(LoyThemeColors.SurfaceSecondary)
                    .clickable { showGlobalTrouble = !showGlobalTrouble }
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    Icons.Default.Info,
                    contentDescription = null,
                    tint = LoyThemeColors.TextSecondary,
                    modifier = Modifier.size(16.dp),
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = stringResource(R.string.assistant_guide_global_trouble_entry),
                    fontSize = Tokens.Text.BodySecondarySize,
                    fontWeight = FontWeight.Medium,
                    color = LoyThemeColors.TextPrimary,
                    modifier = Modifier.weight(1f),
                )
                Icon(
                    if (showGlobalTrouble) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = null,
                    tint = LoyThemeColors.TextTertiary,
                    modifier = Modifier.size(18.dp),
                )
            }
            if (showGlobalTrouble) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(R.string.assistant_guide_global_trouble_title),
                    fontSize = Tokens.Text.CaptionSize,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(R.string.assistant_guide_global_trouble_body),
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextSecondary,
                    lineHeight = 17.sp,
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Lg))
            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                OutlinedButton(
                    onClick = onRefresh,
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                ) {
                    Text(
                        text = stringResource(R.string.assistant_guide_retry),
                        fontSize = Tokens.Text.BodySecondarySize,
                    )
                }
                OutlinedButton(
                    onClick = onOpenFullPage,
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                ) {
                    Text(
                        text = stringResource(R.string.showdown_floating_preflight_full_page),
                        fontSize = Tokens.Text.BodySecondarySize,
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Button(
                onClick = {
                    when {
                        guided -> onFinishGuide()
                        gate.ready && !running -> onEnable()
                        else -> onDismiss()
                    }
                },
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(Tokens.Radius.Pill),
            ) {
                Text(
                    text = stringResource(
                        when {
                            guided -> if (gate.ready) {
                                R.string.showdown_floating_preflight_enable
                            } else {
                                R.string.showdown_floating_preflight_done
                            }
                            gate.ready && !running -> R.string.showdown_floating_preflight_enable
                            else -> R.string.showdown_floating_preflight_done
                        },
                    ),
                    fontSize = Tokens.Text.BodySecondarySize,
                )
            }
        }
    }
}

@Composable
private fun GateGroupLabel(text: String) {
    Text(
        text = text,
        fontSize = Tokens.Text.CaptionSize,
        fontWeight = FontWeight.Bold,
        color = LoyThemeColors.Primary,
        modifier = Modifier.padding(bottom = Tokens.Spacing.Xs),
    )
}

/**
 * 检查行 + 可展开的「怎么开」说明。
 *
 * 说明内容与状态解耦：无论是否已授权都可展开（已授权用户也能查「开了仍不行」）。
 */
@Composable
private fun GateCheckRow(
    ok: Boolean,
    title: String,
    detail: String,
    actionText: String? = null,
    onAction: (() -> Unit)? = null,
    neutral: Boolean = false,
    guide: AssistantPermissionGuide? = null,
    defaultExpanded: Boolean = false,
) {
    var expanded by rememberSaveable(title) { mutableStateOf(defaultExpanded) }
    Column(modifier = Modifier.fillMaxWidth().padding(vertical = Tokens.Spacing.Xs)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(
                imageVector = when {
                    ok -> Icons.Default.CheckCircle
                    neutral -> Icons.Default.Info
                    else -> Icons.Default.Warning
                },
                contentDescription = null,
                tint = when {
                    ok -> LoyThemeColors.Success
                    neutral -> LoyThemeColors.TextTertiary
                    else -> LoyThemeColors.Warning
                },
                modifier = Modifier.size(18.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    fontSize = Tokens.Text.BodySecondarySize,
                    fontWeight = FontWeight.Medium,
                    color = LoyThemeColors.TextPrimary,
                    // 2026-11-03 B4-8（实机巡检 E8）：「VPN 采集」这类标题在窄屏与右侧
                    // 「去授权」按钮竞争宽度时被拆行（实机可见「VPN」「采集」两行、
                    // 按钮也裂成「去」「授权」）。标题/说明/按钮一律单行约束。
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = detail,
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                    lineHeight = 16.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                if (guide != null) {
                    Row(
                        modifier = Modifier
                            .padding(top = Tokens.Spacing.Chip)
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .clickable { expanded = !expanded }
                            .semantics { testTag = "assistant_guide_toggle" },
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = stringResource(
                                if (expanded) R.string.assistant_guide_hide else R.string.assistant_guide_how,
                            ),
                            fontSize = Tokens.Text.CaptionSecondarySize,
                            fontWeight = FontWeight.SemiBold,
                            color = LoyThemeColors.Primary,
                        )
                        Icon(
                            if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                            contentDescription = null,
                            tint = LoyThemeColors.Primary,
                            modifier = Modifier.size(14.dp),
                        )
                    }
                }
            }
            if (actionText != null && onAction != null) {
                TextButton(onClick = onAction) {
                    // E8：按钮文案单行（实机曾出现「去」「授权」裂成两行）。
                    Text(
                        text = actionText,
                        fontSize = Tokens.Text.BodySecondarySize,
                        maxLines = 1,
                        softWrap = false,
                    )
                }
            }
        }
        if (expanded && guide != null) {
            AssistantGuidePanel(guide)
        }
    }
}

/** 「怎么开」展开内容：作用 → 步骤 → 本机路径 → 开了仍不行。 */
@Composable
private fun AssistantGuidePanel(guide: AssistantPermissionGuide) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = Tokens.Spacing.Xs, start = Tokens.Spacing.Xxl + Tokens.Spacing.Chip)
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(LoyThemeColors.SurfaceSecondary)
            .padding(Tokens.Spacing.Md),
    ) {
        Text(
            text = stringResource(guide.whyRes),
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextSecondary,
            lineHeight = 17.sp,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Text(
            text = stringResource(R.string.assistant_guide_steps_title),
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        Text(
            text = stringResource(guide.stepsRes),
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextSecondary,
            lineHeight = 17.sp,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Text(
            text = stringResource(R.string.assistant_guide_this_phone, stringResource(AssistantRom.family.labelRes)),
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        Text(
            text = stringResource(guide.pathRes),
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextSecondary,
            lineHeight = 17.sp,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Text(
            text = stringResource(R.string.assistant_guide_trouble_title),
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.Warning,
        )
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        Text(
            text = stringResource(guide.troubleRes),
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextSecondary,
            lineHeight = 17.sp,
        )
    }
}

@Composable
private fun GateNote(text: String) {
    Text(
        text = text,
        fontSize = Tokens.Text.CaptionSecondarySize,
        color = LoyThemeColors.TextTertiary,
        lineHeight = 16.sp,
        modifier = Modifier.padding(
            start = Tokens.Spacing.Xxl + Tokens.Spacing.Chip,
            top = Tokens.Spacing.Chip,
        ),
    )
}
