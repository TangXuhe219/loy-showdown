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
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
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
 * 邮箱绑定页 —— 绑定/更换邮箱。
 *
 * 功能：
 * 1. 当前已绑定邮箱展示 + "更换" 入口
 * 2. 邮箱输入框（OutlinedTextField）
 * 3. 验证码输入框 + "获取验证码" 按钮（60s 倒计时，purpose 按绑定态传 bind/change）
 * 4. 换绑模式：当前密码输入框（对齐 Flutter：换绑需验证当前密码）
 * 5. "绑定" 按钮（未绑定 → /auth/email/bind；已绑定 → /auth/email/change）
 * 6. 绑定成功后 pop 页面 + Snackbar 提示 + 刷新账号信息
 * 7. 发送验证码错误 / 提交错误行内展示（对齐 Flutter sendCodeError / submitError）
 *
 * 视觉对齐（2026-08-23，对齐 Flutter email_bind_page.dart）：
 * - 顶部说明卡片 _IntroCard（primary 8% 底 + 12dp 圆角 + info 图标 20dp 品牌色 + 标题 15sp + 说明 13sp 次文字）
 * - 已绑定邮箱卡片 _CurrentEmailCard（二级灰底 + 12dp 圆角 + email 图标 20dp + 「当前邮箱」标签 + 邮箱）
 * - 输入框带 prefixIcon（邮箱 email，对齐 Flutter InputDecoration.prefixIcon）
 * - 获取验证码按钮品牌色 pill（对齐 Flutter HarmonyCountdownButton 胶囊）
 * - 主按钮「确认绑定/确认换绑」品牌色 pill（对齐 Flutter HarmonyPillButton）
 *
 * ✅ 符合 L1-003（UI 零业务）
 * ✅ 符合 L1-007（令牌化 UI）
 * ✅ 符合 L2-007（StateFlow 单向数据流）
 * ✅ 符合 L2-017（suspend + IO）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EmailBindScreen(
    navController: NavController,
    viewModel: AccountViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val emailBindState = uiState.emailBindState

    // 页面滚动状态（供公共「回到顶部」浮球 BackToTopFab 复用）
    val scrollState = rememberScrollState()

    // ── 局部 UI 状态（纯输入，不涉及业务逻辑） ──
    var email by remember { mutableStateOf("") }
    var currentPassword by remember { mutableStateOf("") }
    var verificationCode by remember { mutableStateOf("") }
    var showChangeMode by remember { mutableStateOf(false) }

    val snackbarHostState = remember { SnackbarHostState() }

    // 进入页面时刷新账号信息（获取当前绑定邮箱，自动判断 bind/change 模式）。
    LaunchedEffect(Unit) {
        viewModel.refreshAccountInfo()
    }

    // 已绑定 = 换绑模式（对齐 Flutter：mode 由账号状态自动确定 bind/change）。
    val isBound = emailBindState.isBound

    // 绑定/换绑成功后：SnackBar 提示 + pop 返回上一页。
    LaunchedEffect(emailBindState.bindCompleted) {
        if (emailBindState.bindCompleted) {
            uiState.successMessage?.let { message ->
                snackbarHostState.showSnackbar(message)
            }
            viewModel.clearSuccessMessage()
            navController.popBackStack()
        }
    }

    // 监听 ViewModel 的错误消息，弹出 Snackbar（仅处理非行内错误）
    LaunchedEffect(uiState.error) {
        uiState.error?.let { message ->
            snackbarHostState.showSnackbar(message)
            viewModel.clearError()
        }
    }

    // 绑定成功后重置本地表单（仅查看态 / 已换绑成功时）
    LaunchedEffect(emailBindState.isBound) {
        if (emailBindState.isBound && !emailBindState.bindCompleted) {
            showChangeMode = false
            email = ""
            currentPassword = ""
            verificationCode = ""
        }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            HarmonyTopBar(
                title = { Text(if (isBound) stringResource(R.string.email_bind_title_change) else stringResource(R.string.email_bind_title_bind)) },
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
            // ── 顶部说明卡片（对齐 Flutter email_bind_page._IntroCard）──
            EmailBindIntroCard(isChange = isBound)

            Spacer(Modifier.height(Tokens.Spacing.Xl))

            // ── 当前已绑定邮箱卡片（对齐 Flutter _CurrentEmailCard）──
            // 未绑定 / 已绑定两种状态均可能展示：绑定态展示表单，仅查看态展示卡片 + 「更换」入口。
            if (isBound) {
                CurrentEmailCard(
                    currentEmail = emailBindState.currentEmail,
                    showChangeAction = !showChangeMode,
                    onChange = { showChangeMode = true },
                )
                Spacer(Modifier.height(Tokens.Spacing.Lg))
            }

            // ── 表单区：绑定模式（未绑定）或换绑模式（点击「更换」后）展示 ──
            if (!isBound || showChangeMode) {
                // ── 邮箱输入（B54 W2：基座输入框；label 绑定=邮箱 / 换绑=新邮箱）──
                LoyTextField(
                    value = email,
                    onValueChange = {
                        email = it
                        // 修改邮箱后清空发送验证码错误（对齐 Flutter updateEmail 清错）。
                        viewModel.clearEmailBindSendCodeError()
                    },
                    label = if (isBound) stringResource(R.string.email_bind_new_email_label)
                    else stringResource(R.string.email_bind_email_label),
                    placeholder = stringResource(R.string.email_bind_email_placeholder),
                    singleLine = true,
                    leadingIcon = { Icon(Icons.Default.Email, contentDescription = null) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                    modifier = Modifier.fillMaxWidth(),
                )

                Spacer(Modifier.height(Tokens.Spacing.Lg))

                // ── 换绑模式：当前密码（B54 W2：收编 AccountPasswordField，自带可见性开关）──
                if (isBound) {
                    AccountPasswordField(
                        value = currentPassword,
                        onValueChange = { currentPassword = it },
                        label = stringResource(R.string.email_bind_current_password_label),
                        placeholder = stringResource(R.string.email_bind_current_password_placeholder),
                        modifier = Modifier.fillMaxWidth(),
                    )

                    Spacer(Modifier.height(Tokens.Spacing.Lg))
                }

                // ── 验证码输入 + 获取按钮（品牌色 pill，对齐 Flutter HarmonyCountdownButton）──
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    LoyTextField(
                        value = verificationCode,
                        onValueChange = { verificationCode = it },
                        label = stringResource(R.string.email_bind_code_label),
                        placeholder = stringResource(R.string.email_bind_code_placeholder),
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.weight(1f),
                    )

                    Button(
                        onClick = {
                            // purpose 按绑定态：已绑定 → change（换绑），未绑定 → bind。
                            viewModel.sendEmailVerificationCode(
                                email.trim(),
                                if (isBound) "change" else "bind",
                            )
                        },
                        enabled = email.isNotBlank() && emailBindState.countdown == 0,
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                        colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                        contentPadding = PaddingValues(horizontal = Tokens.Spacing.Md),
                        modifier = Modifier.height(56.dp),
                    ) {
                        if (emailBindState.countdown > 0) {
                            Text(
                                "${emailBindState.countdown}s",
                                color = MaterialTheme.colorScheme.onPrimary,
                            )
                        } else {
                            Text(stringResource(R.string.email_bind_send_code), color = MaterialTheme.colorScheme.onPrimary)
                        }
                    }
                }

                // ── 发送验证码错误（行内展示，对齐 Flutter sendCodeError）──
                emailBindState.sendCodeError?.let { error ->
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    InlineErrorText(message = error)
                }

                Spacer(Modifier.height(Tokens.Spacing.Xl))

                // ── 绑定按钮（品牌色 pill，对齐 Flutter HarmonyPillButton）──
                Button(
                    onClick = {
                        viewModel.bindEmail(email.trim(), verificationCode.trim(), currentPassword)
                    },
                    enabled = email.isNotBlank() && verificationCode.isNotBlank() &&
                        (!isBound || currentPassword.isNotBlank()) &&
                        !emailBindState.isBinding,
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(52.dp),
                ) {
                    if (emailBindState.isBinding) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(22.dp),
                            strokeWidth = 2.dp,
                            color = MaterialTheme.colorScheme.onPrimary,
                        )
                    } else {
                        Text(if (isBound) stringResource(R.string.email_bind_confirm_change) else stringResource(R.string.email_bind_confirm_bind), fontWeight = FontWeight.Bold)
                    }
                }

                // ── 提交错误（行内展示，对齐 Flutter submitError）──
                emailBindState.submitError?.let { error ->
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    InlineErrorText(message = error)
                }
            }
        }
    }
}

/**
 * 顶部说明卡片（对齐 Flutter email_bind_page._IntroCard：
 * primary 8% 底 + 12dp 圆角 + info 图标 20dp 品牌色 + 标题 15sp + 说明 13sp 次文字）。
 */
@Composable
private fun EmailBindIntroCard(isChange: Boolean) {
    val title = if (isChange) stringResource(R.string.email_bind_title_change) else stringResource(R.string.email_bind_title_bind)
    val body = if (isChange) {
        stringResource(R.string.email_bind_intro_body_change)
    } else {
        stringResource(R.string.email_bind_intro_body_bind)
    }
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
                text = title,
                style = MaterialTheme.typography.titleMedium,
                fontSize = Tokens.Text.TitleTabSize,
                color = LoyThemeColors.TextPrimary,
            )
            Text(
                text = body,
                style = MaterialTheme.typography.bodyMedium,
                fontSize = Tokens.Text.BodySecondarySize,
                color = LoyThemeColors.TextSecondary,
            )
        }
    }
}

/**
 * 当前已绑定邮箱卡片（对齐 Flutter email_bind_page._CurrentEmailCard：
 * 二级灰底 + 12dp 圆角 + email 图标 20dp + 「当前邮箱」标签 + 邮箱）。
 *
 * [showChangeAction] 为 true 时（仅查看态）展示「更换」入口 —— Android 由本页进入换绑模式，
 * Flutter 从资料页直接以 change 模式进入，无此入口。
 */
@Composable
private fun CurrentEmailCard(
    currentEmail: String,
    showChangeAction: Boolean,
    onChange: () -> Unit,
) {
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        color = LoyThemeColors.SurfaceSecondary,
    ) {
        Row(
            modifier = Modifier.padding(Tokens.Spacing.Md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = Icons.Default.Email,
                contentDescription = null,
                tint = LoyThemeColors.TextSecondary,
                modifier = Modifier.size(20.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.Center,
            ) {
                Text(
                    text = stringResource(R.string.email_bind_current_email_label),
                    style = MaterialTheme.typography.labelLarge,
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Text(
                    text = currentEmail.ifEmpty { stringResource(R.string.email_bind_not_set) },
                    style = MaterialTheme.typography.titleSmall,
                    fontSize = Tokens.Text.BodySmallSize,
                    color = LoyThemeColors.TextPrimary,
                )
            }
            if (showChangeAction) {
                TextButton(onClick = onChange) {
                    Text(stringResource(R.string.email_bind_change), color = LoyThemeColors.Primary)
                }
            }
        }
    }
}
