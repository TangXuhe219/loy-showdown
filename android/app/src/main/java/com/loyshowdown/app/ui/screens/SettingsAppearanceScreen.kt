package com.loyshowdown.app.ui.screens

import androidx.annotation.StringRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForwardIos
import androidx.compose.material.icons.filled.Fullscreen
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.Restore
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import coil.compose.AsyncImage
import com.loyshowdown.app.R
import com.loyshowdown.app.viewmodel.SettingsViewModel
import com.loyshowdown.core.data.repository.ShareBackgroundStore
import com.loyshowdown.core.ui.components.LoyButton
import com.loyshowdown.core.ui.components.LoyButtonSize
import com.loyshowdown.core.ui.components.LoyButtonVariant
import com.loyshowdown.core.ui.components.LoyFilterPill
import com.loyshowdown.app.theme.AppThemeProvider
import com.loyshowdown.app.theme.ThemePackStore
import com.loyshowdown.core.ui.theme.BuiltinThemes
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.ThemeRegistry
import com.loyshowdown.core.ui.theme.Tokens

/** 主题模式 */
private enum class ThemeMode(@StringRes val labelResId: Int) {
    LIGHT(R.string.theme_light),
    DARK(R.string.theme_dark),
    SYSTEM(R.string.theme_system),
}

/**
 * 设置二级页 · 外观与语言（B5 2026-10-28，审计 #11 修复方向 2）。
 *
 * - 主题模式 / 语言（ADR-201 D1：chips 行）/ 沉浸模式（ADR-051 底栏自动收起）。
 * - 分享背景图（2026-09-16 对齐 Flutter settings_page 分享设置区；外观定制，
 *   归入本页——原一级页独立「分享」分组随拆页并入）。
 * capability：无平台依赖（全平台外观偏好）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SettingsAppearanceScreen(navController: NavController) {
    val viewModel: SettingsViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    // ── 分享背景回显：路径存储 = ShareBackgroundStore（SharedPreferences，
    // ShareBackgroundCropScreen 裁剪闭环写入、LineupShareScreen 消费）；
    // 从裁剪页返回时经 ON_RESUME 刷新回显。──
    val context = LocalContext.current
    val shareBackgroundStore = remember(context.applicationContext) {
        ShareBackgroundStore(context.applicationContext as android.app.Application)
    }
    var shareBackgroundPath by remember { mutableStateOf(shareBackgroundStore.getBackgroundPath()) }
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                shareBackgroundPath = shareBackgroundStore.getBackgroundPath()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    SettingsSubPageScaffold(title = stringResource(R.string.settings_group_appearance), navController = navController) {
        SettingsSection(title = stringResource(R.string.settings_display)) {
            SettingsOptionLabel(R.string.settings_theme)

            // 2026-10-27（ADR-201 D1 对齐 Web SettingsPage）：三档主题改 chips 行。
            FlowRow(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                ThemeMode.entries.forEach { mode ->
                    // 基座药丸（B54 W2）
                    LoyFilterPill(
                        text = stringResource(mode.labelResId),
                        selected = uiState.themeMode.name == mode.name,
                        onClick = {
                            viewModel.setThemeMode(
                                when (mode) {
                                    ThemeMode.LIGHT -> SettingsViewModel.ThemeMode.LIGHT
                                    ThemeMode.DARK -> SettingsViewModel.ThemeMode.DARK
                                    ThemeMode.SYSTEM -> SettingsViewModel.ThemeMode.SYSTEM
                                }
                            )
                        },
                    )
                }
            }

            SettingsDivider()

            // ── 主题配色（ADR-274）：内置主题包，颜色 + 圆角风格一并切换。
            // 名称取自内置包数据（与 Web/Windows 同源 themes/*.theme.json，避免两处文案漂移）。
            SettingsOptionLabel(R.string.settings_theme_pack)
            val isEnglish = LocalConfiguration.current.locales[0].language == "en"
            val isDarkNow = AppThemeProvider.resolveIsDark(context)
            FlowRow(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                // 内置 + 已安装用户包（ADR-274 P3-Android：导入后立即可选）
                (BuiltinThemes.all + AppThemeProvider.userPacks).forEach { pack ->
                    val dot = ThemeRegistry.resolve(pack.id, isDarkNow).colors
                        .getOrDefault("primary", LoyThemeColors.Primary)
                    LoyFilterPill(
                        text = if (isEnglish) pack.nameEn else pack.nameZh,
                        selected = uiState.themePackId == pack.id,
                        onClick = { viewModel.setThemePack(pack.id) },
                        leading = {
                            Box(
                                modifier = Modifier
                                    .size(10.dp)
                                    .background(dot, CircleShape)
                            )
                        },
                    )
                }
            }

            // 导入 / 导出（SAF；导出仅对用户包开放——内置包没有源文件，且不应被覆盖）
            val importLauncher = rememberLauncherForActivityResult(
                ActivityResultContracts.OpenDocument()
            ) { uri ->
                if (uri == null) return@rememberLauncherForActivityResult
                val text = runCatching {
                    context.contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() }
                }.getOrNull()
                val result = text?.let { ThemePackStore.importPack(context, it) }
                val pack = result?.pack
                if (pack != null) {
                    AppThemeProvider.refreshUserPacks(context)
                    viewModel.setThemePack(pack.id)
                    // 有告警（如辅助信息对比度偏低）时延长提示并带上首条原因，避免「静默放行」
                    val warn = result.warnings.firstOrNull()
                    Toast.makeText(
                        context,
                        if (warn != null) "${context.getString(R.string.theme_import_ok)}：$warn"
                        else context.getString(R.string.theme_import_ok),
                        if (warn != null) Toast.LENGTH_LONG else Toast.LENGTH_SHORT,
                    ).show()
                } else {
                    val reason = result?.errors?.firstOrNull()
                    Toast.makeText(
                        context,
                        reason?.let { "${context.getString(R.string.theme_import_fail)}：$it" }
                            ?: context.getString(R.string.theme_import_fail),
                        Toast.LENGTH_LONG,
                    ).show()
                }
            }
            val exportLauncher = rememberLauncherForActivityResult(
                ActivityResultContracts.CreateDocument("application/json")
            ) { uri ->
                if (uri == null) return@rememberLauncherForActivityResult
                val text = ThemePackStore.readText(context, uiState.themePackId)
                val ok = text != null && runCatching {
                    context.contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(text.toByteArray())
                    }
                }.isSuccess
                Toast.makeText(
                    context,
                    if (ok) R.string.theme_export_ok else R.string.theme_import_fail,
                    Toast.LENGTH_SHORT,
                ).show()
            }
            val currentIsUserPack = uiState.themePackId.startsWith("user.")
            Row(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                // 动作类（B54 W2）：原以 FilterChip 冒充按钮（selected=false 恒假）→ 基座 Secondary 按钮
                LoyButton(
                    text = stringResource(R.string.settings_theme_import),
                    onClick = { importLauncher.launch(arrayOf("application/json", "text/plain", "*/*")) },
                    variant = LoyButtonVariant.Secondary,
                    size = LoyButtonSize.Sm,
                )
                LoyButton(
                    text = stringResource(R.string.settings_theme_export),
                    onClick = { exportLauncher.launch("${uiState.themePackId}.json") },
                    variant = LoyButtonVariant.Secondary,
                    size = LoyButtonSize.Sm,
                    enabled = currentIsUserPack,
                )
                // A16：内置包也可派生副本（以 assets 原文改写 id/名称/版本），副本可再导出
                LoyButton(
                    text = stringResource(R.string.settings_theme_save_as),
                    onClick = {
                        val result = ThemePackStore.saveAsCopy(context, uiState.themePackId)
                        val pack = result.pack
                        if (pack != null) {
                            AppThemeProvider.refreshUserPacks(context)
                            viewModel.setThemePack(pack.id)
                            Toast.makeText(context, R.string.theme_save_as_ok, Toast.LENGTH_SHORT).show()
                        } else {
                            val reason = result.errors.firstOrNull()
                            Toast.makeText(
                                context,
                                reason?.let { "${context.getString(R.string.theme_import_fail)}：$it" }
                                    ?: context.getString(R.string.theme_import_fail),
                                Toast.LENGTH_LONG,
                            ).show()
                        }
                    },
                    variant = LoyButtonVariant.Secondary,
                    size = LoyButtonSize.Sm,
                )
            }

            // ── 字体（ADR-274 A8）：harmony 为默认档；null 视为 harmony ──
            SettingsDivider()
            SettingsOptionLabel(R.string.settings_theme_font)
            val currentFont = uiState.themeFontFamily ?: "harmony"
            FlowRow(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                listOf(
                    "harmony" to R.string.theme_font_harmony,
                    "system" to R.string.theme_font_system,
                    "serif" to R.string.theme_font_serif,
                    "mono" to R.string.theme_font_mono,
                ).forEach { (id, labelRes) ->
                    LoyFilterPill(
                        text = stringResource(labelRes),
                        selected = currentFont == id,
                        onClick = { viewModel.setThemeFontFamily(id) },
                    )
                }
            }

            // ── 动效（ADR-274 A9）：关闭 = 全部动画时长归零 ──
            SettingsDivider()
            SettingsOptionLabel(R.string.settings_theme_motion)
            FlowRow(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                listOf(
                    1f to R.string.theme_motion_default,
                    0f to R.string.theme_motion_off,
                ).forEach { (scale, labelRes) ->
                    LoyFilterPill(
                        text = stringResource(labelRes),
                        selected = (uiState.themeMotionScale ?: 1f) == scale,
                        onClick = { viewModel.setThemeMotionScale(scale) },
                    )
                }
            }

            // ── 语言选择（ADR-010 S3） ──
            SettingsOptionLabel(R.string.settings_language)
            FlowRow(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                listOf(
                    "zh-CN" to stringResource(R.string.language_chinese),
                    "en-US" to stringResource(R.string.language_english),
                ).forEach { (code, label) ->
                    LoyFilterPill(
                        text = label,
                        selected = uiState.language == code,
                        onClick = { viewModel.setLanguage(code) },
                    )
                }
            }

            SettingsDivider()

            // ADR-051：底部导航沉浸模式。移动端竖屏空间有限，底栏常驻会挤压功能展示区。
            SettingsSwitchItem(
                icon = Icons.Default.Fullscreen,
                title = stringResource(R.string.settings_immersive_nav),
                subtitle = stringResource(R.string.settings_immersive_nav_desc),
                checked = uiState.immersiveBottomNav,
                onCheckedChange = { viewModel.toggleImmersiveBottomNav() },
            )
        }

        Spacer(Modifier.height(Tokens.Spacing.Xxl))

        // ── 分享（对齐 Flutter _buildShareSettingsSection：自定义分享背景图）──
        // 2026-09-16 起回显闭环：有自定义背景时显示「已设置自定义背景」+ 36dp 缩略图
        // +「恢复默认背景」按钮（选图 → 裁剪 → 存路径链路见 ShareBackgroundCropScreen）。
        SettingsSection(title = stringResource(R.string.settings_share)) {
            ShareBackgroundRow(
                hasCustomBg = shareBackgroundPath != null,
                thumbnailPath = shareBackgroundPath,
                onClick = { navController.navigate("share_background_crop") },
            )
            if (shareBackgroundPath != null) {
                OutlinedButton(
                    onClick = {
                        shareBackgroundStore.setBackgroundPath(null)
                        shareBackgroundPath = null
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = Tokens.Spacing.Lg, end = Tokens.Spacing.Lg, bottom = Tokens.Spacing.Md),
                    shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                    colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(
                        contentColor = LoyThemeColors.TextSecondary,
                    ),
                ) {
                    Icon(
                        Icons.Default.Restore,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(stringResource(R.string.settings_share_bg_reset))
                }
            }
        }
    }
}

/**
 * 分享背景图设置行（对齐 Flutter _buildShareSettingsSection 自定义背景 ListTile）。
 *
 * 行样式与 [SettingsListItem] 一致；差异点：有自定义背景时右侧追加 36dp 缩略图
 * （对齐 Flutter Image.file 36×36 cover，Coil 加载失败为空占位）。
 */
@Composable
private fun ShareBackgroundRow(
    hasCustomBg: Boolean,
    thumbnailPath: String?,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = Icons.Default.Image,
            contentDescription = null,
            tint = LoyThemeColors.Primary,
            modifier = Modifier.size(24.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Lg))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = stringResource(R.string.settings_share_bg),
                fontSize = Tokens.Text.TitleMediumSize,
                fontWeight = FontWeight.Medium,
                lineHeight = 24.sp,
            )
            Text(
                text = if (hasCustomBg) {
                    stringResource(R.string.settings_share_bg_custom)
                } else {
                    stringResource(R.string.settings_share_bg_default)
                },
                fontSize = Tokens.Text.CaptionSize,
                lineHeight = 16.sp,
                color = LoyThemeColors.TextSecondary,
            )
        }
        if (hasCustomBg && thumbnailPath != null) {
            AsyncImage(
                model = java.io.File(thumbnailPath),
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .padding(end = Tokens.Spacing.Sm)
                    .size(36.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Sm)),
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
