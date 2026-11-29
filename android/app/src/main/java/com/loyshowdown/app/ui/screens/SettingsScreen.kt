package com.loyshowdown.app.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForwardIos
import androidx.compose.material.icons.filled.ColorLens
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.SportsEsports
import androidx.compose.material.icons.filled.SupportAgent
import androidx.compose.material.icons.filled.SystemUpdate
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.app.FeatureFlags
import com.loyshowdown.app.R
import com.loyshowdown.app.viewmodel.SettingsViewModel
import com.loyshowdown.core.common.platform.PlatformCapability
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 设置一级页（B5 2026-10-28 设置拆二级页批，审计 #11 修复方向 2）。
 *
 * 一级页只保留**分组入口**；每组分项见各二级页。分组与归属：
 * - 账号（[SettingsAccountScreen]）：邮箱绑定 / 退出登录 / 登录注册
 * - 外观与语言（[SettingsAppearanceScreen]）：主题 / 语言 / 沉浸模式 / 分享背景图
 * - 战斗（[SettingsBattleScreen]）：接收对战挑战 / 技能选择分类
 * - 助手与权限（[SettingsAssistantScreen]）：悬浮助手 / 使用情况访问 / 通知权限 / 本地识别服务
 * - 隐私与数据（[SettingsPrivacyScreen]）：隐私开关 / 隐私政策 / 清理缓存
 * - 开发者（[SettingsDeveloperScreen]，仅 debug 构建可见）：头像真值上传诊断
 *
 * 能力过滤：设置项声明所需平台能力，由共享行组件（SettingsRows.kt）的统一守卫按
 * `PlatformCapabilities` 渲染前过滤（审计 §8「每项有消费者 / 平台声明」）；
 * 声明表唯一出处 = SettingsRows.kt 头部。
 *
 * 移除项（审计 §2.14「功能页不得塞设置」）：对局分析入口（页面已下线，数据入口
 * 合并至工具页「数据」Hub）、社区提案入口（唯一入口移至「我的」页高频直达卡）。
 *
 * 检查更新保留在一级页底部：六个分组均为偏好 / 权限 / 数据域，更新是应用级
 * 动作（对齐 §2.14 Web 目标结构中「更新」独立于偏好分组的归属），声明
 * capability = NativeUpdate。
 *
 * ✅ 符合 L2-015~018（Kotlin/Compose 编码）、L1-007（令牌化）、L1-016（一功能一入口）
 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
internal fun SettingsScreen(navController: NavController) {
    val viewModel: SettingsViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current

    // B5：开发者分组门禁（头像真值诊断等；release 恒 false）。
    val isDebuggable = (context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0

    // Snackbar 提示（更新结果）。
    val snackbarHostState = remember { SnackbarHostState() }
    val scrollState = rememberScrollState()

    // 消费 ViewModel 的更新结果提示。
    LaunchedEffect(uiState.updateResult) {
        val msg = uiState.updateResult
        if (msg != null) {
            snackbarHostState.showSnackbar(msg)
            viewModel.consumeUpdateResult()
        }
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_settings" },
        topBar = {
            // USS 统一标识（§4.7）：与 Flutter SettingsPage AppBar key 同名，
            // 比较器按 testTag 强制配对对比（Compose 1.7 无 Modifier.testTag()
            // 扩展函数，须在 semantics 块内给 testTag 属性赋值）。
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_settings" },
                title = { Text(stringResource(R.string.settings)) },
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
        snackbarHost = { SnackbarHost(snackbarHostState) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(scrollState),
        ) {
            Spacer(Modifier.height(Tokens.Spacing.Xl))

            // ── 分组入口（一级页唯一内容；每组一张二级页）──
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg)
                    .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                shape = RoundedCornerShape(Tokens.Radius.Xl),
                color = MaterialTheme.colorScheme.surface,
            ) {
                Column {
                    SettingsGroupRow(
                        icon = Icons.Default.Person,
                        title = stringResource(R.string.settings_group_account),
                        subtitle = stringResource(R.string.settings_group_account_desc),
                        onClick = { navController.navigate("settings_account") },
                    )
                    GroupDivider()
                    SettingsGroupRow(
                        icon = Icons.Default.ColorLens,
                        title = stringResource(R.string.settings_group_appearance),
                        subtitle = stringResource(R.string.settings_group_appearance_desc),
                        onClick = { navController.navigate("settings_appearance") },
                    )
                    GroupDivider()
                    SettingsGroupRow(
                        icon = Icons.Default.SportsEsports,
                        title = stringResource(R.string.settings_group_battle),
                        subtitle = stringResource(R.string.settings_group_battle_desc),
                        onClick = { navController.navigate("settings_battle") },
                    )
                    if (FeatureFlags.floatingAssistant) {
                        GroupDivider()
                        SettingsGroupRow(
                            icon = Icons.Default.SupportAgent,
                            title = stringResource(R.string.settings_group_assistant),
                            subtitle = stringResource(R.string.settings_group_assistant_desc),
                            onClick = { navController.navigate("settings_assistant") },
                        )
                    }
                    GroupDivider()
                    SettingsGroupRow(
                        icon = Icons.Default.Shield,
                        title = stringResource(R.string.settings_group_privacy_data),
                        subtitle = stringResource(R.string.settings_group_privacy_data_desc),
                        onClick = { navController.navigate("settings_privacy") },
                    )
                    if (isDebuggable) {
                        GroupDivider()
                        SettingsGroupRow(
                            icon = Icons.Default.Terminal,
                            title = stringResource(R.string.settings_group_developer),
                            subtitle = stringResource(R.string.settings_group_developer_desc),
                            onClick = { navController.navigate("settings_developer") },
                        )
                    }
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Xxl))

            // ── 更新（应用级动作，不属偏好分组；capability = NativeUpdate）──
            SettingsSection(title = stringResource(R.string.settings_update), contentPadding = PaddingValues(Tokens.Spacing.Lg)) {
                SettingsActionItem(
                    icon = Icons.Default.SystemUpdate,
                    title = stringResource(R.string.settings_check_update),
                    subtitle = stringResource(R.string.settings_check_update_desc),
                    loading = uiState.isCheckingUpdate,
                    enabled = !uiState.isCheckingUpdate,
                    actionLabel = stringResource(R.string.settings_check_update_action),
                    actionIcon = Icons.Default.Refresh,
                    onAction = viewModel::checkUpdate,
                    capabilities = setOf(PlatformCapability.NativeUpdate),
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Xxl))

            // 第二屏（盒子，ADR-426 D3.5）：**不挂在「助手与权限」下**——那一页受
            // floatingAssistant 开关控制（关闭时整页入口隐藏），而第二屏只需要采集在跑，
            // 与悬浮助手开关无关，故放在设置首页常驻。
            BoxPushSection()

            Spacer(Modifier.height(Tokens.Spacing.Xxl))
        }
    }
}

/** 一级分组行：24dp 槽内 18dp 主色 icon + 标题 16sp + 副标题 12sp + chevron（对齐「我的」页行规格）。 */
@Composable
private fun SettingsGroupRow(
    icon: ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier.size(24.dp),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = LoyThemeColors.Primary,
                modifier = Modifier.size(18.dp),
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Md))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                fontSize = Tokens.Text.TitleMediumSize,
                fontWeight = FontWeight.Medium,
                lineHeight = 24.sp,
            )
            Text(
                text = subtitle,
                fontSize = Tokens.Text.CaptionSize,
                lineHeight = 16.sp,
                color = LoyThemeColors.TextSecondary,
            )
        }
        Icon(
            Icons.AutoMirrored.Filled.ArrowForwardIos,
            contentDescription = null,
            tint = LoyThemeColors.TextTertiary,
            modifier = Modifier.size(18.dp),
        )
    }
}

/** 一级分组行分隔线（整宽、弱灰，区分于分组内的行分隔线）。 */
@Composable
private fun GroupDivider() {
    HorizontalDivider(
        color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f),
    )
}
