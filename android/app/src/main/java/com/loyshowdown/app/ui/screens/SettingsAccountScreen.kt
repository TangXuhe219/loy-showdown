package com.loyshowdown.app.ui.screens

import android.widget.Toast
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Email
import androidx.compose.material.icons.filled.Logout
import androidx.compose.material.icons.filled.Person
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.app.R
import com.loyshowdown.app.viewmodel.SettingsViewModel

/**
 * 设置二级页 · 账号（B5 2026-10-28，审计 #11 修复方向 2）。
 *
 * - 已登录：邮箱绑定 + 退出登录（2026-09-30 方案C收纳：自「我的」页移入，D3 拍板）。
 * - 未登录：登录 / 注册入口（原一级设置页未登录时整组隐藏，用户无登录指引）。
 * capability：无平台依赖（全平台账号域），运行时门禁 = isLoggedIn。
 */
@Composable
internal fun SettingsAccountScreen(navController: NavController) {
    val viewModel: SettingsViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current
    var showLogoutConfirm by remember { mutableStateOf(false) }

    SettingsSubPageScaffold(title = stringResource(R.string.settings_group_account), navController = navController) {
        if (uiState.isLoggedIn) {
            SettingsSection(title = stringResource(R.string.settings_account_security)) {
                SettingsNavItem(
                    icon = Icons.Default.Email,
                    title = stringResource(R.string.profile_email),
                    subtitle = stringResource(R.string.settings_email_bind_desc),
                    enabled = true,
                    onClick = { navController.navigate("email_bind") },
                )
                SettingsDivider()
                SettingsListItem(
                    icon = Icons.Default.Logout,
                    title = stringResource(R.string.profile_logout),
                    subtitle = stringResource(R.string.profile_logout_desc),
                    onClick = { showLogoutConfirm = true },
                )
            }
        } else {
            SettingsSection(title = stringResource(R.string.settings_account_security)) {
                SettingsListItem(
                    icon = Icons.Default.Person,
                    title = stringResource(R.string.settings_account_login),
                    subtitle = stringResource(R.string.settings_account_login_desc),
                    onClick = { navController.navigate("login") },
                )
            }
        }
    }

    // 退出登录二次确认（2026-09-30 方案C收纳；文案复用「我的」页原有键，语义不变）。
    if (showLogoutConfirm) {
        AlertDialog(
            onDismissRequest = { showLogoutConfirm = false },
            title = { Text(stringResource(R.string.profile_logout_confirm)) },
            text = { Text(stringResource(R.string.profile_logout_confirm_text)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        showLogoutConfirm = false
                        viewModel.logout()
                        Toast.makeText(context, context.getString(R.string.profile_logged_out), Toast.LENGTH_SHORT).show()
                    },
                ) { Text(stringResource(R.string.profile_logout_action)) }
            },
            dismissButton = {
                TextButton(onClick = { showLogoutConfirm = false }) { Text(stringResource(R.string.cancel)) }
            },
        )
    }
}
