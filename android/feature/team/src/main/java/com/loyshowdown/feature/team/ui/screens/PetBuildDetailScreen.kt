package com.loyshowdown.feature.team.ui.screens

import android.util.Log
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Face
import androidx.compose.material.icons.filled.Notes
import androidx.compose.material.icons.filled.Public
import androidx.compose.material.icons.filled.Sell
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.navigation.NavController
import com.loyshowdown.core.data.constants.GameConstants
import com.loyshowdown.core.data.model.DecodedLineup
import com.loyshowdown.core.data.model.DecodedPetInfo
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.encodeLineupCode
import com.loyshowdown.core.data.model.parseBloodlineId
import com.loyshowdown.core.data.model.parseNatureId
import com.loyshowdown.core.data.repository.PetBuildRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.ui.components.DisplayTagList
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.SectionHeaderTitle
import com.loyshowdown.core.ui.components.SkeletonDetailPage
import com.loyshowdown.core.ui.components.TermRichText
import com.loyshowdown.core.ui.components.TermTransmissionAction
import com.loyshowdown.core.ui.navigation.TransmissionSourcePages
import com.loyshowdown.core.ui.navigation.transmissionRoute
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.feature.team.ui.components.InfoRow

/**
 * 精灵配置详情页 ViewModel。
 *
 * 加载指定配置的完整详情：精灵信息、技能列表、特性描述。
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）
 * ✅ 符合 L2-015~018（Kotlin 编码：ViewModel + StateFlow、非阻塞协程）
 */
@HiltViewModel
class PetBuildDetailViewModel @Inject constructor(
    private val petRepository: PetRepository,
    private val buildRepository: PetBuildRepository,
) : ViewModel() {

    /** UI 状态。 */
    data class UiState(
        val isLoading: Boolean = true,
        val build: PetBuild? = null,
        val pet: PetForm? = null,
        val skills: List<Skill> = emptyList(),
        val traitDescription: String? = null,
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /**
     * 加载配置详情。
     *
     * 流程：初始化仓库 → 加载配置 → 加载精灵 → 加载技能 → 加载特性描述。
     * 任一环节异常时设置 error 状态，UI 层展示兜底。
     */
    fun loadBuild(buildId: String) {
        viewModelScope.launch {
            _uiState.value = UiState(isLoading = true)
            try {
                petRepository.initialize()
                val build = buildRepository.getById(buildId)
                if (build == null) {
                    _uiState.value = UiState(isLoading = false, error = "配置未找到")
                    return@launch
                }

                val pet = petRepository.getPetById(build.petFormId)
                val skills = if (pet != null) {
                    petRepository.skillsForForm(pet.id)
                } else {
                    emptyList()
                }
                // 特性描述：ADR-262 起按 trait_uid 精确取（同名不同效果不再串），名字仅兜底；
                // 查询异常不影响详情主流程（runCatching 隔离）。
                val traitDesc = pet?.let {
                    runCatching { petRepository.traitDescriptionByUid(it.traitUid, it.traitName) }
                        .onFailure { e ->
                            Log.w("LoyShowdown", "[PetBuildDetailVM] 特性描述查询失败: ${it.traitName}, ${e.message}")
                        }
                        .getOrNull()
                }

                _uiState.value = UiState(
                    isLoading = false,
                    build = build,
                    pet = pet,
                    skills = skills,
                    traitDescription = traitDesc,
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PetBuildDetailVM] 加载失败: ${e.message}")
                _uiState.value = UiState(isLoading = false, error = e.message ?: "加载失败")
            }
        }
    }

    /**
     * 从本地配置生成单精灵阵容码（对齐 Flutter PlazaLineupDetail 复制阵容码语义）。
     *
     * 本地配置 → 游戏阵容码：petFormId 经本地种子库反查 [PetForm.pokedexNo] 作 baseConfId，
     * 性格名/血脉经 [parseNatureId]/[parseBloodlineId] 映射游戏 ID，
     * 技能直接取本地 skill id（前 4 槽，不足补 0 空槽）。
     * 反查失败（本地缺该精灵数据）返回 null，UI 提示「无法生成阵容码」。
     */
    suspend fun buildLineupCode(build: PetBuild): String? {
        if (build.petFormId.isBlank()) return null
        petRepository.initialize()
        val pet = runCatching { petRepository.getPetById(build.petFormId) }.getOrNull()
            ?: run {
                Log.w("LoyShowdown", "[PetBuildDetailVM] 阵容码生成跳过（本地缺 ${build.petName} 数据）")
                return null
            }
        val natureId = if (build.nature.isNotBlank()) parseNatureId(build.nature) else 1
        val bloodId = if (build.bloodline.isNotBlank()) parseBloodlineId(build.bloodline) else 1
        val mappedSkills = build.skillIds.take(4)
        val skillIds = mappedSkills + List(4 - mappedSkills.size) { 0 }
        return encodeLineupCode(
            DecodedLineup(
                version = 1,
                petNum = 1,
                pets = listOf(
                    DecodedPetInfo(
                        baseConfId = pet.pokedexNo,
                        bloodId = bloodId,
                        natureId = natureId,
                        ivAttributes = emptyList(),
                        skillIds = skillIds,
                        posAttrType = 0,
                        negAttrType = 0,
                    )
                ),
                magicId = null,
                teamType = 0,
            )
        )
    }

    /**
     * 生成分享文本（对齐 Flutter 广场分享文案风格）。
     *
     * 纯字符串拼接（无 IO），供系统分享 Intent 使用。
     */
    fun buildShareText(build: PetBuild): String = buildString {
        append("【精灵配置】${build.petName}")
        if (build.formName.isNotBlank()) append("（${build.formName}）")
        append("\n性格：${build.nature}")
        if (build.bloodline.isNotBlank()) append(" ｜ 血脉：${build.bloodline}")
        if (build.skillNames.isNotEmpty()) append("\n技能：${build.skillNames.joinToString("、")}")
        if (build.description.isNotBlank()) append("\n\n${build.description}")
    }
}

/**
 * 精灵配置详情页。
 *
 * 展示精灵配置的完整详情：精灵信息、性格血脉、个体值、技能、特性、标签、描述。
 * 提供"编辑"按钮跳转到 PetBuildEditScreen。
 *
 * ✅ 符合 L1-003（UI 零业务逻辑，全走 VM）
 * ✅ 符合 L2-007（ViewModel+StateFlow 单向数据流）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PetBuildDetailScreen(
    buildId: String,
    navController: NavController,
    viewModel: PetBuildDetailViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    // 详情内容滚动状态（在此提升，供回到顶部浮球判定显隐）。
    val scrollState = rememberScrollState()

    LaunchedEffect(buildId) {
        viewModel.loadBuild(buildId)
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            HarmonyTopBar(
                title = { Text(uiState.build?.petName ?: "配置详情") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = {
                    if (uiState.build != null) {
                        IconButton(onClick = {
                            navController.navigate("pet_build_edit/$buildId")
                        }) {
                            Icon(Icons.Default.Edit, contentDescription = "编辑")
                        }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        floatingActionButton = {
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
            BackToTopFab(scrollState = scrollState)
        },
    ) { padding ->
        when {
            uiState.isLoading -> SkeletonDetailPage(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            )

            uiState.error != null -> Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
                contentAlignment = Alignment.Center,
            ) {
                EmptyState(
                    icon = Icons.Outlined.ErrorOutline,
                    title = uiState.error.orEmpty(),
                    actionLabel = "重试",
                    onAction = { viewModel.loadBuild(buildId) },
                )
            }

            uiState.build != null -> {
                val build = uiState.build!!
                PetBuildDetailContent(
                    build = build,
                    pet = uiState.pet,
                    skills = uiState.skills,
                    traitDescription = uiState.traitDescription,
                    onEdit = { navController.navigate("pet_build_edit/$buildId") },
                    // 复制阵容码：VM 生成 → 剪贴板 → SnackBar（对齐 Flutter _onCopyLineupCode）。
                    onCopyLineupCode = {
                        scope.launch {
                            val code = viewModel.buildLineupCode(build)
                            if (code != null) {
                                val clipboard = context.getSystemService(
                                    android.content.Context.CLIPBOARD_SERVICE
                                ) as android.content.ClipboardManager
                                clipboard.setPrimaryClip(
                                    android.content.ClipData.newPlainText("阵容码", code)
                                )
                                snackbarHostState.showSnackbar("阵容码已复制")
                            } else {
                                snackbarHostState.showSnackbar("无法生成阵容码")
                            }
                        }
                    },
                    // 分享配置（系统分享 Intent，对齐 PlazaLineupDetailScreen 分享按钮）。
                    onShare = {
                        val shareIntent = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(android.content.Intent.EXTRA_SUBJECT, "${build.petName}配置")
                            putExtra(android.content.Intent.EXTRA_TEXT, viewModel.buildShareText(build))
                        }
                        context.startActivity(
                            android.content.Intent.createChooser(shareIntent, "分享配置")
                        )
                    },
                    // 投稿广场入口（2026-09-16 接通，核销 0906 占位）：服务端投稿端点
                    // POST/PUT /social/pet-builds 已在 PetBuildEditViewModel.publishToPlaza
                    // 接通（含未登录引导/更新回写），本页复用：跳编辑页走公开模式发布，
                    // 对齐参考端「本地配置经编辑页公开模式投稿」链路。
                    onShareToPlaza = {
                        navController.navigate("pet_build_edit/$buildId")
                    },
                    scrollState = scrollState,
                    navController = navController,
                    modifier = Modifier.padding(padding),
                )
            }
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 主内容
// ═══════════════════════════════════════════════════════════════════════════════

@Composable
private fun PetBuildDetailContent(
    build: PetBuild,
    pet: PetForm?,
    skills: List<Skill>,
    traitDescription: String?,
    onEdit: () -> Unit,
    onCopyLineupCode: () -> Unit,
    onShare: () -> Unit,
    onShareToPlaza: () -> Unit,
    scrollState: ScrollState,
    // 「传动」名词弹窗内跳转按钮需要导航能力（2026-09-14 · p3-3，来源页 key = 配置详情）。
    navController: NavController,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(scrollState),
    ) {
        // ── 精灵信息卡片 ──
        if (pet != null) {
            PetInfoCard(pet = pet, build = build)
        } else {
            // 兜底：仅显示 build 中的名称
            Card(
                // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter HarmonyUtilityCard）
                elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                shape = RoundedCornerShape(Tokens.Radius.Xl),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg)
                    .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
            ) {
                Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                    Text(
                        text = build.petName.ifBlank { "未知精灵" },
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                    )
                    if (build.formName.isNotBlank()) {
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        Text(
                            text = build.formName,
                            style = MaterialTheme.typography.bodyMedium,
                            color = LoyThemeColors.TextSecondary,
                        )
                    }
                }
            }
        }

        Spacer(Modifier.height(Tokens.Spacing.Sm))

        // ── 性格与血脉 ──
        SectionHeaderTitle(
            icon = Icons.Filled.Face,
            title = "性格与血脉",
            modifier = Modifier.padding(start = Tokens.Spacing.Lg, top = Tokens.Spacing.Sm),
        )
        NatureBloodlineSection(build = build)

        Spacer(Modifier.height(Tokens.Spacing.Sm))

        // ── 个体值 ──
        SectionHeaderTitle(
            icon = Icons.Filled.Speed,
            title = "个体值（IV）",
            modifier = Modifier.padding(start = Tokens.Spacing.Lg, top = Tokens.Spacing.Sm),
        )
        IvSection(build = build)

        Spacer(Modifier.height(Tokens.Spacing.Sm))

        // ── 技能 ──
        SectionHeaderTitle(
            icon = Icons.Filled.Bolt,
            title = "技能（${build.skillNames.size}）",
            modifier = Modifier.padding(start = Tokens.Spacing.Lg, top = Tokens.Spacing.Sm),
        )
        SkillsSection(build = build, skills = skills, navController = navController, pet = pet)

        Spacer(Modifier.height(Tokens.Spacing.Sm))

        // ── 特性 ──
        // 局部 val：traitName 为跨模块（:core:data）公共 API 属性，智能转换不可行。
        val traitName = pet?.traitName
        if (traitName != null) {
            SectionHeaderTitle(
                icon = Icons.Filled.Star,
                title = "特性",
                modifier = Modifier.padding(start = Tokens.Spacing.Lg, top = Tokens.Spacing.Sm),
            )
            TraitSection(
                traitName = traitName,
                leaderTraitName = pet?.leaderTraitName,
                traitDescription = traitDescription,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }

        // ── 标签 ──
        if (build.tags.isNotEmpty()) {
            SectionHeaderTitle(
                icon = Icons.Filled.Sell,
                title = "标签",
                modifier = Modifier.padding(start = Tokens.Spacing.Lg, top = Tokens.Spacing.Sm),
            )
            TagsSection(tags = build.tags)
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }

        // ── 描述 ──
        if (build.description.isNotBlank()) {
            SectionHeaderTitle(
                icon = Icons.Filled.Notes,
                title = "描述",
                modifier = Modifier.padding(start = Tokens.Spacing.Lg, top = Tokens.Spacing.Sm),
            )
            DescriptionSection(description = build.description)
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }

        // ── 社交操作区（复制阵容码 / 分享 / 投稿广场，对齐 Flutter 投稿详情底部快捷栏） ──
        SocialActionsSection(
            onCopyLineupCode = onCopyLineupCode,
            onShare = onShare,
            onShareToPlaza = onShareToPlaza,
        )

        Spacer(Modifier.height(Tokens.Spacing.Sm))

        // ── 编辑按钮 ──
        Button(
            onClick = onEdit,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Lg)
                .padding(bottom = Tokens.Spacing.Xl),
            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            colors = ButtonDefaults.buttonColors(
                containerColor = LoyThemeColors.Primary,
            ),
        ) {
            Icon(Icons.Default.Edit, contentDescription = null)
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Text("编辑配置", fontWeight = FontWeight.SemiBold)
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 社交操作区
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * 社交操作区：复制阵容码 / 系统分享 / 投稿广场。
 *
 * 对齐 Flutter pet_build_detail_page 底部快捷栏的复制/分享按钮；
 * 投稿广场入口（2026-09-16 接通）：复用编辑页公开模式发布链（POST/PUT /social/pet-builds）。
 */
@Composable
private fun SocialActionsSection(
    onCopyLineupCode: () -> Unit,
    onShare: () -> Unit,
    onShareToPlaza: () -> Unit,
) {
    Card(
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter HarmonyUtilityCard）
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg)
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = Tokens.Spacing.Md),
            horizontalArrangement = Arrangement.SpaceEvenly,
        ) {
            SocialActionItem(
                icon = Icons.Default.ContentCopy,
                label = "复制阵容码",
                onClick = onCopyLineupCode,
            )
            SocialActionItem(
                icon = Icons.Default.Share,
                label = "分享配置",
                onClick = onShare,
            )
            SocialActionItem(
                icon = Icons.Default.Public,
                label = "投稿广场",
                badge = "[TODO]",
                onClick = onShareToPlaza,
            )
        }
    }
}

/** 社交操作单项（图标 + 标签 + 可选角标）。 */
@Composable
private fun SocialActionItem(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    badge: String? = null,
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
    ) {
        Icon(icon, contentDescription = label, tint = LoyThemeColors.TextSecondary)
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextSecondary,
        )
        if (badge != null) {
            Text(
                text = badge,
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 精灵信息卡片
// ═══════════════════════════════════════════════════════════════════════════════

@Composable
private fun PetInfoCard(pet: PetForm, build: PetBuild) {
    Card(
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter HarmonyUtilityCard）
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg)
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // 属性标签
            Row(verticalAlignment = Alignment.CenterVertically) {
                TypeIcon(type = pet.primaryType, zhName = Tokens.Type.zhNames[pet.primaryType.lowercase()] ?: pet.primaryType, size = 16.dp)
                pet.secondaryType?.let {
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    TypeIcon(type = it, zhName = Tokens.Type.zhNames[it.lowercase()] ?: it, size = 16.dp)
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Md))

            // 名称与形态
            Text(
                text = pet.petName,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = pet.formName,
                style = MaterialTheme.typography.bodyMedium,
                color = LoyThemeColors.TextSecondary,
            )
            Text(
                text = "#${pet.pokedexNo.toString().padStart(3, '0')}",
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextTertiary,
            )

            Spacer(Modifier.height(Tokens.Spacing.Md))

            // 种族值
            StatRow(label = "HP", value = pet.hp)
            StatRow(label = "物攻", value = pet.attack)
            StatRow(label = "魔攻", value = pet.magicAttack)
            StatRow(label = "物防", value = pet.defense)
            StatRow(label = "魔防", value = pet.magicDefense)
            StatRow(label = "速度", value = pet.speed)

            val total = pet.hp + pet.attack + pet.magicAttack +
                pet.defense + pet.magicDefense + pet.speed
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = "种族值之和：$total",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.TextSecondary,
                modifier = Modifier.align(Alignment.End),
            )
        }
    }
}

@Composable
private fun StatRow(label: String, value: Int) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Chip),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextSecondary,
        )
        Text(
            text = value.toString(),
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.Medium,
            color = LoyThemeColors.TextPrimary,
        )
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 性格与血脉
// ═══════════════════════════════════════════════════════════════════════════════

@Composable
private fun NatureBloodlineSection(build: PetBuild) {
    Card(
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter HarmonyUtilityCard）
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg)
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            InfoRow(label = "性格", value = build.nature)
            if (build.bloodline.isNotBlank()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                InfoRow(label = "血脉", value = build.bloodline)
            }
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 个体值
// ═══════════════════════════════════════════════════════════════════════════════

@Composable
private fun IvSection(build: PetBuild) {
    Card(
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter HarmonyUtilityCard）
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg)
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // 内部存储值 ×6（0/42/48/54/60）→ 用户视角档位（0/7/8/9/10）展示
            // （换算统一走 GameConstants.ivToUserView，对齐 Flutter ivBoostedStats）。
            InfoRow(label = "HP", value = GameConstants.ivToUserView(build.ivHp).toString())
            InfoRow(label = "物攻", value = GameConstants.ivToUserView(build.ivAttack).toString())
            InfoRow(label = "魔攻", value = GameConstants.ivToUserView(build.ivMagicAttack).toString())
            InfoRow(label = "物防", value = GameConstants.ivToUserView(build.ivDefense).toString())
            InfoRow(label = "魔防", value = GameConstants.ivToUserView(build.ivMagicDefense).toString())
            InfoRow(label = "速度", value = GameConstants.ivToUserView(build.ivSpeed).toString())
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 技能
// ═══════════════════════════════════════════════════════════════════════════════

@Composable
private fun SkillsSection(
    build: PetBuild,
    skills: List<Skill>,
    // 「传动」名词跳转所需（2026-09-14 · p3-3）：导航能力 + 当前形态（透传给 SkillDetailCard）。
    navController: NavController,
    pet: PetForm?,
) {
    Card(
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter HarmonyUtilityCard）
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg)
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            if (build.skillNames.isEmpty()) {
                Text(
                    text = "未配置技能",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                    modifier = Modifier.padding(vertical = Tokens.Spacing.Sm),
                )
            } else {
                build.skillNames.forEachIndexed { index, skillName ->
                    val skill = skills.find { it.name == skillName }
                    SkillDetailCard(
                        skill = skill,
                        skillName = skillName,
                        index = index,
                        navController = navController,
                        pet = pet,
                    )
                    if (index < build.skillNames.size - 1) {
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                    }
                }
            }
        }
    }
}

@Composable
private fun SkillDetailCard(
    skill: Skill?,
    skillName: String,
    index: Int,
    // 「传动」名词跳转所需（2026-09-14 · p3-3，来源页 key = 配置详情）。
    navController: NavController,
    pet: PetForm?,
) {
    Card(
        // 次级嵌套卡片：白底 12dp 圆角 + 1dp 分割线边框 + 0 elevation（对齐 Flutter 技能行分隔，避免与主卡片视觉打架）
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surface,
        ),
        border = BorderStroke(1.dp, LoyThemeColors.Divider),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md - Tokens.Spacing.Xs)) {
            // 技能名与属性
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (skill != null) {
                    TypeIcon(type = skill.type, zhName = Tokens.Type.zhNames[skill.type.lowercase()] ?: skill.type, size = 16.dp)
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                }
                Text(
                    text = "${index + 1}. $skillName",
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f),
                )
            }

            if (skill != null) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))

                // 技能元信息行
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                ) {
                    if (skill.power > 0) {
                        SkillMeta(label = "威力", value = skill.power.toString())
                    }
                    SkillMeta(label = "分类", value = skillCategoryZh(skill.category))
                    SkillMeta(label = "消耗", value = skill.cost.toString())
                    if (skill.priority != 0) {
                        SkillMeta(label = "先手", value = "${skill.priority}")
                    }
                }

                // 多段技能
                if (skill.maxHits != null) {
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    SkillMeta(label = "多段", value = "最多${skill.maxHits}次")
                }

                // 技能描述（2026-09-14 · p3-2c）：改用 TermRichText 解析 `<desc_id=N>名词</>` 标记。
                // 当前实际实现效果：命中术语表的名词渲染为主色 + 下划线、点击弹出解释弹窗；
                // 未命中（库中无对应记录）弱化为主色半透明、不可点击；无标记时内部短路，
                // 等价于原纯文本渲染。原实现未设 maxLines（不截断），此处保持一致。
                if (skill.description.isNotBlank()) {
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    TermRichText(
                        text = skill.description,
                        // TermRichText 无独立 color 参数，颜色并入 style（原 LoyThemeColors.TextTertiary）
                        style = MaterialTheme.typography.bodySmall.copy(color = LoyThemeColors.TextTertiary),
                        // 「传动」名词弹窗内追加「跳转到传动模拟」按钮（2026-09-14 · p3-3）。
                        // 配置详情来源：带精灵（`?form=` = 当前形态 form_uid），不带技能；
                        // 来源页 key = 配置详情（本页为只读详情，无本地编辑态，无需回写）。
                        termAction = { term ->
                            TermTransmissionAction(
                                term = term,
                                onClick = {
                                    navController.navigate(
                                        transmissionRoute(
                                            form = pet?.id,
                                            from = TransmissionSourcePages.PET_BUILD_DETAIL,
                                        ),
                                    )
                                },
                            )
                        },
                    )
                }
            } else {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = "[技能数据未加载]",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}

@Composable
private fun SkillMeta(label: String, value: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextTertiary,
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.Medium,
            color = LoyThemeColors.TextPrimary,
        )
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 特性
// ═══════════════════════════════════════════════════════════════════════════════

@Composable
private fun TraitSection(
    traitName: String,
    leaderTraitName: String?,
    traitDescription: String?,
) {
    Card(
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter HarmonyUtilityCard；
        // 移除原 M3 primaryContainer 蓝紫底，符合 3 色约束）
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surface,
        ),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg)
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Text(
                text = traitName,
                fontWeight = FontWeight.SemiBold,
                style = MaterialTheme.typography.bodyLarge,
                color = LoyThemeColors.Primary,
            )
            leaderTraitName?.let {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = "统领特性: $it",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }
            if (traitDescription != null) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = traitDescription,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            } else {
                // 查询失败/无描述时兜底展示（对齐 PetDetailScreen 特性行语义；
                // FFI queryTraitByName 已接通，此分支仅兜底）。
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = "特性「$traitName」暂无描述",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 标签
// ═══════════════════════════════════════════════════════════════════════════════

@Composable
private fun TagsSection(tags: List<String>) {
    Card(
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter HarmonyUtilityCard）
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg)
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        DisplayTagList(
            tags = tags,
            modifier = Modifier.padding(Tokens.Spacing.Md),
        )
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 描述
// ═══════════════════════════════════════════════════════════════════════════════

@Composable
private fun DescriptionSection(description: String) {
    Card(
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter HarmonyUtilityCard）
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg)
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Text(
            text = description,
            style = MaterialTheme.typography.bodyMedium,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.padding(Tokens.Spacing.Md),
        )
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// 通用子组件
// ═══════════════════════════════════════════════════════════════════════════════

/** 技能分类英文 → 中文。 */
private fun skillCategoryZh(category: String): String = when (category) {
    "physical" -> "物理"
    "magical" -> "魔法"
    "status" -> "变化"
    "defense" -> "防御"
    else -> category
}