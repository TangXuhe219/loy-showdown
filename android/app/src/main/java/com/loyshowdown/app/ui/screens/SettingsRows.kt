package com.loyshowdown.app.ui.screens

import androidx.annotation.StringRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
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
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavController
import com.loyshowdown.app.R
import com.loyshowdown.core.common.platform.PlatformCapabilities
import com.loyshowdown.core.common.platform.PlatformCapability
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

private val SettingsContentIndent = 56.dp // 布局常量：设置项内容对齐缩进

/**
 * 设置行共享组件库（B5 2026-10-28 设置拆二级页批从 SettingsScreen 抽出）。
 *
 * ## 能力声明表（审计 §8「设置项每项有消费者 / 平台声明」唯一声明处）
 *
 * 能力语义见 [PlatformCapability]（= 平台是否提供功能面，非授权态）；
 * 渲染守卫 = [PlatformCapabilities.supportsAll]，由下列行组件统一执行。
 *
 * | 设置项 | 所在页 | capability | 运行时门禁 | 消费者 |
 * |---|---|---|---|---|
 * | 检查更新 | 一级页 | NativeUpdate | — | AppUpdateManager（APK 强更 + 数据热更） |
 * | 邮箱绑定 / 退出登录 / 登录注册 | 账号 | —（全平台） | isLoggedIn | AuthRepository |
 * | 主题 / 语言 / 沉浸模式 / 技能分类 / 分享背景 | 外观与语言 | —（全平台） | — | ThemeManager / LanguageManager / 底栏控制器 / 分享卡 |
 * | 接收对战挑战 | 战斗 | —（全平台） | — | 服务端挑战匹配 |
 * | 悬浮助手权限检查 | 助手与权限 | —（Android 全量） | capabilityAllowed | floating_battle_test（Overlay/Accessibility 行在其页内） |
 * | 使用情况访问 | 助手与权限 | UsageAccess | — | ForegroundSignal 前台信号 |
 * | 通知权限 | 助手与权限 | Notification | — | 系统通知（权限提醒卡片 / 识别服务常驻） |
 * | 本地识别服务开关 | 助手与权限 | Vpn | capabilityAllowed | ProtocolCaptureProbe |
 * | 无资格状态行 | 助手与权限 | BetaApply | !capabilityAllowed | 引导去 Showdown 首页（申请入口唯一落点，CORR-UI-013） |
 * | 隐私 / 贡献 / 隐私政策 / 清理缓存 | 隐私与数据 | —（全平台） | isLoggedIn（隐私组） | AuthRepository / SampleContributor |
 * | 头像真值上传诊断 | 开发者 | —（全平台） | FLAG_DEBUGGABLE | SampleContributor 诊断 |
 */

/** 能力守卫：声明了平台不具备的能力 ⇒ 整行不渲染（统一过滤点，禁止调用方自行 if 分叉）。 */
private fun Set<PlatformCapability>.supportedOnThisPlatform(): Boolean =
    PlatformCapabilities.supportsAll(this)

/**
 * 设置分区标题 + 内容卡片（HarmonyUtilityCard 模式，2026-08-22）。
 *
 * 对齐 Flutter SettingsPage 的 SectionTitle + HarmonyUtilityCard：
 * 白底 16dp 圆角 + [loyCardShadow] 卡影 + 0 elevation。
 * [contentPadding] 默认 0（平铺行项）；「检查更新 / 清理缓存」等独立卡片
 * 传 [PaddingValues](16)（对齐 Flutter padding: EdgeInsets.all(16)）。
 */
@Composable
internal fun SettingsSection(
    title: String,
    contentPadding: PaddingValues = PaddingValues(vertical = Tokens.Spacing.Xs),
    content: @Composable ColumnScope.() -> Unit,
) {
    SectionTitle(title = title)

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg)
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(
            modifier = Modifier.padding(contentPadding),
            content = content,
        )
    }
}

/** 分区内分隔线（对齐 Flutter Divider(height: 1, indent: 56)）。 */
@Composable
internal fun SettingsDivider() {
    HorizontalDivider(
        modifier = Modifier.padding(start = SettingsContentIndent),
        color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f),
    )
}

/**
 * 带操作按钮的设置项（检查更新 / 清理缓存）。
 *
 * 对齐 Flutter 更新/存储卡片：icon 20dp 品牌色 + title 16sp + subtitle 12sp 弱灰
 * + 右侧描边胶囊按钮（loading 时按钮内 icon 变 spinner）。
 */
@Composable
internal fun SettingsActionItem(
    icon: ImageVector,
    title: String,
    subtitle: String,
    loading: Boolean,
    enabled: Boolean,
    actionLabel: String,
    actionIcon: ImageVector,
    onAction: () -> Unit,
    capabilities: Set<PlatformCapability> = emptySet(),
) {
    if (!capabilities.supportedOnThisPlatform()) return
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // 2026-11-03 B4-8 像素级对齐：与 SettingsActionRow / Web `SettingsPage` 行一致
        // （24dp 图标容器 + 18dp 图标 + 12dp 间距）。此前本行是裸 20dp 图标 + 8dp 间距，
        // 同类设置行两种规格并存（实机观感：图标与文字间距时宽时窄）。
        Box(
            modifier = Modifier.size(Tokens.Icon.Standard),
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
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        OutlinedButton(
            onClick = onAction,
            enabled = enabled,
            shape = RoundedCornerShape(Tokens.Radius.Pill),
        ) {
            if (loading) {
                CircularProgressIndicator(
                    modifier = Modifier.size(16.dp),
                    strokeWidth = 2.dp,
                )
            } else {
                Icon(
                    imageVector = actionIcon,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                )
            }
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(actionLabel)
        }
    }
}

/**
 * 可点击导航项（需资格的页面入口）。
 *
 * 未登录 / 无资格（disabled）时整行不可点击且右侧显示 lock 16dp 弱灰
 * （对齐 Flutter Icons.lock_outline 16）。
 */
@Composable
internal fun SettingsNavItem(
    icon: ImageVector,
    title: String,
    subtitle: String,
    enabled: Boolean,
    onClick: () -> Unit,
    capabilities: Set<PlatformCapability> = emptySet(),
) {
    if (!capabilities.supportedOnThisPlatform()) return
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (enabled) Modifier.clickable(onClick = onClick) else Modifier),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // 同上（B4-8）：24dp 容器 + 18dp 图标 + 12dp 间距，统一设置行规格。
        Box(
            modifier = Modifier.size(Tokens.Icon.Standard),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = if (enabled) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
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
                color = if (enabled) LoyThemeColors.TextSecondary else LoyThemeColors.TextTertiary,
            )
        }
        if (!enabled) {
            Icon(
                Icons.Default.Lock,
                contentDescription = null,
                tint = LoyThemeColors.TextSecondary,
                modifier = Modifier.size(16.dp),
            )
        }
    }
}

/**
 * 平铺导航列表项（悬浮战斗助手 / 使用情况访问 / 通知权限等）。
 *
 * 对齐 Flutter ListTile 设置项：24dp 槽内 icon 18dp 品牌色 + title 16sp
 * + subtitle 12sp 弱灰 + chevron 18dp 弱灰，卡片容器由 [SettingsSection] 提供。
 */
@Composable
internal fun SettingsListItem(
    icon: ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
    capabilities: Set<PlatformCapability> = emptySet(),
) {
    if (!capabilities.supportedOnThisPlatform()) return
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

/**
 * 开关设置项（战斗 / 隐私 / 沉浸模式 / 识别服务）。
 *
 * 对齐 Flutter SwitchListTile 设置项：24dp 槽内 icon 18dp 品牌色 + title 16sp
 * + subtitle 12sp 弱灰 + Switch（0.88 缩放，B5 二波规格）。
 */
@Composable
internal fun SettingsSwitchItem(
    icon: ImageVector,
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    capabilities: Set<PlatformCapability> = emptySet(),
) {
    if (!capabilities.supportedOnThisPlatform()) return
    Row(
        modifier = Modifier
            .fillMaxWidth()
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
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            modifier = Modifier.scale(0.88f),
        )
    }
}

/**
 * 分区内的选项标题行（chips 组标题：主题模式 / 语言 / 技能选择分类）。
 */
@Composable
internal fun SettingsOptionLabel(@StringRes labelResId: Int) {
    Text(
        text = stringResource(labelResId),
        fontSize = Tokens.Text.TitleSmallSize,
        fontWeight = FontWeight.Medium,
        color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f),
        modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
    )
}

/**
 * 设置二级页脚手架（B5 2026-10-28）：顶栏（标题 + 返回）+ 纵向滚动内容列。
 *
 * 一级页不复用本脚手架（一级页需要 Snackbar / 测试 tag / 回到顶部等自身装配）。
 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
internal fun SettingsSubPageScaffold(
    title: String,
    navController: NavController,
    snackbarHostState: SnackbarHostState? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Scaffold(
        topBar = {
            HarmonyTopBar(
                title = { Text(title) },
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
        snackbarHost = { if (snackbarHostState != null) SnackbarHost(snackbarHostState) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState()),
        ) {
            content()
            Spacer(Modifier.height(Tokens.Spacing.Xxl))
        }
    }
}
