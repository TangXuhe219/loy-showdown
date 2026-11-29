package com.loyshowdown.feature.account.ui.screens

import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.account.R
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.feature.account.viewmodel.BugReportViewModel
import com.loyshowdown.core.ui.theme.Tokens

/**
 * Bug 报告页 —— 用户主动提交问题描述（POST /bug-reports）。
 *
 * 实际实现效果（2026-08-24 提交卡片；2026-11-11 增「对战反馈」卡片）：
 * - 描述输入（≤2000 字）+ 提交按钮；
 * - 提交成功 SnackBar 提示并清空；失败展示错误（未登录/服务端/网络）；
 * - 「对战反馈」卡片（ADR-337）：点击「系统分享载荷」构建 Android 反馈载荷
 *   （版本身份 + 设备环境 + 描述草稿，构建在 ViewModel）并经系统分享导出。
 *   回合事件暂未纳入（feature/account 依赖方向够不到战斗会话，见 ViewModel KDoc）。
 *
 * 视觉：沿用反馈页分区卡片模式（Tokens 令牌化；B54 基座形态不变）。
 *
 * ✅ 符合 L1-003（UI 零业务，载荷构建在 ViewModel）、L1-007（令牌化 UI）、L2-005~008（Compose 编码规范）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BugReportScreen(
    navController: NavController,
    viewModel: BugReportViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    // 页面滚动状态（供公共「回到顶部」浮球 BackToTopFab 复用）
    val scrollState = rememberScrollState()
    // LaunchedEffect 为 suspend 上下文（非 @Composable），LocalContext 需在 Composable 体内先行提取。
    val context = androidx.compose.ui.platform.LocalContext.current

    // 提交成功 / 错误 → SnackBar 提示。
    LaunchedEffect(uiState.submitted, uiState.error) {
        if (uiState.submitted) {
            snackbarHostState.showSnackbar(context.getString(R.string.bug_report_success))
            viewModel.clearNotice()
        } else if (uiState.error != null) {
            snackbarHostState.showSnackbar(uiState.error ?: context.getString(R.string.bug_report_failure))
            viewModel.clearNotice()
        }
    }

    Scaffold(
        topBar = {
            HarmonyTopBar(
                title = { Text(stringResource(R.string.bug_report_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(scrollState = scrollState) },
    ) { padding ->
        Column(
            modifier = Modifier
                .padding(padding)
                .fillMaxSize()
                .verticalScroll(scrollState)
                .padding(Tokens.Spacing.Lg),
        ) {
            // 描述卡片
            Card(
                shape = RoundedCornerShape(Tokens.Radius.Xl),
                colors = CardDefaults.cardColors(containerColor = LoyThemeColors.Surface),
            ) {
                Column(modifier = Modifier.padding(Tokens.Spacing.Lg)) {
                    Text(
                        text = "问题描述",
                        style = MaterialTheme.typography.titleMedium,
                        color = LoyThemeColors.TextPrimary,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    // 描述输入（B54 W2：基座输入框，5~10 行）
                    LoyTextField(
                        value = uiState.description,
                        onValueChange = viewModel::updateDescription,
                        modifier = Modifier.fillMaxWidth(),
                        placeholder = stringResource(R.string.bug_report_placeholder),
                        singleLine = false,
                        minLines = 5,
                        maxLines = 10,
                        enabled = !uiState.submitting,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Lg))
                    Button(
                        onClick = viewModel::submit,
                        enabled = !uiState.submitting && uiState.description.isNotBlank(),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(stringResource(if (uiState.submitting) R.string.bug_report_submitting else R.string.bug_report_submit))
                    }
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Md))

            // ── 对战反馈卡片（ADR-337：可复现载荷 + 系统分享；载荷构建在 ViewModel）──
            Card(
                shape = RoundedCornerShape(Tokens.Radius.Xl),
                colors = CardDefaults.cardColors(containerColor = LoyThemeColors.Surface),
            ) {
                Column(modifier = Modifier.padding(Tokens.Spacing.Lg)) {
                    Text(
                        text = stringResource(R.string.bug_report_battle_title),
                        style = MaterialTheme.typography.titleMedium,
                        color = LoyThemeColors.TextPrimary,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    Text(
                        text = stringResource(R.string.bug_report_battle_desc),
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Md))
                    Button(
                        onClick = {
                            shareBattlePayload(
                                context = context,
                                payloadText = viewModel.battleFeedbackPayloadText(),
                            )
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(stringResource(R.string.bug_report_battle_share))
                    }
                }
            }
        }
    }
}

/**
 * 系统分享对战反馈载荷（ADR-337 §2.6：Android 走系统分享导出，不新增账号体系）。
 * 无可用分享目标时 Toast 提示，不静默失败。
 */
private fun shareBattlePayload(context: Context, payloadText: String) {
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_SUBJECT, context.getString(R.string.bug_report_battle_title))
        putExtra(Intent.EXTRA_TEXT, payloadText)
    }
    runCatching {
        context.startActivity(
            Intent.createChooser(intent, context.getString(R.string.bug_report_battle_chooser)),
        )
    }.onFailure {
        Toast.makeText(
            context,
            context.getString(R.string.bug_report_battle_share_failed),
            Toast.LENGTH_SHORT,
        ).show()
    }
}
