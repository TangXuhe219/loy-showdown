package com.loyshowdown.app.ui.screens

import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.Web
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.app.R
import com.loyshowdown.app.viewmodel.SettingsViewModel
import com.loyshowdown.app.web.WebShellActivity
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 设置二级页 · 开发者（B5 2026-10-28，审计 #11 修复方向 4）。
 *
 * 头像真值上传诊断等内部诊断工具归位：入口行仅 debug 构建（FLAG_DEBUGGABLE）
 * 在一级页可见，release 用户不可达。capability：无平台依赖；运行时门禁 = debug 构建。
 */
@Composable
internal fun SettingsDeveloperScreen(navController: NavController) {
    val viewModel: SettingsViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    SettingsSubPageScaffold(title = stringResource(R.string.settings_group_developer), navController = navController) {
        // ── 共享 UI 薄壳试点（ADR-385 P0 · 2026-11-22）──
        // 验证「同一份 web-app 在 Android WebView 内运行」；悬浮窗/采集仍为原生，不在本试点内。
        // 仅开发者页可达（该页入口本身已按 FLAG_DEBUGGABLE 门禁）。
        val context = LocalContext.current
        SettingsSection(title = stringResource(R.string.settings_web_shell_group)) {
            SettingsListItem(
                icon = Icons.Default.Web,
                title = stringResource(R.string.settings_web_shell_home),
                subtitle = stringResource(R.string.settings_web_shell_desc),
                onClick = {
                    context.startActivity(WebShellActivity.createIntent(context, "/"))
                },
            )
            SettingsListItem(
                icon = Icons.Default.Web,
                title = stringResource(R.string.settings_web_shell_preview),
                subtitle = stringResource(R.string.settings_web_shell_desc),
                onClick = {
                    context.startActivity(
                        WebShellActivity.createUrlIntent(
                            context,
                            "https://loyshowdown.com/web/preview/",
                        ),
                    )
                },
            )
            SettingsListItem(
                icon = Icons.Default.Web,
                title = stringResource(R.string.settings_web_shell_speed),
                subtitle = stringResource(R.string.settings_web_shell_desc),
                onClick = {
                    context.startActivity(WebShellActivity.createIntent(context, "/speed-ranking"))
                },
            )
            SettingsListItem(
                icon = Icons.Default.Web,
                title = stringResource(R.string.settings_web_shell_calculator),
                subtitle = stringResource(R.string.settings_web_shell_desc),
                onClick = {
                    context.startActivity(WebShellActivity.createIntent(context, "/calculator"))
                },
            )
        }

        // ── 头像真值上传诊断（B5 · 2026-10-27 审计 #11 debug 门禁）──
        // 内部 pending/server/http 文案属开发诊断，生产用户不该常驻看到。
        SettingsSection(title = stringResource(R.string.settings_avatar_truth_diag)) {
            SettingsListItem(
                icon = Icons.Default.CloudUpload,
                title = stringResource(R.string.settings_avatar_truth_diag_action),
                subtitle = if (uiState.avatarTruthBusy) {
                    "诊断中…"
                } else {
                    "待传 ${uiState.avatarTruthPending} · ${stringResource(R.string.settings_avatar_truth_diag_desc)}"
                },
                onClick = { viewModel.runAvatarTruthDiagnostics() },
            )
            uiState.avatarTruthDiagnostic?.let { text ->
                Text(
                    text = text,
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.75f),
                    modifier = Modifier.padding(
                        horizontal = Tokens.Spacing.Lg,
                        vertical = Tokens.Spacing.Xs,
                    ),
                )
            }
        }
    }
}
