package com.loyshowdown.app.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.CleaningServices
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.NotificationsOff
import androidx.compose.material.icons.filled.Psychology
import androidx.compose.material.icons.filled.SmartToy
import androidx.compose.material.icons.filled.VpnKey
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.app.R
import com.loyshowdown.app.viewmodel.SettingsViewModel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import kotlinx.coroutines.launch

/**
 * 设置二级页 · 隐私与数据（B5 2026-10-28，审计 #11 修复方向 2 + 4）。
 *
 * - 隐私设置（仅登录可见，ADR-028 / 合规清单 §3.2）：隐藏排行榜 / 训练贡献 /
 *   记住密码 / 样本贡献 / 反馈截图 / 推送标识 / 隐私政策（ADR-027 同意/撤回弹窗）。
 * - 存储：清理缓存（原一级「存储」分组随拆页并入本页——数据管理域）。
 * capability：无平台依赖（全平台隐私与数据域）；运行时门禁 = isLoggedIn（隐私组）。
 */
@Composable
internal fun SettingsPrivacyScreen(navController: NavController) {
    val viewModel: SettingsViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current

    // ── ADR-027：隐私政策详情弹窗（查看 + 同意/撤回） ──
    var showPrivacyPolicyDialog by remember { mutableStateOf(false) }

    // Snackbar 提示（隐私同意结果 / 缓存清理结果）。
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()

    // 同意状态文案（加载中 → 占位；未同意 → 不上传提示；已同意 → 上传中提示）。
    val consentSubtitle = when {
        !uiState.privacyConsentLoaded -> stringResource(R.string.privacy_syncing)
        uiState.privacyConsented -> stringResource(R.string.privacy_consented)
        else -> stringResource(R.string.privacy_not_consented)
    }

    SettingsSubPageScaffold(
        title = stringResource(R.string.settings_group_privacy_data),
        navController = navController,
        snackbarHostState = snackbarHostState,
    ) {
        // ── 存储（原一级「存储」分组；对齐 Flutter「存储」section）──
        SettingsSection(title = stringResource(R.string.settings_storage)) {
            SettingsActionItem(
                icon = Icons.Default.CleaningServices,
                title = stringResource(R.string.settings_clear_cache),
                subtitle = viewModel.formatCacheSizeText(),
                loading = uiState.isCleaningCache,
                enabled = !uiState.isCleaningCache,
                actionLabel = stringResource(R.string.settings_clear_action),
                actionIcon = Icons.Default.DeleteSweep,
                onAction = {
                    viewModel.cleanCache { msg ->
                        scope.launch { snackbarHostState.showSnackbar(msg) }
                    }
                },
            )
        }

        Spacer(Modifier.height(Tokens.Spacing.Xxl))

        // ── 诊断（ADR-365：一键日志包——报障时一键取证，服务端私有卷 + 开发机拉取） ──
        SettingsSection(title = stringResource(R.string.settings_group_diagnostics)) {
            SettingsActionItem(
                icon = Icons.Default.CloudUpload,
                title = stringResource(R.string.settings_upload_logs),
                subtitle = stringResource(R.string.settings_upload_logs_desc),
                loading = uiState.isUploadingLogs,
                enabled = !uiState.isUploadingLogs && uiState.isLoggedIn,
                actionLabel = stringResource(R.string.settings_upload_logs_action),
                actionIcon = Icons.Default.CloudUpload,
                onAction = {
                    viewModel.uploadLogs { msg ->
                        scope.launch { snackbarHostState.showSnackbar(msg) }
                    }
                },
            )
        }

        Spacer(Modifier.height(Tokens.Spacing.Xxl))

        // ── 隐私设置（仅登录用户可见，对齐 Flutter「隐私设置」section） ──
        if (uiState.isLoggedIn) {
            SettingsSection(title = stringResource(R.string.settings_privacy)) {
                SettingsSwitchItem(
                    icon = Icons.Default.Lock,
                    title = stringResource(R.string.settings_hide_leaderboard),
                    subtitle = stringResource(R.string.settings_hide_leaderboard_desc),
                    checked = uiState.hideLeaderboard,
                    onCheckedChange = viewModel::setHideLeaderboard,
                )
                // ADR-089：云同步阵容训练贡献（opt-out；默认允许，关闭后训练导出排除
                // 你的云同步队伍；广场发布=主动公开不受此开关影响）。
                SettingsDivider()
                SettingsSwitchItem(
                    icon = Icons.Default.Psychology,
                    title = stringResource(R.string.settings_training_consent),
                    subtitle = stringResource(R.string.settings_training_consent_desc),
                    checked = uiState.trainingAllowed,
                    onCheckedChange = viewModel::setTrainingAllowed,
                )
                // ── 细粒度撤回开关（合规清单 §3.2 / ADR-028） ──
                // 记住密码：关闭 → 擦除本地加密凭据（A4）。
                SettingsDivider()
                SettingsSwitchItem(
                    icon = Icons.Default.VpnKey,
                    title = stringResource(R.string.settings_remember_password),
                    subtitle = stringResource(R.string.settings_remember_password_desc),
                    checked = uiState.rememberPassword,
                    onCheckedChange = viewModel::setRememberPassword,
                )
                // 样本贡献（战斗画面 A8）：默认关闭 opt-in，需单独授权；
                // 开关经 SampleContributor 双重门禁（本地开关 × 远端总开关）即时生效。
                SettingsDivider()
                SettingsSwitchItem(
                    icon = Icons.Default.SmartToy,
                    title = stringResource(R.string.settings_sample_contribution),
                    subtitle = stringResource(R.string.settings_sample_contribution_desc),
                    checked = uiState.sampleContribution,
                    onCheckedChange = viewModel::setSampleContribution,
                )
                // 反馈/截图上送（A6/A7）：关闭后提交反馈不再附带截图。
                SettingsDivider()
                SettingsSwitchItem(
                    icon = Icons.Default.Image,
                    title = stringResource(R.string.settings_feedback_screenshot),
                    subtitle = stringResource(R.string.settings_feedback_screenshot_desc),
                    checked = uiState.feedbackScreenshot,
                    onCheckedChange = viewModel::setFeedbackScreenshot,
                )
                // 推送标识（统一样本）：识别结果 + 截图 → 服务器供训练标定；
                // 开关经 SampleContributor 双重门禁（本地开关 × 远端总开关）即时生效。
                SettingsDivider()
                SettingsSwitchItem(
                    icon = Icons.Default.CloudUpload,
                    title = stringResource(R.string.settings_sample_push),
                    subtitle = stringResource(R.string.settings_sample_push_desc),
                    checked = uiState.samplePush,
                    onCheckedChange = viewModel::setSamplePush,
                )
                // 每日特性快评「不再弹出」（2026-11-26 用户口径）：账号级开关，关闭后
                // 每日窗口（只含特性题）不再出现；工具页「特性评级」仍可主动评价。
                SettingsDivider()
                SettingsSwitchItem(
                    icon = Icons.Default.NotificationsOff,
                    title = stringResource(R.string.settings_daily_quiz_opt_out),
                    subtitle = stringResource(R.string.settings_daily_quiz_opt_out_desc),
                    checked = uiState.dailyQuizOptOut,
                    onCheckedChange = viewModel::setDailyQuizOptOut,
                )
                SettingsDivider()
                // ADR-027：隐私政策入口（查看 + 同意/撤回；无显式开关，同意随政策文档）
                SettingsListItem(
                    icon = Icons.Default.Description,
                    title = stringResource(R.string.settings_privacy_policy),
                    subtitle = consentSubtitle,
                    onClick = { showPrivacyPolicyDialog = true },
                )
            }
        }
    }

    // ── ADR-027：隐私政策详情弹窗（文档 + 同意/撤回；与 Web /privacy 同语义、同一服务端路径） ──
    if (showPrivacyPolicyDialog) {
        AlertDialog(
            onDismissRequest = { showPrivacyPolicyDialog = false },
            title = { Text(stringResource(R.string.settings_privacy_policy)) },
            text = {
                Column(
                    modifier = Modifier
                        .verticalScroll(rememberScrollState())
                        .heightIn(max = 360.dp),
                ) {
                    Text(
                        text = stringResource(R.string.privacy_dialog_desc_text),
                        fontSize = Tokens.Text.BodySecondarySize,
                        lineHeight = 20.sp,
                        color = LoyThemeColors.TextPrimary,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Md))
                    Text(
                        text = when {
                            !uiState.privacyConsentLoaded -> stringResource(R.string.privacy_status_syncing_text)
                            uiState.privacyConsented -> stringResource(R.string.privacy_status_consented_text)
                            else -> stringResource(R.string.privacy_status_not_consented_text)
                        },
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
            },
            confirmButton = {
                if (uiState.privacyConsented) {
                    TextButton(
                        onClick = {
                            viewModel.setPrivacyConsent(false) { ok ->
                                if (ok) {
                                    showPrivacyPolicyDialog = false
                                    scope.launch { snackbarHostState.showSnackbar(context.getString(R.string.privacy_revoke_success)) }
                                } else {
                                    scope.launch { snackbarHostState.showSnackbar(context.getString(R.string.privacy_revoke_fail)) }
                                }
                            }
                        },
                        enabled = !uiState.isUpdatingConsent,
                    ) { Text(stringResource(R.string.privacy_revoke)) }
                } else {
                    TextButton(
                        onClick = {
                            viewModel.setPrivacyConsent(true) { ok ->
                                if (ok) {
                                    showPrivacyPolicyDialog = false
                                    scope.launch { snackbarHostState.showSnackbar(context.getString(R.string.privacy_agree_success)) }
                                } else {
                                    scope.launch { snackbarHostState.showSnackbar(context.getString(R.string.privacy_agree_fail)) }
                                }
                            }
                        },
                        enabled = !uiState.isUpdatingConsent,
                    ) { Text(if (uiState.privacyConsentLoaded) stringResource(R.string.privacy_agree) else stringResource(R.string.privacy_loading)) }
                }
            },
            dismissButton = {
                TextButton(onClick = { showPrivacyPolicyDialog = false }) { Text(stringResource(R.string.close)) }
            },
        )
    }
}
