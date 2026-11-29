package com.loyshowdown.feature.battleui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import kotlinx.coroutines.delay

/**
 * AI 匹配页（人人匹配 UI 集 · B2-Android 收敛，ADR-053 AD-2/AD-3）。
 *
 * 形态 = 共用 [BattleMatchmaking]（无页级标题——原「AI 匹配」顶栏已下线；
 * 雷达 accent 橙 + 状态文案 + 已等待 + 取消 + AI 提示条）。
 * 本页只保留链路：随机 2-4s 后生成 AI 队伍 → 跳转对战页首发确认
 * （popUpTo 替换匹配页，对齐 Flutter pushReplacement）。
 * P0-5 难度自适应 aiGrade / P1-21 aiSource 透传保持不变。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L2-011（共用组件 + 模式参数）、ADR-053 AD-3
 */
@Composable
fun AiBattleMatchmakingScreen(
    navController: NavController,
    teamId: String?,
    /** AI 对局来源（P1-21）：fallback = 在线匹配超时回退，透传对战页落库 ai_source。 */
    aiSource: String? = null,
    viewModel: AiMatchmakingViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    // 匹配计时：随机 2-4 秒（对齐 Flutter _fakeMatch 随机等待），结束后生成 AI 队伍。
    LaunchedEffect(Unit) {
        val waitMs = (2000L..4000L).random()
        delay(waitMs)
        viewModel.generateAiTeam()
    }

    // AI 队伍生成完成 → 跳转对战页首发确认。
    // P0-5：aiGrade 由 ViewModel 按「设备核数基准档 + pvp_ai 胜率升降档」计算；
    // P1-21：aiSource 透传（fallback/explicit），对战页按 v69 训练口径落库/上传。
    LaunchedEffect(uiState.aiTeamUids) {
        val uids = uiState.aiTeamUids ?: return@LaunchedEffect
        val aiTeamArg = uids.joinToString(",")
        val aiSourceArg = aiSource?.let { "&aiSource=$it" } ?: ""
        navController.navigate("battle?teamId=$teamId&aiGrade=${uiState.aiGrade}&aiTeam=$aiTeamArg$aiSourceArg") {
            popUpTo("ai_battle_matchmaking") { inclusive = true }
        }
    }

    Scaffold(
        // USS 统一标识（B3 走查定位）：对齐 Flutter ai_battle_matchmaking_page。
        modifier = Modifier.semantics { testTag = "scaffold_ai_battle_matchmaking" },
    ) { padding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // B4-1 资格门未过：不展示匹配动画，改五态错误面板（对齐 Web 错误卡 + auto-jump 停摆）。
            val permError = uiState.permissionErrorCode
            if (permError != null) {
                AiPermissionErrorPanel(
                    errorCode = permError,
                    detail = uiState.permissionDetail,
                    onRetry = { viewModel.generateAiTeam() },
                    onGoLogin = { navController.navigate("login") },
                    modifier = Modifier.align(Alignment.Center),
                )
            } else {
                BattleMatchmaking(
                    mode = BattleMatchmakingMode.Ai,
                    onCancel = { navController.popBackStack() },
                    modifier = Modifier.align(Alignment.Center),
                )
            }
        }
    }
}

/**
 * 资格门错误面板（B4-1 五态对齐 Web AiBattleMatchmakingPage 错误卡）。
 *
 * 实际实现效果：需登录/会话过期 → 对应文案 +「去登录」（跳登录页）；
 * 无资格/校验失败/网络 → 对应文案 +「重试」（重跑 generateAiTeam 过门）。
 */
@Composable
private fun AiPermissionErrorPanel(
    errorCode: String,
    detail: String?,
    onRetry: () -> Unit,
    onGoLogin: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val loginRelated = errorCode == "login_required" || errorCode == "session_expired"
    val message = when (errorCode) {
        "login_required" -> stringResource(R.string.ai_perm_login)
        "session_expired" -> stringResource(R.string.ai_perm_session_expired)
        "denied" -> stringResource(R.string.ai_perm_denied)
        "check_failed" -> stringResource(R.string.ai_perm_check_failed, detail ?: "HTTP error")
        else -> stringResource(R.string.ai_perm_network)
    }
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Xl),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(
            imageVector = Icons.Outlined.ErrorOutline,
            contentDescription = null,
            tint = LoyThemeColors.Error,
            modifier = Modifier.size(40.dp),
        )
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Text(
            text = message,
            style = MaterialTheme.typography.bodyMedium,
            color = LoyThemeColors.TextSecondary,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(Tokens.Spacing.Lg))
        Button(onClick = if (loginRelated) onGoLogin else onRetry) {
            Text(stringResource(if (loginRelated) R.string.ai_perm_go_login else R.string.ai_perm_retry))
        }
    }
}
