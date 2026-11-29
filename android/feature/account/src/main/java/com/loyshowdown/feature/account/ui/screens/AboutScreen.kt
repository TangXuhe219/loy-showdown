package com.loyshowdown.feature.account.ui.screens

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.BugReport
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.SystemUpdate
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.navigation.NavController
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.platform.LocalContext
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.loyshowdown.feature.account.R
import com.loyshowdown.feature.account.easter.EasterEggConfig
import com.loyshowdown.feature.account.easter.EasterEggUnlockState
import com.loyshowdown.feature.account.viewmodel.AboutViewModel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.core.ui.components.SectionTitle

/**
 * 关于页。
 *
 * 视觉复刻（2026-08-22，对齐 Flutter about_page；2026-08-24 依用户要求收敛）：
 * - 应用头部：88dp 圆角图标 + 应用名 + 「App 版本：vX」+「数据包版本：vX · buildId」
 *   （2026-09-16 对齐 Flutter：图标改用真实启动图标 app_logo（drawable-nodpi，
 *   192×192 与参考端 assets/icons/app_logo.png 同源同尺寸），替换原主色底
 *   sports_esports 占位；数据包版本行经 AboutViewModel 读 app_meta（对齐
 *   Flutter activePacketProvider 读 manifest.json），null 时不显示）
 * - 公告与支持（原分区，2026-09-30 二次拍板移除）：更新公告/邀请有礼/反馈已「移动」至
 *   「我的」页直达行（移动而非复制）；Bug反馈为安卓专属入口，并入「关于」分区首位；
 *   关于：Bug反馈 / 功能介绍 / 检查更新 / 支持作者（对齐 Web AboutPage 分组 + 安卓专属项）；
 *   菜单行 icon + 标题 + 右箭头（对齐 Flutter _AboutMenuItem）
 * - 「检查更新」（2026-09-16 对齐 Flutter _showVersionUpdate 页内化）：不再跳设置页，
 *   改为页内加载弹窗 → 真实 POST /check-update → 结果弹窗（App 版本 + 数据包版本 +
 *   结果文案，文案口径与设置页逐字一致）；壳层强更/热更拦截弹窗归壳层链路（另有会话）
 * - 法律条款：软件许可及服务协议 / 隐私保护指引摘要 / 隐私保护指引
 * - 底部备案与版权信息（联系方式 / ICP / 算法备案 / 版权 / 英文标注，对齐 _FooterInfo）
 *
 * ✅ 符合 L1-003（UI 零业务逻辑，检查逻辑在 AboutViewModel）
 * ✅ 符合 L1-007（令牌化 UI）
 * ✅ 符合 L2-005~008（Compose 编码规范）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AboutScreen(navController: NavController) {
    var showFeatureIntro by remember { mutableStateOf(false) }
    var showPrivacySummary by remember { mutableStateOf(false) }
    // 彩蛋「需要登录」提示弹窗（未登录点口令入口时弹；用户口径「登录才可以」）
    var showLoginRequired by remember { mutableStateOf(false) }
    // 彩蛋口令弹窗（输入态；**错误态归 ViewModel** —— 拒绝原因由服务端裁定，见 AboutViewModel）
    var showPasscode by remember { mutableStateOf(false) }
    var passcodeInput by remember { mutableStateOf("") }

    // 版本信息 + 页内检查更新（对齐 Flutter about_page appVersion/activePacket/updateCheck）。
    val aboutViewModel: AboutViewModel = hiltViewModel()
    val aboutState by aboutViewModel.uiState.collectAsStateWithLifecycle()

    // 开发者选项：版本号连点 7 次解锁（2026-11-20 用户拍板）。
    // 解锁态持久化在 SharedPreferences（dev_options），解锁后本页常驻展示开发者卡片。
    val devContext = LocalContext.current
    var devUnlocked by remember { mutableStateOf(DevRankHarvestPrefs.isUnlocked(devContext)) }
    var devTapCount by remember { mutableIntStateOf(0) }
    /**
     * debug/harvest 构建（`FLAG_DEBUGGABLE`）**直接展示**开发者卡：采集验证不依赖连点手势
     * （2026-11-23 用户实机反馈「连点 7 下啥也没有」——手势易被节奏/误触干扰，调试构建本就不该设门）。
     * 正式 release 包仍只由连点解锁（`dev_options.dev_unlocked` 持久化）。
     */
    val devDebuggable = remember {
        (devContext.applicationInfo.flags and
            android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
    }

    // 登录态刷新：从登录页返回后本页会重新组合，此处重新取值，门禁不会停在过期状态
    LaunchedEffect(Unit) { aboutViewModel.refreshLoginState() }

    // 邀请码红点随「邀请有礼」直达行迁至「我的」页（2026-09-30 二次拍板），此处不再查询。

    // 页面滚动状态（供公共「回到顶部」浮球 BackToTopFab 复用）
    val scrollState = rememberScrollState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_about" },
        topBar = {
            // USS 统一标识（§4.7）：与 Flutter AboutPage AppBar key 同名。
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_about" },
                title = { Text(stringResource(R.string.about_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.about_back))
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
        ) {
            Spacer(Modifier.height(Tokens.Spacing.Xxl))

            // ── 应用图标（88dp 圆角 + 外侧细描边；对齐 Flutter about_page 头部）──
            // 2026-09-16 对齐 Flutter：使用真实应用图标（drawable-nodpi/app_logo.png，
            // 取自启动图标 192×192，与参考端 assets/icons/app_logo.png 同源同尺寸），
            // 替换原「主色底 + sports_esports」占位（Flutter 中该占位仅为资源缺失
            // errorBuilder 兜底，非基准形态）；白底图标叠 outlineVariant 细描边保证
            // 浅色主题下边界清晰（对齐 Flutter strokeAlignOutside 描边）。
            Image(
                painter = painterResource(R.drawable.app_logo),
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .size(88.dp)
                    .align(Alignment.CenterHorizontally)
                    .clip(RoundedCornerShape(Tokens.Radius.Xxl))
                    .border(
                        width = 1.dp,
                        color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f),
                        shape = RoundedCornerShape(Tokens.Radius.Xxl),
                    ),
            )

            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 应用名称（对齐 Flutter：titleLarge Bold 居中）──
            Text(
                text = stringResource(R.string.about_app_name),
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )

            Spacer(Modifier.height(Tokens.Spacing.Xs))

            // ── 开发者选项（2026-11-23：debug/harvest 构建**置顶**展示，避免"找不到"）──
            // 用户连续反馈"打开就没有开发者模式"——根因是卡片在长页底部且定位困难；
            // 调试构建直接放在版本号上方（第一屏可见），release 包仍靠连点解锁后显示在底部。
            if (devDebuggable) {
                DevRankHarvestSection()
                Spacer(Modifier.height(Tokens.Spacing.Lg))
            }

            // ── 版本号 + 数据包版本 = **一整块可点区域**（2026-11-23 用户要求）──
            // 之前只有「App 版本：vX」那行小字可点，字号小、手指难命中；现在把「App 版本 + 数据包版本」
            // 合并成一个填满宽度、带内边距的 Column，整块区域都响应连点（更容易点中）。
            // 7 次累计（**无超时清零**）；第 4 下起提示还差点几下；已解锁后不再计数。
            val packVersion = aboutState.packVersion
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .clickable {
                        if (devUnlocked || devDebuggable) {
                            // 调试构建本来就不用解锁；给一次明确反馈，避免「点了没反应」的误解
                            android.widget.Toast.makeText(
                                devContext,
                                "开发者选项已在页面上方（调试包无需解锁）",
                                android.widget.Toast.LENGTH_SHORT,
                            ).show()
                            return@clickable
                        }
                        devTapCount += 1
                        if (devTapCount >= 7) {
                            DevRankHarvestPrefs.unlock(devContext)
                            devUnlocked = true
                            devTapCount = 0
                            android.widget.Toast.makeText(
                                devContext,
                                "开发者选项已开启",
                                android.widget.Toast.LENGTH_SHORT,
                            ).show()
                        } else if (devTapCount >= 4) {
                            android.widget.Toast.makeText(
                                devContext,
                                "再点 ${7 - devTapCount} 下开启开发者选项",
                                android.widget.Toast.LENGTH_SHORT,
                            ).show()
                        }
                    }
                    .padding(vertical = Tokens.Spacing.Sm),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    text = stringResource(R.string.about_version_format, aboutState.appVersion),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (packVersion != null) {
                    Spacer(Modifier.height(Tokens.Spacing.Chip))
                    Text(
                        text = aboutState.packBuildId?.let {
                            stringResource(R.string.about_pack_version_with_build, packVersion, it)
                        } ?: stringResource(R.string.about_pack_version_format, packVersion),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextSecondary,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }

            // ── 开发者选项（版本号连点 7 次解锁；未解锁不出现在页面上）──
            if (devUnlocked && !devDebuggable) {
                Spacer(Modifier.height(Tokens.Spacing.Lg))
                DevRankHarvestSection()
            }

            Spacer(Modifier.height(Tokens.Spacing.Xl))

            HorizontalDivider(color = LoyThemeColors.Divider)

            // ── 公告与支持（2026-09-30 二次拍板：公告/邀请/反馈已「移动」至「我的」页直达行，
            // 此处整区移除——移动而非复制，避免双入口漂移；邀请红点随迁直达行。
            // Bug上报为安卓专属入口，就近并入下方「关于」分区） ──

            Spacer(Modifier.height(Tokens.Spacing.Xl))

            // ── 关于 ──
            SectionTitle(title = stringResource(R.string.about_group_about))
            AboutMenuItem(
                icon = Icons.Default.BugReport,
                title = stringResource(R.string.about_bug_report),
                onClick = { navController.navigate("bug_report") },
            )
            AboutMenuItem(
                icon = Icons.Default.AutoAwesome,
                title = stringResource(R.string.about_feature_intro),
                onClick = { showFeatureIntro = true },
            )
            // 检查更新（2026-09-16 页内化，对齐 Flutter _showVersionUpdate）：
            // 弹加载弹窗 → POST /check-update → 结果弹窗；不再跳转设置页。
            AboutMenuItem(
                icon = Icons.Default.SystemUpdate,
                title = stringResource(R.string.about_check_update),
                onClick = { aboutViewModel.checkUpdate() },
            )
            AboutMenuItem(
                icon = Icons.Default.FavoriteBorder,
                title = stringResource(R.string.about_support_author),
                onClick = { navController.navigate("support_author") },
            )
            // 彩蛋口令入口（可见行，命中口令才跳隐藏页）。
            // 口令原文 / 跳转 route / 下载项单点在 feature/account 的 EasterEggConfig，
            // 本页不写死任何字符串（L1-016 收敛变化点）。
            AboutMenuItem(
                icon = Icons.Default.Key,
                title = stringResource(R.string.about_passcode_entry),
                onClick = {
                    // 登录门禁：未登录不弹口令框，改为提示去登录（用户口径「登录才可以」）
                    if (!aboutState.isLoggedIn) {
                        showLoginRequired = true
                    } else {
                        passcodeInput = ""
                        aboutViewModel.clearEasterEggDeny()
                        showPasscode = true
                    }
                },
            )

            HorizontalDivider(color = LoyThemeColors.Divider)

            // ── 法律条款（对齐 Flutter _LegalLink：主色文字 + 箭头） ──
            // 2026-08-24 填充真实文档（移除原「暂未提供」占位）：
            // - 软件许可及服务协议 → LegalDocumentScreen 全文（route legal/service，标题覆盖一致）
            // - 隐私保护指引摘要 → 内联弹窗要点速览（_PrivacySummaryDialog）
            // - 隐私保护指引 → LegalDocumentScreen 全文（route legal/privacy_guide）
            LegalLink(
                title = stringResource(R.string.about_legal_service),
                onClick = { navController.navigate("legal/service") },
            )
            LegalLink(
                title = stringResource(R.string.about_privacy_summary),
                onClick = { showPrivacySummary = true },
            )
            LegalLink(
                title = stringResource(R.string.about_privacy_guide),
                onClick = { navController.navigate("legal/privacy_guide") },
            )

            Spacer(Modifier.height(Tokens.Spacing.Xl))

            // ── 底部备案与版权信息（对齐 Flutter _FooterInfo）──
            FooterInfo()

            Spacer(Modifier.height(Tokens.Spacing.Xxl))
        }
    }

    // 功能介绍对话框（状态驱动，对齐 Flutter _showFeatureIntro）。
    if (showFeatureIntro) {
        FeatureIntroDialog(onDismiss = { showFeatureIntro = false })
    }

    // 隐私保护指引摘要对话框（2026-08-24 填充要点速览，替代原「暂未提供」占位）。
    if (showPrivacySummary) {
        PrivacySummaryDialog(onDismiss = { showPrivacySummary = false })
    }

    // 检查更新·加载弹窗（不可关闭，对齐 Flutter barrierDismissible: false 加载弹窗）。
    if (aboutState.isCheckingUpdate) {
        AlertDialog(
            onDismissRequest = { /* 加载中不可误关（对齐 Flutter barrierDismissible=false） */ },
            title = { Text(stringResource(R.string.about_check_update)) },
            text = {
                Column {
                    Text(stringResource(R.string.about_version_format, aboutState.appVersion))
                    aboutState.packVersion?.let { packVersion ->
                        Text(
                            aboutState.packBuildId?.let {
                                stringResource(R.string.about_pack_version_with_build, packVersion, it)
                            } ?: stringResource(R.string.about_pack_version_format, packVersion),
                        )
                    }
                    Spacer(Modifier.height(Tokens.Spacing.Lg))
                    CircularProgressIndicator(
                        modifier = Modifier.align(Alignment.CenterHorizontally),
                        strokeWidth = 2.dp,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    Text(
                        stringResource(R.string.about_check_update_loading),
                        modifier = Modifier.align(Alignment.CenterHorizontally),
                    )
                }
            },
            confirmButton = {},
            dismissButton = {},
        )
    }

    // 检查更新·结果弹窗（对齐 Flutter 结果 AlertDialog：版本信息 + 结果文案 + 确定）。
    // 注：强更/热更文案亦在此展示（壳层拦截/下载弹窗归壳层链路处理，另有会话承接；
    // 本页只做页内检查交互与结果展示，不做强更阻断）。
    aboutState.updateResult?.let { resultText ->
        AlertDialog(
            onDismissRequest = aboutViewModel::consumeUpdateResult,
            title = { Text(stringResource(R.string.about_check_update)) },
            text = {
                Column {
                    Text(stringResource(R.string.about_version_format, aboutState.appVersion))
                    aboutState.packVersion?.let { packVersion ->
                        Text(
                            aboutState.packBuildId?.let {
                                stringResource(R.string.about_pack_version_with_build, packVersion, it)
                            } ?: stringResource(R.string.about_pack_version_format, packVersion),
                        )
                    }
                    Spacer(Modifier.height(Tokens.Spacing.Md))
                    Text(resultText)
                }
            },
            confirmButton = {
                TextButton(onClick = aboutViewModel::consumeUpdateResult) {
                    Text(stringResource(R.string.about_check_update_ok))
                }
            },
        )
    }

    // 彩蛋·需要登录提示弹窗（未登录时点「输入口令」弹出）。
    if (showLoginRequired) {
        AlertDialog(
            onDismissRequest = { showLoginRequired = false },
            title = { Text(stringResource(R.string.about_passcode_need_login_title)) },
            text = { Text(stringResource(R.string.about_passcode_need_login_desc)) },
            confirmButton = {
                TextButton(onClick = {
                    showLoginRequired = false
                    navController.navigate("login")
                }) { Text(stringResource(R.string.about_passcode_need_login_action)) }
            },
            dismissButton = {
                TextButton(onClick = { showLoginRequired = false }) {
                    Text(stringResource(R.string.about_dismiss))
                }
            },
        )
    }

    // 服务端放行 → 置位准入闸并跳彩蛋页（**必须先置位再导航**：彩蛋页是同步判定的），
    // 然后消费结果把 granted 复位（否则返回本页会再次触发导航，形成来回跳）。
    LaunchedEffect(aboutState.easterEggGranted) {
        if (aboutState.easterEggGranted) {
            aboutViewModel.consumeEasterEggResult()
            showPasscode = false
            passcodeInput = ""
            EasterEggUnlockState.unlock()
            navController.navigate(EasterEggConfig.ROUTE)
        }
    }

    // 彩蛋口令弹窗：提交后由**服务端**裁定（口令比对不在本端）；
    // 拒绝就地报错并保留输入，方便改错重试。
    if (showPasscode) {
        AlertDialog(
            onDismissRequest = { showPasscode = false },
            title = { Text(stringResource(R.string.about_passcode_dialog_title)) },
            text = {
                Column {
                    // 口令输入（B54 W2：基座输入框；错误说明仍在下方自绘）
                    LoyTextField(
                        value = passcodeInput,
                        onValueChange = {
                            passcodeInput = it
                            aboutViewModel.clearEasterEggDeny()
                        },
                        singleLine = true,
                        enabled = !aboutState.easterEggChecking,
                        isError = aboutState.easterEggDeny != null,
                        placeholder = stringResource(R.string.about_passcode_placeholder),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    aboutState.easterEggDeny?.let { deny ->
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        Text(
                            text = stringResource(deny.messageRes()),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }
                    if (aboutState.easterEggChecking) {
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                        CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !aboutState.easterEggChecking,
                    onClick = { aboutViewModel.checkEasterEggPasscode(passcodeInput) },
                ) { Text(stringResource(R.string.about_passcode_confirm)) }
            },
            dismissButton = {
                TextButton(onClick = { showPasscode = false }) {
                    Text(stringResource(R.string.about_dismiss))
                }
            },
        )
    }
}

/**
 * 服务端拒绝原因 → 文案资源。
 *
 * 三种拒绝必须给**不同**提示：尤其「口令对但账号无权限」要说清楚，
 * 否则用户会以为自己记错了口令而反复重试。
 */
private fun AboutViewModel.EasterEggDeny.messageRes(): Int = when (this) {
    AboutViewModel.EasterEggDeny.BAD_PASSCODE -> R.string.about_passcode_err_bad_passcode
    AboutViewModel.EasterEggDeny.NOT_ALLOWED -> R.string.about_passcode_err_not_allowed
    AboutViewModel.EasterEggDeny.NOT_CONFIGURED -> R.string.about_passcode_err_not_configured
    AboutViewModel.EasterEggDeny.ERROR -> R.string.about_passcode_err_error
}

// ── 子组件 ──

/**
 * 功能菜单项（对齐 Flutter _AboutMenuItem：icon + title + 右箭头，可选红点）。
 */
@Composable
private fun AboutMenuItem(
    icon: ImageVector,
    title: String,
    onClick: () -> Unit,
    showDot: Boolean = false,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = LoyThemeColors.TextPrimary,
            modifier = Modifier.size(20.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Md))
        Text(
            text = title,
            style = MaterialTheme.typography.bodyLarge,
            modifier = Modifier.weight(1f),
        )
        // 红点（对齐 Flutter Badge：邀请有礼等新功能提示）。
        if (showDot) {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Full))
                    .background(LoyThemeColors.Error),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
        }
        Icon(
            Icons.Default.ChevronRight,
            contentDescription = null,
            tint = LoyThemeColors.TextTertiary,
            modifier = Modifier.size(18.dp),
        )
    }
}

/** 法律条款链接（对齐 Flutter _LegalLink：主色文字 + 箭头）。 */
@Composable
private fun LegalLink(
    title: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.bodyMedium,
            color = LoyThemeColors.Primary,
            modifier = Modifier.weight(1f),
        )
        Icon(
            Icons.Default.ChevronRight,
            contentDescription = null,
            tint = LoyThemeColors.TextTertiary,
            modifier = Modifier.size(18.dp),
        )
    }
}

/** 底部备案与版权信息（对齐 Flutter _FooterInfo 文案）。 */
@Composable
private fun FooterInfo() {
    val style = MaterialTheme.typography.labelSmall.copy(
        color = LoyThemeColors.TextSecondary.copy(alpha = 0.6f),
        lineHeight = 1.8.em,
    )
    // 联系方式超链接（P2 收尾，2026-09-16）：对齐 Flutter about_page「联系方式」
    // 点击经外部浏览器打开 kContactWebsiteUrl（external_links.dart，B 站 UP 主空间）；
    // 此前为静态占位文本。URL 与参考端逐字一致（唯一真相源参考端 external_links.dart）。
    val context = LocalContext.current
    val contactUrl = "https://space.bilibili.com/343912815?spm_id_from=333.1007.0.0"
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Xxl),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = stringResource(R.string.about_footer_contact),
            style = style,
            modifier = Modifier.clickable {
                runCatching {
                    context.startActivity(
                        android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(contactUrl)),
                    )
                }
            },
        )
        Text(text = stringResource(R.string.about_footer_icp), style = style)
        Text(text = stringResource(R.string.about_footer_algorithm), style = style)
        Text(text = "© 2026 Loy Showdown Team. All rights reserved.", style = style)
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = "Loy Showdown · Luoyi Battle Platform",
            style = style.copy(fontSize = Tokens.Text.TinySize, color = LoyThemeColors.TextSecondary.copy(alpha = 0.4f)),
        )
    }
}

/**
 * 功能介绍对话框（对齐 Flutter _showFeatureIntro 静态文本）。
 */
@Composable
private fun FeatureIntroDialog(onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.about_feature_intro)) },
        text = {
            Column {
                FeatureItem(stringResource(R.string.about_feature_showdown_title), stringResource(R.string.about_feature_showdown_desc))
                FeatureItem(stringResource(R.string.about_feature_tools_title), stringResource(R.string.about_feature_tools_desc))
                FeatureItem(stringResource(R.string.about_feature_pokedex_title), stringResource(R.string.about_feature_pokedex_desc))
                FeatureItem(stringResource(R.string.about_feature_calc_title), stringResource(R.string.about_feature_calc_desc))
                FeatureItem(stringResource(R.string.about_feature_speed_title), stringResource(R.string.about_feature_speed_desc))
                FeatureItem(stringResource(R.string.about_feature_team_title), stringResource(R.string.about_feature_team_desc))
                FeatureItem(stringResource(R.string.about_feature_type_chart_title), stringResource(R.string.about_feature_type_chart_desc))
                FeatureItem(stringResource(R.string.about_feature_other_title), stringResource(R.string.about_feature_other_desc))
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.about_dismiss)) }
        },
    )
}

/** 功能介绍条目。 */
@Composable
private fun FeatureItem(title: String, desc: String) {
    Row(modifier = Modifier.padding(vertical = Tokens.Spacing.Xs)) {
        Text(
            text = "• $title",
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.SemiBold,
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = desc,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextSecondary,
        )
    }
}

/**
 * 隐私保护指引摘要对话框（2026-08-24 填充，要点速览）。
 *
 * 实际实现效果：内联展示《隐私保护指引》核心要点（收集/处理/同意与撤回/联系方式），
 * 与「隐私保护指引」全文页（LegalDocumentScreen）互为入口；全文以 temp_references/docs/
 * 隐私政策_App版.md（v0.4 草案）为准。
 */
@Composable
private fun PrivacySummaryDialog(onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.about_privacy_summary)) },
        text = {
            Column(
                modifier = Modifier
                    .verticalScroll(rememberScrollState())
                    .heightIn(max = 400.dp),
            ) {
                PrivacySummaryItem(stringResource(R.string.about_privacy_collect_title), stringResource(R.string.about_privacy_collect_desc))
                PrivacySummaryItem(stringResource(R.string.about_privacy_local_title), stringResource(R.string.about_privacy_local_desc))
                PrivacySummaryItem(stringResource(R.string.about_privacy_consent_title), stringResource(R.string.about_privacy_consent_desc))
                PrivacySummaryItem(stringResource(R.string.about_privacy_rights_title), stringResource(R.string.about_privacy_rights_desc))
                PrivacySummaryItem(stringResource(R.string.about_privacy_contact_title), stringResource(R.string.about_privacy_contact_desc))
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.about_got_it)) }
        },
    )
}

/** 隐私摘要条目（加粗标题 + 说明）。 */
@Composable
private fun PrivacySummaryItem(title: String, desc: String) {
    Column(modifier = Modifier.padding(bottom = Tokens.Spacing.Md)) {
        Text(
            text = title,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = desc,
            style = MaterialTheme.typography.bodySmall,
            lineHeight = 20.sp,
            color = LoyThemeColors.TextSecondary,
        )
    }
}
