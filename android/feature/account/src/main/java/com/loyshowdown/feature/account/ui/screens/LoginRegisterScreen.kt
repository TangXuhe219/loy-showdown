package com.loyshowdown.feature.account.ui.screens

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Email
import androidx.compose.material.icons.filled.PersonAdd
import androidx.compose.material.icons.filled.PersonOutline
import androidx.compose.material.icons.filled.SportsEsports
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.account.R
import com.loyshowdown.feature.account.ui.components.AccountPasswordField
import com.loyshowdown.feature.account.viewmodel.ProfileViewModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * 登录/注册页 —— TabBar 切换两个表单（对齐 Flutter login_register_page）。
 *
 * 完全对齐（2026-08-22，用户确认「独立注册页不得以独立路由存在」）：
 * - 原独立 RegisterScreen + register 路由已移除，注册表单整合进本页
 * - AppBar 标题「账号」（对齐 Flutter AppBar title）+ 药丸 TabRow「登录/注册」
 *   （品牌色填充白字选中 / 透明黑字未选中，间距 12dp，文字 15sp，对齐 PartyHub 同款）
 * - 登录表单：sports_esports 图标 + 「欢迎回来」+ 邮箱/用户名 + 密码 +
 *   「忘记密码？」右对齐链接 + 「记住密码」勾选（加密存储预填，对齐 Flutter CheckboxListTile）+
 *   登录按钮 + 「还没有账号?去注册」（切换 Tab，非独立路由）
 * - 注册表单：person_add 图标 + 「创建账号」+ 用户名 + 密码 + 邮箱 +
 *   验证码行（6 位输入 + 「获取验证码」60s 倒计时，对齐 Flutter HarmonyCodeInputField/
 *   HarmonyCountdownButton）+ 协议勾选 + 注册按钮 + 「已有账号?去登录」（切换 Tab）
 * - 移除了 Android 独有的「确认密码」字段（Flutter 无此元素）
 *
 * 实际实现效果：登录成功按「记住密码」勾选态持久化/擦除凭据并返回上一页；
 * 注册先发验证码再提交（email_code 走服务端契约，先验证后建号）；错误经 SnackBar 提示。
 *
 * ✅ 符合 L1-003（UI 零业务，经 ProfileViewModel → AuthRepository）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LoginRegisterScreen(navController: NavController) {
    val viewModel: ProfileViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    // 登录 / 注册 Tab（0 = 登录，1 = 注册，对齐 Flutter TabController length=2）。
    var selectedTab by remember { mutableIntStateOf(0) }

    // 登录 / 注册两套表单各自的滚动状态（供公共「回到顶部」浮球 BackToTopFab 复用；
    // 提升到本层可让切换 Tab 后仍保留各自滚动位置）
    val loginScrollState = rememberScrollState()
    val registerScrollState = rememberScrollState()

    val snackbarHostState = remember { SnackbarHostState() }

    // 统一错误提示（对齐 Flutter AppMessage.show SnackBar 语义）。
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
                title = { Text(stringResource(R.string.login_title)) },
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
        floatingActionButton = {
            if (selectedTab == 0) {
                BackToTopFab(scrollState = loginScrollState)
            } else {
                BackToTopFab(scrollState = registerScrollState)
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // 药丸 TabRow（对齐 Flutter HarmonyTabBar：品牌色填充白字选中 / 透明黑字未选中）。
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .padding(horizontal = Tokens.Spacing.Lg),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val tabTitles = listOf(
                    stringResource(R.string.login_tab_login),
                    stringResource(R.string.login_tab_register),
                )
                tabTitles.forEachIndexed { index, title ->
                    val selected = selectedTab == index
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(Tokens.Radius.Full))
                            .background(
                                if (selected) LoyThemeColors.Primary else Color.Transparent,
                            )
                            .clickable { selectedTab = index }
                            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = title,
                            fontSize = Tokens.Text.TitleTabSize,
                            color = if (selected) Color.White else LoyThemeColors.TextSecondary,
                        )
                    }
                    if (index < 1) {
                        Spacer(Modifier.width(Tokens.Spacing.Md))
                    }
                }
            }

            when (selectedTab) {
                0 -> LoginForm(
                    viewModel = viewModel,
                    uiState = uiState,
                    scrollState = loginScrollState,
                    onGoRegister = { selectedTab = 1 },
                    onLoginSuccess = { navController.popBackStack() },
                    onForgotPassword = { navController.navigate("forgot_password") },
                )
                1 -> RegisterForm(
                    navController = navController,
                    viewModel = viewModel,
                    uiState = uiState,
                    snackbarHostState = snackbarHostState,
                    scrollState = registerScrollState,
                    onGoLogin = { selectedTab = 0 },
                    onRegisterSuccess = { navController.popBackStack() },
                )
            }
        }
    }
}

/** 登录表单（对齐 Flutter _buildLoginForm）。 */
@Composable
private fun LoginForm(
    viewModel: ProfileViewModel,
    uiState: ProfileViewModel.UiState,
    scrollState: ScrollState,
    onGoRegister: () -> Unit,
    onLoginSuccess: () -> Unit,
    onForgotPassword: () -> Unit,
) {
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    // 记住密码：进入页面时若有加密存储凭据则自动置 true 并预填（对齐 Flutter）。
    var rememberPassword by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        viewModel.clearError()
        val creds = viewModel.rememberedCredentials()
        if (creds != null) {
            username = creds.first
            password = creds.second
            rememberPassword = true
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(scrollState)
            .padding(horizontal = Tokens.Spacing.Xxl),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 顶部：品牌图标 + 欢迎标题（对齐 Flutter：Icons.sports_esports 64 + headlineSmall 居中）。
        Icon(
            Icons.Default.SportsEsports,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(64.dp),
        )

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        Text(
            text = stringResource(R.string.login_welcome_back),
            style = MaterialTheme.typography.headlineSmall,
        )

        Spacer(Modifier.height(Tokens.Spacing.Xxl))

        // 用户名/邮箱输入框（B54 W2：基座输入框；关自动纠错/首字母大写的口径原样保留）
        LoyTextField(
            value = username,
            onValueChange = { username = it },
            label = stringResource(R.string.login_email_username_label),
            placeholder = stringResource(R.string.login_email_username_placeholder),
            leadingIcon = { Icon(Icons.Default.PersonOutline, contentDescription = null) },
            singleLine = true,
            // 关闭自动纠错/首字母大写：邮箱被输入法改一个字符即 401（服务端按原串查账号），
            // 用户只看到「账号或密码错误」。大小写由服务端统一 lower 归一，此处只需不去改。
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Email,
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
            ),
            modifier = Modifier.fillMaxWidth(),
        )

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 密码输入框（pill 圆角 + 可见性开关，2026-10-31 登录 401 自查）。
        AccountPasswordField(
            value = password,
            onValueChange = { password = it },
            label = stringResource(R.string.login_password_label),
            modifier = Modifier.fillMaxWidth(),
        )

        // 忘记密码入口（对齐 Flutter：右对齐 TextButton → ForgotPasswordPage）。
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.End,
        ) {
            TextButton(onClick = onForgotPassword) {
                Text(stringResource(R.string.login_forgot_password), color = LoyThemeColors.Primary)
            }
        }

        // 记住密码勾选（对齐 Flutter CheckboxListTile leading：勾选后登录成功持久化凭据）。
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable { rememberPassword = !rememberPassword },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Checkbox(
                checked = rememberPassword,
                onCheckedChange = { rememberPassword = it },
            )
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = stringResource(R.string.login_remember_password),
                fontSize = Tokens.Text.BodySmallSize,
                color = LoyThemeColors.TextPrimary,
            )
        }

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 主按钮：pill 圆角 + 品牌色（对齐 Flutter FilledButton）。
        Button(
            onClick = {
                viewModel.login(
                    username.trim(),
                    password,
                    rememberPassword,
                ) { success -> if (success) onLoginSuccess() }
            },
            enabled = username.isNotBlank() && password.isNotBlank() && !uiState.isLoggingIn,
            shape = RoundedCornerShape(Tokens.Radius.Pill),
            colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp),
        ) {
            if (uiState.isLoggingIn) {
                CircularProgressIndicator(
                    modifier = Modifier.size(22.dp),
                    color = MaterialTheme.colorScheme.onPrimary,
                    strokeWidth = 2.dp,
                )
            } else {
                Text(stringResource(R.string.login_button))
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Md))

        // 注册入口（对齐 Flutter：切换 Tab 而非独立路由）。
        TextButton(
            onClick = onGoRegister,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(stringResource(R.string.login_go_register), color = LoyThemeColors.Primary)
        }

        Spacer(Modifier.height(Tokens.Spacing.Lg))
    }
}

/** 单项协议/政策同意行：checkbox + 文案槽位，整行可点切换。 */
@Composable
private fun ConsentRow(
    checked: Boolean,
    onToggle: () -> Unit,
    content: @Composable () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { onToggle() },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(
            checked = checked,
            onCheckedChange = { onToggle() },
        )
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        content()
    }
}

/** 注册表单（对齐 Flutter _buildRegisterForm，含邮箱验证码流程）。 */
@Composable
private fun RegisterForm(
    navController: NavController,
    viewModel: ProfileViewModel,
    uiState: ProfileViewModel.UiState,
    snackbarHostState: SnackbarHostState,
    scrollState: ScrollState,
    onGoLogin: () -> Unit,
    onRegisterSuccess: () -> Unit,
) {
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var emailCode by remember { mutableStateOf("") }
    // 合规单独同意（PIPL 15 / 工信部 App 合规）：用户协议与隐私政策分别勾选、分别同意。
    var agreeUserAgreement by remember { mutableStateOf(false) }
    var agreePrivacyPolicy by remember { mutableStateOf(false) }
    // 获取验证码 60s 倒计时（对齐 Flutter HarmonyCountdownButton）。
    var countdown by remember { mutableIntStateOf(0) }
    // 校验提示走 SnackBar（对齐 Flutter _showSnackBar）。
    val scope = rememberCoroutineScope()

    // ADR-010 S2：SnackBar 文案在 @Composable 作用域预取（scope.launch 内不可调 stringResource）。
    val registerEmailRequiredMsg = stringResource(R.string.register_email_required)
    val registerCodeSentMsg = stringResource(R.string.register_code_sent)
    val registerErrUsernameLengthMsg = stringResource(R.string.register_err_username_length)
    val registerErrPasswordLengthMsg = stringResource(R.string.register_err_password_length)
    val registerErrEmailRequiredMsg = stringResource(R.string.register_err_email_required)
    val registerErrAgreeAgreementMsg = stringResource(R.string.register_err_agree_agreement)
    val registerErrAgreePrivacyMsg = stringResource(R.string.register_err_agree_privacy)
    val registerErrCodeLengthMsg = stringResource(R.string.register_err_code_length)

    LaunchedEffect(countdown) {
        if (countdown > 0) {
            delay(1000)
            countdown--
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(scrollState)
            .padding(horizontal = Tokens.Spacing.Xxl),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 顶部：品牌图标 + 注册标题（对齐 Flutter：Icons.person_add_outlined 64 + headlineSmall 居中）。
        Icon(
            Icons.Default.PersonAdd,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(64.dp),
        )

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        Text(
            text = stringResource(R.string.register_heading),
            style = MaterialTheme.typography.headlineSmall,
        )

        Spacer(Modifier.height(Tokens.Spacing.Xxl))

        // 用户名输入框（B54 W2：基座输入框；3-20 位提交前校验不变）。
        LoyTextField(
            value = username,
            onValueChange = { username = it },
            label = stringResource(R.string.register_username_label),
            placeholder = stringResource(R.string.register_username_placeholder),
            leadingIcon = { Icon(Icons.Default.PersonOutline, contentDescription = null) },
            singleLine = true,
            // 用户名是登录标识，输入法改写一个字符即永久登录不上（服务端按原串查）。
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Text,
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
            ),
            modifier = Modifier.fillMaxWidth(),
        )

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 密码输入框（对齐 Flutter validator：至少 6 位，提交前校验；带可见性开关）。
        AccountPasswordField(
            value = password,
            onValueChange = { password = it },
            label = stringResource(R.string.register_password_label),
            placeholder = stringResource(R.string.register_password_placeholder),
            modifier = Modifier.fillMaxWidth(),
        )

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 邮箱输入框（B54 W2：基座输入框）。
        LoyTextField(
            value = email,
            onValueChange = { email = it },
            label = stringResource(R.string.register_email_label),
            placeholder = stringResource(R.string.register_email_placeholder),
            leadingIcon = { Icon(Icons.Default.Email, contentDescription = null) },
            singleLine = true,
            // 同上：邮箱是登录标识，禁止输入法改写（大小写由服务端 lower 归一）。
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Email,
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
            ),
            modifier = Modifier.fillMaxWidth(),
        )

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 验证码行：6 位验证码输入（左）+ 获取验证码倒计时按钮（右）。
        // 对齐 Flutter：先发送验证码到邮箱，注册提交时服务端校验（先验证后注册）。
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            LoyTextField(
                value = emailCode,
                onValueChange = {
                    // 仅允许数字且最多 6 位（对齐 Flutter HarmonyCodeInputField 6 位语义）。
                    emailCode = it.filter(Char::isDigit).take(6)
                },
                label = stringResource(R.string.register_email_code_label),
                placeholder = stringResource(R.string.register_email_code_placeholder),
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(Tokens.Spacing.Md))
            Button(
                onClick = {
                    if (email.isBlank()) {
                        // 对齐 Flutter _handleSendRegisterCode：邮箱为空直接提示，不启动倒计时。
                        scope.launch { snackbarHostState.showSnackbar(registerEmailRequiredMsg) }
                        return@Button
                    }
                    viewModel.sendRegisterCode(email.trim()) { success ->
                        if (success) {
                            // 对齐 Flutter：发送成功先弹 SnackBar 提示有效期，再启动 60s 倒计时。
                            scope.launch {
                                snackbarHostState.showSnackbar(registerCodeSentMsg)
                            }
                            countdown = 60
                        }
                    }
                },
                enabled = countdown == 0 && email.isNotBlank() && !uiState.isLoggingIn,
                shape = RoundedCornerShape(Tokens.Radius.Pill),
                colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
                modifier = Modifier.height(56.dp),
            ) {
                Text(if (countdown > 0) "${countdown}s" else stringResource(R.string.register_get_code))
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 用户协议 / 隐私政策分别单独同意（对齐 Flutter「我已阅读并同意…」拆分为单项）。
        // 合规说明：PIPL 15 要求对不同类型的"同意"分别授予与撤回，故拆为两个独立 checkbox。
        // 文档名可点击跳转对应法律文档页（migration035 法务同意留痕配套）：
        // - 《用户协议》/legal/agreement（合同性质，纯文档查看）；
        // - 《隐私政策》/legal/privacy（可撤回的个人信息处理同意）。
        ConsentRow(
            checked = agreeUserAgreement,
            onToggle = { agreeUserAgreement = !agreeUserAgreement },
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = stringResource(R.string.register_consent_prefix),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
                Text(
                    text = stringResource(R.string.register_agreement),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.Primary,
                    modifier = Modifier.clickable { navController.navigate("legal/agreement") },
                )
            }
        }
        ConsentRow(
            checked = agreePrivacyPolicy,
            onToggle = { agreePrivacyPolicy = !agreePrivacyPolicy },
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = stringResource(R.string.register_consent_prefix),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
                Text(
                    text = stringResource(R.string.register_privacy_policy),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.Primary,
                    modifier = Modifier.clickable { navController.navigate("legal/privacy") },
                )
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Lg))

        // 主按钮：pill 圆角 + 品牌色 + 全宽 48dp（对齐 Flutter FilledButton）。
        // 始终可点（loading 除外），点击后按 Flutter validator 顺序校验并 SnackBar 提示。
        Button(
            onClick = {
                val trimmedUsername = username.trim()
                val trimmedEmail = email.trim()
                scope.launch {
                    when {
                        trimmedUsername.length !in 3..20 ->
                            snackbarHostState.showSnackbar(registerErrUsernameLengthMsg)
                        password.length < 6 ->
                            snackbarHostState.showSnackbar(registerErrPasswordLengthMsg)
                        trimmedEmail.isBlank() ->
                            snackbarHostState.showSnackbar(registerErrEmailRequiredMsg)
                        !agreeUserAgreement ->
                            snackbarHostState.showSnackbar(registerErrAgreeAgreementMsg)
                        !agreePrivacyPolicy ->
                            snackbarHostState.showSnackbar(registerErrAgreePrivacyMsg)
                        emailCode.length != 6 ->
                            snackbarHostState.showSnackbar(registerErrCodeLengthMsg)
                        else -> viewModel.register(
                            email = trimmedEmail,
                            username = trimmedUsername,
                            password = password,
                            emailCode = emailCode,
                            privacyConsent = agreePrivacyPolicy, // ADR-027：单独勾选《隐私政策》才可注册
                            userAgreementConsent = agreeUserAgreement, // migration035：单独勾选《用户协议》
                        ) { success -> if (success) onRegisterSuccess() }
                    }
                }
            },
            shape = RoundedCornerShape(Tokens.Radius.Pill),
            colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
            modifier = Modifier
                .fillMaxWidth()
                .height(48.dp),
            enabled = !uiState.isLoggingIn,
        ) {
            if (uiState.isLoggingIn) {
                CircularProgressIndicator(
                    modifier = Modifier.size(22.dp),
                    strokeWidth = 2.dp,
                    color = MaterialTheme.colorScheme.onPrimary,
                )
            } else {
                Text(stringResource(R.string.register_button), fontWeight = FontWeight.Bold)
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Md))

        // 登录入口（对齐 Flutter：切换 Tab 而非独立路由）。
        TextButton(
            onClick = onGoLogin,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(stringResource(R.string.register_go_login), color = LoyThemeColors.Primary)
        }

        Spacer(Modifier.height(Tokens.Spacing.Lg))
    }
}
