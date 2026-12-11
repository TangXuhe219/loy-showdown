package com.loyshowdown.feature.tools.ui.screens

import com.loyshowdown.core.common.utils.formatIsoTime
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionScope
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Analytics
import androidx.compose.material.icons.filled.ChevronLeft
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.CompareArrows
import androidx.compose.material.icons.filled.Leaderboard
import androidx.compose.material.icons.filled.ListAlt
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.SwapHoriz
import androidx.compose.material.icons.filled.ThumbUp
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import coil.compose.AsyncImage
import com.loyshowdown.core.data.TempLineupStore
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.data.model.DexComment
import com.loyshowdown.core.data.model.EffectiveStatsCalculator
import com.loyshowdown.core.data.model.EffectiveStatsProfile
import com.loyshowdown.core.data.model.MatchupMode
import com.loyshowdown.core.data.model.MatchupResult
import com.loyshowdown.core.data.model.MatchupSummary
import com.loyshowdown.core.data.model.MatchupWinrateMerger
import com.loyshowdown.core.data.model.RealMatchupEnemySource
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.PositionalRelationship
import com.loyshowdown.core.data.model.PetDimensionScores
import com.loyshowdown.core.data.model.RatingTier
import com.loyshowdown.core.data.model.SharedLineup
import com.loyshowdown.core.data.model.SharedLineupMember
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillScore
import com.loyshowdown.core.data.model.TraitDimScore
import com.loyshowdown.core.data.model.TraitTierLabel
import com.loyshowdown.core.data.model.SkillLearnMethod
import com.loyshowdown.core.data.model.TraitEffect
import com.loyshowdown.core.data.model.TypeChartAnalyzer
import com.loyshowdown.core.data.repository.BattleHistoryRepository
import com.loyshowdown.core.data.service.TrainingReferenceIndex
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.DexCommentSectionHost
import com.loyshowdown.core.ui.components.DisplayTagChip
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.sharedPetArt
import com.loyshowdown.core.ui.components.RadarChart
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.SharedLineupCard
import com.loyshowdown.core.ui.components.Skeleton
import com.loyshowdown.core.ui.components.SkeletonCircle
import com.loyshowdown.core.ui.components.SkillIcon
import com.loyshowdown.core.ui.components.TempLineupPanel
import com.loyshowdown.core.ui.components.TermRichText
import com.loyshowdown.core.ui.components.TermTransmissionAction
import com.loyshowdown.core.ui.components.TraitIcon
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.components.TypeIconWithLabel
import com.loyshowdown.core.ui.navigation.TransmissionSourcePages
import com.loyshowdown.core.ui.navigation.transmissionRoute
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.WebContentEntryCard
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.viewmodel.BattleDataSource
import com.loyshowdown.feature.tools.viewmodel.BattlePetBuild
import com.loyshowdown.feature.tools.viewmodel.DexCommentViewModel
import com.loyshowdown.feature.tools.viewmodel.MatchupViewModel
import com.loyshowdown.core.data.PetBuildViewModel
import com.loyshowdown.feature.tools.viewmodel.PetDetailViewModel
import com.loyshowdown.core.data.TempLineupViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.loyshowdown.feature.tools.ui.components.TraitPureRatingCard
import com.loyshowdown.feature.tools.ui.components.categoryZh

private val PreviewGap = 40.dp // 布局常量：预览区间隔

/** 图鉴特性行「给这个特性评级」引导浮现延迟（ADR-408 AD-2：1.5s 渐进呈现，非常驻）。 */
private const val TRAIT_RATE_GUIDE_DELAY_MS = 1500L

/**
 * 精灵详情页 — 4 Tab 布局（对齐 Flutter PetDetailPage）。
 *
 * Tab 结构：
 * 0. 资料：立绘信息卡（含六维雷达图：生命/魔攻/魔防/速度/物防/物攻）、形态切换、
 *    图鉴导航、特性、克制关系、进化链、基本信息、广告位、图鉴评论
 *    （区块顺序对齐 Flutter PetDetailPage._ProfileTab）
 * 1. 技能：技能学习表
 * 2. 数据：对位分析（理想/实战双模式 + 劣势/优势/均势三组）
 * 3. 配置：养成（培养参考 + 用户分享 + 实战配置）/ 阵容（用户分享 + 实战对局）
 *    （培养参考 = ADR-093 wiki 使用分布，2026-10-14 自工具-数据子页迁入，当前形态自定位）
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalSharedTransitionApi::class)
@Composable
fun PetDetailScreen(
    petId: String,
    navController: NavController,
    // ADR-286 D2：与图鉴列表共享立绘（深链直达不传 → 普通布局）。
    sharedTransitionScope: SharedTransitionScope? = null,
    animatedVisibilityScope: AnimatedVisibilityScope? = null,
    /**
     * 打开薄壳 Web 内容页（ADR-463 S4：图鉴标签 / 引用卡 / 完整评论均在 `web-app`，
     * Android 不另写一份 Compose UI，ADR-385 §6.8）。null = 不渲染入口（预览/测试）。
     */
    onOpenWebPage: ((String) -> Unit)? = null,
) {
    val viewModel: PetDetailViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val petBuildViewModel: PetBuildViewModel = hiltViewModel()
    val petBuildUiState by petBuildViewModel.uiState.collectAsStateWithLifecycle()

    // 数据 Tab 对位分析（理想/实战双模式 + 劣势/优势/均势三组，对齐 Flutter _MatchupDataTab）
    val matchupViewModel: MatchupViewModel = hiltViewModel()
    val matchupUiState by matchupViewModel.uiState.collectAsStateWithLifecycle()

    // 图鉴评论区（对齐 Flutter DexCommentSectionWidget，ADR-024；targetType='pet'）
    val dexCommentViewModel: DexCommentViewModel = hiltViewModel()
    val dexUiState by dexCommentViewModel.uiState.collectAsStateWithLifecycle()

    // 评论区目标：家族键优先，为空回退图鉴编号字符串（对齐 Flutter _ProfileTab targetId 语义）
    val dexTargetId = remember(uiState.pet) {
        uiState.pet?.let { pet -> pet.familyId.ifEmpty { pet.pokedexNo.toString() } }
    }
    LaunchedEffect(dexTargetId) {
        dexTargetId?.let { dexCommentViewModel.loadComments("pet", it) }
    }

    // 评论区操作结果提示（发评/点赞/删除成功失败 SnackBar）
    val snackbarHostState = remember { SnackbarHostState() }
    LaunchedEffect(dexUiState.actionMessage) {
        dexUiState.actionMessage?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            dexCommentViewModel.consumeActionMessage()
        }
    }

    // 特性评级提交结果提示（ADR-408 AD-2 图鉴特性行 → 纯净评价卡）：
    // 文案复用既有 trait_rating_saved / trait_rating_vote_failed（与评级板同口径）；
    // 提示后清除一次性结果，卡片在成功态由 ProfileTab 自行关闭。
    val traitRatingSavedText = stringResource(R.string.trait_rating_saved)
    val traitRatingFailedText = stringResource(R.string.trait_rating_vote_failed)
    LaunchedEffect(uiState.traitRatingResult) {
        when (uiState.traitRatingResult) {
            PetDetailViewModel.TraitRatingSubmitResult.SAVED -> {
                snackbarHostState.showSnackbar(traitRatingSavedText)
                viewModel.consumeTraitRatingResult()
            }
            PetDetailViewModel.TraitRatingSubmitResult.FAILED -> {
                snackbarHostState.showSnackbar(traitRatingFailedText)
                viewModel.consumeTraitRatingResult()
            }
            null -> Unit
        }
    }

    // 临时阵容（@Singleton Store 跨页面共享 + 持久化，对齐 Flutter tempLineupProvider）：
    // 详情页 FAB 用（加号/管理图标 + 加入/管理弹窗），管理弹窗内「去编辑」复用 store。
    val tempLineupViewModel: TempLineupViewModel = hiltViewModel()
    val tempLineup by tempLineupViewModel.lineup.collectAsStateWithLifecycle()
    var showTempLineupDialog by remember { mutableStateOf(false) }
    val tempLineupScope = rememberCoroutineScope()

    LaunchedEffect(petId) {
        viewModel.loadPet(petId)
    }

    // 当前展示的形态（2026-11-05 P0 加载编排）：前后翻只改为同 VM 内切换后，
    // 路由参数不再跟随更新，重试 / 对比入口以它为准。onSwitchForm / onNavigatePet 均会更新。
    var currentFormUid by remember { mutableStateOf(petId) }

    // 图鉴前后导航（2026-11-05 P0）：改为同 VM 内 loadPet 切换——旧实现 popUpTo 重建
    // 导航条目 + 新建 ViewModel 全量重拉（每次翻只整屏骨架、Tab 重置为 0）。
    // 返回键语义不变：详情页直接返回列表；内容切换由 VM 缓存保证零加载态。
    val goToPet: (String) -> Unit = { formId ->
        currentFormUid = formId
        viewModel.loadPet(formId)
    }

    // 切换失败提示（2026-11-05 P0）：已有内容时切换失败仅 SnackBar 提示，不清空页面；
    // 无内容的首进失败仍走下方整页错误分支（带重试）。
    LaunchedEffect(uiState.error) {
        val err = uiState.error
        if (err != null && uiState.pet != null) {
            snackbarHostState.showSnackbar(err)
            viewModel.consumeError()
        }
    }

    // 拿到精灵形态后加载对位分析（幂等，VM 内防重；切换形态重新计算）
    val petForMatchup = uiState.pet
    val matchupContext = LocalContext.current
    LaunchedEffect(petForMatchup?.id) {
        petForMatchup?.let { matchupViewModel.loadMatchups(it, matchupContext) }
    }

    // 版本调整区块命中键（ADR-056）：形态名集合（当前 + 家族）+ 当前形态技能名集合。
    val patchFormNames = remember(uiState.pet, uiState.familyForms) {
        buildSet {
            uiState.pet?.let { add(it.petName) }
            uiState.pet?.formName?.takeIf { it.isNotEmpty() }?.let(::add)
            uiState.familyForms.forEach {
                add(it.petName)
                it.formName.takeIf { fn -> fn.isNotEmpty() }?.let(::add)
            }
        }
    }
    val patchSkillNames = remember(uiState.skills) { uiState.skills.map { it.name }.toSet() }

    var selectedTab by remember { mutableIntStateOf(0) }
    val tabs = listOf(
        stringResource(R.string.pet_detail_tab_profile),
        stringResource(R.string.pet_detail_tab_skills),
        stringResource(R.string.pet_detail_tab_data),
        stringResource(R.string.pet_detail_tab_config),
    )

    // 登录态（配置 Tab 空态登录门 + 反馈/数据纠错入口登录门，对齐 Flutter authStateProvider）。
    val isLoggedIn = remember { viewModel.isLoggedIn() }

    // 过滤当前精灵的配置
    val petBuilds = remember(petBuildUiState.builds, uiState.pet) {
        val pet = uiState.pet
        if (pet != null) {
            petBuildUiState.builds.filter { it.petFormId == pet.id }
        } else {
            emptyList()
        }
    }

    Scaffold(
        // USS 统一标识（§4.7）：与 Flutter PetDetailPage scaffold_pet_detail key 同名配对。
        modifier = Modifier.semantics { testTag = "scaffold_pet_detail" },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        // 临时阵容快捷 FAB（对齐 Flutter _TempLineupFab）：精灵加载完成前不显示。
        floatingActionButton = {
            val pet = uiState.pet
            if (pet != null) {
                PetDetailTempLineupFab(
                    pet = pet,
                    viewModel = tempLineupViewModel,
                    snackbarHostState = snackbarHostState,
                    onManage = { showTempLineupDialog = true },
                )
            }
        },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_pet_detail" },
                // 对齐 Flutter PetDetailPage AppBar：精灵名 · 形态名（首领形态附加首领化名）。
                title = {
                    val pet = uiState.pet
                    Text(
                        text = if (pet != null && pet.formName.isNotEmpty()) {
                            "${pet.petName} · ${pet.formName}"
                        } else {
                            pet?.petName ?: stringResource(R.string.pet_detail_title)
                        },
                    )
                },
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
    ) { padding ->
        when {
            uiState.isLoading -> PetDetailLoadingContent(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            // 整页错误分支仅限「无内容」场景（2026-11-05 P0）：切换失败保留内容 +
            // SnackBar（见上方 LaunchedEffect），不再整页替换。
            uiState.error != null && uiState.pet == null -> Box(
                modifier = Modifier.fillMaxSize().padding(padding),
                contentAlignment = Alignment.Center,
            ) {
                EmptyState(
                    icon = Icons.Outlined.ErrorOutline,
                    title = uiState.error.orEmpty(),
                    actionLabel = stringResource(R.string.retry),
                    onAction = { viewModel.loadPet(currentFormUid) },
                )
            }

            uiState.pet != null -> Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            ) {
                // ── Tab 栏（对齐 Flutter HarmonyTabBar：药丸样式，品牌色填充白字选中） ──
                PillTabRow(
                    titles = tabs,
                    selectedIndex = selectedTab,
                    onSelect = { selectedTab = it },
                    horizontalPadding = Tokens.Spacing.Lg,
                )

                // ── Tab 内容 ──
                when (selectedTab) {
                    0 -> ProfileTab(
                        pet = uiState.pet!!,
                        sharedTransitionScope = sharedTransitionScope,
                        animatedVisibilityScope = animatedVisibilityScope,
                        alternateForms = uiState.alternateForms,
                        familyForms = uiState.familyForms,
                        traitDescription = uiState.traitDescription,
                        traitEffects = uiState.traitEffects,
                        typeChart = uiState.typeChart,
                        prevPet = uiState.prevPet,
                        nextPet = uiState.nextPet,
                        leaderForms = uiState.leaderForms,
                        // 评价入口按数据显隐（对齐 Flutter evaluationAvailableProvider /
                        // evaluationDetailProvider 门控，S4 P2④）。
                        evaluationAvailable = uiState.evaluationAvailable,
                        hasEvaluationDetail = uiState.hasEvaluationDetail,
                        dimensionScores = uiState.petDimensionScores,
                        traitDimScore = uiState.traitDimScore,
                        isLoggedIn = isLoggedIn,
                        // ADR-408 AD-2：特性行评级引导（my_tier 三分支 + 纯净评价卡提交）。
                        traitMyTier = uiState.traitMyTier,
                        traitTierLabels = uiState.traitTierLabels,
                        traitRatingLoaded = uiState.traitRatingLoaded,
                        traitRatingSubmitting = uiState.traitRatingSubmitting,
                        traitRatingResult = uiState.traitRatingResult,
                        onSubmitTraitRating = viewModel::submitTraitRating,
                        onSwitchForm = { formId ->
                            currentFormUid = formId
                            viewModel.loadPet(formId)
                        },
                        onNavigatePet = goToPet,
                        dexComments = dexUiState.comments,
                        onSendDexComment = { content -> dexCommentViewModel.postComment(content) },
                        onToggleDexCommentLike = { id -> dexCommentViewModel.toggleLike(id) },
                        // B4-8 全操作面：回复（parent 解析在 Host 内）/点踩/删除（作者本人）。
                        onReplyToDexComment = { content, parentCommentId ->
                            dexCommentViewModel.postComment(content, parentCommentId)
                        },
                        onToggleDexCommentDislike = { id -> dexCommentViewModel.toggleDislike(id) },
                        onDeleteDexComment = { id -> dexCommentViewModel.deleteComment(id) },
                        canDeleteDexComment = { comment ->
                            comment.authorAccountId == dexCommentViewModel.currentAccountId()
                        },
                        onCommentRequireLogin = { dexCommentViewModel.isLoggedIn() },
                        onOpenLogin = {
                            navController.navigate("login")
                        },
                        onOpenFeedback = {
                            navController.navigate("feedback")
                        },
                        onProposeCorrection = {
                            // P1-16'（2026-09-16）：数据纠错入口带 pet_form 目标参数
                            //（targetId = form_uid，对齐 SkillDetailScreen 的 skill 入口）。
                            val form = uiState.pet
                            navController.navigate(
                                "proposal_submit?targetType=pet_form" +
                                    "&targetId=${android.net.Uri.encode(form?.id ?: "")}" +
                                    "&targetName=${android.net.Uri.encode(form?.petName ?: "")}",
                            )
                        },
                        onOpenVersionAdjustments = {
                            // 带当前精灵名过滤（对齐 Web ?pet= 入口联动；URL 编码防中文断裂）。
                            navController.navigate(
                                "pet_version_adjustments?petName=" +
                                    android.net.Uri.encode(uiState.pet?.petName.orEmpty()),
                            )
                        },
                        patchFormNames = patchFormNames,
                        patchSkillNames = patchSkillNames,
                        onCompare = {
                            // 对齐 Flutter _onCompareTap：当前精灵进对比列表后跳转选择页。
                            // 2026-11-05 P0：翻只改同 VM 切换后路由参数不再跟随，
                            // 以当前展示形态为准（未知时回退路由参数）。
                            navController.navigate(
                                "pet_compare_select?initial=${uiState.pet?.id ?: petId}",
                            )
                        },
                        onOpenEvaluation = {
                            navController.navigate("evaluation")
                        },
                        onOpenEvaluationDetail = {
                            // 形态身份（pet/form）一并传出：图鉴号非唯一，多形态共用同一编号
                            val pet = uiState.pet
                            navController.navigate(
                                "evaluation_detail/${pet?.pokedexNo}" +
                                    "?pet=${android.net.Uri.encode(pet?.petName.orEmpty())}" +
                                    "&form=${android.net.Uri.encode(pet?.formName.orEmpty())}",
                            )
                        },
                        onOpenWebPage = onOpenWebPage,
                    )
                    1 -> SkillsTab(
                        pet = uiState.pet!!,
                        skills = uiState.skills,
                        traitDescription = uiState.traitDescription,
                        navController = navController,
                        isLoggedIn = isLoggedIn,
                        skillScores = uiState.skillScores,
                        skillFeedbackCounts = uiState.skillFeedbackCounts,
                        dimensionScores = uiState.petDimensionScores,
                        onOpenLogin = {
                            navController.navigate("login")
                        },
                        onOpenFeedback = {
                            navController.navigate("feedback")
                        },
                        onOpenVersionAdjustments = {
                            // 带当前精灵名过滤（对齐 Web ?pet= 入口联动；URL 编码防中文断裂）。
                            navController.navigate(
                                "pet_version_adjustments?petName=" +
                                    android.net.Uri.encode(uiState.pet?.petName.orEmpty()),
                            )
                        },
                    )
                    2 -> MatchupDataTab(
                        pet = uiState.pet!!,
                        uiState = matchupUiState,
                        onModeChange = { matchupViewModel.setMode(it, matchupContext) },
                    )
                    3 -> ConfigTab(
                        pet = uiState.pet!!,
                        petBuilds = petBuilds,
                        sharedBuilds = uiState.sharedBuilds,
                        sharedLineups = uiState.sharedLineups,
                        battleRecords = uiState.battleRecords,
                        battlePetBuilds = uiState.battlePetBuilds,
                        isLoggedIn = isLoggedIn,
                        navController = navController,
                    )
                }
            }
        }
    }

    // ── 临时阵容管理弹窗（对齐 Flutter showTempLineupSheet：模态弹窗，无图钉/关闭按钮）──
    // 详情页 FAB 在「已在阵容 / 已满」或 add 失败（竞态）时打开；点遮罩关闭。
    if (showTempLineupDialog) {
        Dialog(
            onDismissRequest = { showTempLineupDialog = false },
            properties = DialogProperties(usePlatformDefaultWidth = false),
        ) {
            TempLineupPanel(
                lineup = tempLineup,
                onRemove = { petId ->
                    tempLineupScope.launch { tempLineupViewModel.removeById(petId) }
                },
                onClear = {
                    tempLineupScope.launch { tempLineupViewModel.clear() }
                },
                // 去编辑：关闭弹窗并跳转队伍编辑页（tempLineup 标记），
                // 由 TeamEditViewModel 读取 Store 预填槽位并清空（草稿消费语义）。
                // 注：NavType.BoolType 用 "true"（parseBoolean("1") = false）。
                onGoToEdit = {
                    showTempLineupDialog = false
                    navController.navigate("teams?tempLineup=true")
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg),
            )
        }
    }
}

/**
 * Scaffold `floatingActionButton` 插槽内「临时阵容」FAB 的占位高度（回顶浮球须上移让其位）。
 * = Scaffold 默认 FAB 内边距 16dp + `SmallFloatingActionButton` 40dp + 间距 [Tokens.Spacing.Sm]。
 * 对齐 Web / 桌面端「右下角浮层垂直堆叠避让」契约（见 BackToTopFab.tsx 避让说明）。
 */
private val TempLineupFabClearance: Dp = 16.dp + 40.dp + Tokens.Spacing.Sm

/**
 * 详情页回顶浮球定位（各 Tab 内容根 `Box` 内使用）：右下角，并上移让位给 Scaffold 插槽内的
 * 「临时阵容」FAB —— 两者同锚右下角，等高定位会完全重合（Scaffold 不会为 FAB 预留内容内边距）。
 */
private fun BoxScope.backToTopFabSlot(): Modifier =
    Modifier
        .align(Alignment.BottomEnd)
        .padding(end = Tokens.Spacing.Md, bottom = Tokens.Spacing.Md + TempLineupFabClearance)

/**
 * 临时阵容快捷 FAB（对齐 Flutter _TempLineupFab，精灵详情页右下角）。
 *
 * 功能逻辑（用户确认 2026-07-26）：
 * - 监听 [TempLineupViewModel.lineup] 实时判断当前精灵是否已在临时阵容
 * - **未在阵容且阵容未满**：显示 "+" 图标 → 点击调用 add()
 * - **已在阵容 或 阵容已满**：显示管理图标（list_alt）→ 点击弹出管理弹窗
 * - add() 返回非 Added（竞态导致重复/已满）时自动回退到管理弹窗
 *
 * 视觉规范：HarmonyOS Design — 圆形 FAB，品牌色底，白色图标。
 * 选用 [SmallFloatingActionButton] 紧凑尺寸（对齐 Flutter FloatingActionButton.small）。
 *
 * ✅ 符合 L1-003（组件仅渲染，逻辑在 Store/VM）、L1-007（令牌化）
 */
@Composable
private fun PetDetailTempLineupFab(
    pet: PetForm,
    viewModel: TempLineupViewModel,
    snackbarHostState: SnackbarHostState,
    onManage: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val lineup by viewModel.lineup.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()

    // 是否已在临时阵容（与 TempLineupNotifier.contains 同逻辑：familyId 去重，空 familyId 回退 pokedexNo）。
    val isInLineup = lineup.any { b ->
        if (pet.familyId.isNotEmpty()) b.familyId == pet.familyId
        else b.pokedexNo == pet.pokedexNo
    }
    val isFull = lineup.size >= TempLineupStore.MAX_TEMP_LINEUP_SIZE
    // 已在阵容 或 已满 → 管理图标；否则 → 加号（对齐 Flutter showManage）。
    val showManage = isInLineup || isFull

    // 提前取词（stringResource 不能在协程内调用）：添加成功提示文案。
    val addedMessage = stringResource(R.string.pet_detail_joined_temp_lineup, pet.petName)
    SmallFloatingActionButton(
        onClick = {
            if (showManage) {
                onManage()
            } else {
                scope.launch {
                    when (viewModel.add(pet)) {
                        // 添加成功：轻量提示（对齐 Flutter SnackBar 1s）。
                        TempLineupStore.AddResult.Added ->
                            snackbarHostState.showSnackbar(
                                addedMessage,
                                duration = SnackbarDuration.Short,
                            )
                        // 添加失败（竞态导致重复/已满）：回退到管理弹窗（对齐 Flutter）。
                        else -> onManage()
                    }
                }
            }
        },
        modifier = modifier,
        containerColor = LoyThemeColors.Primary,
        contentColor = LoyThemeColors.Surface,
    ) {
        Icon(
            imageVector = if (showManage) Icons.Filled.ListAlt else Icons.Filled.Add,
            contentDescription = stringResource(
                if (showManage) R.string.pet_detail_manage_temp_lineup
                else R.string.pet_detail_join_temp_lineup,
            ),
        )
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 公共组件
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * 药丸式 Tab 栏（对齐 Flutter HarmonyTabBar：品牌色填充 + 白字选中，选中加粗）。
 *
 * 复用位置：精灵详情页主 Tab 栏（资料/技能/数据/配置）与配置页子 Tab 栏（养成/阵容）。
 * 实际实现效果：整行右侧无占位、各 Tab 等距排布（间隔 12dp），选中项主色药丸底 + 白字。
 */

/**
 * 详情页加载骨架屏（替代历史版本单块 200×200 灰方块，对齐真实「资料」Tab 版面）。
 *
 * 加载中的「实际实现效果」：
 * - 顶栏 Tab 药丸 4 颗占位（不参与交互）
 * - Hero 卡骨架：左侧立绘 + 右侧雷达图（Row 比例约 5:4，对齐 _SpriteInfoCard）
 * - 形态切换行骨架（横向小圆占位）+ 图鉴导航行骨架（左右箭头占位）
 * - 特性 / 克制 / 进化链三个区块骨架（标题栏 + 内容行）
 * - 基本信息（身高体重/推荐性格）骨架
 *
 * 复用 [Skeleton] / [SkeletonCircle] 的 shimmer 动画，不新增自成动画，
 * 避免多块骨架各自跑无限动画（叠加组合开销）。
 *
 * ✅ 符合 L1-003（纯 UI 渲染）、L1-007（令牌化）、L2-008（单组件职责）、L2-011（复用 Skeleton）
 */
@Composable
private fun PetDetailLoadingContent(modifier: Modifier = Modifier) {
    Column(modifier = modifier) {
        // ── Tab 药丸占位（对齐 PillTabRow，4 颗等宽药丸） ──
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
        ) {
            repeat(4) {
                Skeleton(
                    // 药丸占位：宽 76dp 高 32dp（16dp·2 水平 + 8dp·2 垂直 ≈ 药丸尺寸）
                    width = 76.dp,
                    height = 32.dp,
                    borderRadius = 50.dp,
                )
                if (it < 3) Spacer(Modifier.width(Tokens.Spacing.Md))
            }
        }

        // ── Hero 卡骨架（立绘 5 + 雷达图 4，对齐 _SpriteInfoCard Row(flex:5+flex:4)） ──
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Md),
        ) {
            // 左：立绘占位（约 flex 5）
            Skeleton(
                modifier = Modifier
                    .weight(5f)
                    .fillMaxWidth(),
                height = 180.dp,
                borderRadius = 16.dp,
            )
            Spacer(Modifier.width(Tokens.Spacing.Md))
            // 右：雷达图占位（约 flex 4）
            Skeleton(
                modifier = Modifier
                    .weight(4f)
                    .fillMaxWidth(),
                height = 180.dp,
                borderRadius = 16.dp,
            )
        }

        // ── 形态切换行骨架（横向小圆占位，对齐 _FormSwitcher） ──
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Md),
        ) {
            repeat(3) {
                SkeletonCircle(diameter = 36.dp)
                if (it < 2) Spacer(Modifier.width(Tokens.Spacing.Md))
            }
        }

        // ── 图鉴导航行骨架（左右箭头占位，对齐 _DexNavigator） ──
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SkeletonCircle(diameter = 40.dp)
            Skeleton(width = 120.dp, height = 20.dp)
            SkeletonCircle(diameter = 40.dp)
        }

        // ── 三个区块骨架（特性 / 克制 / 进化链，标题栏 + 内容行） ──
        repeat(3) {
            LoadingSectionCard()
        }

        // ── 基本信息骨架（对齐 _BasicInfoCard，两项行） ──
        LoadingSectionCard(rows = 2)
    }
}

/**
 * 详情页加载骨架的单个区块卡片（标题栏 + 若干内容行）。
 *
 * @param rows 内容行占位数量（默认 3）
 */
@Composable
private fun LoadingSectionCard(rows: Int = 3, modifier: Modifier = Modifier) {
    Card(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // 标题栏占位
            Skeleton(width = 96.dp, height = 20.dp)
            Spacer(Modifier.height(Tokens.Spacing.Md))
            repeat(rows) {
                Skeleton(modifier = Modifier.fillMaxWidth(), height = 16.dp)
                if (it < rows - 1) Spacer(Modifier.height(Tokens.Spacing.Sm))
            }
        }
    }
}

@Composable
private fun PillTabRow(
    titles: List<String>,
    selectedIndex: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
    /** 整行水平内边距（主 Tab 栏与子 Tab 栏可能不同）。 */
    horizontalPadding: Dp = Tokens.Spacing.Lg,
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = horizontalPadding),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        titles.forEachIndexed { index, title ->
            val isSelected = selectedIndex == index
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Full))
                    .background(
                        if (isSelected) LoyThemeColors.Primary else Color.Transparent,
                    )
                    .clickable { onSelect(index) }
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = title,
                    fontSize = Tokens.Text.TitleTabSize,
                    fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal,
                    color = if (isSelected) Color.White else LoyThemeColors.TextSecondary,
                )
            }
            if (index < titles.lastIndex) {
                Spacer(Modifier.width(Tokens.Spacing.Md))
            }
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Tab 0: 资料
// ═══════════════════════════════════════════════════════════════════════════════

@OptIn(ExperimentalLayoutApi::class, ExperimentalSharedTransitionApi::class)
@Composable
private fun ProfileTab(
    pet: PetForm,
    // ADR-286 D2：透传共享元素作用域（详情头图与列表卡共用 key）。
    sharedTransitionScope: SharedTransitionScope? = null,
    animatedVisibilityScope: AnimatedVisibilityScope? = null,
    alternateForms: List<PetForm> = emptyList(),
    familyForms: List<PetForm> = emptyList(),
    traitDescription: String? = null,
    /** 特性结构化效果条目（trait_effects 表，P0 数据源闭环 2026-08-25）。 */
    traitEffects: List<TraitEffect> = emptyList(),
    typeChart: Map<String, Map<String, TypeChartAnalyzer.Relation>> = emptyMap(),
    /** 前一只精灵（图鉴导航；null 时箭头禁用、小立绘留空）。 */
    prevPet: PetForm? = null,
    /** 后一只精灵（图鉴导航；null 时箭头禁用、小立绘留空）。 */
    nextPet: PetForm? = null,
    /** 首领形态列表（形态切换；空列表时仅显示普通形态）。 */
    leaderForms: List<PetForm> = emptyList(),
    /**
     * 综合评价数据是否可用（S4 P2④：false 时隐藏排行榜/详细评价整行，
     * 对齐 Flutter evaluationAvailableProvider 门控语义）。
     */
    evaluationAvailable: Boolean = true,
    /** 当前精灵是否有评价数据（false 时隐藏「详细评价」按钮）。 */
    hasEvaluationDetail: Boolean = true,
    /** 六维评级 · 当前形态公式五维行（ADR-111；null = 无数据 → 评级态灰态占位）。 */
    dimensionScores: PetDimensionScores? = null,
    /** 六维评级 · 特性维社区聚合分（null = 无票/拉取失败 → 该维灰态「?」）。 */
    traitDimScore: TraitDimScore? = null,
    /** 登录态（反馈/数据纠错入口登录门，对齐 Flutter TabTopActions）。 */
    isLoggedIn: Boolean = true,
    // ── ADR-408 AD-2：特性行评级引导（图鉴 → 纯净评价卡） ──
    /** 我对当前特性的评级（null = 未评 / 匿名 / 未加载）。 */
    traitMyTier: Int? = null,
    /** 服务端 tier_labels（档位文案单一真相源；空 = 旧服务端 → 不渲染评级引导）。 */
    traitTierLabels: List<TraitTierLabel> = emptyList(),
    /** 特性评级详情是否已尝试拉取（1.5s 延迟引导等它，避免已评先闪按钮）。 */
    traitRatingLoaded: Boolean = false,
    /** 评级提交在途（纯净评价卡档位按钮禁用）。 */
    traitRatingSubmitting: Boolean = false,
    /** 评级提交一次性结果（成功 → 关纯净评价卡）。 */
    traitRatingResult: PetDetailViewModel.TraitRatingSubmitResult? = null,
    /** 提交某档评级（tier 5..1）。 */
    onSubmitTraitRating: (Int) -> Unit = {},
    onSwitchForm: (String) -> Unit = {},
    /** 图鉴前后导航跳转（pushReplacement 语义，对齐 Flutter _DexNavigator）。 */
    onNavigatePet: (String) -> Unit = {},
    /** 图鉴评论区列表（对齐 Flutter DexCommentSectionWidget，ADR-024）。 */
    dexComments: List<DexComment> = emptyList(),
    onSendDexComment: (String) -> Unit = {},
    onToggleDexCommentLike: (String) -> Unit = {},
    /** B4-8 回复副评论：入参 = (内容, parentCommentId)（Host 内已解析挂主评论）。 */
    onReplyToDexComment: (String, String) -> Unit = { _, _ -> },
    /** B4-8 点踩 toggle（VM 已有，接 UI 入口）。 */
    onToggleDexCommentDislike: (String) -> Unit = {},
    /** B4-8 删除评论（仅作者本人可见，canDeleteDexComment 判定）。 */
    onDeleteDexComment: (String) -> Unit = {},
    canDeleteDexComment: ((com.loyshowdown.core.data.model.CommentEntry) -> Boolean)? = null,
    /** 评论交互登录态前置判断（未登录返回 false，UI 弹登录引导）。 */
    onCommentRequireLogin: () -> Boolean = { false },
    /** 打开登录页（登录引导对话框「去登录」按钮）。 */
    onOpenLogin: () -> Unit = {},
    onOpenFeedback: () -> Unit = {},
    /** 打开数据纠错（proposal_submit，pet_form 目标；P1-16' 三类提案入口补齐）。 */
    onProposeCorrection: () -> Unit = {},
    onOpenVersionAdjustments: () -> Unit = {},
    onCompare: () -> Unit = {},
    /** 打开排行榜页（对齐 Flutter SpriteInfoCard 综合评价入口）。 */
    onOpenEvaluation: () -> Unit = {},
    /** 打开精灵评价详情页（对齐 Flutter _PetEvalDetailButton）。 */
    onOpenEvaluationDetail: () -> Unit = {},
    /** 版本调整区块命中键：家族形态名集合（ADR-056 规则①/②，无条目整块不渲染）。 */
    patchFormNames: Set<String> = emptySet(),
    /** 版本调整区块命中键：当前形态技能名集合（规则①技能分散，形态级粒度）。 */
    patchSkillNames: Set<String> = emptySet(),
    /** 打开薄壳 Web 内容页（标签/引用/完整评论；null = 不渲染入口）。 */
    onOpenWebPage: ((String) -> Unit)? = null,
) {
    val primaryColor = LoyThemeColors.Primary

    // ADR-463 S4：标签 / 引用卡 / 完整评论的 Web 单源页面（ADR-385 §6.8）。
    // Web 路由 /pets/{familyId}?form={formId}：familyId 形如 family_1 → 1；
    // formId 与 pet_forms.id 同一数值空间（pets.json forms[].id）。
    // 映射失败 = null → 不渲染入口（不猜 ID，避免打开错形态）。
    val webPetPath = remember(pet.familyId, pet.id) {
        pet.familyId.removePrefix("family_").toIntOrNull()?.let { family ->
            "/pets/$family" + (pet.id.toIntOrNull()?.let { "?form=$it" } ?: "")
        }
    }

    // 有效种族值视角（局部状态，点击循环切换 5 视角，对齐 Flutter SpriteInfoCard _profile）。
    var statsProfile by remember { mutableStateOf(EffectiveStatsProfile.Default) }
    // 评级雷达开关（ADR-111：false = 种族值雷达〔既有〕；true = 百分制六维评级雷达）。
    var ratingRadar by remember(pet.id) { mutableStateOf(false) }

    val scrollState = rememberScrollState()
    // 翻只滚动复位（2026-11-05 P0）：图鉴号变化（物种切换）时回到顶部；
    // 同号形态切换不触发（保留浏览位置）。首次组合 scrollTo(0) 为无操作。
    LaunchedEffect(pet.pokedexNo) {
        scrollState.scrollTo(0)
    }

    // ── 特性评级引导（ADR-408 AD-2）──
    // 纯净评价卡开关（默认关；点「给这个特性评级」或「修改评级」打开）。
    var showTraitRatingCard by remember(pet.id) { mutableStateOf(false) }
    // 我的评级档位文案：服务端 tier_labels 解析（缺失则不显示档位名，避免客户端自造）。
    val traitMyTierLabel = traitMyTier?.let { tier ->
        traitTierLabels.firstOrNull { it.tier == tier }?.label
    }
    // 未评引导浮现标记（渐进呈现，非常驻）。
    var showTraitRateGuide by remember(pet.id) { mutableStateOf(false) }
    // 延迟 1.5s 浮出「给这个特性评级」：仅在「已登录 + 详情已到达 + 尚未评 + 档位文案可用」时；
    // 本效应随组合卸载自动取消（换形态 / 换页 / 已评后立即取消），不泄漏协程。
    LaunchedEffect(pet.id, isLoggedIn, traitRatingLoaded, traitMyTier, traitTierLabels.isNotEmpty()) {
        showTraitRateGuide = false
        if (isLoggedIn && traitRatingLoaded && traitMyTier == null && traitTierLabels.isNotEmpty()) {
            delay(TRAIT_RATE_GUIDE_DELAY_MS)
            showTraitRateGuide = true
        }
    }
    // 提交成功 → 关闭纯净评价卡（行内已切到「我的评级：X」）；失败保留卡片可重试。
    LaunchedEffect(traitRatingResult) {
        if (traitRatingResult == PetDetailViewModel.TraitRatingSubmitResult.SAVED) {
            showTraitRatingCard = false
        }
    }
    Box(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(scrollState),
        ) {
            // ── TabTopActions（对齐 Flutter TabTopActions：反馈/版本调整，小字号右对齐随页滚动） ──
            // 登录门（对齐 Flutter _onFeedbackTap）：未登录跳登录页，已登录进对应提交页。
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Md),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(
                    onClick = {
                        if (isLoggedIn) onProposeCorrection() else onOpenLogin()
                    },
                    contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                    modifier = Modifier.height(32.dp),
                ) {
                    Text(
                        text = stringResource(R.string.pet_detail_data_correction),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
                TextButton(
                    onClick = {
                        if (isLoggedIn) onOpenFeedback() else onOpenLogin()
                    },
                    contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                    modifier = Modifier.height(32.dp),
                ) {
                    Text(
                        text = stringResource(R.string.pet_detail_feedback),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
                TextButton(
                    onClick = onOpenVersionAdjustments,
                    contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                    modifier = Modifier.height(32.dp),
                ) {
                    Text(
                        text = stringResource(R.string.pet_detail_version_adjustments),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
            }

            // ── Hero 横幅（对齐 Flutter _SpriteInfoCard：立绘+雷达图左右并排 Row(flex:5+flex:4)） ──
            val effective = EffectiveStatsCalculator.compute(
                pet.hp, pet.attack, pet.magicAttack,
                pet.defense, pet.magicDefense, pet.speed,
                statsProfile,
            )
            val total = pet.hp + pet.attack + pet.magicAttack +
                pet.defense + pet.magicDefense + pet.speed

            Card(
                elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                shape = RoundedCornerShape(Tokens.Radius.Xl),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Md)
                    .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
            ) {
                Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                    // ── 顶行：属性标识（TypeIconWithLabel：图标+中文名，对齐 UI 规范 3.3） + 精灵对比按钮（对齐 Flutter SpriteInfoCard 顶行） ──
                    Row {
                        TypeIconWithLabel(pet.primaryType)
                        pet.secondaryType?.let {
                            Spacer(Modifier.width(Tokens.Spacing.Md))
                            TypeIconWithLabel(it)
                        }
                        Spacer(Modifier.weight(1f))
                        TextButton(
                            onClick = onCompare,
                            contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                            modifier = Modifier.height(32.dp),
                        ) {
                            Icon(
                                Icons.Filled.CompareArrows,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Xs))
                            Text(
                                text = stringResource(R.string.pet_detail_compare),
                                style = MaterialTheme.typography.labelMedium,
                            )
                        }
                    }

                    Spacer(Modifier.height(Tokens.Spacing.Md))

                    // ── 立绘 + 雷达图左右并排（对齐 Flutter SpriteInfoCard Row flex:5+flex:4） ──
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        val petPinyin = pet.spritePinyin
                        PetSpriteImage(
                            pinyin = petPinyin,
                            petName = pet.petName,
                            type = pet.primaryType,
                            modifier = Modifier
                                .weight(5f)
                                .aspectRatio(1f)
                                .sharedPetArt(
                                    sharedTransitionScope = sharedTransitionScope,
                                    animatedVisibilityScope = animatedVisibilityScope,
                                    key = "pet-art-${pet.id}",
                                ),
                        )

                        Spacer(modifier = Modifier.weight(0.5f))

                        // 雷达图（ADR-111：种族值 ⇄ 百分制六维评级可切换——模式 chip 或点击图本体切换）。
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            modifier = Modifier.weight(4f),
                        ) {
                            // 模式切换 chip（种族值/评级；与点击雷达本体同效）
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                RadarModeChip(
                                    label = stringResource(R.string.pet_detail_radar_mode_stats),
                                    active = !ratingRadar,
                                    onClick = { ratingRadar = false },
                                )
                                RadarModeChip(
                                    label = stringResource(R.string.pet_detail_radar_mode_rating),
                                    active = ratingRadar,
                                    onClick = { ratingRadar = true },
                                )
                            }
                            Spacer(Modifier.height(Tokens.Spacing.Xs))
                            if (!ratingRadar) {
                                // 种族值雷达（既有口径：顶点顺序 生命/魔攻/魔防/速度/物防/物攻，
                                // 归一化 /200；满权绿、最低项数值红、其余橙黄）。
                                val radarOrange = Tokens.BattleState.Stun
                                val radarDefs = listOf(
                                    Triple(stringResource(R.string.pet_detail_stat_hp), "hp", pet.hp),
                                    Triple(stringResource(R.string.pet_detail_stat_magic_attack), "magicAttack", pet.magicAttack),
                                    Triple(stringResource(R.string.pet_detail_stat_magic_defense), "magicDefense", pet.magicDefense),
                                    Triple(stringResource(R.string.pet_detail_stat_speed), "speed", pet.speed),
                                    Triple(stringResource(R.string.pet_detail_stat_defense), "defense", pet.defense),
                                    Triple(stringResource(R.string.pet_detail_stat_attack), "attack", pet.attack),
                                )
                                RadarChart(
                                    values = radarDefs.map { it.third.toFloat() / 200f },
                                    labels = radarDefs.map { it.first },
                                    displayValues = radarDefs.map { it.third.toString() },
                                    lineColors = radarDefs.map { (_, key, _) ->
                                        when {
                                            key in effective.fullWeightStats -> LoyThemeColors.Success
                                            else -> radarOrange
                                        }
                                    },
                                    textColors = radarDefs.map { (_, key, _) ->
                                        when {
                                            key == effective.weakestStat -> LoyThemeColors.Warning
                                            key in effective.fullWeightStats -> LoyThemeColors.Success
                                            else -> radarOrange
                                        }
                                    },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .aspectRatio(1f)
                                        .clickable { ratingRadar = true },
                                )
                            } else if (dimensionScores == null) {
                                // 评级产物缺失（旧包/数据未分发）→ 灰态占位（不影响种族值态）
                                Box(
                                    contentAlignment = Alignment.Center,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .aspectRatio(1f),
                                ) {
                                    Text(
                                        text = stringResource(R.string.pet_detail_rating_no_data),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = LoyThemeColors.TextSecondary,
                                    )
                                }
                            } else {
                                // 百分制六维评级雷达（ADR-111 §2.1；维度顺序用户
                                // 2026-10-13 二批拍板：耐久（顶）→ 顺时针 技能 → 属性 →
                                // 速度 → 特性 → 输出；特性维 = 社区聚合分，
                                // 无票 → 灰态「?」禁止 0 分顶替）。
                                val traitScore = traitDimScore?.consensusScore
                                data class RatingDimEntry(val label: String, val score: Int?)
                                val ratingEntries = listOf(
                                    RatingDimEntry(stringResource(R.string.pet_detail_rating_dim_durability), dimensionScores.durability),
                                    RatingDimEntry(stringResource(R.string.pet_detail_rating_dim_skill), dimensionScores.skill),
                                    RatingDimEntry(stringResource(R.string.pet_detail_rating_dim_type), dimensionScores.typeScore),
                                    RatingDimEntry(stringResource(R.string.pet_detail_rating_dim_speed), dimensionScores.speed),
                                    RatingDimEntry(stringResource(R.string.pet_detail_rating_dim_trait), traitScore),
                                    RatingDimEntry(stringResource(R.string.pet_detail_rating_dim_output), dimensionScores.output),
                                )
                                // 分档色在组合上下文先取值（LoyThemeColors 为 @Composable 取值器）
                                val colorStrong = LoyThemeColors.Success
                                val colorMid = Tokens.BattleState.Stun
                                val colorWeak = LoyThemeColors.Warning
                                val colorNull = LoyThemeColors.TextSecondary
                                val tierColor: (Int?) -> Color = { score ->
                                    when {
                                        score == null -> colorNull
                                        RatingTier.of(score) == RatingTier.STRONG -> colorStrong
                                        RatingTier.of(score) == RatingTier.MID -> colorMid
                                        else -> colorWeak
                                    }
                                }
                                RadarChart(
                                    values = ratingEntries.map { (it.score ?: 0) / 100f },
                                    labels = ratingEntries.map { it.label },
                                    displayValues = ratingEntries.map { it.score?.toString() ?: "?" },
                                    lineColors = ratingEntries.map { tierColor(it.score) },
                                    textColors = ratingEntries.map { tierColor(it.score) },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .aspectRatio(1f)
                                        .clickable { ratingRadar = false },
                                )
                                // 特性维社区票数脚注（低置信度提示样本少）
                                val traitMeta = if (traitScore != null) {
                                    val dim = traitDimScore
                                    val votes = stringResource(R.string.pet_detail_rating_trait_votes, dim?.votes ?: 0)
                                    if (dim?.confidence == "low") {
                                        "$votes · ${stringResource(R.string.pet_detail_rating_trait_low_confidence)}"
                                    } else {
                                        votes
                                    }
                                } else {
                                    stringResource(R.string.pet_detail_rating_trait_no_votes)
                                }
                                Text(
                                    text = traitMeta,
                                    fontSize = Tokens.Text.TinySize,
                                    color = LoyThemeColors.TextSecondary,
                                    textAlign = TextAlign.Center,
                                )
                            }
                        }
                    }

                    Spacer(Modifier.height(Tokens.Spacing.Sm))

                    // 精灵名在顶栏 AppBar、图鉴编号在下方 _DexNavigator，对齐 Flutter 不在此重复展示
                    Spacer(Modifier.height(Tokens.Spacing.Sm))

                    // ── 有效种族值 + 种族值之和（右对齐，可点击切换 5 视角） ──
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.End,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        TextButton(
                            onClick = {
                                val values = EffectiveStatsProfile.values()
                                statsProfile = values[(statsProfile.ordinal + 1) % values.size]
                            },
                            contentPadding = PaddingValues(horizontal = Tokens.Spacing.Xs),
                            modifier = Modifier.height(32.dp),
                        ) {
                            Text(
                                text = stringResource(
                                    R.string.pet_detail_effective_stats,
                                    statsProfile.label,
                                ),
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                                color = LoyThemeColors.TextSecondary,
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Xs))
                            Text(
                                text = "${effective.total}",
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.Bold,
                                color = LoyThemeColors.Primary,
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Chip))
                            Icon(
                                Icons.Filled.SwapHoriz,
                                contentDescription = null,
                                tint = LoyThemeColors.TextTertiary,
                                modifier = Modifier.size(12.dp),
                            )
                        }
                        Spacer(Modifier.width(Tokens.Spacing.Md))
                        Text(
                            text = stringResource(R.string.pet_detail_stats_total, total),
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                            color = LoyThemeColors.TextSecondary,
                        )
                    }

                    // ── 综合评价入口（对齐 Flutter _SpriteInfoCard 底部排行榜+详细评价按钮） ──
                    // S4 P2④：按数据显隐——评价数据不可用时整行隐藏（对齐 Flutter
                    // evaluationAvailableProvider 门控）；详细评价按钮按当前精灵有无评价数据显隐。
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    if (evaluationAvailable) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.End,
                        ) {
                            TextButton(
                                onClick = onOpenEvaluation,
                                contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                                modifier = Modifier.height(32.dp),
                            ) {
                                Icon(
                                    Icons.Filled.Leaderboard,
                                    contentDescription = null,
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(Modifier.width(Tokens.Spacing.Xs))
                                Text(
                                    text = stringResource(R.string.pet_detail_leaderboard),
                                    style = MaterialTheme.typography.labelLarge,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                            if (hasEvaluationDetail) {
                                Spacer(Modifier.width(Tokens.Spacing.Xs))
                                TextButton(
                                    onClick = onOpenEvaluationDetail,
                                    contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                                    modifier = Modifier.height(32.dp),
                                ) {
                                    Icon(
                                        Icons.Filled.Analytics,
                                        contentDescription = null,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                                    Text(
                                        text = stringResource(R.string.pet_detail_eval_detail),
                                        style = MaterialTheme.typography.labelLarge,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                }
                            }
                        }
                    }
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Lg))


            // ── 形态切换（同图鉴编号的其他形态 + 首领形态，对齐 Flutter _FormSwitcher） ──
            // 条件显示：仅存在多形态（同编号其他形态）或首领形态时展示「形态」区块
            // （对齐 Flutter pet.hasMultipleForms || pet.hasLeaderForm），单形态精灵隐藏整个区块。
            // 对齐 Flutter：无区块标题/卡片，裸 Wrap chip 条。
            if (alternateForms.isNotEmpty() || leaderForms.isNotEmpty()) {
                Column(modifier = Modifier.padding(horizontal = Tokens.Spacing.Md)) {
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    // 普通形态（当前形态 + 同编号其他形态；当前形态非首领时高亮）
                    val regularForms = buildList {
                        if (!pet.isLeaderForm) add(pet)
                        addAll(alternateForms.filter { !it.isLeaderForm })
                    }
                    // 外层条件已保证至少一组非空（alternateForms 非空 → regularForms 非空；或 leaderForms 非空），
                    // 故不再保留「该精灵仅有当前形态」分支。
                    if (regularForms.isNotEmpty()) {
                        // 形态 chip 改用 FlowRow：多形态名称较长时自动换行，
                        // 避免单行 Row 溢出/竖排错乱（参考本文件 L1287 _TypeEffectivenessRow 已有写法）。
                        FlowRow(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        ) {
                            regularForms.forEach { form ->
                                val isSelected = form.id == pet.id
                                FilterChip(
                                    selected = isSelected,
                                    onClick = { if (!isSelected) onSwitchForm(form.id) },
                                    label = { Text(form.formName.ifEmpty { stringResource(R.string.pet_detail_form_normal) }) },
                                    colors = FilterChipDefaults.filterChipColors(
                                        selectedContainerColor = primaryColor.copy(alpha = 0.3f),
                                    ),
                                )
                            }
                        }
                    }
                    if (leaderForms.isNotEmpty()) {
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                        FlowRow(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        ) {
                            // 首领形态 chip（对齐 Flutter _FormSwitcher：label「首领 · petName」，
                            // 选中态 tertiary 色背景 + onTertiary 文字）
                            leaderForms.forEach { form ->
                                val isSelected = form.id == pet.id
                                FilterChip(
                                    selected = isSelected,
                                    onClick = { onSwitchForm(form.id) },
                                    label = {
                                        Text(
                                            text = stringResource(R.string.pet_detail_form_leader, form.petName),
                                            color = if (isSelected) {
                                                MaterialTheme.colorScheme.onTertiary
                                            } else {
                                                MaterialTheme.colorScheme.tertiary
                                            },
                                        )
                                    },
                                    colors = FilterChipDefaults.filterChipColors(
                                        selectedContainerColor = MaterialTheme.colorScheme.tertiary,
                                        selectedLabelColor = MaterialTheme.colorScheme.onTertiary,
                                    ),
                                )
                            }
                        }
                    }
                }
            }

            // ── 图鉴前后导航（对齐 Flutter _DexNavigator：前一只/后一只 + 居中图鉴编号） ──
            Spacer(Modifier.height(Tokens.Spacing.Lg))
            Column(modifier = Modifier.padding(horizontal = Tokens.Spacing.Md)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(
                        onClick = { prevPet?.let { onNavigatePet(it.id) } },
                        enabled = prevPet != null,
                    ) {
                        Icon(
                            Icons.Filled.ChevronLeft,
                            contentDescription = stringResource(R.string.pet_detail_prev),
                            tint = if (prevPet != null) {
                                LoyThemeColors.TextPrimary
                            } else {
                                LoyThemeColors.TextTertiary
                            },
                        )
                    }
                    if (prevPet != null) {
                        // 前一只小立绘（40×40，点击跳转）
                        PetSpriteImage(
                            pinyin = prevPet.spritePinyin,
                            petName = prevPet.petName,
                            size = 40.dp,
                            modifier = Modifier
                                .clip(RoundedCornerShape(Tokens.Radius.Xl))
                                .clickable { onNavigatePet(prevPet.id) },
                        )
                    } else {
                        Spacer(Modifier.width(PreviewGap))
                    }
                    Spacer(Modifier.weight(1f))
                    Text(
                        text = "#${pet.pokedexNo.toString().padStart(3, '0')}",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        color = LoyThemeColors.TextPrimary,
                    )
                    Spacer(Modifier.weight(1f))
                    if (nextPet != null) {
                        PetSpriteImage(
                            pinyin = nextPet.spritePinyin,
                            petName = nextPet.petName,
                            size = 40.dp,
                            modifier = Modifier
                                .clip(RoundedCornerShape(Tokens.Radius.Xl))
                                .clickable { onNavigatePet(nextPet.id) },
                        )
                    } else {
                        Spacer(Modifier.width(PreviewGap))
                    }
                    IconButton(
                        onClick = { nextPet?.let { onNavigatePet(it.id) } },
                        enabled = nextPet != null,
                    ) {
                        Icon(
                            Icons.Filled.ChevronRight,
                            contentDescription = stringResource(R.string.pet_detail_next),
                            tint = if (nextPet != null) {
                                LoyThemeColors.TextPrimary
                            } else {
                                LoyThemeColors.TextTertiary
                            },
                        )
                    }
                }
            }


            Spacer(Modifier.height(Tokens.Spacing.Lg))

            // ── 特性（对齐 Flutter _TraitSection：_SectionCard 白卡 + 标题 primary bold） ──
            Column(modifier = Modifier.padding(horizontal = Tokens.Spacing.Md)) {
                Card(
                    elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                    shape = RoundedCornerShape(Tokens.Radius.Xl),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    modifier = Modifier
                        .fillMaxWidth()
                        .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                ) {
                    Column(modifier = Modifier.padding(Tokens.Spacing.Md - Tokens.Spacing.Xs)) {
                        DetailSectionTitle(title = stringResource(R.string.pet_detail_section_trait))
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                        // 对齐 Flutter _TraitSection：特性图标 + 名称（Row 水平排列）
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            val traitName = pet.traitName
                            if (traitName != null) {
                                TraitIcon(traitName = traitName, size = 28.dp)
                                Spacer(Modifier.width(Tokens.Spacing.Sm))
                            }
                            Text(
                                text = traitName ?: stringResource(R.string.pet_detail_no_trait),
                                fontWeight = FontWeight.SemiBold,
                                style = MaterialTheme.typography.bodyLarge,
                                color = MaterialTheme.colorScheme.primary,
                                modifier = Modifier.weight(1f),
                            )
                            // ── 特性行侧边评级引导（ADR-408 AD-2 三分支）──
                            // ① 已评：我的评级 chip + 修改评级；
                            // ② 未评 + 已登录：延迟 1.5s 渐进浮现「给这个特性评级」；
                            // ③ 未登录 / 档位文案缺失：不引导（沿用既有登录提示口径）。
                            when {
                                traitMyTier != null && traitMyTierLabel != null -> {
                                    Surface(
                                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                                        color = LoyThemeColors.PrimarySoft,
                                    ) {
                                        Text(
                                            text = stringResource(
                                                R.string.pet_detail_trait_my_rating_fmt,
                                                traitMyTierLabel,
                                            ),
                                            style = MaterialTheme.typography.labelSmall,
                                            fontWeight = FontWeight.SemiBold,
                                            color = LoyThemeColors.Primary,
                                            modifier = Modifier.padding(
                                                horizontal = Tokens.Spacing.Sm,
                                                vertical = Tokens.Spacing.Xs,
                                            ),
                                        )
                                    }
                                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                                    Text(
                                        text = stringResource(R.string.pet_detail_trait_edit_rating),
                                        style = MaterialTheme.typography.labelMedium,
                                        color = LoyThemeColors.Primary,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                            .clickable { showTraitRatingCard = true }
                                            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Xs),
                                    )
                                }
                                isLoggedIn && showTraitRateGuide && pet.traitName != null -> {
                                    AnimatedVisibility(
                                        visible = true,
                                        enter = fadeIn(),
                                        exit = fadeOut(),
                                    ) {
                                        Surface(
                                            onClick = { showTraitRatingCard = true },
                                            shape = RoundedCornerShape(Tokens.Radius.Pill),
                                            color = LoyThemeColors.PrimarySoft,
                                        ) {
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                modifier = Modifier.padding(
                                                    horizontal = Tokens.Spacing.Sm,
                                                    vertical = Tokens.Spacing.Xs,
                                                ),
                                            ) {
                                                Icon(
                                                    imageVector = Icons.Filled.Star,
                                                    contentDescription = null,
                                                    tint = LoyThemeColors.Primary,
                                                    modifier = Modifier.size(14.dp),
                                                )
                                                Spacer(Modifier.width(Tokens.Spacing.Chip))
                                                Text(
                                                    text = stringResource(R.string.pet_detail_trait_rate_cta),
                                                    style = MaterialTheme.typography.labelSmall,
                                                    fontWeight = FontWeight.SemiBold,
                                                    color = LoyThemeColors.Primary,
                                                )
                                            }
                                        }
                                    }
                                }
                                else -> Unit
                            }
                        }
                        // 未评小字提示（渐进浮现后与按钮同屏；已评/未登录不渲染）。
                        if (isLoggedIn && showTraitRateGuide && traitMyTier == null &&
                            traitTierLabels.isNotEmpty() && pet.traitName != null
                        ) {
                            Text(
                                text = stringResource(R.string.pet_detail_trait_rate_unrated_hint),
                                style = MaterialTheme.typography.labelSmall,
                                color = LoyThemeColors.TextTertiary,
                                modifier = Modifier.padding(top = Tokens.Spacing.Chip),
                            )
                        }
                        pet.leaderTraitName?.let {
                            Spacer(Modifier.height(Tokens.Spacing.Xs))
                            Text(
                                text = stringResource(R.string.pet_detail_leader_trait, it),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f),
                            )
                        }
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        // S4 P2①：特性描述接入 TermRichText（对齐 Flutter TermDescriptionText
                        // 可点击名词交互，与技能浮窗同款；无标记时组件内部短路等价纯文本）。
                        TermRichText(
                            text = traitDescription
                                ?: pet.traitName?.let {
                                    stringResource(R.string.pet_detail_trait_no_desc, it)
                                }
                                ?: stringResource(R.string.pet_detail_no_trait),
                            style = MaterialTheme.typography.bodySmall.copy(
                                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
                            ),
                        )
                        // 特性结构化效果条目（trait_effects 表，P0 数据源闭环 2026-08-25；
                        // 对齐 SkillConfigSheet 技能详情弹窗的效果条目展示样式）
                        traitEffects.forEach { effect ->
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            Row {
                                Text(
                                    text = effect.effectLabel.ifEmpty {
                                        stringResource(R.string.pet_detail_effect_label)
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    fontWeight = FontWeight.SemiBold,
                                    color = LoyThemeColors.TextPrimary,
                                )
                                Spacer(Modifier.width(Tokens.Spacing.Sm))
                                Text(
                                    text = effect.effectText,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = LoyThemeColors.TextSecondary,
                                )
                            }
                        }
                    }
                }
            }

            // ── 属性克制明细（对齐 Flutter _TypeEffectivenessWidget 六桶全倍率） ──
            // 数据源：TypeChartAnalyzer.effectivenessFull（18×18 三色矩阵纯函数计算，
            // 克制加法叠加 + 抵抗乘法叠加，产出六桶：4x/3x/2x 弱点、0.5x/0.25x 抵抗、0x 无效）。
            Spacer(Modifier.height(Tokens.Spacing.Lg))
            Column(modifier = Modifier.padding(horizontal = Tokens.Spacing.Md)) {
                Card(
                    elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                    shape = RoundedCornerShape(Tokens.Radius.Xl),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    modifier = Modifier
                        .fillMaxWidth()
                        .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                ) {
                    val effectiveness = TypeChartAnalyzer.effectivenessFull(
                        typeChart,
                        listOfNotNull(pet.primaryType, pet.secondaryType),
                    )
                    Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                        // 对齐 Flutter _SectionCard：标题在卡片内部（titleSmall bold primary -0.22）
                        DetailSectionTitle(title = stringResource(R.string.pet_detail_section_type_relations))
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                        if (effectiveness.isEmpty) {
                            Text(
                                text = stringResource(R.string.pet_detail_no_type_relations),
                                style = MaterialTheme.typography.bodySmall,
                                color = LoyThemeColors.TextTertiary,
                            )
                        } else {
                            // 弱点（红）→ 抵抗（绿）→ 无效（灰），分组标签格式对齐 Flutter
                            TypeEffectivenessGroup(
                                label = stringResource(R.string.pet_detail_weakness_4x),
                                types = effectiveness.weakness4x,
                                color = LoyThemeColors.Error,
                            )
                            TypeEffectivenessGroup(
                                label = stringResource(R.string.pet_detail_weakness_3x),
                                types = effectiveness.weakness3x,
                                color = LoyThemeColors.Error,
                            )
                            TypeEffectivenessGroup(
                                label = stringResource(R.string.pet_detail_weakness_2x),
                                types = effectiveness.weakness2x,
                                color = LoyThemeColors.Error,
                            )
                            TypeEffectivenessGroup(
                                label = stringResource(R.string.pet_detail_resist_half),
                                types = effectiveness.resistHalf,
                                color = LoyThemeColors.Success,
                            )
                            TypeEffectivenessGroup(
                                label = stringResource(R.string.pet_detail_resist_quarter),
                                types = effectiveness.resistQuarter,
                                color = LoyThemeColors.Success,
                            )
                            TypeEffectivenessGroup(
                                label = stringResource(R.string.pet_detail_immune),
                                types = effectiveness.immune,
                                color = LoyThemeColors.TextTertiary,
                            )
                        }
                    }
                }
            }

            // ── 版本调整（ADR-056：技能条目按学习面分散 + 精灵级汇总/形态备注；无条目整块不渲染） ──
            if (patchFormNames.isNotEmpty()) {
                PetVersionAdjustmentsSection(
                    formNames = patchFormNames,
                    skillNames = patchSkillNames,
                )
                Spacer(Modifier.height(Tokens.Spacing.Lg))
            }

            // ── 进化链（对齐 Flutter _EvolutionChainCard 横向形态链 + 进化条件展开 + 完整树详情） ──
            // 数据源：seed_rust.db 扩展字段 family_id / evolution_stage（批次 6 扩展）。
            // 显示判据（2026-09-14 放宽，与 Web EvolutionChain 同步）：家族 >=1 形态即显示。
            // 原判据 familyForms.size > 1 与参考端 Flutter（family.length <= 1 隐藏）一致，会把
            // 「真·单形态独立精灵」（公平鸽 / 噼啪鸟 / 果实立方人 #466 等 15 个）整块隐藏；用户确认
            // 「能展示最好全部展示 / 也显示单节点」⇒ 与冻结参考端刻意分歧，by design（差异记入交付说明）。
            // 保留 isNotEmpty 兜底：家族查询未返回形态（数据未加载）时不渲染空壳卡片。
            // 横向排列形态节点（立绘 + 名字），当前形态主色边框高亮，点击切换形态详情。
            // 进化条件（evolve_level/evolve_condition）由 pet_evolution_chain 的 is_current 行派生
            // （migrate_v69_to_rust.py 落 pet_forms 两列，2026-09-13 起为唯一权威源），与 Web
            // EvolutionChain 的 inboundEvolution() 同口径；连接器展开即显示真实条件。
            // 连接器点击展开/收起（本地状态，按当前精灵重置）。
            var expandedConnectorKey by remember(pet.id) { mutableStateOf<String?>(null) }
            var showEvolutionDialog by remember(pet.id) { mutableStateOf(false) }
            if (familyForms.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Lg))
                Column(modifier = Modifier.padding(horizontal = Tokens.Spacing.Md)) {
                    Card(
                        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                        shape = RoundedCornerShape(Tokens.Radius.Xl),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        modifier = Modifier
                            .fillMaxWidth()
                            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                    ) {
                        Column(modifier = Modifier.padding(vertical = Tokens.Spacing.Xs)) {
                        // 对齐 Flutter _SectionCard：标题与 trailing「查看详情」同行，位于卡片内部
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = Tokens.Spacing.Md),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            DetailSectionTitle(title = stringResource(R.string.pet_detail_section_evolution))
                            Spacer(Modifier.weight(1f))
                            TextButton(
                                onClick = { showEvolutionDialog = true },
                                contentPadding = PaddingValues(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
                            ) {
                                Text(
                                    text = stringResource(R.string.pet_detail_view_detail),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = LoyThemeColors.Primary,
                                )
                            }
                        }
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState())
                                .padding(start = Tokens.Spacing.Md, end = Tokens.Spacing.Md),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            familyForms.forEachIndexed { index, form ->
                                if (index > 0) {
                                    // 连接器：横线连接，点击展开/收起进化条件（对齐 Flutter _EvolutionConnectorHorizontal）。
                                    // 条件取「目标形态」的 evolve_level/evolve_condition（对齐 Flutter _formatEvolutionCondition）。
                                    EvolutionConnectorHorizontal(
                                        connectorKey = "${familyForms[index - 1].id}_${form.id}",
                                        isExpanded = expandedConnectorKey == "${familyForms[index - 1].id}_${form.id}",
                                        onToggle = { key ->
                                            expandedConnectorKey = if (expandedConnectorKey == key) null else key
                                        },
                                        condition = formatEvolutionCondition(familyForms[index]),
                                    )
                                }
                                EvolutionFormTile(
                                    form = form,
                                    isCurrent = form.id == pet.id,
                                    onClick = { onSwitchForm(form.id) },
                                )
                            }
                        }
                        // ── 进化条件常驻列表（S4 P3，对齐 Flutter _EvolutionConditionList）──
                        // 与连接器点击展开互补：常驻展示全部进化条件，便于一眼浏览。
                        // 仅收集非根形态（有 evolvesFromUid）且存在条件的形态；无条件时整块隐藏。
                        val conditionEntries = remember(familyForms) {
                            familyForms.mapNotNull { form ->
                                val condition = formatEvolutionCondition(form)
                                if (!form.evolvesFromUid.isNullOrEmpty() && condition != null) {
                                    EvolutionConditionEntry(
                                        petName = form.petName,
                                        formName = form.formName,
                                        condition = condition,
                                    )
                                } else {
                                    null
                                }
                            }
                        }
                        if (conditionEntries.isNotEmpty()) {
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            EvolutionConditionList(
                                entries = conditionEntries,
                                modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
                            )
                        }
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                    }
                }
            }
            }

            // 完整进化树详情弹窗（按 evolvesFromUid 构建树形森林，水平+垂直滚动）
            if (showEvolutionDialog) {
                EvolutionDetailDialog(
                    familyForms = familyForms,
                    currentFormId = pet.id,
                    onSelectForm = { formId ->
                        showEvolutionDialog = false
                        onSwitchForm(formId)
                    },
                    onDismiss = { showEvolutionDialog = false },
                )
            }

            // ── 基本信息（对齐 Flutter _BasicInfoSection 身高/体重/星光值/洛克贝/描述） ──
            // 数据源：seed_rust.db 扩展字段（description / height_min~max / weight_min~max）。
            // 身高 cm→m、体重 g→kg 显示（对齐 Flutter _formatHeightRange/_formatWeightRange）。
            // [TODO-数据] seed_rust.db 无 star_value / review_price 列（Flutter 端来自
            // pet_form_manual_overrides），星光值/洛克贝显示「未知」，待种子库扩展后接入。
            Spacer(Modifier.height(Tokens.Spacing.Lg))
            Column(modifier = Modifier.padding(horizontal = Tokens.Spacing.Md)) {
                Card(
                    elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                    shape = RoundedCornerShape(Tokens.Radius.Xl),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    modifier = Modifier
                        .fillMaxWidth()
                        .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                ) {
                    Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                        // 对齐 Flutter _SectionCard：标题在卡片内部（titleSmall bold primary -0.22）
                        DetailSectionTitle(title = stringResource(R.string.pet_detail_section_basic_info))
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                        if (pet.description.isNotEmpty()) {
                            // S4 P2①：精灵描述接入 TermRichText（对齐 Flutter TermDescriptionText
                            // 可点击名词交互；无标记时组件内部短路等价纯文本）。
                            TermRichText(
                                text = pet.description,
                                style = MaterialTheme.typography.bodyMedium.copy(
                                    color = LoyThemeColors.TextSecondary,
                                ),
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Md))
                        }
                        InfoRow(
                            label = stringResource(R.string.pet_detail_height),
                            value = formatPetMeasure(pet.heightMin, pet.heightMax, isHeight = true)
                                ?: stringResource(R.string.pet_detail_unknown),
                        )
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        InfoRow(
                            label = stringResource(R.string.pet_detail_weight),
                            value = formatPetMeasure(pet.weightMin, pet.weightMax, isHeight = false)
                                ?: stringResource(R.string.pet_detail_unknown),
                        )
                        // 星光值 + 洛克贝（同一行展示，对齐 Flutter _BasicInfoSection 两列 Expanded；
                        // 数据源 seed_rust.db pet_forms star_value/review_price 已接入（593/594 有值），
                        // 0 = 未知（对齐 Flutter nullable 语义：null → '未知'）。
                        // 图标：assets/icons/items/starlight.webp / locke_coin.webp（对齐 Flutter Image.asset）
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        Row(modifier = Modifier.fillMaxWidth()) {
                            Row(
                                modifier = Modifier.weight(1f),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                AsyncImage(
                                    model = "icons/items/starlight.webp",
                                    contentDescription = stringResource(R.string.pet_detail_star_value),
                                    contentScale = ContentScale.Fit,
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(Modifier.width(Tokens.Spacing.Xs))
                                Text(
                                    text = if (pet.starValue > 0) pet.starValue.toString()
                                    else stringResource(R.string.pet_detail_unknown),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = LoyThemeColors.TextSecondary,
                                )
                            }
                            Row(
                                modifier = Modifier.weight(1f),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                AsyncImage(
                                    model = "icons/items/locke_coin.webp",
                                    contentDescription = stringResource(R.string.pet_detail_locke_coin),
                                    contentScale = ContentScale.Fit,
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(Modifier.width(Tokens.Spacing.Xs))
                                Text(
                                    text = if (pet.reviewPrice > 0) pet.reviewPrice.toString()
                                    else stringResource(R.string.pet_detail_unknown),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = LoyThemeColors.TextSecondary,
                                )
                            }
                        }
                    }
                }
            }

            // ── 广告位占位（对齐 Flutter _AdCard：基本信息之后、评论之前；无真实广告源） ──
            Spacer(Modifier.height(Tokens.Spacing.Lg))
            Column(modifier = Modifier.padding(horizontal = Tokens.Spacing.Md)) {
                Card(
                    elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                    shape = RoundedCornerShape(Tokens.Radius.Xl),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    modifier = Modifier
                        .fillMaxWidth()
                        .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                ) {
                    // 对齐 Flutter _SectionCard：标题在卡片内部；占位文案左对齐无额外边距
                    Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                        DetailSectionTitle(title = stringResource(R.string.pet_detail_section_ad))
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                        Text(
                            text = stringResource(R.string.pet_detail_ad_placeholder),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.4f),
                        )
                    }
                }
            }

            // ── 图鉴评论区（对齐 Flutter DexCommentSectionWidget，ADR-024；基本信息之后、页面底部） ──
            Spacer(Modifier.height(Tokens.Spacing.Lg))
            // ADR-463 S4：标签 / 引用卡 / 完整评论走 Web 单源页（ADR-385 §6.8），
            // 原生页只放入口，不另写一份 Compose 标签/引用 UI。
            if (onOpenWebPage != null && webPetPath != null) {
                Column(modifier = Modifier.padding(horizontal = Tokens.Spacing.Md)) {
                    WebContentEntryCard(
                        title = stringResource(R.string.dex_web_entry_title),
                        subtitle = stringResource(R.string.dex_web_entry_subtitle),
                        onClick = { onOpenWebPage(webPetPath) },
                    )
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }
            Column(modifier = Modifier.padding(horizontal = Tokens.Spacing.Md)) {
                DetailSectionTitle(
                    title = stringResource(R.string.pet_detail_comments, dexComments.size),
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                DexCommentSectionHost(
                    dexComments = dexComments,
                    onCommentRequireLogin = onCommentRequireLogin,
                    onOpenLogin = onOpenLogin,
                    onSend = onSendDexComment,
                    onToggleLike = onToggleDexCommentLike,
                    // B4-8 全操作面：回复（parent 解析在 Host 内）/点踩/删除（作者本人）。
                    onReplyTo = onReplyToDexComment,
                    onToggleDislike = onToggleDexCommentDislike,
                    onDelete = onDeleteDexComment,
                    canDeleteComment = canDeleteDexComment,
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Xl))
        }

        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab；上移让位临时阵容 FAB）
        BackToTopFab(
            scrollState = scrollState,
            modifier = backToTopFabSlot(),
        )

        // ── 纯净评价卡（ADR-130 指定评价卡 / ADR-408 AD-2 图鉴特性行入口）──
        // 只评当前特性：评前不展示他人分布/共识分（盲评口径）；提交成功由上方 LaunchedEffect 关闭。
        if (showTraitRatingCard) {
            pet.traitName?.let { traitName ->
                TraitPureRatingCard(
                    traitName = traitName,
                    description = traitDescription,
                    labels = traitTierLabels.sortedByDescending { it.tier },
                    myTier = traitMyTier,
                    submitting = traitRatingSubmitting,
                    onVote = onSubmitTraitRating,
                    onDismiss = { showTraitRatingCard = false },
                )
            }
        }
    }
}

/** 详情页分区标题（对齐 Flutter _SectionCard 标题：titleSmall bold primary -0.22）。 */
@Composable
private fun DetailSectionTitle(title: String) {
    Text(
        text = title,
        style = MaterialTheme.typography.titleSmall,
        fontWeight = FontWeight.Bold,
        letterSpacing = Tokens.Text.LetterSpacing.Title,
        color = LoyThemeColors.Primary,
    )
}

/** 克制分组标签（弱点/抵抗，数据语义色，不受 3 色约束）。 */
@Composable
private fun TypeEffectivenessLabel(text: String, color: Color) {
    Text(
        text = text,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.Bold,
        color = color,
    )
}

/**
 * 克制分组（标签 + 属性 chip 流式排布，对齐 Flutter _TypeEffectivenessWidget 分组）。
 *
 * 空分组不渲染（由调用方保证六桶非全空）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TypeEffectivenessGroup(
    label: String,
    types: List<String>,
    color: Color,
) {
    if (types.isEmpty()) return
    TypeEffectivenessLabel(text = label, color = color)
    Spacer(Modifier.height(Tokens.Spacing.Xs))
    FlowRow(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        types.forEach { TypeIconWithLabel(it, iconSize = 14.dp) }
    }
    Spacer(Modifier.height(Tokens.Spacing.Sm))
}

/** 信息行（标签 + 值，对齐 Flutter _InfoRow）。 */
@Composable
private fun InfoRow(label: String, value: String) {
    Row(modifier = Modifier.fillMaxWidth()) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.width(48.dp),
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodyMedium,
            color = LoyThemeColors.TextSecondary,
        )
    }
}

/**
 * 身高/体重范围格式化（对齐 Flutter _formatHeightRange/_formatWeightRange）。
 *
 * - 身高：厘米 → 米（0.54 m）；体重：克 → 千克（2.3 kg）
 * - min != max：显示范围「0.54-0.60 m」；min == max：单一值
 * - 两者皆 null：返回 null（调用方显示「未知」）
 */
private fun formatPetMeasure(min: Double?, max: Double?, isHeight: Boolean): String? {
    if (min == null && max == null) return null
    val unit = if (isHeight) "m" else "kg"
    fun convert(v: Double) = if (isHeight) v / 100 else v / 1000
    return if (min != null && max != null) {
        if (min == max) "%.2f %s".format(convert(min), unit)
        else "%.2f-%.2f %s".format(convert(min), convert(max), unit)
    } else {
        val v = min ?: max!!
        "%.2f %s".format(convert(v), unit)
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 进化链子组件（对齐 Flutter _EvolutionChainCard 系列）
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * 水平进化连接器（对齐 Flutter _EvolutionConnectorHorizontal）。
 *
 * 默认显示一段 12px 横线；点击后在横线中间展开进化条件标签（种子库无
 * evolve_level / evolve_condition 数据时显示「—」），再点收起。
 */
@Composable
private fun EvolutionConnectorHorizontal(
    connectorKey: String,
    isExpanded: Boolean,
    onToggle: (String) -> Unit,
    condition: String?,
) {
    val lineColor = LoyThemeColors.DividerStrong.copy(alpha = 0.5f)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .clickable { onToggle(connectorKey) }
            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Xs),
    ) {
        Box(
            modifier = Modifier
                .width(12.dp)
                .height(2.dp)
                .background(lineColor),
        )
        if (isExpanded) {
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = condition ?: "—",
                textAlign = TextAlign.Center,
                style = MaterialTheme.typography.labelSmall,
                fontSize = Tokens.Text.TinySize,
                color = LoyThemeColors.TextTertiary,
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f))
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
            )
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Box(
                modifier = Modifier
                    .width(12.dp)
                    .height(2.dp)
                    .background(lineColor),
            )
        }
    }
}

/**
 * 进化链形态节点（立绘 + 名字，对齐 Flutter _EvolutionFormTile）。
 *
 * 当前形态显示 2px 主色边框 + 主色加粗名字；点击回调 [onClick] 切换形态详情。
 */
@Composable
private fun EvolutionFormTile(
    form: PetForm,
    isCurrent: Boolean,
    onClick: () -> Unit,
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .width(64.dp)
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .clickable(onClick = onClick)
            .then(
                if (isCurrent) {
                    Modifier.border(
                        width = 2.dp,
                        color = LoyThemeColors.Primary,
                        shape = RoundedCornerShape(Tokens.Radius.Md),
                    )
                } else {
                    Modifier
                },
            )
            .padding(vertical = Tokens.Spacing.Xs),
    ) {
        PetSpriteImage(
            pinyin = form.spritePinyin,
            petName = form.petName,
            size = 44.dp,
        )
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        Text(
            text = form.formName.ifEmpty { form.petName },
            style = MaterialTheme.typography.labelSmall,
            fontWeight = if (isCurrent) FontWeight.Bold else FontWeight.Normal,
            color = if (isCurrent) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** 进化树节点（对齐 Flutter _FormNode：形态 + 子节点列表）。 */
private data class EvolutionNode(
    val form: PetForm,
    val children: List<EvolutionNode>,
)

/** 进化条件条目（对齐 Flutter _EvolutionConditionEntry）。 */
private data class EvolutionConditionEntry(
    val petName: String,
    val formName: String,
    val condition: String,
)

/**
 * 进化条件常驻列表（对齐 Flutter _EvolutionConditionList，进化链框下方展示）。
 *
 * 与连接器点击展开互补：连接器展示条件在链中的位置关系，本列表常驻展示全部条件。
 * 布局：竖向列表，每行 = 「形态名（左固定宽）: 进化条件（右可多行）」；
 * 多形态显示「petName（formName）」，单形态只显示 petName。
 */
@Composable
private fun EvolutionConditionList(
    entries: List<EvolutionConditionEntry>,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
    ) {
        entries.forEachIndexed { index, entry ->
            val displayName = if (entry.formName.isNotEmpty()) {
                "${entry.petName}（${entry.formName}）"
            } else {
                entry.petName
            }
            Row(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = displayName,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.width(80.dp),
                )
                Text(
                    text = entry.condition,
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.weight(1f),
                )
            }
            if (index < entries.lastIndex) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
            }
        }
    }
}

/**
 * 格式化进化条件文本（供水平连接器使用，对齐 Flutter _formatEvolutionCondition）。
 *
 * evolveLevel 已含 "Lv." 前缀（如 "Lv.50"）。
 * 两者都有时合并显示（如晶石蜗："Lv.40\n累计挖3次蓝晶碧玺（蓝色矿石）进化"）。
 * 均无返回 null（连接器显示「—」）。
 */
private fun formatEvolutionCondition(form: PetForm): String? {
    val level = form.evolveLevel
    val condition = form.evolveCondition
    val hasLevel = level.isNotBlank()
    val hasCondition = condition.isNotBlank()
    return when {
        hasLevel && hasCondition -> "$level\n$condition"
        hasLevel -> level
        hasCondition -> condition
        else -> null
    }
}

/**
 * 按 evolvesFromUid → id 构建进化树森林（对齐 Flutter _EvolutionForestBuilder.build）。
 *
 * - 根节点：evolvesFromUid 为空的形态（多棵子树水平并列）
 * - 子节点：evolvesFromUid == 父形态 id 的形态（递归构建）
 * - 兜底：无根节点（数据异常）时取 evolutionStage 最小的形态作为根
 */
private fun buildEvolutionForest(forms: List<PetForm>): List<EvolutionNode> {
    val childrenMap = forms.groupBy { it.evolvesFromUid }
    fun build(form: PetForm): EvolutionNode {
        val children = (childrenMap[form.id] ?: emptyList()).map { build(it) }
        return EvolutionNode(form = form, children = children)
    }
    val forest = forms.filter { it.evolvesFromUid.isNullOrEmpty() }.map { build(it) }
    return forest.ifEmpty {
        forms.minByOrNull { it.evolutionStage }?.let { listOf(build(it)) } ?: emptyList()
    }
}

/**
 * 完整进化树详情弹窗（对齐 Flutter _EvolutionDetailDialog）。
 *
 * 标题「完整进化链」，按 evolvesFromUid 构建树形森林，水平 + 垂直双向滚动展示；
 * 递归渲染树节点：叶子=仅形态节点，单子=父 + 连接 + 子树，多子=父 + Column 垂直排列各子树。
 * 节点点击切换对应形态详情（关闭弹窗后复用 onSwitchForm 语义）。
 */
@Composable
private fun EvolutionDetailDialog(
    familyForms: List<PetForm>,
    currentFormId: String,
    onSelectForm: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val forest = remember(familyForms) { buildEvolutionForest(familyForms) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = stringResource(R.string.pet_detail_evolution_dialog_title),
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.weight(1f),
                )
                IconButton(onClick = onDismiss) {
                    Icon(Icons.Filled.Close, contentDescription = stringResource(R.string.pet_detail_close))
                }
            }
        },
        text = {
            Column(
                modifier = Modifier
                    .heightIn(max = 420.dp)
                    .verticalScroll(rememberScrollState())
                    .horizontalScroll(rememberScrollState()),
            ) {
                forest.forEach { root ->
                    EvolutionTreeNode(
                        node = root,
                        currentFormId = currentFormId,
                        onSelectForm = onSelectForm,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Md))
                }
                if (forest.isEmpty()) {
                    Text(
                        text = stringResource(R.string.pet_detail_no_evolution_data),
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
            }
        },
        confirmButton = {},
    )
}

/**
 * 递归渲染进化树节点（对齐 Flutter _EvolutionTreeHorizontal）。
 *
 * 布局：叶子=仅形态节点；单子=父 + 连接器 + 递归子树（水平）；
 * 多子（分支）= 父 + Column 垂直排列各子树（每个子节点自带连接器）。
 */
@Composable
private fun EvolutionTreeNode(
    node: EvolutionNode,
    currentFormId: String,
    onSelectForm: (String) -> Unit,
) {
    if (node.children.isEmpty()) {
        EvolutionFormTile(
            form = node.form,
            isCurrent = node.form.id == currentFormId,
            onClick = { onSelectForm(node.form.id) },
        )
        return
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        EvolutionFormTile(
            form = node.form,
            isCurrent = node.form.id == currentFormId,
            onClick = { onSelectForm(node.form.id) },
        )
        if (node.children.size == 1) {
            // 单子节点：父 + 连接 + 子树（水平）；条件取目标子形态
            EvolutionConnectorHorizontal(
                connectorKey = "${node.form.id}_${node.children[0].form.id}",
                isExpanded = false,
                onToggle = {},
                condition = formatEvolutionCondition(node.children[0].form),
            )
            EvolutionTreeNode(
                node = node.children[0],
                currentFormId = currentFormId,
                onSelectForm = onSelectForm,
            )
        } else {
            // 多子节点（分支）：父 + Column 垂直排列各子树
            Column(modifier = Modifier.padding(start = Tokens.Spacing.Xs)) {
                node.children.forEachIndexed { index, child ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        EvolutionConnectorHorizontal(
                            connectorKey = "${node.form.id}_${child.form.id}",
                            isExpanded = false,
                            onToggle = {},
                            condition = formatEvolutionCondition(child.form),
                        )
                        EvolutionTreeNode(
                            node = child,
                            currentFormId = currentFormId,
                            onSelectForm = onSelectForm,
                        )
                    }
                    if (index < node.children.size - 1) {
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                    }
                }
            }
        }
    }
}

/**
 * 雷达模式切换 chip（ADR-111：种族值 / 评级二态；紧凑文字按钮，选中态主色加粗）。
 */
@Composable
private fun RadarModeChip(label: String, active: Boolean, onClick: () -> Unit) {
    TextButton(
        onClick = onClick,
        contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
        modifier = Modifier.height(28.dp),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = if (active) FontWeight.Bold else FontWeight.Normal,
            color = if (active) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
        )
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Tab 1: 技能
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * 技能池分组（对齐 Flutter _SkillPoolWidget 的 _SkillPoolTab：标题 + 数量 + 内容）。
 *
 * 分组规则（对齐 Flutter _SkillPoolWidget 四个分组）：
 * - 「全部」：所有技能（按 base → stone → bloodline 顺序）
 * - 「基础技能」：learnMethod ∈ {base, level_up, legend}
 * - 「技能石」：learnMethod == stone
 * - 「血脉」：learnMethod == bloodline
 */
private data class SkillGroup(
    val title: String,
    val skills: List<Skill>,
)

/** 技能卡片网格列数（移动端固定 3 列，对齐 Flutter _kSkillGridMinColumns / ADR-019 需求 2）。 */
private const val SkillGridColumns = 3

/**
 * 技能池展示顺序权重（对齐 Flutter SkillPool.allSkills 的 base → stone → bloodline 顺序；
 * 2026-08-24 learnMethod 兼容映射见 SkillLearnMethod）。
 * 未知方法兜底排最后（降级到 skillsForForm 时 learnMethod 为空串的场景）。
 */
private fun learnMethodOrder(method: String): Int = when {
    SkillLearnMethod.isBase(method) -> 0
    SkillLearnMethod.isStone(method) -> 1
    SkillLearnMethod.isBloodline(method) -> 2
    else -> 3
}

@Composable
private fun SkillsTab(
    pet: PetForm,
    skills: List<Skill>,
    traitDescription: String?,
    navController: NavController,
    /** 登录态（反馈入口登录门，对齐 Flutter TabTopActions）。 */
    isLoggedIn: Boolean = true,
    /** 全技能评分表（ADR-111 技能原子化评分体系；行角标，空 Map 静默降级无角标）。 */
    skillScores: Map<Long, SkillScore> = emptyMap(),
    /** ADR-115 中性计数徽章（skill_id → 条数；空 Map = 静默不显）。 */
    skillFeedbackCounts: Map<Long, Int> = emptyMap(),
    /** 当前形态评级行（技能池概要行；null = 无数据不展示）。 */
    dimensionScores: PetDimensionScores? = null,
    /** 打开反馈页（对齐 Flutter _SkillsTab 顶部 TabTopActions）。 */
    onOpenFeedback: () -> Unit = {},
    /** 打开登录页（反馈入口登录门跳转）。 */
    onOpenLogin: () -> Unit = {},
    /** 打开版本调整页（对齐 Flutter _SkillsTab 顶部 TabTopActions）。 */
    onOpenVersionAdjustments: () -> Unit = {},
) {
    // 技能池分组：UI 派生状态，纯函数计算（对齐 Flutter _SkillPoolWidget 内部 _selectedIndex）。
    // 仅收集有数据的组，避免出现空标签（对齐 Flutter _SkillPoolWidget「只收集有数据的组」）。
    val allLabel = stringResource(R.string.pet_list_all)
    val baseLabel = stringResource(R.string.pet_detail_skill_group_base)
    val stoneLabel = stringResource(R.string.pet_detail_skill_group_stone)
    val bloodlineLabel = stringResource(R.string.pet_detail_skill_group_bloodline)
    val groups = remember(skills, allLabel, baseLabel, stoneLabel, bloodlineLabel) {
        val baseSkills = skills.filter { SkillLearnMethod.isBase(it.learnMethod) }
        val stoneSkills = skills.filter { SkillLearnMethod.isStone(it.learnMethod) }
        val bloodlineSkills = skills.filter { SkillLearnMethod.isBloodline(it.learnMethod) }
        buildList {
            if (skills.isNotEmpty()) {
                // 「全部」：所有技能按 base → stone → bloodline 顺序，按 name 去重
                //（对齐 Flutter SkillPool.allSkills：合并三组去重，base→stone→bloodline 顺序）。
                add(SkillGroup(allLabel, skills.sortedBy { learnMethodOrder(it.learnMethod) }
                    .distinctBy { it.name }))
            }
            if (baseSkills.isNotEmpty()) add(SkillGroup(baseLabel, baseSkills))
            if (stoneSkills.isNotEmpty()) add(SkillGroup(stoneLabel, stoneSkills))
            if (bloodlineSkills.isNotEmpty()) add(SkillGroup(bloodlineLabel, bloodlineSkills))
        }
    }
    // 当前选中的分组索引（0=全部 / 1=基础技能 / 2=技能石 / 3=血脉）。
    // 以 groups 为 key：形态切换/重载导致分组数据变化时自动重置到「全部」（0 恒有效，
    // 简化对齐 Flutter _SkillPoolWidgetState 的越界重置 _selectedIndex = 0）。
    var selectedGroupIndex by remember(groups) { mutableIntStateOf(0) }

    // 当前选中的技能（null = 未选中）。「两步选中交互」（对齐 Flutter _SkillsTabState._selectedSkill）：
    // - 点击已选中的同一技能（按 id 比较）→ 跳转技能详情页；
    // - 点击其他技能 → 仅更新选中态，顶部浮窗随之刷新。
    // 以 groups 为 key：形态切换/重载导致分组重建时自动清除选中，避免选中技能不在当前列表。
    var selectedSkill by remember(groups) { mutableStateOf<Skill?>(null) }

    // 用 Box 承载「技能池列表 + 技能详情浮窗」：浮窗以 overlay 叠在列表之上（align TopCenter），
    // 滚动技能池时始终停留可见。2026-09-14 修正：原把浮窗作为 LazyColumn 的一个 item，
    // 会随列表一同滚出视野，与 Flutter SkillDetailPopup（浮层）的设计意图不符。
    val listState = rememberLazyListState()
    Box(modifier = Modifier.fillMaxSize()) {
        // 性能优化（2026-08-31）：原 verticalScroll 会在首帧组合整棵内容树（含全部技能卡片），
        // debug 构建下技能较多时首帧与滚动均卡顿。改为 LazyColumn，仅按需组合可见区 item。
        // 注意：LazyColumn 的 item 内容不可直接使用 verticalScroll（已确认 Tab 内无嵌套滚动列）。
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = Tokens.Spacing.Md),
        ) {
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }

            // ── TabTopActions（对齐 Flutter _SkillsTab 顶部 TabTopActions：反馈/版本调整，右对齐） ──
            // 反馈入口登录门（对齐 Flutter _onFeedbackTap）：未登录跳登录页。
            item {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Md),
                    horizontalArrangement = Arrangement.End,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TextButton(
                        onClick = { if (isLoggedIn) onOpenFeedback() else onOpenLogin() },
                        contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                        modifier = Modifier.height(32.dp),
                    ) {
                        Text(
                            text = stringResource(R.string.pet_detail_feedback),
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextSecondary,
                        )
                    }
                    TextButton(
                        onClick = onOpenVersionAdjustments,
                        contentPadding = PaddingValues(horizontal = Tokens.Spacing.Sm),
                        modifier = Modifier.height(32.dp),
                    ) {
                        Text(
                            text = stringResource(R.string.pet_detail_version_adjustments),
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextSecondary,
                        )
                    }
                }
            }
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }

            item { SectionTitle(title = stringResource(R.string.pet_detail_section_skill_pool)) }
            // 技能池评级概要（ADR-111：池分 + 超效覆盖；无数据静默不展示）
            dimensionScores?.let { dim ->
                item {
                    Text(
                        text = stringResource(
                            R.string.pet_detail_pool_rating,
                            dim.skill,
                            dim.skillCoverage,
                        ),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextSecondary,
                        modifier = Modifier.padding(horizontal = Tokens.Spacing.Md),
                    )
                }
            }
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }

            if (groups.isEmpty()) {
                // 组数据为空时显示「暂无技能数据」（对齐 Flutter _SkillPoolWidget tabs.isEmpty）
                item {
                    Card(
                        shape = RoundedCornerShape(Tokens.Radius.Lg),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    ) {
                        Text(
                            text = stringResource(R.string.pet_detail_no_skills),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
                            textAlign = TextAlign.Center,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(Tokens.Spacing.Lg),
                        )
                    }
                }
            } else {
                // ── 分组 ChoiceChip 栏（水平滚动；对齐 Flutter _SkillPoolWidget 的 ChoiceChip 行）──
                // 样式：选中主色 12% 淡底 + 主色边框 + 主色文字；未选中透明底 + 分隔线色边框。
                item {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    ) {
                        groups.forEachIndexed { index, group ->
                            val selected = index == selectedGroupIndex
                            FilterChip(
                                selected = selected,
                                onClick = {
                                    selectedGroupIndex = index
                                    // 切换分组时清除选中（推荐：避免选中技能不在当前组）
                                    selectedSkill = null
                                },
                                label = {
                                    Text(
                                        text = stringResource(
                                            R.string.pet_detail_skill_group_format,
                                            group.title,
                                            group.skills.size,
                                        ),
                                        style = MaterialTheme.typography.labelLarge,
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                    )
                                },
                                colors = FilterChipDefaults.filterChipColors(
                                    containerColor = Color.Transparent,
                                    selectedContainerColor = LoyThemeColors.PrimarySoft,
                                    labelColor = MaterialTheme.colorScheme.onSurface,
                                    selectedLabelColor = LoyThemeColors.Primary,
                                ),
                                border = FilterChipDefaults.filterChipBorder(
                                    enabled = true,
                                    selected = selected,
                                    borderColor = LoyThemeColors.Divider,
                                    selectedBorderColor = LoyThemeColors.Primary,
                                ),
                                shape = RoundedCornerShape(Tokens.Radius.Pill),
                            )
                        }
                    }
                }
                item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }

                // ── 当前选中组的技能网格（S4 P3，对齐 Flutter _SkillCardGrid：移动端 3 列起，
                // 卡片纵向排布 SkillIcon + 技能名 + 属性行 + 类型·威力 + Lv 徽标）──
                // LazyColumn 按行 item 组合（每行 SkillGridColumns 列）：保持惰性构建（L1-010）
                // 的同时获得网格形态；末行不足 3 列时仍等宽占位（对齐 GridView 固定列数语义）。
                // chunked 为 O(n) 轻量纯函数，直接在 LazyListScope 计算（该 lambda 非组合上下文，
                // 不能调用 remember；每次重组重算的开销可忽略）。
                val gridRows = groups[selectedGroupIndex].skills.chunked(SkillGridColumns)
                items(gridRows, key = { it[0].id }) { rowSkills ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    ) {
                        rowSkills.forEach { skill ->
                            SkillCard(
                                skill = skill,
                                // 仅基础技能组（SkillLearnMethod.isBase）传 learnLevel，
                                // 其余组不传（对齐 Flutter _SkillPoolWidget：仅基础技能带 level 标签）。
                                level = if (SkillLearnMethod.isBase(skill.learnMethod)) skill.learnLevel else null,
                                score = skillScores[skill.id.toLong()]?.score,
                                feedbackCount = skillFeedbackCounts[skill.id.toLong()],
                                selected = selectedSkill?.id == skill.id,
                                onClick = {
                                    if (selectedSkill?.id == skill.id) {
                                        // 两步交互确认：再次点击已选中的同一技能 → 跳转技能详情页（对齐 Flutter _onSkillTap）
                                        navController.navigate("skill/${skill.id}")
                                    } else {
                                        selectedSkill = skill
                                    }
                                },
                                modifier = Modifier.weight(1f),
                            )
                        }
                        // 末行不足 3 列时补空位，保持既有列等宽（对齐 GridView 固定列宽语义）
                        repeat(SkillGridColumns - rowSkills.size) {
                            Spacer(Modifier.weight(1f))
                        }
                    }
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                }
            }

            item { Spacer(Modifier.height(Tokens.Spacing.Lg)) }
        }

        // ── 选中技能浮窗（overlay：叠在列表上方，滚动技能池时始终停留可见，对齐 Flutter SkillDetailPopup）──
        // 提示文字「再次点击该技能卡片查看完整详情」，随浮窗一并固定在屏幕顶部。
        val selected = selectedSkill
        if (selected != null) {
            Column(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    .padding(
                        start = Tokens.Spacing.Md,
                        end = Tokens.Spacing.Md,
                        top = Tokens.Spacing.Sm,
                    ),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                SkillDetailPopupCard(
                    skill = selected,
                    navController = navController,
                    pet = pet,
                    scoreEntry = skillScores[selected.id.toLong()],
                    onClose = { selectedSkill = null },
                )
                Text(
                    text = stringResource(R.string.pet_detail_skill_popup_hint),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }

        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab；上移让位临时阵容 FAB）
        BackToTopFab(
            listState = listState,
            modifier = backToTopFabSlot(),
        )
    }
}

/**
 * 技能卡片网格瓦片（S4 P3，对齐 Flutter _SkillCard 纵向布局）。
 *
 * 展示内容（垂直布局，对齐参考端）：技能图标（SkillIcon 40）→ 技能名（粗体单行）→
 * 属性图标 + 属性名 → 类型 · 威力 → 学习等级徽标（仅基础技能有）。
 * 选中态：主色 12% 淡底 + 2dp 主色边框；未选中：surface 底 + 1dp 分隔线边框。
 * 网格中由父级 Row weight(1f) 控制等宽。
 */
@Composable
private fun SkillCard(
    skill: Skill,
    level: Int? = null,
    /** 技能评分（ADR-111 百分位 0-100；null = 无评分数据不展示角标）。 */
    score: Int? = null,
    /** ADR-115 中性计数徽章（已收反馈条数，不带方向；null/≤0 = 不显）。 */
    feedbackCount: Int? = null,
    selected: Boolean = false,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val borderColor = if (selected) LoyThemeColors.Primary else LoyThemeColors.Divider
    val containerColor = if (selected) {
        LoyThemeColors.Primary.copy(alpha = 0.12f)
    } else {
        MaterialTheme.colorScheme.surface
    }
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier
            .clip(RoundedCornerShape(Tokens.Radius.Lg))
            .background(containerColor)
            .border(
                BorderStroke(width = if (selected) 2.dp else 1.dp, color = borderColor),
                RoundedCornerShape(Tokens.Radius.Lg),
            )
            .clickable(onClick = onClick)
            .padding(Tokens.Spacing.Sm),
    ) {
        // 技能图标（assets 预置 png，加载失败回退属性色底 + 首字）
        SkillIcon(
            pinyin = SkillAssetMap.getPinyin(skill.name),
            skillName = skill.name,
            type = skill.type,
            size = 40.dp,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        // 技能名称
        Text(
            text = skill.name,
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        // 属性行：图标 + 属性名（中文映射禁英文枚举直出，对齐 UI 规范 3.3）
        Row(verticalAlignment = Alignment.CenterVertically) {
            TypeIcon(
                type = skill.type,
                zhName = Tokens.Type.zhNames[skill.type.lowercase()] ?: skill.type,
                size = 14.dp,
            )
            Spacer(Modifier.width(Tokens.Spacing.Micro))
            Text(
                text = Tokens.Type.zhNames[skill.type.lowercase()] ?: skill.type,
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Chip))
        // 类型 · 威力（威力为 0 时不显示；「威力可变」在 Android Int power 模型无法区分，见 known_gap）
        Text(
            text = if (skill.power > 0) {
                stringResource(R.string.skill_list_power, skill.power).let {
                    "${categoryZh(skill.category)} · $it"
                }
            } else {
                categoryZh(skill.category)
            },
            fontSize = Tokens.Text.TinySize,
            color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        // 学习等级徽标（仅基础技能有；主色底 + 4dp 圆角 + 白字）
        if (level != null && level > 0) {
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            Box(
                modifier = Modifier
                    .background(
                        color = LoyThemeColors.Primary,
                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                    )
                    .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Hairline),
            ) {
                Text(
                    text = stringResource(R.string.pet_detail_lv_format, level),
                    fontSize = Tokens.Text.TinySize,
                    color = Color.White,
                )
            }
        }
        // 技能评分角标（ADR-111；分档描边中空 chip：≥75 绿 / 45~74 橙 / <45 警示红）
        if (score != null) {
            Spacer(Modifier.height(Tokens.Spacing.Chip))
            val scoreColor = when (RatingTier.of(score)) {
                RatingTier.STRONG -> LoyThemeColors.Success
                RatingTier.MID -> Tokens.BattleState.Stun
                RatingTier.WEAK -> LoyThemeColors.Warning
            }
            Box(
                modifier = Modifier
                    .border(
                        width = 1.dp,
                        color = scoreColor.copy(alpha = 0.55f),
                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                    )
                    .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Hairline),
            ) {
                Text(
                    text = stringResource(R.string.pet_detail_skill_score, score),
                    fontSize = Tokens.Text.TinySize,
                    color = scoreColor,
                )
            }
        }
        // ADR-115 中性计数徽章（用户拍板要）：只显条数不带方向——方向只进提交后
        // 揭晓面，图鉴列表禁从众引导。
        if (feedbackCount != null && feedbackCount > 0) {
            Spacer(Modifier.height(Tokens.Spacing.Hairline))
            Text(
                text = stringResource(R.string.skill_feedback_count_badge, feedbackCount),
                fontSize = Tokens.Text.TinySize,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.45f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/**
 * 技能详情浮窗（对齐 Flutter SkillDetailPopup + SkillDetailHeader 紧凑模式）。
 *
 * 仅本页（精灵详情技能 Tab）使用，故作为 SkillsTab 的私有组件，不新建公共文件。
 * 实际实现效果：
 * - 容器：不透明 surface 底 + 8dp 圆角 + 主色 30% 边框 + 阴影浮起
 *   （2026-09-30 修透明 bug：SurfaceSecondary = 黑 5% 半透明 hover 叠层令牌，
 *   禁止单独作浮窗底色，须与共享 SkillDetailOverlay / Web colors.surface 同用不透明 surface）
 * - 顶部右对齐关闭按钮（Close 18dp，点击回调 [onClose] 清除选中态）
 * - 内容：技能名（粗体）+ 属性 TypeIconWithLabel + 分类·威力行 + 能耗/命中行（有值才显示）
 *   + 描述（最多 3 行省略，改用 [TermRichText] 解析 `<desc_id=N>名词</>` 标记：
 *   命中名词可点击弹解释，其中「传动」名词弹窗额外提供跳转传动模拟按钮）
 */
@Composable
private fun SkillDetailPopupCard(
    skill: Skill,
    // 「传动」名词弹窗内跳转按钮需要导航能力（2026-09-14 · p3-3，来源页 key = 精灵详情）。
    navController: NavController,
    // 当前形态（用于跳转传动页时携带 `?form=`，实现形态级预选；调用方恒传非空）。
    pet: PetForm,
    // 公式分展示（2026-10-25 D1 拍板：排名主分 + 合模比 + 分支双分）。
    scoreEntry: SkillScore? = null,
    onClose: () -> Unit,
) {
    val popupShape = RoundedCornerShape(Tokens.Radius.Md)
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .shadow(
                elevation = Tokens.Card.Elevation,
                shape = popupShape,
                clip = false,
            )
            .clip(popupShape)
            .background(
                color = MaterialTheme.colorScheme.surface,
                shape = popupShape,
            )
            .border(
                width = 1.dp,
                color = LoyThemeColors.Primary.copy(alpha = 0.3f),
                shape = popupShape,
            )
            .padding(Tokens.Spacing.Md),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            // 顶部右对齐关闭按钮（对齐 Flutter SkillDetailPopup）
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
            ) {
                IconButton(
                    onClick = onClose,
                    modifier = Modifier.size(Tokens.Spacing.Lg),
                ) {
                    Icon(
                        imageVector = Icons.Filled.Close,
                        contentDescription = stringResource(R.string.pet_detail_close),
                        tint = LoyThemeColors.TextSecondary,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
            // 技能名（粗体）
            Text(
                text = skill.name,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.TextPrimary,
            )
            // 属性标识（TypeIconWithLabel：图标+中文名，对齐 UI 规范 3.3）
            TypeIconWithLabel(skill.type)
            // 分类·威力行（对齐 Flutter SkillDetailHeader _CategoryRow/_PowerRow 语义）
            Text(
                text = if (skill.power > 0) {
                    stringResource(R.string.skill_list_power, skill.power).let {
                        "${categoryZh(skill.category)} · $it"
                    }
                } else {
                    categoryZh(skill.category)
                },
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextSecondary,
            )
            // 能耗/命中行（有值才显示；cost=0 与 maxHits=null 时省略该行）
            val statParts = buildList {
                if (skill.cost > 0) add(stringResource(R.string.skill_list_cost, skill.cost))
                skill.maxHits?.let { add(stringResource(R.string.pet_detail_max_hits, it)) }
            }
            if (statParts.isNotEmpty()) {
                Text(
                    text = statParts.joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }
            // 描述（最多 3 行省略；2026-09-14 · p3-2c 改用 TermRichText 解析 `<desc_id=N>名词</>` 标记，
            // 命中名词可点击弹解释，未命中弱化不可点击，无标记时内部短路等价原纯文本）
            if (skill.description.isNotBlank()) {
                TermRichText(
                    text = skill.description,
                    style = MaterialTheme.typography.bodyMedium.copy(color = LoyThemeColors.TextSecondary),
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                    // 「传动」名词弹窗内追加「跳转到传动模拟」按钮（2026-09-14 · p3-3）。
                    // 精灵详情来源：带精灵（`?form=` = 当前形态 form_uid），不带技能；
                    // 来源页 key = 精灵详情，供传动页渲染「返回精灵详情」浮球。
                    termAction = { term ->
                        TermTransmissionAction(
                            term = term,
                            onClick = {
                                navController.navigate(
                                    transmissionRoute(
                                        form = pet.id,
                                        from = TransmissionSourcePages.PET_DETAIL,
                                    ),
                                )
                            },
                        )
                    },
                )
            }
            // 公式分徽章（2026-10-25 D1 拍板）：主分（排名）+ 合模比 + 分支双分。
            scoreEntry?.let { SkillFormulaScoreBadges(it) }
        }
    }
}

/**
 * 公式分徽章行：评分（百分位排名）+ 合模比 + 应对失败/成功 + 明/暗。
 * 数据来自本地 `skill_scores.json` 产物（Rust pet_rating_gen 生成）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SkillFormulaScoreBadges(entry: SkillScore) {
    val ratioColor = entry.templateRatio?.let {
        when {
            it > 1.05 -> LoyThemeColors.Success
            it < 0.95 -> LoyThemeColors.Warning
            else -> LoyThemeColors.TextPrimary
        }
    } ?: LoyThemeColors.TextSecondary
    FlowRow(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        SkillScoreChip(
            text = stringResource(R.string.pet_detail_skill_score, entry.score),
            color = LoyThemeColors.TextSecondary,
        )
        entry.templateRatio?.let {
            SkillScoreChip(
                text = stringResource(
                    R.string.skill_score_template_ratio,
                    String.format(java.util.Locale.US, "%.2f", it),
                ),
                color = ratioColor,
            )
        }
        entry.variants.counterFail?.let {
            SkillScoreChip(
                text = stringResource(R.string.skill_score_counter_fail, it.score),
                color = LoyThemeColors.TextSecondary,
            )
        }
        entry.variants.counterSuccess?.let {
            SkillScoreChip(
                text = stringResource(R.string.skill_score_counter_success, it.score),
                color = LoyThemeColors.Success,
            )
        }
        entry.variants.light?.let {
            SkillScoreChip(
                text = stringResource(R.string.skill_score_light, it.score),
                color = LoyThemeColors.TextSecondary,
            )
        }
        entry.variants.dark?.let {
            SkillScoreChip(
                text = stringResource(R.string.skill_score_dark, it.score),
                color = LoyThemeColors.TextSecondary,
            )
        }
    }
}

@Composable
private fun SkillScoreChip(text: String, color: Color) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .border(1.dp, color.copy(alpha = 0.4f), RoundedCornerShape(Tokens.Radius.Sm))
            .padding(horizontal = Tokens.Spacing.Xs, vertical = 2.dp),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Bold,
            color = color,
        )
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Tab 2: 数据（对位分析：理想/实战双模式 + 劣势/优势/均势三组）
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * 对位分析数据 Tab（对齐 Flutter _MatchupDataTab）。
 *
 * 实际实现效果（2026-08-22）：
 * - 顶部：模式切换（理想/实战）+ Check/Counter 说明卡片（随模式变化）
 * - 主体：劣势/优势/均势 三组列表（loading / error / data 三态兜底）
 * - 每组标题含数量徽标 + 副标题 + 展开/收起按钮；条数 > 3 默认折叠，均势组默认收起
 * - 列表项：精灵头像 + 名称 + 关系徽标 + 击杀回合数 + 换入存活率
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun MatchupDataTab(
    pet: PetForm,
    uiState: MatchupViewModel.UiState,
    onModeChange: (MatchupMode) -> Unit,
) {
    // 三组展开状态（对齐 Flutter _predatorsExpanded/_preysExpanded/_neutralExpanded，
    // 提升到顶层以便 stickyHeader 与列表项联动：默认收起展示前 3，>3 时可展开）。
    var predatorsExpanded by remember { mutableStateOf(false) }
    var preysExpanded by remember { mutableStateOf(false) }
    var neutralsExpanded by remember { mutableStateOf(false) }

    // 数据 Tab 用 LazyColumn + stickyHeader（对齐 Flutter CustomScrollView +
    // SliverPersistentHeader pinned：分组标题滚动到视口顶部时固定，方便随时展开/收起）。
    val listState = rememberLazyListState()
    Box(modifier = Modifier.fillMaxSize()) {
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = Tokens.Spacing.Md),
        ) {
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }

            // ── 模式切换（理想 / 实战，对齐 Flutter SegmentedButton）──
            item {
                MatchupModeSwitcher(mode = uiState.mode, onModeChange = onModeChange)
            }
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }

            // ── Check/Counter 说明卡片（随模式变化）──
            item { MatchupIntroCard(mode = uiState.mode) }

            // ── 实战口径戳（B4-3，对齐 Web enemySource 提示：wiki 全兜底 / mixed 混合；
            //    server 全命中无需提示，理想模式不显示）──
            if (uiState.mode == MatchupMode.COMMON_BUILD) {
                item {
                    val sourceNote = when (uiState.enemySource) {
                        RealMatchupEnemySource.WIKI ->
                            stringResource(R.string.pet_detail_real_wiki_note)
                        RealMatchupEnemySource.MIXED ->
                            stringResource(R.string.pet_detail_real_wiki_mixed_note)
                        else -> null
                    }
                    if (sourceNote != null) {
                        Text(
                            text = sourceNote,
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.Warning,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = Tokens.Spacing.Xs),
                        )
                    }
                }
            }
            item { Spacer(Modifier.height(Tokens.Spacing.Lg)) }

            // ── 对位分析结果三态（loading / error / data / 空）──
            when {
                uiState.isLoading -> item { MatchupLoadingIndicator() }
                uiState.error != null -> item { MatchupErrorView(message = uiState.error) }
                uiState.summary != null -> {
                    val summary = uiState.summary
                    // 局部 val：errorMessage 为跨模块公共 API 属性，智能转换不可行。
                    val errorMessage = summary.errorMessage
                    if (errorMessage != null) {
                        item { MatchupErrorView(message = errorMessage) }
                    } else if (!summary.hasData) {
                        // 空数据兜底（对齐 Flutter「暂无对位数据」）
                        item {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = Tokens.Spacing.Xl),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = stringResource(R.string.pet_detail_no_matchup_data),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = LoyThemeColors.TextTertiary,
                                )
                            }
                        }
                    } else {
                        // ── 劣势（红，默认前 3，可展开/收起）──
                        if (summary.predators.isNotEmpty()) {
                            stickyHeader(key = "matchup_predators_header") {
                                MatchupGroupHeader(
                                    title = stringResource(R.string.pet_detail_group_predators),
                                    subtitle = stringResource(
                                        R.string.pet_detail_predators_subtitle,
                                        pet.petName,
                                    ),
                                    color = LoyThemeColors.Error,
                                    count = summary.predators.size,
                                    expanded = predatorsExpanded,
                                    showToggle = summary.predators.size > 3,
                                    onToggle = { predatorsExpanded = !predatorsExpanded },
                                )
                            }
                            items(
                                items = if (predatorsExpanded) summary.predators else summary.predators.take(3),
                                key = { it.attacker.id },
                            ) { result ->
                                MatchupListRow(result = result, isPredatorView = true, showEnemyCarry = uiState.mode == MatchupMode.COMMON_BUILD)
                                Spacer(Modifier.height(Tokens.Spacing.Sm))
                            }
                        }

                        // ── 优势（绿，默认前 3，可展开/收起）──
                        if (summary.preys.isNotEmpty()) {
                            stickyHeader(key = "matchup_preys_header") {
                                MatchupGroupHeader(
                                    title = stringResource(R.string.pet_detail_group_preys),
                                    subtitle = stringResource(
                                        R.string.pet_detail_preys_subtitle,
                                        pet.petName,
                                    ),
                                    color = LoyThemeColors.Success,
                                    count = summary.preys.size,
                                    expanded = preysExpanded,
                                    showToggle = summary.preys.size > 3,
                                    onToggle = { preysExpanded = !preysExpanded },
                                )
                            }
                            items(
                                items = if (preysExpanded) summary.preys else summary.preys.take(3),
                                key = { it.attacker.id },
                            ) { result ->
                                MatchupListRow(result = result, isPredatorView = false, showEnemyCarry = uiState.mode == MatchupMode.COMMON_BUILD)
                                Spacer(Modifier.height(Tokens.Spacing.Sm))
                            }
                        }

                        // ── 均势（灰，默认折叠，可展开/收起）──
                        if (summary.neutrals.isNotEmpty()) {
                            stickyHeader(key = "matchup_neutrals_header") {
                                MatchupGroupHeader(
                                    title = stringResource(R.string.pet_detail_group_neutrals),
                                    subtitle = stringResource(R.string.pet_detail_neutrals_subtitle),
                                    color = LoyThemeColors.TextTertiary,
                                    count = summary.neutrals.size,
                                    expanded = neutralsExpanded,
                                    showToggle = summary.neutrals.size > 3,
                                    onToggle = { neutralsExpanded = !neutralsExpanded },
                                )
                            }
                            items(
                                items = if (neutralsExpanded) summary.neutrals else summary.neutrals.take(3),
                                key = { it.attacker.id },
                            ) { result ->
                                MatchupListRow(result = result, isPredatorView = false, showEnemyCarry = uiState.mode == MatchupMode.COMMON_BUILD)
                                Spacer(Modifier.height(Tokens.Spacing.Sm))
                            }
                        }

                        // 劣势和优势都为空时提示（对齐 Flutter 均势兜底卡）
                        if (summary.predators.isEmpty() && summary.preys.isEmpty()) {
                            item {
                                Card(
                                    shape = RoundedCornerShape(Tokens.Radius.Lg),
                                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Column(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(Tokens.Spacing.Lg),
                                        horizontalAlignment = Alignment.CenterHorizontally,
                                    ) {
                                        Text(
                                            text = stringResource(
                                                R.string.pet_detail_all_neutral,
                                                pet.petName,
                                            ),
                                            style = MaterialTheme.typography.bodyMedium,
                                            textAlign = TextAlign.Center,
                                        )
                                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                                        Text(
                                            text = stringResource(R.string.pet_detail_all_neutral_hint),
                                            style = MaterialTheme.typography.labelMedium,
                                            color = LoyThemeColors.TextTertiary,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
                else -> item { MatchupLoadingIndicator() }
            }

            // ── 实战对位胜率（B4-3 替换 S4 P3 占位卡：对位配置实算已上屏 + 此处胜率，
            //    使用率见工具-数据页；对齐 Web real 模式胜率卡，理想模式不显示）──
            if (uiState.mode == MatchupMode.COMMON_BUILD) {
                item {
                    MatchupWinrateCard(
                        rows = uiState.winrate,
                        loaded = uiState.winrateLoaded,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = Tokens.Spacing.Xl),
                    )
                }
            }

            item { Spacer(Modifier.height(Tokens.Spacing.Xl)) }
        }

        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab；上移让位临时阵容 FAB）
        BackToTopFab(
            listState = listState,
            modifier = backToTopFabSlot(),
        )
    }
}

/** 对位模式中文标签（MatchupMode.label 位于 core/data 模型，i18n 在本域 UI 就地映射）。 */
@Composable
private fun matchupModeLabel(mode: MatchupMode): String = when (mode) {
    MatchupMode.IDEAL -> stringResource(R.string.pet_detail_mode_ideal)
    MatchupMode.COMMON_BUILD -> stringResource(R.string.pet_detail_mode_common)
}

/**
 * 实战对位胜率卡（B4-3，对齐 Web real 模式胜率卡）。
 *
 * 实际实现效果：loaded=false（未登录/加载中/失败）→ 不渲染（静默，与 Web 降级语义一致）；
 * loaded 且空 → 空态文案；有数据 → 行 = 对手名 + 胜率（玩家口径优先、不足显「—」，
 * ≥55% 绿 / <45% 红 / 其余中性）+ 场次小字。
 */
@Composable
private fun MatchupWinrateCard(
    rows: List<MatchupWinrateMerger.Entry>?,
    loaded: Boolean,
    modifier: Modifier = Modifier,
) {
    if (!loaded) return
    Card(
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = modifier,
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Text(
                text = stringResource(R.string.pet_detail_winrate_title),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.Primary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            val data = rows.orEmpty()
            if (data.isEmpty()) {
                Text(
                    text = stringResource(R.string.pet_detail_winrate_empty),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            } else {
                data.forEach { row ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = Tokens.Spacing.Xs),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = row.opponentName,
                            style = MaterialTheme.typography.bodyMedium,
                            color = LoyThemeColors.TextPrimary,
                            modifier = Modifier.weight(1f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = "${row.totalMatches}场",
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextTertiary,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            text = row.winRateDisplay,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = when {
                                row.winRateDisplay == "—" -> LoyThemeColors.TextTertiary
                                row.effectiveWinRate >= 0.55 -> LoyThemeColors.Success
                                row.effectiveWinRate < 0.45 -> LoyThemeColors.Error
                                else -> LoyThemeColors.TextSecondary
                            },
                        )
                    }
                }
            }
        }
    }
}

/** 对位分析模式切换（理想/实战，对齐 Flutter _MatchupModeSwitcher SegmentedButton）。 */
@Composable
private fun MatchupModeSwitcher(
    mode: MatchupMode,
    onModeChange: (MatchupMode) -> Unit,
) {
    val modes = MatchupMode.entries
    PillTabRow(
        titles = modes.map { matchupModeLabel(it) },
        selectedIndex = modes.indexOf(mode),
        onSelect = { onModeChange(modes[it]) },
        horizontalPadding = Tokens.Spacing.Xs,
    )
}

/** Check/Counter 说明卡片（对齐 Flutter _MatchupIntroCard，计算前提随模式变化）。 */
@Composable
private fun MatchupIntroCard(mode: MatchupMode) {
    val premiseText = if (mode == MatchupMode.IDEAL) {
        stringResource(R.string.pet_detail_matchup_premise_ideal)
    } else {
        stringResource(R.string.pet_detail_matchup_premise_common)
    }
    Card(
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = stringResource(R.string.pet_detail_matchup_intro_title),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.Primary,
                    modifier = Modifier.weight(1f),
                )
                // 当前模式标签（对齐 Flutter 模式徽标）
                Text(
                    text = stringResource(R.string.pet_detail_matchup_mode_badge, matchupModeLabel(mode)),
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = LoyThemeColors.Primary,
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Ctrl))
                        .background(LoyThemeColors.Primary.copy(alpha = 0.12f))
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = stringResource(R.string.pet_detail_matchup_check_def),
                style = MaterialTheme.typography.bodySmall,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = premiseText,
                style = MaterialTheme.typography.labelMedium.copy(fontSize = Tokens.Text.CaptionSecondarySize),
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

/** 对位分析加载指示器（对齐 Flutter _MatchupLoadingIndicator）。 */
@Composable
private fun MatchupLoadingIndicator() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(200.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            CircularProgressIndicator()
            Spacer(Modifier.height(Tokens.Spacing.Md))
            Text(stringResource(R.string.pet_detail_calculating), style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                stringResource(R.string.pet_detail_calculating_hint),
                style = MaterialTheme.typography.bodySmall.copy(fontSize = Tokens.Text.CaptionSecondarySize),
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

/** 对位分析错误视图（对齐 Flutter _MatchupErrorView）。 */
@Composable
private fun MatchupErrorView(message: String) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(200.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(
                imageVector = Icons.Outlined.ErrorOutline,
                contentDescription = null,
                modifier = Modifier.size(40.dp),
                tint = LoyThemeColors.Error,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                stringResource(R.string.pet_detail_matchup_failed),
                style = MaterialTheme.typography.titleMedium,
                color = LoyThemeColors.Error,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = message,
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
                textAlign = TextAlign.Center,
            )
        }
    }
}

/**
 * 对位分组 sticky 标题（对齐 Flutter _SectionHeader + SliverPersistentHeader pinned）。
 *
 * - 标题 + 数量徽标 + 副标题 + 展开/收起按钮
 * - 条数 > 3 时显示展开按钮（由调用方在 LazyColumn stickyHeader 中渲染，
 *   列表项经 LazyColumn.items 输出；展开状态提升到 MatchupDataTab 顶层统一管理）
 * - 背景用 surface 兜底，避免滚动时内容透穿（stickyHeader 自带覆盖层语义）
 */
@Composable
private fun MatchupGroupHeader(
    title: String,
    subtitle: String,
    color: Color,
    count: Int,
    expanded: Boolean,
    showToggle: Boolean,
    onToggle: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .padding(vertical = Tokens.Spacing.Xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold,
            color = color,
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(Tokens.Radius.Md))
                .background(color.copy(alpha = 0.12f))
                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Hairline),
        ) {
            Text(
                text = "$count",
                fontSize = Tokens.Text.CaptionSecondarySize,
                fontWeight = FontWeight.Bold,
                color = color,
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = subtitle,
            style = MaterialTheme.typography.labelMedium.copy(fontSize = Tokens.Text.CaptionSecondarySize),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (showToggle) {
            Text(
                text = stringResource(
                    if (expanded) R.string.pet_detail_collapse else R.string.pet_detail_expand,
                ),
                fontSize = Tokens.Text.CaptionSecondarySize,
                fontWeight = FontWeight.Bold,
                color = color,
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .clickable { onToggle() }
                    .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
            )
        }
    }
}

/**
 * 对位列表项（头像 + 名称 + 关系徽标 + 击杀回合数 + 换入存活率）。
 *
 * 对齐 Flutter MatchupListTile 主行：列表始终展示"对方精灵"（result.attacker）。
 */
@Composable
private fun MatchupListRow(result: MatchupResult, isPredatorView: Boolean, showEnemyCarry: Boolean = false) {
    val opponent = result.attacker
    val context = LocalContext.current
    // ADR-124 P4（2026-10-15）：实战模式敌方技能携带率（BWIKI 培养参考 pvp 场景，
    // 与 Web 同源同口径）。仅实战模式加载；无该形态 pvp 样本 → 空列表 ⇒ 不渲染该行
    // （不给 0，L1-019）；文案带「（BWIKI）」口径戳。
    var carryRows by remember(opponent.id, showEnemyCarry) {
        mutableStateOf<List<TrainingReferenceIndex.UsageRow>>(emptyList())
    }
    LaunchedEffect(opponent.id, showEnemyCarry) {
        carryRows = if (!showEnemyCarry) {
            emptyList()
        } else {
            withContext(Dispatchers.IO) {
                TrainingReferenceIndex.formDataFor(context, opponent.id, opponent.petName)
                    ?.pvp?.skills?.take(3)
                    ?: emptyList()
            }
        }
    }
    val pinyin = opponent.spritePinyin
    Card(
        elevation = CardDefaults.cardElevation(defaultElevation = Tokens.Card.Elevation),
        shape = RoundedCornerShape(Tokens.Radius.Card),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            PetSpriteImage(
                pinyin = pinyin,
                petName = opponent.petName,
                size = 44.dp,
            )
            Spacer(Modifier.width(Tokens.Spacing.Md))
            Column(
                modifier = Modifier.weight(1f),
                horizontalAlignment = Alignment.Start,
            ) {
                Text(
                    text = opponent.petName,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                MatchupRelationshipChip(relationship = result.relationship)
                if (carryRows.isNotEmpty()) {
                    Spacer(Modifier.height(Tokens.Spacing.Chip))
                    Text(
                        text = stringResource(
                            R.string.pet_detail_matchup_enemy_carry,
                            carryRows.joinToString("、") { "${it.name} ${"%.1f".format(it.share * 100)}%" },
                        ),
                        fontSize = Tokens.Text.TinySize,
                        color = LoyThemeColors.TextTertiary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            // 关键数据列（击杀回合数 + 换入存活率，对齐 Flutter _KeyDataColumn）
            Column(horizontalAlignment = Alignment.End) {
                val koHits = if (isPredatorView) result.attackerKoHits else result.defenderKoHits
                val koHitsColor = if (koHits != null && koHits <= 2) {
                    if (isPredatorView) LoyThemeColors.Error else LoyThemeColors.Success
                } else {
                    LoyThemeColors.TextSecondary
                }
                Text(
                    text = if (koHits != null) "${koHits}HKO"
                    else stringResource(R.string.pet_detail_no_damage),
                    fontSize = Tokens.Text.LabelMediumSize,
                    fontWeight = FontWeight.Bold,
                    color = koHitsColor,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Text(
                    text = stringResource(
                        R.string.pet_detail_switch_in_survival,
                        "%.0f".format(result.defenderHpPercentAfterSwitchIn),
                    ),
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}

/**
 * 对位关系徽标（对齐 Flutter _RelationshipChip）。
 *
 * Check/Counter 绿（我方占优）、被 Check/被 Counter 红（我方劣势）、均势灰。
 */
@Composable
private fun MatchupRelationshipChip(relationship: PositionalRelationship) {
    val (label, color) = when (relationship) {
        PositionalRelationship.CHECK -> stringResource(R.string.pet_detail_relation_check) to LoyThemeColors.Success
        PositionalRelationship.COUNTER -> stringResource(R.string.pet_detail_relation_counter) to LoyThemeColors.Success
        PositionalRelationship.CHECKED_BY -> stringResource(R.string.pet_detail_relation_checked_by) to LoyThemeColors.Error
        PositionalRelationship.COUNTERED_BY -> stringResource(R.string.pet_detail_relation_countered_by) to LoyThemeColors.Error
        PositionalRelationship.NEUTRAL -> stringResource(R.string.pet_detail_relation_neutral) to LoyThemeColors.TextTertiary
    }
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(color.copy(alpha = 0.12f))
            .border(BorderStroke(1.dp, color.copy(alpha = 0.3f)), RoundedCornerShape(Tokens.Radius.Sm))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Hairline),
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.Bold,
            color = color,
        )
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Tab 3: 配置
// ═══════════════════════════════════════════════════════════════════════════════

@Composable
private fun ConfigTab(
    pet: PetForm,
    petBuilds: List<PetBuild> = emptyList(),
    sharedBuilds: List<com.loyshowdown.core.data.model.SharedPetBuild> = emptyList(),
    sharedLineups: List<SharedLineup> = emptyList(),
    battleRecords: List<BattleHistoryRepository.BattleRecord> = emptyList(),
    /** 精灵级实战配置（养成 Tab「实战数据」分区，S4 P2②）。 */
    battlePetBuilds: List<BattlePetBuild> = emptyList(),
    /** 登录态（空态登录门，S4 P2③：未登录显示「登录后查看玩家分享」）。 */
    isLoggedIn: Boolean = true,
    navController: NavController,
) {
    // 子 Tab 状态（0=养成 1=阵容；页面内派生局部状态，对齐 Flutter PetConfigTab 内部 _subTabController）。
    var subTab by remember { mutableIntStateOf(0) }

    Column(modifier = Modifier.fillMaxSize()) {
        // ── 子 Tab 栏（养成 | 阵容，固定置顶；对齐 Flutter PetConfigTab：HarmonyTabBar 固定 + TabBarView 内容滚动） ──
        PillTabRow(
            titles = listOf(
                stringResource(R.string.pet_detail_subtab_training),
                stringResource(R.string.pet_detail_subtab_lineup),
            ),
            selectedIndex = subTab,
            onSelect = { subTab = it },
            horizontalPadding = Tokens.Spacing.Md,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))

        when (subTab) {
            0 -> TrainingTabContent(
                pet = pet,
                petBuilds = petBuilds,
                sharedBuilds = sharedBuilds,
                sharedLineups = sharedLineups,
                battlePetBuilds = battlePetBuilds,
                isLoggedIn = isLoggedIn,
                navController = navController,
            )
            1 -> LineupTabContent(
                pet = pet,
                sharedLineups = sharedLineups,
                battleRecords = battleRecords,
                isLoggedIn = isLoggedIn,
                navController = navController,
            )
        }
    }
}

/**
 * 养成子 Tab（对齐 Flutter _TrainingTab **四分区**：热门配置 / 阵容拆分 / 实战数据 / 我的配置）。
 *
 * 实际实现效果：
 * - 「热门配置」分区 = Flutter 养成 Tab 用户分享分区（服务端分享投稿 GET /social/pet-builds）；
 * - 「阵容拆分」分区（P1-7） = 从公开分享阵容（GET /social/lineups 已按 petName 过滤）中
 *   提取当前精灵成员配置 → LineupExtractedBuildCard → 拆分配置详情页
 *   （对齐 Flutter LineupExtractedPetBuildCard → LineupExtractedPetBuildDetailPage）；
 * - 「实战数据」分区（S4 P2②，2026-09-16） = 本地对局快照提取的精灵级实战配置
 *   BattleDataPetBuildCard（对齐 Flutter BattleDataPetBuildCard，数据源为本地 battles
 *   快照 TeamSpec JSON，与阵容 Tab 的对局行列表降级口径区分）；
 * - 「我的配置」分区 = 本地 pet_builds 表（P1-7 补编辑入口：空态「去创建」→ PetBuildEditScreen，
 *   Android 侧保留扩展，参考端无此分区）。
 * - 空态登录门（S4 P2③，对齐 Flutter pet_config_tab）：用户分享/阵容拆分分区在未登录时
 *   显示「登录后查看玩家分享」。
 * 布局：独立滚动 Column（子 TabBar 固定置顶，内容区滚动，对齐 Flutter TabBarView 语义）。
 */
@Composable
private fun TrainingTabContent(
    pet: PetForm,
    petBuilds: List<PetBuild> = emptyList(),
    sharedBuilds: List<com.loyshowdown.core.data.model.SharedPetBuild> = emptyList(),
    sharedLineups: List<SharedLineup> = emptyList(),
    battlePetBuilds: List<BattlePetBuild> = emptyList(),
    isLoggedIn: Boolean = true,
    navController: NavController,
) {
    // 阵容拆分：从已加载的公开阵容中提取当前精灵的成员配置（对齐 Flutter 服务端拆分语义，
    // Android 端本地解析 team_snapshot.members；lineup → member 成对保留供详情页跳转）。
    val extracted = remember(sharedLineups, pet.petName) {
        sharedLineups.flatMap { lineup ->
            lineup.members
                .filter { it.petName == pet.petName }
                .map { lineup to it }
        }
    }

    // 性能优化（2026-08-31）：原 verticalScroll 会一次性组合全部分区配置卡片，改为 LazyColumn 按需组合。
    val listState = rememberLazyListState()
    Box(modifier = Modifier.fillMaxSize()) {
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = Tokens.Spacing.Md),
        ) {
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }

            // ── 培养参考（ADR-093 wiki 使用分布，2026-10-14 自工具-数据迁入；
            //     按当前形态定位（PetForm.id = form_uid，与 TeamEditViewModel buildHints 同键），两场景全无样本时整个分区自隐藏） ──
            item { TrainingReferenceSection(formUid = pet.id, petName = pet.petName) }

            // ── 热门配置（用户分享分区） ──
            item { SectionTitle(title = stringResource(R.string.pet_detail_section_hot_builds)) }
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }
            if (sharedBuilds.isEmpty()) {
                item {
                    // S4 P2③：空态登录门（对齐 Flutter pet_config_tab._EmptyHint 登录门文案）。
                    EmptyHintCard(
                        text = if (isLoggedIn) {
                            stringResource(R.string.pet_detail_no_shared_builds, pet.petName)
                        } else {
                            stringResource(R.string.pet_detail_login_to_view)
                        },
                    )
                }
            } else {
                items(sharedBuilds) { build ->
                    SharedBuildCard(
                        build = build,
                        // P0-3：跳转广场投稿详情页（精灵配置 Tab 热门配置入口，对齐 Flutter）。
                        onClick = { navController.navigate("plaza_pet_build/${build.id}") },
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                }
            }

            item { Spacer(Modifier.height(Tokens.Spacing.Lg)) }

            // ── 阵容拆分（P1-7：从公开阵容拆出的精灵配置） ──
            item { SectionTitle(title = stringResource(R.string.pet_detail_section_extracted)) }
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }
            if (extracted.isEmpty()) {
                item {
                    // S4 P2③：空态登录门（对齐 Flutter pet_config_tab）。
                    EmptyHintCard(
                        text = stringResource(
                            if (isLoggedIn) {
                                R.string.pet_detail_no_extracted
                            } else {
                                R.string.pet_detail_login_to_view
                            },
                        ),
                    )
                }
            } else {
                items(extracted) { (lineup, member) ->
                    LineupExtractedBuildCard(
                        lineup = lineup,
                        member = member,
                        onClick = {
                            navController.navigate(
                                "lineup_extracted_build_detail/${lineup.id}?petName=${pet.petName}",
                            )
                        },
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                }
            }

            item { Spacer(Modifier.height(Tokens.Spacing.Lg)) }

            // ── 实战数据（S4 P2②：本地对局快照提取的精灵级实战配置，对齐 Flutter 养成 Tab 分区 3）──
            item { SectionTitle(title = stringResource(R.string.pet_detail_section_battle_data)) }
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }
            if (battlePetBuilds.isEmpty()) {
                item { EmptyHintCard(text = stringResource(R.string.pet_detail_no_battle_records)) }
                // ADR-124 P4（2026-10-15）：本地无该精灵对局 → BWIKI 参考配装兜底
                // （〔参考〕口径戳 + 样本数；无 pvp 样本时组件自隐藏，不出空壳）。
                item {
                    BattleDataWikiFallbackCard(
                        formUid = pet.id,
                        petName = pet.petName,
                        traitName = pet.traitName,
                    )
                }
            } else {
                items(battlePetBuilds) { build ->
                    BattleDataPetBuildCard(build = build)
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                }
            }

            item { Spacer(Modifier.height(Tokens.Spacing.Lg)) }

            item { SectionTitle(title = stringResource(R.string.pet_detail_section_my_builds)) }
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }
            if (petBuilds.isEmpty()) {
                item {
                    Card(
                        shape = RoundedCornerShape(Tokens.Radius.Lg),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(Tokens.Spacing.Lg),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Text(
                                text = stringResource(R.string.pet_detail_no_my_builds),
                                style = MaterialTheme.typography.bodySmall,
                                color = LoyThemeColors.TextTertiary,
                                textAlign = TextAlign.Center,
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            // P1-7：补「我的配置」编辑入口（新建模式 buildId 为空）。
                            Card(
                                onClick = { navController.navigate("pet_build_edit/") },
                                colors = CardDefaults.cardColors(containerColor = LoyThemeColors.PrimarySoft),
                                shape = RoundedCornerShape(Tokens.Radius.Pill),
                            ) {
                                Text(
                                    text = stringResource(R.string.pet_detail_create_build),
                                    style = MaterialTheme.typography.labelLarge,
                                    color = LoyThemeColors.Primary,
                                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Xl, vertical = Tokens.Spacing.Sm),
                                )
                            }
                        }
                    }
                }
            } else {
                items(petBuilds) { build ->
                    PetBuildCard(build = build)
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                }
            }

            item { Spacer(Modifier.height(Tokens.Spacing.Xl)) }
        }

        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab；上移让位临时阵容 FAB）
        BackToTopFab(
            listState = listState,
            modifier = backToTopFabSlot(),
        )
    }
}

/**
 * 阵容子 Tab（对齐 Flutter _LineupTab **两分区**：用户分享 / 实战数据）。
 *
 * 实际实现效果（2026-08-31 P1-1 修复）：
 * - 用户分享：服务端公开分享阵容（GET /social/lineups keyword=petName），
 *   卡片点击进阵容广场详情（plaza_lineup/{lineup.id}，对齐 Flutter SharedLineupCard
 *   → PlazaLineupDetailPage）。原实现误用培养配置投稿（pet-builds），已更正；
 * - 实战数据：本地对局记录中精灵名命中（myPetNames/enemyPetNames）。
 *   差异降级：Flutter 展示精灵配置快照（BattleDataLineupCard，需本地 battles 表精灵级快照），
 *   Android 本地记录无精灵级快照，降级为对局列表（队名/结果/回合数），点击进对局详情。
 */
@Composable
private fun LineupTabContent(
    pet: PetForm,
    sharedLineups: List<SharedLineup>,
    battleRecords: List<BattleHistoryRepository.BattleRecord>,
    isLoggedIn: Boolean = true,
    navController: NavController,
) {
    val listState = rememberLazyListState()
    Box(modifier = Modifier.fillMaxSize()) {
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = Tokens.Spacing.Md),
        ) {
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }

            // ── 分区 1：用户分享（对齐 Flutter 阵容 Tab「用户分享」= SharedLineupCard 列表） ──
            item { SectionTitle(title = stringResource(R.string.pet_detail_section_shared_lineups)) }
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }
            if (sharedLineups.isEmpty()) {
                item {
                    // S4 P2③：空态登录门（对齐 Flutter pet_config_tab._LineupTab 登录门文案）。
                    EmptyHintCard(
                        text = if (isLoggedIn) {
                            stringResource(R.string.pet_detail_no_shared_lineups, pet.petName)
                        } else {
                            stringResource(R.string.pet_detail_login_to_view)
                        },
                    )
                }
            } else {
                items(sharedLineups) { lineup ->
                    SharedLineupCard(
                        lineup = lineup,
                        onClick = { navController.navigate("plaza_lineup/${lineup.id}") },
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                }
            }

            item { Spacer(Modifier.height(Tokens.Spacing.Lg)) }

            // ── 分区 2：实战数据（对齐 Flutter「实战数据」：对局记录中的精灵） ──
            item { SectionTitle(title = stringResource(R.string.pet_detail_section_battle_data)) }
            item { Spacer(Modifier.height(Tokens.Spacing.Sm)) }
            if (battleRecords.isEmpty()) {
                item { EmptyHintCard(text = stringResource(R.string.pet_detail_no_battle_records)) }
            } else {
                items(battleRecords) { record ->
                    BattleRecordRow(
                        record = record,
                        onClick = { navController.navigate("battle_detail/${record.id}") },
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                }
            }

            item { Spacer(Modifier.height(Tokens.Spacing.Xl)) }
        }

        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab；上移让位临时阵容 FAB）
        BackToTopFab(
            listState = listState,
            modifier = backToTopFabSlot(),
        )
    }
}

/**
 * 阵容拆分配置卡片（对齐 Flutter LineupExtractedPetBuildCard；P1-7）。
 *
 * 展示「来源阵容」标签 + 作者 + 精灵名/属性 + 性格/血脉/个体加点 + 技能；
 * 点击进入 LineupExtractedBuildDetailScreen。
 */
@Composable
private fun LineupExtractedBuildCard(
    lineup: SharedLineup,
    member: SharedLineupMember,
    onClick: () -> Unit,
) {
    val skillNames = member.skillNames.filterNotNull().filter { it.isNotEmpty() }
    Card(
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = Tokens.Card.Elevation),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(Tokens.Spacing.Md),
        ) {
            // 来源阵容标签
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = stringResource(R.string.pet_detail_from_lineup),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.Primary,
                    modifier = Modifier
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip)
                        .background(LoyThemeColors.PrimarySoft, RoundedCornerShape(Tokens.Radius.Sm)),
                )
                Spacer(Modifier.size(Tokens.Spacing.Sm))
                Text(
                    text = lineup.title,
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // 精灵名 + 属性
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = member.petName,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(Modifier.size(Tokens.Spacing.Sm))
                member.types.forEach { type ->
                    TypeIcon(
                        type = type,
                        zhName = Tokens.Type.zhNames[type.lowercase()] ?: type,
                        size = 16.dp,
                    )
                    Spacer(Modifier.size(Tokens.Spacing.Xs))
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // 标签行：性格 / 血脉 / 个体加点
            val chips = buildList {
                add(
                    if (member.natureName.isEmpty()) {
                        stringResource(R.string.pet_detail_nature_empty)
                    } else {
                        stringResource(R.string.pet_detail_nature_label, member.natureName)
                    },
                )
                add(
                    when (member.bloodlineType) {
                        "leader" -> stringResource(R.string.pet_detail_bloodline_leader)
                        // 血脉名 = 属性中文名 +「系血脉」（血脉由属性衍生）；
                        // 元素英文名经 Tokens.Type.zhNames 归一，禁止英文枚举直出。
                        "type" -> {
                            val element = member.bloodlineElement.orEmpty()
                            stringResource(
                                R.string.pet_detail_bloodline_type,
                                Tokens.Type.zhNames[element.lowercase()] ?: element.ifEmpty { "?" },
                            )
                        }
                        else -> stringResource(R.string.pet_detail_bloodline_none)
                    },
                )
                addAll(member.ivBoostedStats)
            }
            if (chips.isNotEmpty()) {
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                    chips.forEach { label ->
                        Text(
                            text = label,
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextSecondary,
                            modifier = Modifier
                                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip)
                                .background(
                                    MaterialTheme.colorScheme.surfaceVariant,
                                    RoundedCornerShape(Tokens.Radius.Md),
                                ),
                        )
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }

            // 技能行
            if (skillNames.isNotEmpty()) {
                Text(
                    text = skillNames.joinToString(" / "),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** 阵容 Tab 分区空态提示卡（对齐 Flutter _EmptyHint）。 */
@Composable
private fun EmptyHintCard(text: String) {
    Card(
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
            textAlign = TextAlign.Center,
            modifier = Modifier
                .fillMaxWidth()
                .padding(Tokens.Spacing.Lg),
        )
    }
}

/**
 * 实战数据精灵配置卡片（S4 P2②，对齐 Flutter BattleDataPetBuildCard）。
 *
 * 展示从对局记录快照提取的精灵培养配置：
 * - 第 1 行：数据来源标签（AI对战/人人对战/战斗助手）+ 对局结果（胜绿/负红/平灰）
 * - 第 2 行：配置标签（性格/血脉/特性，血脉中文语义见 CORR-LINEUP-001）
 * - 第 3 行：技能名称；第 4 行：对局时间（相对时间，超 7 天 MM-DD）
 * 与用户分享卡片的区别：无作者信息/社交互动，增加来源标签和对局结果。
 */
@Composable
private fun BattleDataPetBuildCard(build: BattlePetBuild) {
    Card(
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = Tokens.Card.Elevation),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // ── 第 1 行：来源标签（左） + 对局结果（右） ──
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                DisplayTagChip(
                    label = stringResource(
                        when (build.source) {
                            BattleDataSource.PVP_AI -> R.string.pet_detail_source_pvp_ai
                            BattleDataSource.PVP_HUMAN -> R.string.pet_detail_source_pvp_human
                            BattleDataSource.ASSISTANT -> R.string.pet_detail_source_assistant
                        },
                    ),
                )
                Spacer(Modifier.weight(1f))
                val (resultLabel, resultColor) = when (build.matchResult) {
                    "win" -> stringResource(R.string.pet_detail_result_win) to LoyThemeColors.Success
                    "loss" -> stringResource(R.string.pet_detail_result_loss) to LoyThemeColors.Error
                    else -> stringResource(R.string.pet_detail_result_draw) to LoyThemeColors.TextTertiary
                }
                Text(
                    text = resultLabel,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Medium,
                    color = resultColor,
                    modifier = Modifier
                        .background(resultColor.copy(alpha = 0.1f), RoundedCornerShape(Tokens.Radius.Sm))
                        .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 第 2 行：配置标签（性格/特性/血脉，有值才显示） ──
            val configChips = buildList {
                build.natureName?.let { add(stringResource(R.string.pet_detail_nature_chip, it)) }
                build.traitName?.let { add(stringResource(R.string.pet_detail_trait_chip, it)) }
                build.bloodlineType?.let { type ->
                    val label = when (type) {
                        "leader" -> stringResource(R.string.pet_detail_bloodline_leader_chip)
                        // 血脉名 = 属性中文名 +「系血脉」（CORR-LINEUP-001，禁英文枚举直出）
                        "type" -> stringResource(
                            R.string.pet_detail_bloodline_type_chip,
                            Tokens.Type.zhNames[build.bloodlineElement?.lowercase()]
                                ?: build.bloodlineElement.orEmpty(),
                        )
                        else -> null
                    }
                    if (label != null) add(label)
                }
            }
            if (configChips.isNotEmpty()) {
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    configChips.forEach { label ->
                        Text(
                            text = label,
                            style = MaterialTheme.typography.bodySmall,
                            color = LoyThemeColors.TextSecondary,
                            modifier = Modifier
                                .background(
                                    MaterialTheme.colorScheme.surfaceVariant,
                                    RoundedCornerShape(Tokens.Radius.Sm),
                                )
                                .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
                        )
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }

            // ── 第 3 行：技能名称 ──
            if (build.skillNames.isNotEmpty()) {
                Row {
                    Text(
                        text = stringResource(R.string.pet_detail_skills_prefix),
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                    Text(
                        text = build.skillNames.joinToString(" / "),
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            // ── 第 4 行：对局时间（统一 `yyyy年MM月dd日 HH:mm`，解析失败原样返回） ──
            if (build.endedAt.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = formatIsoTime(build.endedAt),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}

/**
 * 真实玩家战斗数据占位卡（S4 P3，对齐 Flutter _RealBattleDataPlaceholder）。
 *
 * 对位分析只是数据 Tab 的第一部分，后续将接入真实玩家战斗数据
 * （使用率、常见配置、胜率等），此处预留占位。
 */
@Composable
private fun RealBattleDataPlaceholderCard(modifier: Modifier = Modifier) {
    Card(
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
        ),
        border = BorderStroke(1.dp, LoyThemeColors.Divider),
        modifier = modifier,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(Tokens.Spacing.Lg),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Icon(
                imageVector = Icons.Filled.Analytics,
                contentDescription = null,
                modifier = Modifier.size(40.dp),
                tint = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.2f),
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = stringResource(R.string.pet_detail_real_battle_data_title),
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.4f),
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = stringResource(R.string.pet_detail_real_battle_data_body),
                style = MaterialTheme.typography.labelMedium,
                textAlign = TextAlign.Center,
            )
        }
    }
}


/** 实战数据对局记录行（队名 VS 队名 + 结果/来源/回合数，点击进对局详情）。 */
@Composable
private fun BattleRecordRow(
    record: BattleHistoryRepository.BattleRecord,
    onClick: () -> Unit,
) {
    Card(
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = Tokens.Card.Elevation),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(Tokens.Spacing.Md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "${record.myTeamName} VS ${record.enemyTeamName}",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(
                        R.string.pet_detail_battle_record_meta,
                        record.resultLabel,
                        record.matchTypeLabel,
                        record.totalTurns,
                    ),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }
            Icon(
                imageVector = Icons.Filled.ChevronRight,
                contentDescription = null,
                tint = LoyThemeColors.TextTertiary,
            )
        }
    }
}

@Composable
private fun PetBuildCard(build: PetBuild) {
    Card(
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = build.petName.ifBlank {
                        build.formName.ifBlank { stringResource(R.string.pet_detail_unknown_pet) }
                    },
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                if (build.tags.isNotEmpty()) {
                    Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                        build.tags.take(3).forEach { tag ->
                            DisplayTagChip(label = tag)
                        }
                    }
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = build.description.ifBlank {
                    stringResource(R.string.pet_detail_nature_prefix, build.nature)
                },
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextSecondary,
            )
            if (build.skillNames.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(
                        R.string.pet_detail_skills_line,
                        build.skillNames.joinToString(" / "),
                    ),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}

/** 服务端分享配置卡（热门配置，对齐 Flutter SharedPetBuildCard：标题/作者/标签/互动计数）。 */
@Composable
private fun SharedBuildCard(
    build: com.loyshowdown.core.data.model.SharedPetBuild,
    onClick: () -> Unit,
) {
    Card(
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier
            .fillMaxWidth()
            // P0-3：投稿卡片点击 → 广场投稿详情页（plaza_pet_build/{id}）。
            .clickable(onClick = onClick),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = build.title,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = build.authorName,
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
                if (build.likeCount > 0) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            imageVector = Icons.Filled.ThumbUp,
                            contentDescription = null,
                            modifier = Modifier.size(14.dp),
                            tint = LoyThemeColors.TextSecondary,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Chip))
                        Text(
                            text = "${build.likeCount}",
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextSecondary,
                        )
                    }
                }
            }
            val description = build.description
            if (!description.isNullOrEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = description,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (build.tags.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    build.tags.take(4).forEach { tag ->
                        DisplayTagChip(label = tag)
                    }
                }
            }
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 通用子组件
// ═══════════════════════════════════════════════════════════════════════════════

