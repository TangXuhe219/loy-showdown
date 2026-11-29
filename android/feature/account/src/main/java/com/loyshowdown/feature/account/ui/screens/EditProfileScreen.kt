package com.loyshowdown.feature.account.ui.screens

import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CameraAlt
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.loyshowdown.feature.account.R
import androidx.navigation.NavController
import coil.compose.AsyncImage
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.rememberAvatarImageModel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.account.viewmodel.AccountViewModel
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow

private val AvatarLetterSize = 36.sp // 展示字形：头像首字母（Flutter CircleAvatar parity 36sp bold）

/** 用户名最大长度（对齐 Flutter _kUsernameMaxLength）。 */
private const val UsernameMaxLength = 20

/** 签名最大长度（对齐 Flutter _kSignatureMaxLength）。 */
private const val SignatureMaxLength = 100

/**
 * 用户名格式校验（对齐 Flutter _kUsernameRegex，与服务端注册规则一致：
 * 3-20 位字母/数字/下划线/中文）。
 */
private val UsernameRegex = Regex("""^[\w\u4e00-\u9fa5]{3,20}$""")

/**
 * 编辑资料页 —— 修改头像、用户名、简介、隐私设置。
 *
 * 视觉复刻（2026-08-22 / 2026-09-01 隐私设置接线，对齐 Flutter edit_profile_page）：
 * - AppBar 右上角「保存」TextButton（loading 时显示进度圈，对齐 Flutter actions）
 * - 头像：96dp 圆形（品牌色 15% 底 + 首字母/头像图）+ 右下角相机徽标 28dp
 *   + 下方「点击更换头像」弱灰文案（对齐 Flutter _buildAvatarSection）
 * - 用户名区：SectionTitle + HarmonyUtilityCard（无边框输入 + 规则说明弱灰）
 * - 签名区：SectionTitle + HarmonyUtilityCard（无边框多行输入 + 字数统计右对齐）
 * - 隐私设置区（2026-09-01；2026-09-20 增匿名参与开关 DBT-PROTO-010）：粉丝/关注列表可见 Switch
 *   + 匿名参与 Switch + 主页可见性 SegmentedButton，
 *   保存时随 PATCH /social/profiles/me 提交（对齐 Flutter _buildPrivacySection / _handleSave；
 *   匿名开关仅变更时随 PATCH 提交，未变更省略该键）
 * - 输入卡片：白底 16dp 圆角 + 右下中性阴影 0x1A000000，0 elevation（HarmonyUtilityCard 模式）
 *
 * 保存链路（2026-09-16 对齐 Flutter _handleSave await 语义）：
 * - 用户名变更时正则校验（^[\w\u4e00-\u9fa5]{3,20}$，与服务端注册一致），
 *   行内错误展示、输入即清错；
 * - 无变更且未选头像 → 「资料无变更」提示；仅选头像 → 独立上传不停留；
 * - await 保存结果：成功才 pop，失败 Toast 错误并停留本页。
 *
 * 功能保留：头像相册选择（GetContent）、用户名/简介/隐私编辑与保存（AccountViewModel）。
 * 注：邮箱输入框已移除（Flutter 基准页无邮箱字段，且原保存逻辑不提交 email）。
 *
 * ✅ 符合 L1-003（UI 零业务，仅表单渲染与本地状态）
 * ✅ 符合 L1-007（令牌化 UI）
 * ✅ 符合 L2-005~008（Compose 编码规范）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EditProfileScreen(
    navController: NavController,
    viewModel: AccountViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    // 页面滚动状态（供公共「回到顶部」浮球 BackToTopFab 复用）
    val scrollState = rememberScrollState()

    // ── 表单本地状态（初始化时从 ViewModel 预填充） ──
    var username by remember { mutableStateOf("") }
    var bio by remember { mutableStateOf("") }
    // 隐私设置（对齐 Flutter edit_profile_page _followersListVisible/_followingListVisible/_profileVisible；
    // isAnonymous 为 DBT-PROTO-010 匿名参与开关）。
    var followersVisible by remember { mutableStateOf(true) }
    var followingVisible by remember { mutableStateOf(true) }
    var profileVisible by remember { mutableStateOf("public") }
    var isAnonymous by remember { mutableStateOf(false) }
    var isInitialized by remember { mutableStateOf(false) }

    // 初始值快照（对齐 Flutter _handleSave：与当前值对比，仅提交有变更的字段；
    // 无变更时提示「资料无变更」）。
    var initialUsername by remember { mutableStateOf("") }
    var initialBio by remember { mutableStateOf("") }
    var initialFollowersVisible by remember { mutableStateOf(true) }
    var initialFollowingVisible by remember { mutableStateOf(true) }
    var initialProfileVisible by remember { mutableStateOf("public") }
    var initialIsAnonymous by remember { mutableStateOf(false) }

    // 用户名格式校验行内错误（非空时输入框下方展示；输入变化时清除，
    // 对齐 Flutter _usernameError / onChanged 清错）。
    var usernameError by remember { mutableStateOf<String?>(null) }

    // 本地选中的新头像 Uri（系统相册选择，保存时上传 POST /social/profiles/me/avatar）
    var selectedAvatarUri by remember { mutableStateOf<android.net.Uri?>(null) }

    // 相册头像选择器（GetContent，无需存储权限）
    val avatarPicker = rememberLauncherForActivityResult(
        ActivityResultContracts.GetContent(),
    ) { uri ->
        selectedAvatarUri = uri
    }

    // 加载资料
    LaunchedEffect(Unit) {
        viewModel.loadProfile()
    }

    // 资料加载完成后预填充表单（仅一次）
    LaunchedEffect(uiState.profile) {
        if (!isInitialized) {
            username = uiState.profile.username
            bio = uiState.profile.bio
            followersVisible = uiState.profile.followersListVisible
            followingVisible = uiState.profile.followingListVisible
            profileVisible = uiState.profile.profileVisible
            isAnonymous = uiState.profile.isAnonymous
            initialUsername = uiState.profile.username
            initialBio = uiState.profile.bio
            initialFollowersVisible = uiState.profile.followersListVisible
            initialFollowingVisible = uiState.profile.followingListVisible
            initialProfileVisible = uiState.profile.profileVisible
            initialIsAnonymous = uiState.profile.isAnonymous
            isInitialized = true
        }
    }

    // 保存/头像上传失败提示（对齐 Flutter ProfileError → AppMessage：await 失败
    // 弹错并停留本页；成功经 onResult pop，不额外提示）。
    val context = androidx.compose.ui.platform.LocalContext.current
    val saveFailedFallback = stringResource(R.string.edit_profile_save_failed)
    LaunchedEffect(uiState.error) {
        uiState.error?.let {
            Toast.makeText(context, it.ifBlank { saveFailedFallback }, Toast.LENGTH_SHORT).show()
            viewModel.clearError()
        }
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_edit_profile" },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_edit_profile" },
                title = { Text(stringResource(R.string.edit_profile_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                // 保存按钮：AppBar 右上角（对齐 Flutter EditProfilePage AppBar actions 的 TextButton）。
                // 保存语义（2026-09-16 对齐 Flutter _handleSave await 链）：
                // - 用户名变更时先正则校验（行内错误，停留本页）；
                // - 无任何变更且未选头像 → 「资料无变更」提示；
                // - 有变更（或仅选了头像）→ 提交 PATCH /social/profiles/me（选了头像时
                //   一并上传 POST /social/profiles/me/avatar）；await 结果成功才 pop，
                //   失败经 uiState.error Toast 提示并停留本页。
                actions = {
                    val usernameErrorText = stringResource(R.string.edit_profile_username_error)
                    val noChangeText = stringResource(R.string.edit_profile_no_changes)
                    TextButton(
                        onClick = {
                            // ① 用户名格式校验（仅变更时校验，对齐 Flutter :474-477）。
                            val newUsername = username.trim()
                            val hasUsernameChange = newUsername != initialUsername
                            if (hasUsernameChange && !UsernameRegex.matches(newUsername)) {
                                usernameError = usernameErrorText
                                return@TextButton
                            }
                            // ② 变更检测（对齐 Flutter 仅提交变更字段）。
                            val hasFieldChange = hasUsernameChange ||
                                bio != initialBio ||
                                followersVisible != initialFollowersVisible ||
                                followingVisible != initialFollowingVisible ||
                                profileVisible != initialProfileVisible ||
                                isAnonymous != initialIsAnonymous
                            if (!hasFieldChange) {
                                val avatar = selectedAvatarUri
                                if (avatar == null) {
                                    // 无变更提示（对齐 Flutter「资料无变更」）。
                                    Toast.makeText(context, noChangeText, Toast.LENGTH_SHORT).show()
                                } else {
                                    // 仅头像：走独立上传链路（成功后头像即时刷新，不停留判断）。
                                    viewModel.uploadAvatar(avatar)
                                }
                                return@TextButton
                            }
                            // ③ 提交保存：选中新头像时随保存一并上传（现状链路保留）；
                            // await 结果：成功才 pop（对齐 Flutter :506-507），失败停留本页
                            //（经上方 uiState.error 观察者 Toast 提示，对齐 Flutter :508-512）。
                            selectedAvatarUri?.let(viewModel::uploadAvatar)
                            viewModel.updateProfile(
                                username = newUsername,
                                bio = bio,
                                followersListVisible = followersVisible,
                                followingListVisible = followingVisible,
                                profileVisible = profileVisible,
                                // 匿名开关（DBT-PROTO-010）：仅变更时随 PATCH 提交，
                                // 未变更则传 null（仓库层整键省略），服务端保持原值。
                                isAnonymous = if (isAnonymous != initialIsAnonymous) isAnonymous else null,
                            ) { ok ->
                                if (ok) navController.popBackStack()
                            }
                        },
                        enabled = !uiState.isLoading,
                    ) {
                        if (uiState.isLoading) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(20.dp),
                                strokeWidth = 2.dp,
                            )
                        } else {
                            Text(stringResource(R.string.edit_profile_save))
                        }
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
                .verticalScroll(scrollState),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 用户名区（对齐 Flutter：SectionTitle + 输入卡片 + 规则说明 + 行内错误） ──
            SectionTitle(title = stringResource(R.string.edit_profile_username))
            EditFieldCard {
                OutlinedTextField(
                    value = username,
                    onValueChange = {
                        if (it.length <= UsernameMaxLength) username = it
                        // 输入时清除错误态（对齐 Flutter onChanged 清错，保存时再校验）。
                        if (usernameError != null) usernameError = null
                    },
                    placeholder = { Text(stringResource(R.string.edit_profile_username_hint)) },
                    singleLine = true,
                    isError = usernameError != null,
                    supportingText = usernameError?.let { error ->
                        { Text(error, color = MaterialTheme.colorScheme.error, fontSize = Tokens.Text.CaptionSize) }
                    },
                    // 无边框输入（对齐 Flutter TextField border: InputBorder.none）
                    shape = RoundedCornerShape(0.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = Color.Transparent,
                        unfocusedBorderColor = Color.Transparent,
                        disabledBorderColor = Color.Transparent,
                        errorBorderColor = Color.Transparent,
                        focusedContainerColor = Color.Transparent,
                        unfocusedContainerColor = Color.Transparent,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                // 规则说明（弱灰，对齐 Flutter bodySmall + fontTertiary）
                Text(
                    text = stringResource(R.string.edit_profile_username_rule),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Xxl))

            // ── 头像区（对齐 Flutter：96dp 圆形 + 右下角相机徽标 + 更换文案） ──
            Box(modifier = Modifier.size(96.dp)) {
                // 圆形头像：品牌色 15% 底 + 头像图/首字母，点击相册选择。
                Box(
                    modifier = Modifier
                        .size(96.dp)
                        .clip(CircleShape)
                        .background(LoyThemeColors.Primary.copy(alpha = 0.15f))
                        .clickable { avatarPicker.launch("image/*") },
                    contentAlignment = Alignment.Center,
                ) {
                    val avatarUri = selectedAvatarUri
                    if (avatarUri != null) {
                        // 本地选中的新头像（Coil 加载，圆形裁剪）
                        AsyncImage(
                            model = avatarUri,
                            contentDescription = stringResource(R.string.edit_profile_new_avatar),
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                    } else if (uiState.profile.avatarUrl.isNotEmpty()) {
                        // 已有头像（Coil 加载；ADR-049：服务端 avatar_url 可能是 http(s) 或
                        // 客户端上送的 data URL，经共享解析器统一处理，Coil 2.x 不支持 data: scheme）
                        val savedAvatarModel = rememberAvatarImageModel(uiState.profile.avatarUrl)
                        if (savedAvatarModel != null) {
                            AsyncImage(
                                model = savedAvatarModel,
                                contentDescription = stringResource(R.string.edit_profile_avatar),
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.fillMaxSize(),
                            )
                        } else {
                            // data URL 解码失败：回落首字母占位（禁止显示破图）
                            Text(
                                text = uiState.profile.username.take(1).uppercase(),
                                fontSize = AvatarLetterSize,
                                fontWeight = FontWeight.Bold,
                                color = LoyThemeColors.Primary,
                            )
                        }
                    } else {
                        // 兜底：首字母（对齐 Flutter CircleAvatar child 首字 36sp bold）
                        Text(
                            text = uiState.profile.username.take(1).uppercase(),
                            fontSize = AvatarLetterSize,
                            fontWeight = FontWeight.Bold,
                            color = LoyThemeColors.Primary,
                        )
                    }
                }
                // 右下角相机徽标（28dp 品牌色圆 + camera 14dp，对齐 Flutter Positioned 徽标）
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .size(28.dp)
                        .clip(CircleShape)
                        .background(LoyThemeColors.Primary)
                        .border(2.dp, MaterialTheme.colorScheme.surface, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Default.CameraAlt,
                        contentDescription = stringResource(R.string.edit_profile_change_avatar),
                        tint = Color.White,
                        modifier = Modifier.size(14.dp),
                    )
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = stringResource(R.string.edit_profile_change_avatar_hint),
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )

            Spacer(Modifier.height(Tokens.Spacing.Xxl))

            // ── 个性签名区（对齐 Flutter：SectionTitle + 输入卡片 + 字数统计） ──
            SectionTitle(title = stringResource(R.string.edit_profile_signature))
            EditFieldCard {
                OutlinedTextField(
                    value = bio,
                    onValueChange = { if (it.length <= SignatureMaxLength) bio = it },
                    placeholder = { Text(stringResource(R.string.edit_profile_signature_hint)) },
                    minLines = 1,
                    maxLines = 3,
                    // 无边框输入（对齐 Flutter TextField border: InputBorder.none）
                    shape = RoundedCornerShape(0.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = Color.Transparent,
                        unfocusedBorderColor = Color.Transparent,
                        disabledBorderColor = Color.Transparent,
                        errorBorderColor = Color.Transparent,
                        focusedContainerColor = Color.Transparent,
                        unfocusedContainerColor = Color.Transparent,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                // 字数统计（右对齐，对齐 Flutter ValueListenableBuilder 计数）
                Text(
                    text = "${bio.length} / $SignatureMaxLength",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                    modifier = Modifier.fillMaxWidth(),
                    textAlign = androidx.compose.ui.text.style.TextAlign.End,
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Xxl))

            // ── 隐私设置区（对齐 Flutter _buildPrivacySection：粉丝/关注可见开关 + 主页可见性分段；
            //    匿名参与开关为 DBT-PROTO-010 新增） ──
            SectionTitle(title = stringResource(R.string.edit_profile_privacy))
            PrivacyCard(
                followersVisible = followersVisible,
                followingVisible = followingVisible,
                profileVisible = profileVisible,
                isAnonymous = isAnonymous,
                onFollowersChange = { followersVisible = it },
                onFollowingChange = { followingVisible = it },
                onProfileVisibleChange = { profileVisible = it },
                onAnonymousChange = { isAnonymous = it },
            )

            Spacer(Modifier.height(Tokens.Spacing.Section))
        }
    }
}

/**
 * 隐私设置卡片（对齐 Flutter edit_profile_page._buildPrivacySection）：
 * - 粉丝列表可见 / 关注列表可见：Switch + 副标题（公开/仅自己提示）
 * - 匿名参与（DBT-PROTO-010）：Switch + 副标题（开启/关闭语义提示；展示期掩码、非破坏性）
 * - 主页可见性：SegmentedButton（公开/私密）
 * 开关之间 1dp 分割线（Divider，对齐 Flutter Divider(height:1, indent:lg)）。
 */
@Composable
private fun PrivacyCard(
    followersVisible: Boolean,
    followingVisible: Boolean,
    profileVisible: String,
    isAnonymous: Boolean,
    onFollowersChange: (Boolean) -> Unit,
    onFollowingChange: (Boolean) -> Unit,
    onProfileVisibleChange: (String) -> Unit,
    onAnonymousChange: (Boolean) -> Unit,
) {
    EditFieldCard {
        // ── 粉丝列表可见 ──
        PrivacySwitchRow(
            title = stringResource(R.string.edit_profile_followers_visible),
            subtitle = if (followersVisible) {
                stringResource(R.string.edit_profile_followers_visible_on)
            } else {
                stringResource(R.string.edit_profile_followers_visible_off)
            },
            checked = followersVisible,
            onCheckedChange = onFollowersChange,
        )
        Divider(thickness = 1.dp, color = LoyThemeColors.Divider, modifier = Modifier.padding(start = Tokens.Spacing.Lg))
        // ── 关注列表可见 ──
        PrivacySwitchRow(
            title = stringResource(R.string.edit_profile_following_visible),
            subtitle = if (followingVisible) {
                stringResource(R.string.edit_profile_following_visible_on)
            } else {
                stringResource(R.string.edit_profile_following_visible_off)
            },
            checked = followingVisible,
            onCheckedChange = onFollowingChange,
        )
        Divider(thickness = 1.dp, color = LoyThemeColors.Divider, modifier = Modifier.padding(start = Tokens.Spacing.Lg))
        // ── 匿名参与（DBT-PROTO-010：开启后服务端在广场/评论/排行榜等作者展示位掩码为「匿名用户」并置空头像） ──
        PrivacySwitchRow(
            title = stringResource(R.string.edit_profile_anonymous),
            subtitle = if (isAnonymous) {
                stringResource(R.string.edit_profile_anonymous_on)
            } else {
                stringResource(R.string.edit_profile_anonymous_off)
            },
            checked = isAnonymous,
            onCheckedChange = onAnonymousChange,
        )
        Divider(thickness = 1.dp, color = LoyThemeColors.Divider, modifier = Modifier.padding(start = Tokens.Spacing.Lg))
        // ── 主页可见性（SegmentedButton 公开/私密，对齐 Flutter） ──
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = Tokens.Spacing.Sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = stringResource(R.string.edit_profile_profile_visible),
                    style = MaterialTheme.typography.bodyLarge,
                    color = LoyThemeColors.TextPrimary,
                )
                Text(
                    text = if (profileVisible == "public") {
                        stringResource(R.string.edit_profile_profile_visible_public)
                    } else {
                        stringResource(R.string.edit_profile_profile_visible_private)
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
            SingleChoiceSegmentedButtonRow {
                SegmentedButton(
                    selected = profileVisible == "public",
                    onClick = { onProfileVisibleChange("public") },
                    shape = SegmentedButtonDefaults.itemShape(index = 0, count = 2),
                    label = { Text(stringResource(R.string.edit_profile_profile_public)) },
                )
                SegmentedButton(
                    selected = profileVisible == "private",
                    onClick = { onProfileVisibleChange("private") },
                    shape = SegmentedButtonDefaults.itemShape(index = 1, count = 2),
                    label = { Text(stringResource(R.string.edit_profile_profile_private)) },
                )
            }
        }
    }
}

/** 隐私开关行（标题 + 副标题 + Switch，对齐 Flutter SwitchListTile）。 */
@Composable
private fun PrivacySwitchRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyLarge,
                color = LoyThemeColors.TextPrimary,
            )
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
        }
        Switch(checked = checked, onCheckedChange = onCheckedChange)
    }
}

/**
 * 编辑输入卡片（HarmonyUtilityCard 模式）。
 *
 * 对齐 Flutter edit_profile_page 的 HarmonyUtilityCard：
 * 白底 16dp 圆角 + 右下中性阴影 0x1A000000，0 elevation，padding 16。
 */
@Composable
private fun EditFieldCard(
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg)
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(
            modifier = Modifier.padding(Tokens.Spacing.Lg),
            content = content,
        )
    }
}
