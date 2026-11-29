package com.loyshowdown.app.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.ButtonDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.loyshowdown.app.R
import com.loyshowdown.app.service.AppUpdateManager
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import java.util.Locale

/**
 * 更新弹窗组（S1 壳层 P1-1，2026-09-16）—— 强更拦截 / 死循环护栏提示 / 热更引导。
 *
 * 对齐 Flutter force_update_dialog.dart / hot_update_dialog.dart 功能形态：
 * - 强更：不可关闭（返回键 + 点击外部均不关闭，无「稍后」），内置下载进度 +
 *   SHA256 校验态 + 启动安装器；
 * - 可选更新：同形态但可关闭（对齐参考端阶段 1 简化口径）；
 * - 护栏命中：提示服务端配置问题，提供「重试 / 稍后」；
 * - 热更：可关闭提示（Android 现网形态为信息引导，见 AppUpdateManager 类注释临时债）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007（令牌化）、L3-005（无障碍）
 */

@Composable
private fun UpdateDialogSurface(content: @Composable () -> Unit) {
    Dialog(
        onDismissRequest = { /* 由各弹窗语义决定：强更不可关；可关弹窗走按钮 */ },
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
                horizontalAlignment = Alignment.CenterHorizontally,
            ) { content() }
        }
    }
}

@Composable
private fun GrayHint(grayLevel: String) {
    if (grayLevel != "gray") return
    Spacer(Modifier.height(Tokens.Spacing.Sm))
    Text(
        text = stringResource(R.string.update_gray_hint),
        fontSize = Tokens.Text.CaptionSize,
        color = LoyThemeColors.TextTertiary,
        textAlign = TextAlign.Center,
    )
}

@Composable
private fun VersionRows(releaseNotes: String, localVersion: String, minAppVersion: String) {
    if (releaseNotes.isNotBlank()) {
        Text(
            text = releaseNotes,
            fontSize = Tokens.Text.BodySecondarySize,
            color = LoyThemeColors.TextSecondary,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(Tokens.Spacing.Md))
    }
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceEvenly,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                text = stringResource(R.string.update_force_current_version),
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextTertiary,
            )
            Text(
                text = localVersion.ifEmpty { "-" },
                fontSize = Tokens.Text.TitleSmallSize,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextPrimary,
            )
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                text = stringResource(R.string.update_force_required_version),
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextTertiary,
            )
            Text(
                text = minAppVersion.ifEmpty { "-" },
                fontSize = Tokens.Text.TitleSmallSize,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.Primary,
            )
        }
    }
}

private fun formatBytes(bytes: Long): String = when {
    bytes >= 1L shl 20 -> String.format(Locale.US, "%.1f MB", bytes / 1048576.0)
    bytes >= 1L shl 10 -> String.format(Locale.US, "%.0f KB", bytes / 1024.0)
    else -> "$bytes B"
}

/**
 * 强更 / 可选更新弹窗。
 *
 * @param dismissible false = 强更（无「稍后」，不可关闭）；true = 可选更新（可稍后）。
 */
@Composable
internal fun AppUpdateDialog(
    decision: AppUpdateManager.UpdateDecision,
    manager: AppUpdateManager,
    onRetryCheck: () -> Unit,
) {
    val download by manager.download.collectAsStateWithLifecycle()
    // Force 与 Optional 共用同一弹窗形态（对齐参考端阶段 1：可选更新并入强更弹窗、可关闭）。
    val payload: AppUpdateManager.UpdateDecision.ForceUpdate = when (decision) {
        is AppUpdateManager.UpdateDecision.ForceUpdate -> decision
        is AppUpdateManager.UpdateDecision.OptionalUpdate -> AppUpdateManager.UpdateDecision.ForceUpdate(
            targetVersion = decision.targetVersion,
            minAppVersion = decision.minAppVersion,
            releaseNotes = decision.releaseNotes,
            grayLevel = decision.grayLevel,
            installerUrl = decision.installerUrl,
            expectedSha256 = decision.expectedSha256,
            localVersion = decision.localVersion,
        )
        else -> return
    }
    val dismissible = decision is AppUpdateManager.UpdateDecision.OptionalUpdate
    val title = if (dismissible) {
        stringResource(R.string.update_optional_title)
    } else {
        stringResource(R.string.update_force_title)
    }
    val defaultReason = if (dismissible) {
        stringResource(R.string.update_optional_reason_default)
    } else {
        stringResource(R.string.update_force_reason_default)
    }

    UpdateDialogSurface {
        Text(
            text = title,
            fontSize = Tokens.Text.TitleLargeSize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Md))
        VersionRows(
            releaseNotes = payload.releaseNotes.ifEmpty { defaultReason },
            localVersion = payload.localVersion,
            minAppVersion = payload.minAppVersion,
        )
        GrayHint(payload.grayLevel)
        Spacer(Modifier.height(Tokens.Spacing.Lg))
        UpdateDownloadSection(
            download = download,
            installerUrl = payload.installerUrl,
            expectedSha256 = payload.expectedSha256,
            manager = manager,
            dismissible = dismissible,
        )
    }
}

@Composable
private fun UpdateDownloadSection(
    download: AppUpdateManager.DownloadState,
    installerUrl: String,
    expectedSha256: String,
    manager: AppUpdateManager,
    dismissible: Boolean,
) {
    val working = download.phase == AppUpdateManager.DownloadState.Phase.DOWNLOADING ||
        download.phase == AppUpdateManager.DownloadState.Phase.VERIFYING
    when (download.phase) {
        AppUpdateManager.DownloadState.Phase.DOWNLOADING -> {
            if (download.progressPercent >= 0) {
                LinearProgressIndicator(
                    progress = { download.progressPercent / 100f },
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = stringResource(R.string.update_download_percent, download.progressPercent),
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextSecondary,
                )
            } else {
                LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = stringResource(
                        R.string.update_download_bytes,
                        formatBytes(download.receivedBytes),
                        if (download.totalBytes > 0) formatBytes(download.totalBytes) else "-",
                    ),
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextSecondary,
                )
            }
        }
        AppUpdateManager.DownloadState.Phase.VERIFYING -> {
            LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = stringResource(R.string.update_verifying),
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextSecondary,
            )
        }
        AppUpdateManager.DownloadState.Phase.FAILED -> {
            Text(
                text = stringResource(
                    R.string.update_download_failed,
                    download.error ?: "-",
                ),
                fontSize = Tokens.Text.CaptionSize,
                color = MaterialTheme.colorScheme.error,
                textAlign = TextAlign.Center,
            )
        }
        else -> Unit
    }

    Spacer(Modifier.height(Tokens.Spacing.Lg))

    Row(
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
        modifier = Modifier.fillMaxWidth(),
    ) {
        if (dismissible) {
            OutlinedButton(
                onClick = { manager.dismissUpdate() },
                enabled = !working,
                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                modifier = Modifier
                    .weight(1f)
                    .height(44.dp),
            ) {
                Text(stringResource(R.string.update_action_later), fontSize = Tokens.Text.BodySmallSize)
            }
        }
        Button(
            onClick = {
                when (download.phase) {
                    AppUpdateManager.DownloadState.Phase.READY -> manager.installReadyApk()
                    AppUpdateManager.DownloadState.Phase.FAILED -> {
                        manager.resetDownload()
                        manager.startDownload(installerUrl, expectedSha256)
                    }
                    else -> manager.startDownload(installerUrl, expectedSha256)
                }
            },
            enabled = !working,
            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
            modifier = Modifier
                .weight(1f)
                .height(44.dp),
        ) {
            Text(
                text = when (download.phase) {
                    AppUpdateManager.DownloadState.Phase.READY ->
                        stringResource(R.string.update_action_install)
                    else -> stringResource(R.string.update_action_update_now)
                },
                fontSize = Tokens.Text.TitleSmallSize,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}

/** 死循环护栏命中弹窗（对齐 main.dart _showUnsatisfiableForceUpdateDialog）。 */
@Composable
internal fun UnsatisfiableUpdateDialog(
    decision: AppUpdateManager.UpdateDecision.Unsatisfiable,
    manager: AppUpdateManager,
    onRetryCheck: () -> Unit,
) {
    UpdateDialogSurface {
        Text(
            text = stringResource(R.string.update_unsatisfiable_title),
            fontSize = Tokens.Text.TitleLargeSize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Text(
            text = stringResource(
                R.string.update_unsatisfiable_message,
                decision.targetVersion.ifEmpty { "-" },
                decision.minAppVersion.ifEmpty { "-" },
                decision.localVersion,
            ),
            fontSize = Tokens.Text.BodySecondarySize,
            color = LoyThemeColors.TextSecondary,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(Tokens.Spacing.Lg))
        Row(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
            modifier = Modifier.fillMaxWidth(),
        ) {
            TextButton(
                onClick = {
                    manager.dismissUpdate()
                    onRetryCheck()
                },
                modifier = Modifier.weight(1f),
            ) {
                Text(stringResource(R.string.update_action_retry), fontSize = Tokens.Text.BodySmallSize)
            }
            Button(
                onClick = { manager.dismissUpdate() },
                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                modifier = Modifier.weight(1f),
            ) {
                Text(stringResource(R.string.update_action_later), fontSize = Tokens.Text.BodySmallSize)
            }
        }
    }
}

/** 热更提示弹窗（可关闭；Android 现网为信息引导形态，见 AppUpdateManager 临时债注释）。 */
@Composable
internal fun HotUpdateDialog(
    decision: AppUpdateManager.UpdateDecision.HotUpdate,
    manager: AppUpdateManager,
) {
    UpdateDialogSurface {
        Text(
            text = stringResource(R.string.update_hot_title),
            fontSize = Tokens.Text.TitleLargeSize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Text(
            text = buildString {
                append(decision.message.ifEmpty { stringResource(R.string.update_hot_fallback) })
                if (decision.targetVersion.isNotBlank()) {
                    append('\n')
                    append(stringResource(R.string.update_hot_target_version, decision.targetVersion))
                }
            },
            fontSize = Tokens.Text.BodySecondarySize,
            color = LoyThemeColors.TextSecondary,
            textAlign = TextAlign.Center,
        )
        GrayHint(decision.grayLevel)
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Text(
            text = stringResource(R.string.update_hot_note),
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextTertiary,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(Tokens.Spacing.Lg))
        Button(
            onClick = { manager.dismissUpdate() },
            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
            modifier = Modifier
                .fillMaxWidth()
                .height(44.dp),
        ) {
            Text(stringResource(R.string.update_action_got_it), fontSize = Tokens.Text.BodySmallSize)
        }
    }
}
