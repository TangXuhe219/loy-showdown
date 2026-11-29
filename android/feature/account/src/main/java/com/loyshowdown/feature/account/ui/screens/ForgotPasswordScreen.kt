package com.loyshowdown.feature.account.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Email
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.feature.account.R
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.account.viewmodel.AccountViewModel
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.feature.account.ui.components.AccountPasswordField
import com.loyshowdown.feature.account.ui.components.InlineErrorText

/**
 * 忘记密码页 —— 邮箱验证码重置密码。
 *
 * 实际实现效果：输入邮箱 → 获取验证码（60s 倒计时）→ 输入新密码 + 确认密码
 * → 点击「重置密码」调用 ViewModel 重置密码，成功后返回上一页。
 *
 * 视觉对齐（2026-08-22，对齐 Flutter forgot_password_page.dart）：
 * - 顶部说明卡片 _IntroCard（primary 8% 底 + 12dp 圆角 + info 图标 20dp 品牌色 +
 *   「通过邮箱重置密码」+ 说明文案）
 * - 输入框带 prefixIcon（邮箱 email / 密码 lock，对齐 Flutter InputDecoration.prefixIcon）
 * - 获取验证码按钮品牌色 pill（对齐 Flutter HarmonyCountdownButton 胶囊）
 * - 主按钮「重置密码」品牌色 pill（对齐 Flutter HarmonyPillButton）
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ForgotPasswordScreen(
    navController: NavController,
    viewModel: AccountViewModel = hiltViewModel(),
) {
    var email by remember { mutableStateOf("") }
    var verificationCode by remember { mutableStateOf("") }
    var newPassword by remember { mutableStateOf("") }
    var confirmPassword by remember { mutableStateOf("") }
    // 可见性开关已收编进 AccountPasswordField（各自的独立状态，互不影响）

    // 页面滚动状态（供公共「回到顶部」浮球 BackToTopFab 复用）
    val scrollState = rememberScrollState()

    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    val context = androidx.compose.ui.platform.LocalContext.current

    // 监听重置成功 → 显示 Snackbar 并返回上一页
    LaunchedEffect(uiState.forgotPasswordState.isReset) {
        if (uiState.forgotPasswordState.isReset) {
            snackbarHostState.showSnackbar(context.getString(R.string.forgot_reset_success))
            navController.popBackStack()
        }
    }

    // 监听错误提示
    LaunchedEffect(uiState.error) {
        uiState.error?.let {
            snackbarHostState.showSnackbar(it)
            viewModel.clearError()
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            HarmonyTopBar(
                title = { Text(stringResource(R.string.forgot_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(scrollState = scrollState) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(scrollState)
                .padding(Tokens.Spacing.Lg),
        ) {
            // ── 顶部说明卡片（对齐 Flutter forgot_password_page._IntroCard）──
            IntroCard()

            Spacer(Modifier.height(Tokens.Spacing.Xl))

            // ── 邮箱输入（对齐 Flutter：label + hint + prefixIcon email_outlined）──
            // ── 邮箱 + 验证码（B54 W2：基座输入框，40dp / 令牌描边）──
            LoyTextField(
                value = email,
                onValueChange = { email = it },
                label = stringResource(R.string.forgot_email_label),
                placeholder = stringResource(R.string.forgot_email_placeholder),
                singleLine = true,
                leadingIcon = { Icon(Icons.Default.Email, contentDescription = null) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                modifier = Modifier.fillMaxWidth(),
            )

            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 验证码输入 + 获取验证码按钮（品牌色 pill）──
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth(),
            ) {
                LoyTextField(
                    value = verificationCode,
                    onValueChange = { verificationCode = it },
                    label = stringResource(R.string.forgot_code_label),
                    placeholder = stringResource(R.string.forgot_code_placeholder),
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Button(
                    onClick = {
                        if (email.isNotBlank()) {
                            viewModel.sendResetCode(email)
                        }
                    },
                    enabled = email.isNotBlank() && uiState.forgotPasswordState.countdown == 0,
                    // 对齐 Flutter HarmonyCountdownButton：胶囊按钮
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = LoyThemeColors.Primary,
                    ),
                    contentPadding = PaddingValues(horizontal = Tokens.Spacing.Md),
                    modifier = Modifier.height(56.dp),
                ) {
                    if (uiState.forgotPasswordState.countdown > 0) {
                        Text("${uiState.forgotPasswordState.countdown}s")
                    } else {
                        Text(stringResource(R.string.forgot_send_code))
                    }
                }
            }

            // ── 发送验证码错误（行内展示，对齐 Flutter sendCodeError，如每日上限）──
            uiState.forgotPasswordState.sendCodeError?.let { error ->
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                InlineErrorText(message = error)
            }

            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 新密码 / 确认密码（B54 W2：收编账号域共用 AccountPasswordField，
            //    不再本屏自写第三份「锁图标 + 眼睛开关」；视觉统一 40dp / Ctrl 圆角）──
            AccountPasswordField(
                value = newPassword,
                onValueChange = { newPassword = it },
                label = stringResource(R.string.forgot_new_password_label),
                placeholder = stringResource(R.string.forgot_new_password_placeholder),
                modifier = Modifier.fillMaxWidth(),
            )

            Spacer(Modifier.height(Tokens.Spacing.Lg))

            AccountPasswordField(
                value = confirmPassword,
                onValueChange = { confirmPassword = it },
                label = stringResource(R.string.forgot_confirm_password_label),
                placeholder = stringResource(R.string.forgot_confirm_password_placeholder),
                modifier = Modifier.fillMaxWidth(),
            )

            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 重置密码按钮（品牌色 pill，对齐 Flutter HarmonyPillButton）──
            Button(
                onClick = {
                    viewModel.resetPassword(email, verificationCode, newPassword)
                },
                enabled = email.isNotBlank() && verificationCode.isNotBlank() &&
                    newPassword.isNotBlank() && newPassword == confirmPassword &&
                    !uiState.forgotPasswordState.isResetting,
                shape = RoundedCornerShape(Tokens.Radius.Pill),
                colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(52.dp),
            ) {
                if (uiState.forgotPasswordState.isResetting) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(22.dp),
                        color = MaterialTheme.colorScheme.onPrimary,
                        strokeWidth = 2.dp,
                    )
                } else {
                    Text(stringResource(R.string.forgot_reset_button))
                }
            }

            // ── 提交错误（行内展示，对齐 Flutter submitError）──
            uiState.forgotPasswordState.submitError?.let { error ->
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                InlineErrorText(message = error)
            }
        }
    }
}

/**
 * 顶部说明卡片（对齐 Flutter forgot_password_page._IntroCard：
 * primary 8% 底 + 12dp 圆角 + info 图标 20dp 品牌色 + 标题 15sp + 说明 13sp 次文字）。
 */
@Composable
private fun IntroCard() {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(
                MaterialTheme.colorScheme.primary.copy(alpha = 0.08f),
                RoundedCornerShape(Tokens.Radius.Lg),
            )
            .padding(Tokens.Spacing.Lg),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(
            imageVector = Icons.Default.Info,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(20.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            Text(
                text = stringResource(R.string.forgot_intro_title),
                style = MaterialTheme.typography.titleMedium,
                fontSize = Tokens.Text.TitleTabSize,
                color = LoyThemeColors.TextPrimary,
            )
            Text(
                text = stringResource(R.string.forgot_intro_body),
                style = MaterialTheme.typography.bodyMedium,
                fontSize = Tokens.Text.BodySecondarySize,
                color = LoyThemeColors.TextSecondary,
            )
        }
    }
}
