package com.loyshowdown.app.ui
import androidx.hilt.navigation.compose.hiltViewModel
import com.loyshowdown.feature.social.ui.screens.ProposalSubmitScreen
import com.loyshowdown.feature.social.ui.screens.MyProposalsScreen

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SportsEsports
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Build
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.SportsEsports
import androidx.compose.material3.Icon
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.navigation.NavDestination.Companion.hierarchy
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.hilt.navigation.compose.hiltViewModel
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.feature.social.ui.screens.ArticleDetailScreen
import com.loyshowdown.feature.battleui.BattleListScreen
import com.loyshowdown.feature.tools.ui.screens.EvaluationScreen
import com.loyshowdown.app.ui.screens.LeaderboardScreen
import com.loyshowdown.app.web.WebShellActivity
import com.loyshowdown.feature.social.ui.screens.ArticleEditorScreen
import com.loyshowdown.feature.social.ui.screens.ArticleZoneScreen
import com.loyshowdown.feature.battleui.BattleScreen
import com.loyshowdown.app.ui.screens.PartyHubScreen
import com.loyshowdown.feature.tools.ui.screens.DamageCalcScreen
import com.loyshowdown.feature.tools.ui.screens.DataHubScreen
import com.loyshowdown.feature.aiassistant.ui.screens.AiAssistantScreen
import com.loyshowdown.feature.aiassistant.ui.screens.AiModelProfilesScreen
import com.loyshowdown.feature.social.ui.screens.CommunityProposalScreen
import com.loyshowdown.feature.tools.ui.screens.TraitRatingShareScreen
import com.loyshowdown.feature.account.ui.screens.LoginRegisterScreen
import com.loyshowdown.feature.message.ui.screens.MessageCenterScreen
import com.loyshowdown.feature.team.ui.screens.PetBuildEditScreen
import com.loyshowdown.feature.team.ui.screens.PetBuildListScreen
import com.loyshowdown.feature.tools.ui.screens.PetCompareScreen
import com.loyshowdown.feature.tools.ui.screens.PetCompareSelectScreen
import com.loyshowdown.feature.tools.ui.screens.PetDataDetailScreen
import com.loyshowdown.feature.tools.ui.screens.PetDetailScreen
import com.loyshowdown.feature.tools.ui.screens.PetListScreen
import com.loyshowdown.feature.tools.ui.screens.LineupExtractedBuildDetailScreen
import com.loyshowdown.feature.team.ui.screens.PlazaLineupDetailScreen
import com.loyshowdown.feature.team.ui.screens.PlazaLineupScreen
import com.loyshowdown.feature.team.ui.screens.PlazaPetBuildDetailScreen
import com.loyshowdown.app.ui.screens.ProfileScreen
import com.loyshowdown.feature.tools.ui.screens.ToolsHubScreen
import com.loyshowdown.app.ui.screens.SettingsAccountScreen
import com.loyshowdown.app.ui.screens.SettingsAppearanceScreen
import com.loyshowdown.app.ui.screens.BoxSecondScreen
import com.loyshowdown.app.ui.screens.SettingsAssistantScreen
import com.loyshowdown.app.ui.screens.SettingsBattleScreen
import com.loyshowdown.app.ui.screens.SettingsDeveloperScreen
import com.loyshowdown.app.ui.screens.SettingsPrivacyScreen
import com.loyshowdown.app.ui.screens.SettingsScreen
import com.loyshowdown.feature.account.ui.screens.LegalDocType
import com.loyshowdown.feature.account.ui.screens.LegalDocumentScreen
import com.loyshowdown.app.ui.components.PrivacyReconsentGate
import com.loyshowdown.feature.social.ui.screens.UserProfileScreen
import com.loyshowdown.app.ui.screens.ShowdownHubScreen
import com.loyshowdown.feature.tools.ui.screens.SkillDetailScreen
import com.loyshowdown.feature.tools.ui.screens.SkillListScreen
import com.loyshowdown.feature.tools.ui.screens.SpeedRankingScreen
import com.loyshowdown.feature.team.ui.screens.TeamEditScreen
import com.loyshowdown.feature.tools.ui.screens.TermGlossaryDetailScreen
import com.loyshowdown.feature.tools.ui.screens.TermGlossaryScreen
import com.loyshowdown.feature.tools.ui.screens.TransmissionScreen
import com.loyshowdown.feature.account.easter.EasterEggConfig
import com.loyshowdown.feature.account.ui.screens.AboutScreen
import com.loyshowdown.feature.account.ui.screens.EasterEggScreen
import com.loyshowdown.feature.battleui.AiBattleMatchmakingScreen
import com.loyshowdown.feature.battleui.DraftBattleScreen
import com.loyshowdown.feature.battleui.DraftLiveScreen
import com.loyshowdown.feature.message.ui.screens.AnnouncementListScreen
import com.loyshowdown.feature.message.ui.screens.AntiHarassmentScreen
import com.loyshowdown.feature.battleui.BattleAssistantScreen
import com.loyshowdown.feature.battleui.BattleDetailScreen
import com.loyshowdown.feature.message.ui.screens.ChatScreen
import com.loyshowdown.feature.message.ui.screens.ChatSettingsScreen
import com.loyshowdown.feature.social.ui.screens.ContactsScreen
import com.loyshowdown.feature.message.ui.screens.ConversationListScreen
import com.loyshowdown.feature.account.ui.screens.EditProfileScreen
import com.loyshowdown.feature.account.ui.screens.EmailBindScreen
import com.loyshowdown.feature.tools.ui.screens.EvaluationDetailScreen
import com.loyshowdown.feature.account.ui.screens.FeedbackScreen
import com.loyshowdown.feature.account.ui.screens.BugReportScreen
import com.loyshowdown.feature.social.ui.screens.FollowListScreen
import com.loyshowdown.feature.account.ui.screens.ForgotPasswordScreen
import com.loyshowdown.feature.message.ui.screens.LikesReceivedScreen
import com.loyshowdown.feature.team.ui.screens.LineupScanScreen
import com.loyshowdown.feature.team.ui.screens.LineupShareScreen
import com.loyshowdown.feature.message.ui.screens.MessageSettingsScreen
import com.loyshowdown.feature.message.ui.screens.NewFollowersScreen
import com.loyshowdown.feature.message.ui.screens.OfficialMessagesScreen
import com.loyshowdown.feature.team.ui.screens.PetBuildDetailScreen
import com.loyshowdown.feature.tools.ui.screens.PetVersionAdjustmentsScreen
import com.loyshowdown.feature.message.ui.screens.ReplyMentionScreen
import com.loyshowdown.app.ui.screens.SplashScreen
import com.loyshowdown.feature.social.ui.screens.SupportAuthorScreen
import com.loyshowdown.feature.battleui.DebugBattleScreen
import com.loyshowdown.feature.battleui.FloatingBattleTestScreen
import com.loyshowdown.app.ui.screens.ShareBackgroundCropScreen
import com.loyshowdown.feature.tools.ui.screens.TypeChartScreen
import com.loyshowdown.feature.team.ui.screens.LineupScanResultScreen
import com.loyshowdown.feature.battleui.ManualAnchorScreen
import com.loyshowdown.feature.battleui.OnlineBattleScreen
import com.loyshowdown.app.ui.components.MatchChallengePopup
import com.loyshowdown.app.ui.components.SampleContributionOnboardingOverlay
import com.loyshowdown.app.ui.components.TraitQuizDialog
import com.loyshowdown.app.ui.components.DevProgressDialog
import com.loyshowdown.app.viewmodel.TraitQuizViewModel
import com.loyshowdown.app.viewmodel.DevProgressViewModel
import com.loyshowdown.feature.battleui.ChallengeViewModel
import android.app.Activity
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.ui.platform.LocalContext
import androidx.compose.material3.windowsizeclass.ExperimentalMaterial3WindowSizeClassApi
import androidx.compose.material3.windowsizeclass.WindowWidthSizeClass
import androidx.compose.material3.windowsizeclass.calculateWindowSizeClass
import com.loyshowdown.app.BuildConfig
import com.loyshowdown.core.ui.components.AdaptiveContent
import com.loyshowdown.app.ui.debug.DebugUiSnapshotOverlay
import com.loyshowdown.app.theme.AppThemeProvider
import com.loyshowdown.core.ui.theme.LoyMotionSpec
import com.loyshowdown.core.ui.theme.LoyShowdownTheme
import com.loyshowdown.core.ui.theme.ThemeRegistry
import com.loyshowdown.feature.battleui.BattleAssistantViewModel
import com.loyshowdown.feature.battleui.LineupRecognitionViewModel
import com.loyshowdown.app.di.FloatingBallEntryPoint
import com.loyshowdown.app.viewmodel.ThemeViewModel
import com.loyshowdown.feature.account.viewmodel.ProfileViewModel
import com.loyshowdown.app.R
import dagger.hilt.android.EntryPointAccessors

// ── S1 壳层基建（2026-09-16）新增依赖 ──
import android.widget.Toast
import androidx.compose.runtime.DisposableEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.material.icons.outlined.MarkEmailRead
import com.loyshowdown.app.service.AppUpdateManager
import com.loyshowdown.app.ui.components.AppUpdateDialog
import com.loyshowdown.app.ui.components.HotUpdateDialog
import com.loyshowdown.app.ui.components.UnsatisfiableUpdateDialog
import com.loyshowdown.app.viewmodel.ShellViewModel

// ── ADR-051：底部导航自动隐藏（沉浸模式）──
// 判定器 / 嵌套滚动连接器 / 跨端几何 / 过渡规格均在同包 BottomBarAutoHide.kt（单一职责，
// 不继续膨胀本文件；L2-008）。此处只装配。
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionLayout
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.ui.input.nestedscroll.nestedScroll

/**
 * 底部导航栏目标。
 *
 * 4-tab 结构（对齐 Flutter main.dart MainShell，2026-08-15 对齐；2026-08-26 重命名配置→队伍）：
 * Showdown（对战主入口）/ 工具（Hub）/ 队伍（PartyHub，三子 tab）/ 我的（账号+设置）
 *
 * Flutter 对照：
 * - Tab 0: label="Showdown", icon=Icons.sports_esports → ShowdownHubPage
 * - Tab 1: label="工具", icon=Icons.Build → ToolsHubPage
 * - Tab 2: label="队伍", icon=Icons.Circle（精灵球扁平化） → PartyHubPage
 * - Tab 3: label="我的", icon=Icons.person → ProfilePage
 */
private data class BottomNavItem(
    val route: String,
    @StringRes val labelResId: Int,
    val selectedIcon: ImageVector,
    val unselectedIcon: ImageVector,
)

private val bottomNavItems = listOf(
    BottomNavItem("showdown", R.string.nav_showdown, Icons.Filled.SportsEsports, Icons.Outlined.SportsEsports),
    BottomNavItem("tools", R.string.nav_tools, Icons.Filled.Build, Icons.Outlined.Build),
    // 2026-11-03 B4-8 像素级对齐批（实机巡检发现）：队伍 tab 图标原为 Icons.Filled.Circle/
    // Outlined.Circle（一个实心/空心圆点，明显是占位未替换），与其余三个 tab 的语义图标不一致，
    // 底部导航看起来像「坏图」。改为 Groups（人群=队伍/阵容）。
    BottomNavItem("party", R.string.nav_party, Icons.Filled.Groups, Icons.Outlined.Groups),
    BottomNavItem("profile", R.string.nav_profile, Icons.Filled.Person, Icons.Outlined.Person),
)

/**
 * 应用根 Composable — 导航宿主 + 底部导航栏。
 *
 * @param lineupRecognitionViewModel 阵容识别 ViewModel
 * @param battleAssistantViewModel 战斗助手 ViewModel
 *
 * ✅ 符合 L2-015~018（Kotlin 编码：ViewModel + StateFlow）
 */
@OptIn(ExperimentalSharedTransitionApi::class)
@Composable
// internal：根导航 Composable（app 壳内部装配，M3 API 表面收敛后不对外暴露；
// MainActivity 同模块调用不受影响）。参数 ViewModel 均为 app 内部实现。
internal fun LoyShowdownApp(
    lineupRecognitionViewModel: LineupRecognitionViewModel,
    battleAssistantViewModel: BattleAssistantViewModel,
    challengeViewModel: ChallengeViewModel = hiltViewModel(),
    initialDeepLinkRoute: String? = null,
) {
    // 主题模式（P1-10 修复「主题切换未生效」2026-09-16）：设置页/我的页主题选择器
    // 写入 SettingsDataStore(theme_mode)，此处读回并覆写 LoyShowdownTheme 暗色开关。
    // null = 跟随系统（isSystemInDarkTheme）；true/false = 夜间/日间强制。
    val themeViewModel: ThemeViewModel = hiltViewModel()
    val darkThemeOverride by themeViewModel.darkThemeOverride.collectAsStateWithLifecycle()
    // ADR-274 P1-Android：主题包 + 用户覆盖（AppThemeProvider 是主壳/浮窗共用真相源）。
    // 只在三者变化时解析一次，避免每次重组都跑解析（L1-009）。
    val isDark = darkThemeOverride ?: isSystemInDarkTheme()
    val themePackId = AppThemeProvider.themePackId
    val themeOverrides = AppThemeProvider.themeOverrides
    val themeSpec = remember(isDark, themePackId, themeOverrides) {
        ThemeRegistry.resolve(
            packId = themePackId,
            isDark = isDark,
            radiusScale = themeOverrides.radiusScale,
            motionScale = themeOverrides.motionScale,
            fontFamily = themeOverrides.fontFamily,
        )
    }
    LoyShowdownTheme(darkTheme = isDark, spec = themeSpec) {
        Surface(
            modifier = Modifier.fillMaxSize(),
            color = MaterialTheme.colorScheme.background
        ) {
            val navController = rememberNavController()
            val navBackStackEntry by navController.currentBackStackEntryAsState()
            val currentDestination = navBackStackEntry?.destination
            // 样本贡献引导开关（方案2 落地，2026-08-24）：只订阅布尔派生流——
            // 识别会话期间 LineupRecognitionViewModel.uiState 高频发射，整包订阅会
            // 连锁重组整个 App 壳（消费点仅下方 SampleContributionOnboardingOverlay）。
            val sampleOnboardingEligible by lineupRecognitionViewModel.sampleOnboardingEligible.collectAsStateWithLifecycle()
            @OptIn(ExperimentalMaterial3WindowSizeClassApi::class)
            val windowSizeClass = calculateWindowSizeClass(activity = LocalContext.current as Activity)

            // ── 壳层横切状态 ──
            // ShellViewModel 承载：每日 splash 判定 / 会话过期提示 / 邮箱验证提醒 / 未读角标
            // 30s 轮询 / 更新检查决策 / ADR-051 底栏沉浸模式开关。
            // 声明位置提前到 Scaffold 之前：底栏（bottomBar 槽）需在装配期读沉浸模式开关
            // （ADR-051 AD-3）。`hiltViewModel()` 解析 LocalViewModelStoreOwner（Activity 级），
            // 故此处与函数后段的既有消费点解析到**同一实例**。
            val shellViewModel: ShellViewModel = hiltViewModel()
            val immersiveBottomNav by shellViewModel.immersiveBottomNav.collectAsStateWithLifecycle()
            // ADR-051 AD-5/AD-6：底栏滚动显隐 —— 状态机与连接器单点在 BottomBarAutoHide.kt，
            // 壳层只消费 hidden 结果（L1-016）。
            val bottomBarHideState = rememberBottomBarAutoHideState()
            val bottomBarScrollConnection = remember(bottomBarHideState) {
                BottomBarScrollConnection(bottomBarHideState)
            }
            // 路由切换 / 关闭沉浸模式 → 复位为显示态（ADR-051 AD-6「路由切换必显」）
            LaunchedEffect(currentDestination?.route, immersiveBottomNav) {
                bottomBarHideState.reset()
            }

            Box(modifier = Modifier.fillMaxSize()) {
            Scaffold(
                // 2026-08-22 修复「顶部空位」：外层 Scaffold 显式置零 windowInsets——
                // 否则默认 contentWindowInsets(statusBars) 与内层页面 Scaffold 的
                // contentWindowInsets 双重叠加（134px×2），导致顶部出现大段空白。
                // 顶部安全区统一由内层页面处理：tab 根页走内层 Scaffold contentPadding，
                // 子页面走 HarmonyTopBar windowInsetsPadding(statusBars)。
                contentWindowInsets = WindowInsets(0, 0, 0, 0),
                bottomBar = {
                    // 对齐 Flutter MainShell：底部导航仅 4 个 tab 根路由显示；
                    // push 的子页面（详情/编辑/对战等）为全屏独立页面，无底部导航。
                    val isTabRoute = currentDestination?.route in setOf(
                        "showdown", "tools", "party", "profile",
                    )
                    // ADR-051：沉浸模式下由滚动方向收起（内容前进→隐藏 / 回看→显示；
                    // 方向口径与阈值见 BottomBarAutoHide.kt）。关闭开关即恒显示；
                    // 路由切换由上方 LaunchedEffect 复位（AD-6「路由切换必显」）。
                    val isBottomBarVisible = isTabRoute &&
                        (!immersiveBottomNav || !bottomBarHideState.hidden)
                    // 显隐需位移 + 尺寸双动画：仅滑出会保留测量高度、不归还纵向空间；
                    // 仅收起则无位移感。时长与缓动取自 design-tokens animation（ADR-051 §3.3）。
                    AnimatedVisibility(
                        visible = isBottomBarVisible,
                        enter = slideInVertically(animationSpec = bottomBarSlideSpec()) { it } +
                            expandVertically(animationSpec = bottomBarSizeSpec()),
                        exit = slideOutVertically(animationSpec = bottomBarSlideSpec()) { it } +
                            shrinkVertically(animationSpec = bottomBarSizeSpec()),
                    ) {
                        NavigationBar(
                            // USS 统一标识（§4.7）：与 Flutter MainShell NavigationBar key 同名。
                            modifier = Modifier
                                .semantics { testTag = "nav_bar_bottom" }
                                .fillMaxWidth()
                                // ADR-051 §3.1 跨端几何契约：总高 = max(bottomNavHeight,
                                // bottomNavMinContentHeight + 系统底部安全区)。安全区仍由 M3
                                // 自带 windowInsetsPadding 在本高度内避让，故内容区 = 总高 − 安全区。
                                // 此前不设高度、沿用 M3 默认（80dp 再叠加安全区，实测约 108~114dp），
                                // 比 Flutter / Web 的 84 总高多占约 24~30dp。
                                .height(bottomBarTotalHeight()),
                        ) {
                            bottomNavItems.forEach { item ->
                                val selected = currentDestination?.hierarchy?.any {
                                    it.route == item.route
                                } == true
                                val label = stringResource(item.labelResId)
                                NavigationBarItem(
                                    selected = selected,
                                    onClick = {
                                        navController.navigate(item.route) {
                                            popUpTo(navController.graph.findStartDestination().id) {
                                                saveState = true
                                            }
                                            launchSingleTop = true
                                            restoreState = true
                                        }
                                    },
                                    icon = {
                                        Icon(
                                            imageVector = if (selected) item.selectedIcon else item.unselectedIcon,
                                            contentDescription = label,
                                        )
                                    },
                                    label = { Text(label) },
                                    // USS 统一标识（§4.7）：与 Flutter NavigationDestination key 同名。
                                    modifier = Modifier.semantics { testTag = "nav_tab_${label}" },
                                )
                            }
                        }
                    }
                }
            ) { innerPadding ->
                AdaptiveContent(windowSizeClass.widthSizeClass) {
                    // USS 统一标识（§4.7）：tab 内容根。与 Flutter MainShell SizedBox.expand key 同名。
                    val navContentTag = when (currentDestination?.route) {
                        "showdown" -> "nav_content_showdown"
                        "tools" -> "nav_content_tools"
                        "party" -> "nav_content_party"
                        "profile" -> "nav_content_profile"
                        else -> null
                    }
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .then(
                                if (navContentTag != null) {
                                    Modifier.semantics { testTag = navContentTag }
                                } else {
                                    Modifier
                                },
                            ),
                    ) {
                        SharedTransitionLayout {
                            val sharedScope = this
                        NavHost(
                            navController = navController,
                            startDestination = "showdown",
                            // ADR-286 D1：全局转场——Tab 切换 fade-through 220ms；Push/Pop 走
                            // 轻位移+淡入，禁用 navigation-compose 默认的 700ms 全屏淡化。
                            enterTransition = {
                                fadeIn(LoyMotionSpec.switch()) + scaleIn(LoyMotionSpec.switch(), initialScale = 0.985f)
                            },
                            exitTransition = { fadeOut(LoyMotionSpec.exit()) },
                            popEnterTransition = { fadeIn(LoyMotionSpec.exit()) },
                            popExitTransition = { fadeOut(LoyMotionSpec.exit()) },
                            // ADR-051 AD-5：底栏显隐的滚动观测点。挂在 NavHost 上 —— 它是全部
                            // 屏幕内容的公共祖先，各页私有滚动容器的纵向增量由此向上冒泡，
                            // 无需逐页改造滚动状态（4 个 tab 根页的滚动状态壳层不可见）。
                            modifier = Modifier
                                .padding(innerPadding)
                                .nestedScroll(bottomBarScrollConnection),
                        ) {
                    // ── 底部 tab 页 ──
                    composable("showdown") {
                        ShowdownHubScreen(
                            navController = navController,
                        )
                    }
                    composable("tools") {
                        ToolsHubScreen(
                            navController = navController,
                        )
                    }
                    // ShowdownHub 全局搜索提交入口（2026-08-23）：push 独立的工具结果页，
                    // 对齐 Flutter QueryHubPage(initialQuery:) 的 Navigator.push 行为
                    // （保留底部 tab 的「tools」原样，避免破坏底部导航选中态判定）。
                    composable(
                        route = "tools_search?initialQuery={initialQuery}",
                        arguments = listOf(
                            navArgument("initialQuery") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = ""
                            },
                        ),
                    ) { backStackEntry ->
                        ToolsHubScreen(
                            navController = navController,
                            initialQuery = backStackEntry.arguments?.getString("initialQuery").orEmpty(),
                        )
                    }
                    composable("party") {
                        PartyHubScreen(
                            navController = navController,
                        )
                    }
                    composable("profile") {
                        ProfileScreen(
                            navController = navController,
                        )
                    }

                    // ── push 路由（Hub 入口 / 详情页） ──
                    // battle 支持 AiBattleReady/匹配页带参开局（teamId/aiGrade/aiTeam 可选，
                    // 不填 = 进入选队阶段，兼容 ShowdownHub 单打等无参入口）。
                    // aiSource（P1-21）：explicit=主动选 AI / fallback=66 匹配超时回退（落库训练口径）。
                    // draft/starter（ADR-113 选秀反制模式）：draft=1 = 选秀局开局（队伍/AI 配装/
                    // lives/draftToken 经 DraftBattleSessionStore 会话载荷传入）；starter = 选秀页
                    // 已定首发索引（-1 = 未定，走常规首发确认）。
                    composable(
                        route = "battle?teamId={teamId}&aiGrade={aiGrade}&aiTeam={aiTeam}&aiSource={aiSource}&draft={draft}&starter={starter}",
                        arguments = listOf(
                            navArgument("teamId") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            navArgument("aiGrade") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            // 匹配页生成的 AI 队伍 formUid 列表（逗号分隔，保证「匹配到的对手 = 实际对手」）。
                            navArgument("aiTeam") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            navArgument("aiSource") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            // ADR-113：选秀局旗标（"1" = 选秀局；StringType 避免 BoolType 判空限制）。
                            navArgument("draft") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            // ADR-113：选秀页已定首发（"-1" = 未定）。
                            navArgument("starter") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                        ),
                    ) { backStackEntry ->
                        BattleScreen(
                            navController = navController,
                            showBack = true,
                            teamId = backStackEntry.arguments?.getString("teamId"),
                            aiGrade = backStackEntry.arguments?.getString("aiGrade"),
                            aiTeamUids = backStackEntry.arguments?.getString("aiTeam")
                                ?.split(",")?.filter { it.isNotBlank() } ?: emptyList(),
                            aiSource = backStackEntry.arguments?.getString("aiSource"),
                            isDraft = backStackEntry.arguments?.getString("draft") == "1",
                            starter = backStackEntry.arguments?.getString("starter")?.toIntOrNull() ?: -1,
                        )
                    }
                    composable("pets") {
                        PetListScreen(
                            navController = navController,
                            sharedTransitionScope = sharedScope,
                            animatedVisibilityScope = this,
                        )
                    }
                    composable(
                        route = "pets/{petId}",
                        arguments = listOf(navArgument("petId") { type = NavType.StringType }),
                        // ADR-286 D2：整屏转场由共享元素承担运动，容器只做 150ms 淡入淡出，
                        // 避免「飞行 + 滑动」双重位移。
                        enterTransition = { fadeIn(tween(150)) },
                        exitTransition = { fadeOut(tween(150)) },
                        popEnterTransition = { fadeIn(tween(150)) },
                        popExitTransition = { fadeOut(tween(150)) },
                    ) { backStackEntry ->
                        val petId = backStackEntry.arguments?.getString("petId") ?: ""
                        val webShellContext = LocalContext.current
                        PetDetailScreen(
                            petId = petId,
                            navController = navController,
                            sharedTransitionScope = sharedScope,
                            animatedVisibilityScope = this,
                            // ADR-463 S4：标签/引用/完整评论走 Web 单源页（ADR-385 §6.8）。
                            onOpenWebPage = { path ->
                                webShellContext.startActivity(
                                    WebShellActivity.createBundledIntent(webShellContext, path),
                                )
                            },
                        )
                    }
                    // P1-7：阵容拆分配置详情（精灵详情「配置」Tab 阵容拆分分区跳入）。
                    composable(
                        route = "lineup_extracted_build_detail/{lineupId}?petName={petName}",
                        arguments = listOf(
                            navArgument("lineupId") { type = NavType.StringType },
                            navArgument("petName") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                        ),
                    ) { backStackEntry ->
                        LineupExtractedBuildDetailScreen(
                            lineupId = backStackEntry.arguments?.getString("lineupId") ?: "",
                            petName = backStackEntry.arguments?.getString("petName") ?: "",
                            navController = navController,
                        )
                    }
                    // g1 修复（2026-08-21）：teams 路由支持可选 teamId，
                    // 编辑已有队伍带 teamId，新建不带（TeamEditScreen 按 teamId 加载）。
                    // autoImport（2026-08-22）：队伍列表「剪贴板导入」FAB 带入，
                    // 页面加载时自动读取剪贴板阵容码并预填导入对话框（对齐 Flutter autoImportClipboard）。
                    // tempLineup（2026-08-22）：临时阵容面板「去编辑」带入，
                    // TeamEditViewModel 读取 TempLineupStore 预填槽位并清空（草稿消费语义）。
                    // scanResult（P0-5，2026-09-01）：扫描结果页「确认导入阵容」带入
                    // LineupRecognizerResult.toJson，TeamEditViewModel 静默预填槽位
                    //（对齐 Flutter TeamEditPage.initialScanResult；区别于 autoImport 弹窗流程）。
                    // scanImportCode（ADR-063 D4，2026-09-25）：扫描页解码「导入队伍」带入
                    // 阵容码文本（Uri.encode），TeamEditScreen 自动预填导入对话框并解析。
                    composable(
                        route = "teams?teamId={teamId}&autoImport={autoImport}&tempLineup={tempLineup}&scanResult={scanResult}&scanImportCode={scanImportCode}&scanImagePath={scanImagePath}",
                        arguments = listOf(
                            navArgument("teamId") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            navArgument("autoImport") {
                                type = NavType.BoolType
                                // 注意：Navigation 2.x 的 BoolType 不支持 nullable=true
                                // （构建 NavGraph 时抛 IllegalArgumentException: boolean does not allow nullable values），
                                // 可选查询参数用 defaultValue=false 表达可选即可。
                                defaultValue = false
                            },
                            navArgument("tempLineup") {
                                type = NavType.BoolType
                                defaultValue = false
                            },
                            navArgument("scanResult") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            navArgument("scanImportCode") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            // 2026-10-27：扫码原图落盘路径（filesDir/scan_images/…），修正界面内
                            // 对照原图逐条核对缺失项；粘贴导入 / OCR 旁路为 null。
                            navArgument("scanImagePath") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                        ),
                    ) { backStackEntry ->
                        val teamId = backStackEntry.arguments?.getString("teamId")
                        val autoImport = backStackEntry.arguments?.getBoolean("autoImport") ?: false
                        val tempLineupImport = backStackEntry.arguments?.getBoolean("tempLineup") ?: false
                        val scanResult = backStackEntry.arguments?.getString("scanResult") ?: ""
                        val scanImportCode = backStackEntry.arguments?.getString("scanImportCode") ?: ""
                        val scanImagePath = backStackEntry.arguments?.getString("scanImagePath") ?: ""
                        TeamEditScreen(
                            navController = navController,
                            teamId = teamId,
                            autoImportClipboard = autoImport,
                            tempLineupImport = tempLineupImport,
                            scanResult = scanResult,
                            scanImportCode = scanImportCode,
                            scanImagePath = scanImagePath,
                        )
                    }
                    composable("damage") {
                        DamageCalcScreen(
                            navController = navController,
                        )
                    }
                    // 专业版重构稿（2026-11-05）：直接威力 / 六维增减标注 / 可折叠增减益 / 纯呈现结果页。
                    // [TODO] 验收通过后由 "damage" 路由切换为本页，本入口届时移除。
                    composable("damage_pro") {
                        com.loyshowdown.feature.tools.ui.screens.DamageCalcProScreen(
                            navController = navController,
                        )
                    }
                    // [收敛下线 B25 · ADR-238]：原独立 "advisor" 路由（battle-ui AdvisorScreen，
                    // 全仓零入口，ADR-201 D5 已拍板删除/接线）已删除——军师唯一入口 = 悬浮助手
                    // 三页（ADR-206 overlay AdvisorPage）。git 历史保留原实现可考。
                    // 对战助手（对齐 Flutter battle_assistant_page 分析页，2026-08-23 新建）。
                    // coins：App 壳经 ProfileViewModel 注入当前洛奕币余额（未登录/未加载为 null，
                    // 页内 coins==null 放行由后端扣费兜底，2026-08-26 契约注入）。
                    // [收敛下线-2026-09-02]：ShowdownHub「战斗助手」入口已移除（改悬浮助手智能入口），
                    // 本路由暂无可达入口——代码保留（BattleAssistantViewModel 仍被悬浮链路预选合并引用），
                    // 待「自动悬浮战斗助手」规划确定后清理或复用。
                    composable("battle_assistant") {
                        val profileVm: ProfileViewModel = hiltViewModel()
                        val profileUiState by profileVm.uiState.collectAsStateWithLifecycle()
                        BattleAssistantScreen(
                            navController = navController,
                            coins = profileUiState.coins,
                        )
                    }

                    composable("settings") {
                        SettingsScreen(
                            navController = navController,
                        )
                    }
                    // ── 设置二级页（B5 2026-10-28 拆页批：一级只留分组入口）──
                    composable("settings_account") {
                        SettingsAccountScreen(navController = navController)
                    }
                    composable("settings_appearance") {
                        SettingsAppearanceScreen(navController = navController)
                    }
                    composable("settings_battle") {
                        SettingsBattleScreen(navController = navController)
                    }
                    composable("settings_assistant") {
                        SettingsAssistantScreen(navController = navController)
                    }
                    // 第二屏（盒子）设置页（ADR-426）：从「我的」页直达，绕开设置页路由差异。
                    composable("box_second_screen") {
                        BoxSecondScreen(navController = navController)
                    }
                    composable("settings_privacy") {
                        SettingsPrivacyScreen(navController = navController)
                    }
                    composable("settings_developer") {
                        SettingsDeveloperScreen(navController = navController)
                    }
                    composable("login") {
                        // 完全对齐（2026-08-22）：登录/注册合并为单页 TabBar 切换，
                        // 对齐 Flutter LoginRegisterPage；独立注册路由已移除。
                        LoginRegisterScreen(
                            navController = navController,
                        )
                    }
                    // 法律文档（migration035 法务同意留痕配套）：注册页《用户协议》《隐私政策》可点击查看。
                    // 用户协议为合同性质（纯文档查看）；隐私政策可撤回（详见 SettingsScreen 隐私设置弹窗）。
                    composable("legal/agreement") {
                        LegalDocumentScreen(
                            navController = navController,
                            docType = LegalDocType.USER_AGREEMENT,
                        )
                    }
                    composable("legal/privacy") {
                        LegalDocumentScreen(
                            navController = navController,
                            docType = LegalDocType.PRIVACY_POLICY,
                        )
                    }
                    // 关于页法律条款入口（2026-08-24 填充真实文档）：同一文档页按入口覆盖标题
                    // （「软件许可及服务协议」「隐私保护指引」与注册页「用户协议」「隐私政策」同源正文）。
                    composable("legal/service") {
                        LegalDocumentScreen(
                            navController = navController,
                            docType = LegalDocType.USER_AGREEMENT,
                            title = stringResource(R.string.legal_service_title),
                        )
                    }
                    composable("legal/privacy_guide") {
                        LegalDocumentScreen(
                            navController = navController,
                            docType = LegalDocType.PRIVACY_POLICY,
                            title = stringResource(R.string.legal_privacy_guide_title),
                        )
                    }
                    composable("speed_ranking") {
                        SpeedRankingScreen(
                            navController = navController,
                        )
                    }
                    composable(
                        // 传动模拟：支持深链预选与「返回来源页」浮球（2026-09-14 新增）。
                        // - form：形态标识（统一传 form_uid；VM 侧对 packetFormId 数值做兜底匹配），
                        //   从技能描述内「传动」名词弹窗跳转时带上，进入即预选该形态；
                        // - from：来源页路由（单参，与 Web `?from=` 语义一致），传给页面
                        //   用于渲染右下角「返回{页面名}」浮球并原路返回。
                        // 二者均为可选查询参数：StringType + nullable + defaultValue=null，
                        // 无参进入时行为与改造前完全一致。
                        route = "transmission?form={form}&from={from}",
                        arguments = listOf(
                            navArgument("form") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            navArgument("from") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                        ),
                    ) { backStackEntry ->
                        TransmissionScreen(
                            navController = navController,
                            form = backStackEntry.arguments?.getString("form"),
                            from = backStackEntry.arguments?.getString("from"),
                        )
                    }
                    composable("type_chart") {
                        TypeChartScreen(
                            navController = navController,
                        )
                    }
                    composable("data_hub") {
                        DataHubScreen(
                            navController = navController,
                        )
                    }

                    // ── 精灵盒子（ADR-295：账号级全量收藏；本机采集优先，云端中转只读）──
                    composable("pet_box") {
                        com.loyshowdown.feature.tools.ui.screens.PetBoxScreen(
                            onBack = { navController.popBackStack() },
                        )
                    }

                    // ── 特性评级独立页（2026-10-27 · ADR-201 D3；替代 DataHub 第 5 子 Tab）──
                    composable("trait_rating") {
                        com.loyshowdown.feature.tools.ui.screens.TraitRatingScreen(
                            navController = navController,
                        )
                    }

                    // ── 通用 AI 助手（ADR-045 AD-7 对齐批 2026-10-24 · 欠账 B2）──
                    composable("ai_assistant") {
                        AiAssistantScreen(
                            navController = navController,
                        )
                    }
                    composable("ai_assistant/models") {
                        AiModelProfilesScreen(
                            navController = navController,
                        )
                    }

                    // ── 社区提案（B4-6，对齐 Web ProposalPage /proposals）──
                    composable("community_proposals") {
                        CommunityProposalScreen(
                            navController = navController,
                        )
                    }

                    // ── 特性评级分享图（B4-4 2b：names = URL 编码逗号分隔已选特性名，空 = 全量已评）──
                    composable(
                        route = "trait_rating_share?names={names}",
                        arguments = listOf(
                            androidx.navigation.navArgument("names") {
                                type = androidx.navigation.NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                        ),
                    ) { backStackEntry ->
                        TraitRatingShareScreen(
                            navController = navController,
                            names = backStackEntry.arguments?.getString("names"),
                        )
                    }

                    // ── 社交功能 ──
                    // userId 可选（null=自己主页）：ProfileScreen 无参 navigate("user_profile")，
                    // 参数须声明 nullable+defaultValue，否则视为必选参数、无参导航匹配失败闪退。
                    composable(
                        route = "user_profile?userId={userId}",
                        arguments = listOf(
                            navArgument("userId") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                        ),
                    ) { backStackEntry ->
                        val userId = backStackEntry.arguments?.getString("userId")
                        UserProfileScreen(
                            userId = userId,
                            navController = navController,
                        )
                    }
                    composable("message_center") {
                        MessageCenterScreen(
                            navController = navController,
                        )
                    }

                    // ── 文章系统 ──
                    composable("article_zone") {
                        ArticleZoneScreen(
                            navController = navController,
                        )
                    }
                    composable(
                        // B4-8：可选 ?comment= 入参（消息中心跳源定位评论；对齐 Web ?comment= 契约）。
                        route = "article_detail/{articleId}?comment={comment}",
                        arguments = listOf(
                            navArgument("articleId") { type = NavType.StringType },
                            navArgument("comment") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                        ),
                    ) { backStackEntry ->
                        val articleId = backStackEntry.arguments?.getString("articleId") ?: ""
                        val commentId = backStackEntry.arguments?.getString("comment")
                        ArticleDetailScreen(
                            articleId = articleId,
                            navController = navController,
                            deepCommentId = commentId,
                        )
                    }
                    // 文章编辑器：articleId 可选（null=写新文章，非 null=编辑回填，作者详情页跳转）。
                    composable(
                        route = "article_editor?articleId={articleId}",
                        arguments = listOf(
                            navArgument("articleId") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                        ),
                    ) { backStackEntry ->
                        val editArticleId = backStackEntry.arguments?.getString("articleId")
                        ArticleEditorScreen(
                            articleId = editArticleId,
                            navController = navController,
                        )
                    }

                    // ── Phase 3：高级功能 ──
                    composable("leaderboard") {
                        LeaderboardScreen(
                            navController = navController,
                        )
                    }
                    composable("evaluation") {
                        EvaluationScreen(
                            navController = navController,
                        )
                    }
                    composable("battle_list") {
                        BattleListScreen(
                            navController = navController,
                        )
                    }

                    composable("skills") {
                        SkillListScreen(
                            navController = navController,
                        )
                    }
                    composable(
                        route = "skill/{skillId}",
                        arguments = listOf(navArgument("skillId") { type = NavType.IntType }),
                    ) { backStackEntry ->
                        val skillId = backStackEntry.arguments?.getInt("skillId") ?: 0
                        val webShellContext = LocalContext.current
                        SkillDetailScreen(
                            skillId = skillId,
                            navController = navController,
                            // ADR-463 S4：标签/引用/完整评论走 Web 单源页（ADR-385 §6.8）。
                            onOpenWebPage = { path ->
                                webShellContext.startActivity(
                                    WebShellActivity.createBundledIntent(webShellContext, path),
                                )
                            },
                        )
                    }

                    // ── 工具 Hub 子路由 ──
                    composable("terms") {
                        TermGlossaryScreen(
                            navController = navController,
                        )
                    }
                    composable(
                        route = "terms/{termId}",
                        arguments = listOf(navArgument("termId") { type = NavType.StringType }),
                    ) { backStackEntry ->
                        val termId = backStackEntry.arguments?.getString("termId") ?: ""
                        TermGlossaryDetailScreen(
                            uid = termId,
                            navController = navController,
                        )
                    }

                    // ── 配置 Hub 子路由 ──
                    composable("pet_builds") {
                        PetBuildListScreen(
                            navController = navController,
                        )
                    }
                    composable(
                        route = "pet_build_edit/{buildId}",
                        arguments = listOf(navArgument("buildId") { type = NavType.StringType }),
                    ) { backStackEntry ->
                        val buildId = backStackEntry.arguments?.getString("buildId") ?: ""
                        PetBuildEditScreen(
                            buildId = buildId,
                            navController = navController,
                        )
                    }
                    composable("plaza_lineup") {
                        PlazaLineupScreen(
                            navController = navController,
                        )
                    }
                    composable(
                        route = "plaza_lineup/{teamId}",
                        arguments = listOf(navArgument("teamId") { type = NavType.StringType }),
                    ) { backStackEntry ->
                        val teamId = backStackEntry.arguments?.getString("teamId") ?: ""
                        PlazaLineupDetailScreen(
                            lineupId = teamId,
                            navController = navController,
                        )
                    }

                    // ── 精灵对比 ──
                    composable(
                        route = "pet_compare_select?initial={initialId}",
                        arguments = listOf(
                            navArgument("initialId") { type = NavType.StringType; defaultValue = "" },
                        ),
                    ) { backStackEntry ->
                        val initialId = backStackEntry.arguments?.getString("initialId") ?: ""
                        PetCompareSelectScreen(
                            navController = navController,
                            initialPetIds = if (initialId.isNotEmpty()) listOf(initialId) else emptyList(),
                        )
                    }
                    composable(
                        route = "pet_compare?ids={ids}",
                        arguments = listOf(navArgument("ids") { type = NavType.StringType }),
                    ) { backStackEntry ->
                        val ids = backStackEntry.arguments?.getString("ids") ?: ""
                        PetCompareScreen(
                            ids = ids,
                            navController = navController,
                        )
                    }

                    // ── 精灵数据详情（B4-8：可选 range/season 入参，对齐 Web URL query 契约）──
                    composable(
                        route = "pet_data/{petId}?range={range}&season={season}",
                        arguments = listOf(
                            navArgument("petId") { type = NavType.StringType },
                            navArgument("range") {
                                type = NavType.StringType
                                defaultValue = "season"
                            },
                            navArgument("season") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                        ),
                    ) { backStackEntry ->
                        val petId = backStackEntry.arguments?.getString("petId") ?: ""
                        val range = backStackEntry.arguments?.getString("range") ?: "season"
                        val season = backStackEntry.arguments?.getString("season")?.toIntOrNull()
                        PetDataDetailScreen(
                            petId = petId,
                            navController = navController,
                            range = range,
                            seasonId = season,
                        )
                    }

                    // 编辑资料
                    composable("edit_profile") {
                        EditProfileScreen(
                            navController = navController,
                        )
                    }

                    // 反馈（ADR-523：支持官方消息深链 ?tab=mine&feedbackId=<id>）
                    composable(
                        route = "feedback?tab={tab}&feedbackId={feedbackId}",
                        arguments = listOf(
                            navArgument("tab") {
                                type = NavType.StringType
                                defaultValue = "submit"
                            },
                            navArgument("feedbackId") {
                                type = NavType.IntType
                                defaultValue = -1
                            },
                        ),
                    ) { backStackEntry ->
                        val initialTab = if (backStackEntry.arguments?.getString("tab") == "mine") 1 else 0
                        val focusId = backStackEntry.arguments?.getInt("feedbackId")?.takeIf { it > 0 }
                        FeedbackScreen(
                            navController = navController,
                            initialTab = initialTab,
                            initialFeedbackId = focusId,
                        )
                    }

                    // Bug 报告
                    composable("bug_report") {
                        BugReportScreen(
                            navController = navController,
                        )
                    }

                    // 公告列表
                    composable("announcements") {
                        AnnouncementListScreen(
                            navController = navController,
                        )
                    }

                    // 社群加群渠道（B10 · ADR-192：服务端配置驱动，「我的」页直达）。
                    composable("community") {
                        com.loyshowdown.app.ui.screens.CommunityScreen(
                            navController = navController,
                        )
                    }

                    // 评论线程路由已随 mock 链路移除（2026-09-16 死代码清理）：
                    // CommentThreadScreen/CommentViewModel 为纯 mock 实现（假数据+假提交），
                    // 全仓无导航入口；评论回复交互由 CommentSection 二级展开内联承载，
                    // 真实数据链路见 DexCommentViewModel / ArticleDetail 评论区。

                    // 聊天设置（2026-08-23：路由带会话 ID + 对方昵称/头像参数，接服务端 pin/delete）。
                    composable(
                        route = "chat_settings/{conversationId}?peerName={peerName}&peerAvatar={peerAvatar}",
                        arguments = listOf(
                            navArgument("conversationId") { type = NavType.StringType },
                            navArgument("peerName") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = ""
                            },
                            navArgument("peerAvatar") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = ""
                            },
                        ),
                    ) { backStackEntry ->
                        ChatSettingsScreen(
                            conversationId = backStackEntry.arguments?.getString("conversationId") ?: "",
                            peerName = backStackEntry.arguments?.getString("peerName"),
                            peerAvatar = backStackEntry.arguments?.getString("peerAvatar"),
                            navController = navController,
                        )
                    }

                    // 消息设置
                    composable("message_settings") {
                        MessageSettingsScreen(
                            navController = navController,
                        )
                    }

                    // 回复和提及
                    composable("reply_mention") {
                        ReplyMentionScreen(
                            navController = navController,
                        )
                    }

                    // 官方消息
                    composable("official_messages") {
                        OfficialMessagesScreen(
                            navController = navController,
                        )
                    }

                    // 防骚扰
                    composable("anti_harassment") {
                        AntiHarassmentScreen(
                            navController = navController,
                        )
                    }

                    // 提案提交（SkillDetailScreen 反馈入口带目标参数；
                    // targetType/targetId/targetName 可选，packFamilyId/packVersion 默认 ServerConfig）
                    composable(
                        route = "proposal_submit?targetType={targetType}&targetId={targetId}&targetName={targetName}&packFamilyId={packFamilyId}&packVersion={packVersion}",
                        arguments = listOf(
                            navArgument("targetType") { type = NavType.StringType; defaultValue = "skill" },
                            navArgument("targetId") { type = NavType.StringType; defaultValue = "" },
                            navArgument("targetName") { type = NavType.StringType; defaultValue = "" },
                            navArgument("packFamilyId") { type = NavType.StringType; defaultValue = ServerConfig.PACK_FAMILY_ID },
                            navArgument("packVersion") { type = NavType.StringType; defaultValue = ServerConfig.PACK_VERSION },
                        ),
                    ) {
                        ProposalSubmitScreen(
                            navController = navController,
                        )
                    }

                    // 我的提案
                    composable("my_proposals") {
                        MyProposalsScreen(
                            navController = navController,
                        )
                    }

                    // 评价详情（pet/form 为形态身份：图鉴号非唯一，多形态共用同一编号）
                    composable(
                        route = "evaluation_detail/{petId}?pet={pet}&form={form}",
                        arguments = listOf(
                            navArgument("petId") { type = NavType.StringType },
                            navArgument("pet") {
                                type = NavType.StringType
                                defaultValue = ""
                            },
                            navArgument("form") {
                                type = NavType.StringType
                                defaultValue = ""
                            },
                        ),
                    ) { backStackEntry ->
                        val petId = backStackEntry.arguments?.getString("petId") ?: ""
                        EvaluationDetailScreen(
                            petId = petId,
                            onBack = { navController.popBackStack() },
                            petName = backStackEntry.arguments?.getString("pet").orEmpty(),
                            formName = backStackEntry.arguments?.getString("form").orEmpty(),
                        )
                    }

                    // 邮箱绑定
                    composable("email_bind") {
                        EmailBindScreen(
                            navController = navController,
                        )
                    }

                    // 忘记密码
                    composable("forgot_password") {
                        ForgotPasswordScreen(
                            navController = navController,
                        )
                    }

                    // 支持作者
                    composable("support_author") {
                        SupportAuthorScreen(
                            navController = navController,
                        )
                    }

                    // 启动页
                    composable("splash") {
                        SplashScreen(
                            onNavigateToMain = {
                                navController.navigate("showdown") {
                                    popUpTo("splash") { inclusive = true }
                                }
                            },
                        )
                    }

                    // [B4-5 方案A 并入] 原「文章内容编辑器」孤儿路由删除：
                    // 全仓无 navigate 调用方（实际入口全走 article_editor，B4-5 已把
                    // MarkdownBlockEditor + 工具栏并入 ArticleEditorScreen），详见欠账清单 B4-5。

                    // 精灵版本调整（petName 可选：精灵详情页入口按精灵过滤，对齐 Web ?pet=）
                    composable(
                        route = "pet_version_adjustments?petName={petName}",
                        arguments = listOf(
                            navArgument("petName") {
                                type = NavType.StringType
                                defaultValue = ""
                            },
                        ),
                    ) { backStackEntry ->
                        PetVersionAdjustmentsScreen(
                            navController = navController,
                            petName = backStackEntry.arguments?.getString("petName").orEmpty(),
                        )
                    }

                    // 分享背景裁剪（真实闭环：选图→框选裁剪→存路径；store 构造仅依赖
                    // Application，为避免为本页单开 ViewModel 壳在此 remember 构造）。
                    composable("share_background_crop") {
                        val appContext = androidx.compose.ui.platform.LocalContext.current.applicationContext
                        val shareBackgroundStore = remember {
                            com.loyshowdown.core.data.repository.ShareBackgroundStore(
                                appContext as android.app.Application,
                            )
                        }
                        ShareBackgroundCropScreen(
                            navController = navController,
                            shareBackgroundStore = shareBackgroundStore,
                        )
                    }

                    // 调试对战
                    composable("debug_battle") {
                        DebugBattleScreen(
                            navController = navController,
                        )
                    }

                    // AI 对战匹配
                    // AI 匹配（teamId = ShowdownHub 当前出战队伍，匹配完成后带 AI 队伍进入首发确认）
                    // aiSource（P1-21）：fallback = online_battle 66 匹配超时回退进入，透传到对战页落库。
                    composable(
                        route = "ai_battle_matchmaking?teamId={teamId}&aiSource={aiSource}",
                        arguments = listOf(
                            navArgument("teamId") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            navArgument("aiSource") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                        ),
                    ) { backStackEntry ->
                        AiBattleMatchmakingScreen(
                            navController = navController,
                            teamId = backStackEntry.arguments?.getString("teamId"),
                            aiSource = backStackEntry.arguments?.getString("aiSource"),
                        )
                    }

                    // ADR-113 选秀反制人机模式（盲选3v3·2命格·ban2）：三段向导
                    // （盲选 → ban → 生成揭示 → 反制配置 → 首发与难度 → 开战复用 battle 路由）。
                    // 登录门在 ShowdownHub 入口（未登录点击 → 提示 + 跳登录页）。
                    composable("draft_battle") {
                        DraftBattleScreen(
                            navController = navController,
                        )
                    }

                    // ── 在线对战（2026-08-24 联机接入 C1/C2/C3 统一宿主页） ──
                    // 入口区分（匹配 / 房间 / 挑战接受）：
                    // - 仅 teamId：66 单打在线匹配（入队 → 长轮询 → 配对）；
                    // - roomId + playerId：自建房间 / 神秘人挑战接受（直接首发确认）。
                    composable(
                        route = "online_battle?teamId={teamId}&roomId={roomId}&playerId={playerId}&matchType={matchType}&enemyName={enemyName}",
                        arguments = listOf(
                            navArgument("teamId") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            navArgument("roomId") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            navArgument("playerId") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            navArgument("matchType") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = "pvp_human"
                            },
                            navArgument("enemyName") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                        ),
                    ) { backStackEntry ->
                        OnlineBattleScreen(
                            navController = navController,
                            teamId = backStackEntry.arguments?.getString("teamId"),
                            roomId = backStackEntry.arguments?.getString("roomId"),
                            playerId = backStackEntry.arguments?.getString("playerId"),
                            matchType = backStackEntry.arguments?.getString("matchType") ?: "pvp_human",
                            enemyName = backStackEntry.arguments?.getString("enemyName"),
                        )
                    }
                    // 3v3 选秀真人征召（2026-10-15 蛇形征召阶段机：分轮同步盲选+双盲配装；
                    // 完成后携 roomId/playerId 直连 online_battle（matchType=draft_pvp）。
                    // roomId/playerId 缺省 = 匹配排队入口；带参 = 3v3 选秀房间直连）。
                    composable(
                        route = "draft_live?roomId={roomId}&playerId={playerId}",
                        arguments = listOf(
                            navArgument("roomId") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            navArgument("playerId") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                        ),
                    ) {
                        DraftLiveScreen(navController = navController)
                    }

                    // ── 悬浮战斗测试 ──
                    composable("floating_battle_test") {
                        // ADR-007 契约注入：经 EntryPoint 从 SingletonComponent 取 FloatingBallController
                        // （app 壳 service 实现），页面零业务逻辑仅持契约引用。
                        val floatingBallController = EntryPointAccessors.fromApplication(
                            LocalContext.current.applicationContext,
                            FloatingBallEntryPoint::class.java,
                        ).controller()
                        FloatingBattleTestScreen(
                            navController = navController,
                            floatingBallController = floatingBallController,
                            lineupRecognitionViewModel = lineupRecognitionViewModel,
                        )
                    }

                    // 区域校准路由已删（B54 W3）：该页只有 mock 预设区域 + 跳转 FloatingBattleTest，
                    // 无 ViewModel、编辑不落盘、全仓无 navigate 调用；校准功能由 floating_battle_test 承担。
                    // 文件已删除，可从 git 历史取回：git log -- android/feature/battle-ui/.../RegionCalibrationScreen.kt

                    // ── 社交页面（2026-08-15） ──

                    // 会话列表
                    composable("conversations") {
                        ConversationListScreen(
                            navController = navController,
                        )
                    }

                    // 聊天（2026-08-23：路由带对方昵称/头像参数，来自会话列表/通讯录/发起私信）。
                    composable(
                        route = "chat/{conversationId}?peerName={peerName}&peerAvatar={peerAvatar}",
                        arguments = listOf(
                            navArgument("conversationId") { type = NavType.StringType },
                            navArgument("peerName") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = ""
                            },
                            navArgument("peerAvatar") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = ""
                            },
                        ),
                    ) { backStackEntry ->
                        ChatScreen(
                            conversationId = backStackEntry.arguments?.getString("conversationId") ?: "",
                            peerName = backStackEntry.arguments?.getString("peerName"),
                            peerAvatar = backStackEntry.arguments?.getString("peerAvatar"),
                            navController = navController,
                        )
                    }

                    // 联系人
                    composable("contacts") {
                        ContactsScreen(
                            navController = navController,
                        )
                    }

                    // 关注/粉丝列表
                    // userId 可选（null=自己的列表，消费方 FollowListScreen 按可空设计），
                    // 参数须声明 nullable+defaultValue，否则视为必选参数、无参导航匹配失败闪退
                    //（与 user_profile 同型，2026-09-25 修复）。
                    composable(
                        route = "follow_list?userId={userId}&tab={tab}",
                        arguments = listOf(
                            navArgument("userId") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            navArgument("tab") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                        ),
                    ) { backStackEntry ->
                        val userId = backStackEntry.arguments?.getString("userId")
                        val tab = backStackEntry.arguments?.getString("tab")
                        FollowListScreen(
                            userId = userId,
                            navController = navController,
                            // B4-8 ?tab= 深链（对齐 Web FollowListPage initialTab）。
                            initialTab = tab,
                        )
                    }

                    // 新关注
                    composable("new_followers") {
                        NewFollowersScreen(
                            navController = navController,
                        )
                    }

                    // 收到的赞
                    composable("likes_received") {
                        LikesReceivedScreen(
                            navController = navController,
                        )
                    }

                    // ── 新增页面（2026-08-15） ──

                    // 阵容码扫描
                    composable("lineup_scan") {
                        LineupScanScreen(
                            navController = navController,
                        )
                    }

                    // 阵容码分享
                    composable(
                        route = "lineup_share/{lineupCode}?teamName={teamName}",
                        arguments = listOf(
                            navArgument("lineupCode") { type = NavType.StringType },
                            navArgument("teamName") {
                                type = NavType.StringType
                                defaultValue = ""
                            },
                        ),
                    ) { backStackEntry ->
                        val lineupCode = backStackEntry.arguments?.getString("lineupCode") ?: ""
                        val teamName = backStackEntry.arguments?.getString("teamName") ?: ""
                        LineupShareScreen(
                            lineupCode = lineupCode,
                            teamName = teamName,
                            navController = navController,
                        )
                    }

                    // 配招详情
                    composable(
                        route = "pet_build_detail/{buildId}",
                        arguments = listOf(navArgument("buildId") { type = NavType.StringType }),
                    ) { backStackEntry ->
                        val buildId = backStackEntry.arguments?.getString("buildId") ?: ""
                        PetBuildDetailScreen(
                            buildId = buildId,
                            navController = navController,
                        )
                    }

                    // 精灵配置投稿详情（P0-3，广场投稿：作者/评论区/点赞点踩/撤回；对齐 Flutter pet_build_detail_page）
                    composable(
                        route = "plaza_pet_build/{buildId}",
                        arguments = listOf(navArgument("buildId") { type = NavType.StringType }),
                    ) { backStackEntry ->
                        val buildId = backStackEntry.arguments?.getString("buildId") ?: ""
                        PlazaPetBuildDetailScreen(
                            buildId = buildId,
                            navController = navController,
                        )
                    }

                    // 对战详情
                    composable(
                        route = "battle_detail/{battleId}",
                        arguments = listOf(navArgument("battleId") { type = NavType.StringType }),
                    ) { backStackEntry ->
                        val battleId = backStackEntry.arguments?.getString("battleId") ?: ""
                        BattleDetailScreen(
                            battleId = battleId,
                            navController = navController,
                        )
                    }

                    // 关于（ADR-385 §6.8：内容页只走 web-app 薄壳；原生 AboutScreen 不再进入）
                    composable("about") {
                        val aboutCtx = androidx.compose.ui.platform.LocalContext.current
                        androidx.compose.runtime.LaunchedEffect(Unit) {
                            aboutCtx.startActivity(
                                android.content.Intent(
                                    aboutCtx,
                                    com.loyshowdown.app.web.WebShellActivity::class.java,
                                ).apply {
                                    putExtra(
                                        com.loyshowdown.app.web.WebShellActivity.EXTRA_PATH,
                                        "/about",
                                    )
                                },
                            )
                            navController.popBackStack()
                        }
                    }

                    // 彩蛋隐藏页（口令入口在关于页「输入口令」；不进任何导航，
                    // route / 口令 / 下载项单点在 feature/account 的 EasterEggConfig）
                    composable(EasterEggConfig.ROUTE) {
                        EasterEggScreen(
                            navController = navController,
                        )
                    }

                    // ── 新增补齐页面（2026-08-15） ──

                    // 阵容扫描结果
                    composable(
                        route = "lineup_scan_result?code={code}&result={result}",
                        arguments = listOf(
                            navArgument("code") { type = NavType.StringType; defaultValue = "" },
                            navArgument("result") { type = NavType.StringType; defaultValue = "" },
                        ),
                    ) { backStackEntry ->
                        val code = backStackEntry.arguments?.getString("code") ?: ""
                        val result = backStackEntry.arguments?.getString("result") ?: ""
                        LineupScanResultScreen(
                            code = code,
                            result = result,
                            navController = navController,
                        )
                    }

                    // 手动锚点选择
                    composable("manual_anchor") {
                        ManualAnchorScreen(
                            navController = navController,
                        )
                    }
                }
                        }
                }
            }
        }

            // ── 神秘人挑战全局弹窗（C3，2026-08-24 联机接入） ──
            // 在场 WS 常驻接收挑战广播 → 弹窗；接受成功 → 导航在线对战。
            ChallengeOverlay(
                navController = navController,
                challengeViewModel = challengeViewModel,
            )

            // ── P2-5 深链导航（2026-09-01） ──
            // 冷启动（onCreate 解析）与热启动（onNewIntent 覆盖）的深链路由在此消费：
            // NavHost 已组合（currentDestination != null 表示首帧导航完成，NavGraph 就绪）
            // 后 navigate；仅消费一次（消费后置空，热启动新值会重新触发）。
            val consumedDeepLink = remember { mutableStateOf<String?>(null) }
            LaunchedEffect(initialDeepLinkRoute, currentDestination?.route) {
                val route = initialDeepLinkRoute
                if (route != null && !route.isBlank() &&
                    route != consumedDeepLink.value && currentDestination != null
                ) {
                    consumedDeepLink.value = route
                    navController.navigate(route) {
                        popUpTo(navController.graph.findStartDestination().id)
                        launchSingleTop = true
                    }
                }
            }

            // ── 样本贡献引导弹窗（方案2 落地，2026-08-24） ──
            // 首场完整对局结束（battle_result 结算写完历史）后的一次性 opt-in 引导，单一勾选二合一；
            // 对局中途的单次识别不弹；展示条件与交互见 SampleContributionOnboardingOverlay KDoc。
            SampleContributionOnboardingOverlay(
                navController = navController,
                eligible = sampleOnboardingEligible,
            )

            // ── ADR-568：隐私政策重同意门（账号级；服务端版本落后时弹一次全文） ──
            // 判定/提交在 PrivacyReconsentViewModel（订阅 sessionFlow，登录后自动判定）；
            // 账号级：网页/桌面同意过则此处不弹，换设备只弹一次；无功能引导步（B91 差异见 ADR-568）。
            PrivacyReconsentGate()

            // ── ADR-075 每日特性快评弹窗（2026-09-29） ──
            // 登录态建立后拉一次 GET today（进程级一次，不循环打扰）；服务端 answered=false
            // 才弹，已答/未登录/失败静默。无入口卡（AD-7 2026-09-29 修订）：浏览/改票走
            // 工具-数据页「社区评级」子 Tab。
            // 2026-11-26：弹窗挂载与内容由 VM 单点决定（无题态 / 账号级「不再弹出」→ 不弹）。
            // ADR-462 D3（2026-12-10）：每日窗口恢复 1 特性 + 2 技能，任一类有题即弹。
            val traitQuizVm: TraitQuizViewModel = hiltViewModel()
            TraitQuizDialog(viewModel = traitQuizVm)

            // ── ADR-079 开发进度公告弹窗（2026-10-02） ──
            // 启动后拉一次公开公告（无需登录，进程级一次）；管理端公告打「开发进度」标签才弹，
            // 关闭持久化记录（同内容不再弹，编辑正文后重弹）。「查看全部公告」跳公告列表页。
            // 2026-10-26（ADR-191 修订）：文章详情页不弹——全屏遮罩会盖住正文，
            // 与 Web / Windows 的 isArticleDetailPath 口径一致（三端同步）。
            if (currentDestination?.route?.startsWith("article_detail/") != true) {
                DevProgressDialog(
                    viewModel = hiltViewModel<DevProgressViewModel>(),
                    onViewAllAnnouncements = {
                        navController.navigate("announcements") { launchSingleTop = true }
                    },
                )
            }

            // ── S1 壳层基建（2026-09-16）：启动链路横切能力装配 ──
            // ShellViewModel 承载：每日 splash 判定 / 会话过期提示 / 邮箱验证提醒 /
            // 未读角标 30s 轮询 / 更新检查决策（对齐 Flutter MainShell initState 启动时序；
            // 状态层单一容器，本文件仅渲染）。
            // 注：VM 实例声明已上移至 Scaffold 之前（ADR-051：底栏 bottomBar 槽需在装配期
            // 读沉浸模式开关），此处沿用同一 Activity 级实例。
            val splashVisible by shellViewModel.splashVisible.collectAsStateWithLifecycle()
            val updateDecision by shellViewModel.appUpdateManager.decision.collectAsStateWithLifecycle()
            val sessionExpired by shellViewModel.sessionExpiredMessage.collectAsStateWithLifecycle()
            val showEmailReminder by shellViewModel.showEmailReminder.collectAsStateWithLifecycle()
            // B 方案：数据包已下载、待重启生效（非空=有待生效 build_id）
            val pendingDataBuildId by shellViewModel.pendingDataBuildId.collectAsStateWithLifecycle()

            // ADR-048 K-2：页面浏览埋点——路由变化即上报（`currentDestination.route` 是路由模板，
            // 基数有界；首帧 null 由 VM 侧忽略）。经 ShellViewModel 转发，UI 不直连仓库（L1-005）。
            LaunchedEffect(currentDestination?.route) {
                shellViewModel.onRouteChanged(currentDestination?.route)
            }

            // 每日启动页（P1-2 修复「splash 路由不可达」）：全屏 overlay 覆盖，
            // 对齐 Flutter `home = splashVisible ? SplashPage : MainShell` 条件渲染语义
            // （非路由 push；NavHost 保持组合，splash 隐藏后零导航态重建）。
            // autoNavigate=false：1.5s 计时与日期标记由 ShellViewModel 控制（每日首次展示）。
            if (splashVisible) {
                SplashScreen(onNavigateToMain = {}, autoNavigate = false)
            }

            // 更新弹窗（P1-1）：强更（不可关闭 + 内置下载/SHA256/安装）/ 可选更新 /
            // 死循环护栏提示 / 热更提示（对齐 Flutter MainShell _maybeShowUpdateDialog）。
            // 决策由 ShellViewModel 启动检查与设置页手动检查共用写入（单一实现）。
            when (val decision = updateDecision) {
                is AppUpdateManager.UpdateDecision.ForceUpdate,
                is AppUpdateManager.UpdateDecision.OptionalUpdate,
                ->
                    AppUpdateDialog(
                        decision = decision,
                        manager = shellViewModel.appUpdateManager,
                        onRetryCheck = { shellViewModel.retryUpdateCheck() },
                    )

                is AppUpdateManager.UpdateDecision.Unsatisfiable ->
                    UnsatisfiableUpdateDialog(
                        decision = decision,
                        manager = shellViewModel.appUpdateManager,
                        onRetryCheck = { shellViewModel.retryUpdateCheck() },
                    )

                is AppUpdateManager.UpdateDecision.HotUpdate ->
                    HotUpdateDialog(
                        decision = decision,
                        manager = shellViewModel.appUpdateManager,
                    )

                null -> Unit
            }

            // B 方案：数据包热更「已就绪待重启」提醒。
            // 下载/校验/落盘已完成，真正生效仍需重启进程（ensureSeedDb 只在启动时跑）。
            // 用户可立即重启，或稍后（下次启动自动生效）。
            if (pendingDataBuildId != null) {
                AlertDialog(
                    onDismissRequest = { shellViewModel.dismissPendingData() },
                    title = { Text(stringResource(R.string.data_hotfix_ready_title)) },
                    text = { Text(stringResource(R.string.data_hotfix_ready_body)) },
                    confirmButton = {
                        TextButton(onClick = {
                            shellViewModel.dismissPendingData()
                            shellViewModel.restartForPendingData()
                        }) {
                            Text(stringResource(R.string.data_hotfix_restart_now))
                        }
                    },
                    dismissButton = {
                        TextButton(onClick = { shellViewModel.dismissPendingData() }) {
                            Text(stringResource(R.string.data_hotfix_later))
                        }
                    },
                )
            }

            // 会话过期提示（P2①）：会话非空 → null 且非主动登出时一次性 Toast
            // （对齐 Flutter AppMessage.show「会话已过期,请重新登录」轻提示）。
            val activityContext = LocalContext.current
            LaunchedEffect(sessionExpired) {
                sessionExpired?.let {
                    Toast.makeText(activityContext, it, Toast.LENGTH_LONG).show()
                    shellViewModel.consumeSessionExpired()
                }
            }

            // 邮箱验证提醒弹窗（P2③）：登录/会话恢复且邮箱未绑定时每进程一次引导，
            // 「去绑定」跳 EmailBindScreen（对齐 Flutter main.dart:805-827,1549-1584）。
            // 判定近似口径（email 为空 ≈ 未绑定）与收敛路径见 ShellViewModel 类注释临时债。
            if (showEmailReminder) {
                AlertDialog(
                    onDismissRequest = { shellViewModel.dismissEmailReminder() },
                    icon = {
                        Icon(
                            Icons.Outlined.MarkEmailRead,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                        )
                    },
                    title = { Text(stringResource(R.string.email_remind_title)) },
                    text = { Text(stringResource(R.string.email_remind_message)) },
                    confirmButton = {
                        TextButton(
                            onClick = {
                                shellViewModel.dismissEmailReminder()
                                navController.navigate("email_bind")
                            },
                        ) { Text(stringResource(R.string.email_remind_bind)) }
                    },
                    dismissButton = {
                        TextButton(onClick = { shellViewModel.dismissEmailReminder() }) {
                            Text(stringResource(R.string.email_remind_later))
                        }
                    },
                )
            }

            // 前台/后台生命周期 → 未读角标轮询启停 + 前台立即刷新（P2②，
            // 对齐 Flutter didChangeAppLifecycleState：resumed 刷新并恢复 30s 轮询，
            // paused 暂停；仅登录态产生网络请求，门控在 ShellViewModel/UnreadBadgeStore 内部）。
            val lifecycleOwner = LocalLifecycleOwner.current
            DisposableEffect(lifecycleOwner) {
                val observer = LifecycleEventObserver { _, event ->
                    when (event) {
                        Lifecycle.Event.ON_RESUME -> shellViewModel.onAppResume()
                        Lifecycle.Event.ON_PAUSE -> shellViewModel.onAppPause()
                        else -> Unit
                    }
                }
                lifecycleOwner.lifecycle.addObserver(observer)
                onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
            }
    }
}
}
}

/**
 * 神秘人挑战全局 Overlay —— 挂在应用根 Box，任何页面均可弹出。
 *
 * 职责（对齐 Flutter main.dart OverlayEntry 挂载 match_challenge_popup）：
 * 1. 启动 ChallengeViewModel（在场 WS 连接 + 挑战广播监听）；
 * 2. 监听 acceptResult → 导航到在线对战（matchType=pvp_human 参与评分）；
 * 3. challenge 非空时渲染 [MatchChallengePopup]。
 *
 * ✅ 符合 L1-014（全局状态）、L1-003（UI 仅渲染）
 */
@Composable
private fun ChallengeOverlay(
    navController: androidx.navigation.NavController,
    challengeViewModel: ChallengeViewModel,
) {
    val context = LocalContext.current
    val challenge by challengeViewModel.challenge.collectAsStateWithLifecycle()

    // 启动在场连接与消息监听（仅一次）。
    LaunchedEffect(Unit) {
        challengeViewModel.start(context)
    }

    // 接受成功 → 携带 roomId/playerId 进入在线对战（popUpTo 到 showdown 保留 tab）。
    LaunchedEffect(Unit) {
        challengeViewModel.acceptResult.collect { result ->
            val teamId = result.teamId ?: ""
            navController.navigate(
                "online_battle?teamId=$teamId&roomId=${result.roomId}&playerId=${result.playerId}" +
                    "&matchType=pvp_human&enemyName=${result.opponentName}",
            )
        }
    }

    if (challenge != null) {
        MatchChallengePopup(viewModel = challengeViewModel)
    }
}