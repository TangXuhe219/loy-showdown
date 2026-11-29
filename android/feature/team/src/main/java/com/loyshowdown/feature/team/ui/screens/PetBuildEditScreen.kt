package com.loyshowdown.feature.team.ui.screens

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SwapHoriz
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.BallType
import com.loyshowdown.core.data.model.BloodlineSemantics
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillGrouping
import com.loyshowdown.core.data.model.SkillGroupMode
import com.loyshowdown.core.data.model.natureOptions
import com.loyshowdown.core.data.search.SearchCore
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.BallSelector
import com.loyshowdown.core.ui.components.BuildPickerSheet
import com.loyshowdown.core.ui.components.DisplayTagChip
import com.loyshowdown.core.ui.components.IvSelector
import com.loyshowdown.core.ui.components.PetSelectSheet
import com.loyshowdown.core.ui.components.SkillFilterBar
import com.loyshowdown.core.ui.components.SkillIcon
import com.loyshowdown.core.ui.components.SkillPoolCard
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.TermRichText
import com.loyshowdown.core.ui.components.TermTransmissionAction
import com.loyshowdown.core.ui.components.TypeIconWithLabel
import com.loyshowdown.core.ui.navigation.TransmissionSourcePages
import com.loyshowdown.core.ui.navigation.transmissionRoute
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.team.viewmodel.PetBuildEditViewModel
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow

/**
 * 精灵配置编辑页。
 *
 * 新建或编辑精灵养成配置：选择精灵、性格、技能、血脉、标签等。
 *
 * ✅ 符合 L1-003（UI 零业务逻辑，全走 VM）
 * ✅ 符合 L2-007（ViewModel+StateFlow 单向数据流）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PetBuildEditScreen(
    buildId: String,
    navController: NavController,
    // 修复（2026-08-20）：PetBuildEditViewModel 为 @HiltViewModel + @Inject
    // 带参构造器，必须用 hiltViewModel()（原 viewModel() 找无参构造器会崩溃，
    // 与 TransmissionScreen 同类缺陷，见 USS 自动采集暴露）。
    viewModel: PetBuildEditViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    // 在 Composable 作用域捕获 Context（onClick 等非 Composable 回调内不可调用 LocalContext.current）。
    val context = LocalContext.current
    var showPetPicker by remember { mutableStateOf(false) }
    // B4-8「使用已有配置回灌」弹层（共享 BuildPickerSheet，选已有配置整体载入）。
    var showBuildPicker by remember { mutableStateOf(false) }
    // B4-8 形态切换下拉展开态（多形态精灵时显示于精灵卡内）。
    var formMenuExpanded by remember { mutableStateOf(false) }
    // 技能选择浮窗开关（2026-08-27 对齐 Flutter _isSkillPanelOpen：打开后连续选择，
    // 只有右上角关闭按钮/取消才关闭，不因选中某个技能而自动关闭）。
    var skillPanelOpen by remember { mutableStateOf(false) }
    var showNaturePicker by remember { mutableStateOf(false) }
    var showBloodlinePicker by remember { mutableStateOf(false) }
    var showTagPicker by remember { mutableStateOf(false) }
    var skillSearchQuery by remember { mutableStateOf("") }

    // 主滚动列表状态（供回到顶部浮球判定显隐）。
    val listState = rememberLazyListState()

    // 技能详情浮窗当前展示的技能（null = 不展示；点击已选技能槽弹出，对齐 Flutter SkillDetailPopup）。
    var skillDetailSkill by remember { mutableStateOf<Skill?>(null) }

    // 单次提示消费（血脉自动切换 / 血脉切换清理提示 / 发布结果，VM 设置 → Toast 展示后清空）。
    LaunchedEffect(uiState.toastMessage) {
        uiState.toastMessage?.let {
            Toast.makeText(context, it, Toast.LENGTH_SHORT).show()
            viewModel.consumeToast()
        }
    }

    // 保存/发布完成 → pop 返回列表页（对齐 Flutter _onSave 完成后 Navigator.pop；
    // 成功或广场同步失败都会返回，仅未登录/未选精灵中止）。
    LaunchedEffect(uiState.saveCompleted) {
        if (uiState.saveCompleted) {
            viewModel.consumeSaveCompleted()
            navController.popBackStack()
        }
    }

    // 公开/私有模式（对齐 Flutter _isSharedMode）：true=公开配置（投稿到广场），
    // false=私有配置。保存时传给 VM 走发布/本地链路（2026-09-01 接入真实发布，见保存按钮）。
    var isSharedMode by remember { mutableStateOf(false) }
    // 编辑已发布配置时模式横幅初始化为公开（对齐 Flutter _isSharedMode = widget.build?.isShared ?? false）。
    LaunchedEffect(uiState.initialIsShared) {
        uiState.initialIsShared?.let { isSharedMode = it }
    }

    // 加载配置（编辑模式）或初始化（新建模式）
    LaunchedEffect(buildId) {
        viewModel.loadBuild(buildId)
    }

    Scaffold(
        topBar = {
            HarmonyTopBar(
                title = { Text(if (buildId == "new") "新建精灵配置" else "编辑精灵配置") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = {
                    // 保存/发布按钮（公开模式=发布、私有模式=保存；文案随模式切换，对齐 Flutter）。
                    // 2026-09-01 接入真实发布链路：VM 处理本地保存 + POST/PUT /social/pet-builds
                    // （未登录弹登录引导、发布成功/失败 Toast、完成后 pop），见 PetBuildEditViewModel.saveBuild。
                    // 保存中禁用按钮 + 显示进度（防重复提交，对齐 TeamEdit isSaving）。
                    if (uiState.isSaving) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp))
                    } else {
                        TextButton(
                            enabled = !uiState.isLoading,
                            onClick = { viewModel.saveBuild(isSharedMode) },
                        ) {
                            Text(if (isSharedMode) "发布" else "保存")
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
            BackToTopFab(listState = listState)
        },
    ) { padding ->
        // 页面级 Box：滚动内容为底层，技能详情浮窗叠加在顶部（对齐 Flutter Stack +
        // Positioned top:0 浮窗层语义，不改变底层布局）。
        Box(modifier = Modifier.fillMaxSize().padding(padding)) {
        if (uiState.isLoading) {
            SkeletonListRows(modifier = Modifier.fillMaxSize())
        } else {
            LazyColumn(
                // 边距对齐 Flutter ListView padding 16（复刻模式规范 #5）；
                // 外层 Box 已消费 Scaffold padding，此处不再叠加。
                state = listState,
                contentPadding = PaddingValues(Tokens.Spacing.Lg),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                modifier = Modifier.fillMaxSize(),
            ) {
                // ── 公开/私有模式横幅（对齐 Flutter _buildModeBanner，点击直接切换无确认弹窗） ──
                // 私有=灰底 + cloud_off +「私有配置 · 仅自己可见」；
                // 公开=橙色淡底 + cloud_done +「公开配置 · 投稿到精灵配置广场」。
                item {
                    // 模式横幅：material3 无 InkWell，改用 Box + clickable。
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .clickable(onClick = { isSharedMode = !isSharedMode }),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                .background(
                                    if (isSharedMode) LoyThemeColors.Warning.copy(alpha = 0.1f)
                                    else LoyThemeColors.SurfaceSecondary,
                                )
                                .border(
                                    width = 1.dp,
                                    color = if (isSharedMode) LoyThemeColors.Warning.copy(alpha = 0.3f)
                                    else LoyThemeColors.Divider,
                                    shape = RoundedCornerShape(Tokens.Radius.Sm),
                                )
                                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                imageVector = if (isSharedMode) Icons.Filled.CloudDone else Icons.Filled.CloudOff,
                                contentDescription = null,
                                tint = if (isSharedMode) LoyThemeColors.Warning else LoyThemeColors.TextSecondary,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                            Text(
                                text = if (isSharedMode) "公开配置 · 投稿到精灵配置广场"
                                else "私有配置 · 仅自己可见",
                                style = MaterialTheme.typography.bodySmall,
                                fontWeight = FontWeight.Medium,
                                color = if (isSharedMode) LoyThemeColors.Warning else LoyThemeColors.TextSecondary,
                                modifier = Modifier.weight(1f),
                            )
                            Icon(
                                imageVector = Icons.Filled.SwapHoriz,
                                contentDescription = "切换公开/私有模式",
                                tint = if (isSharedMode) LoyThemeColors.Warning else LoyThemeColors.TextTertiary,
                                modifier = Modifier.size(16.dp),
                            )
                        }
                    }
                }

                // ── 配置描述（对齐 Flutter _buildNameField：位于精灵槽之前、模式横幅之后） ──
                item {
                    OutlinedTextField(
                        value = uiState.description,
                        onValueChange = { viewModel.onDescriptionChanged(it) },
                        // 标签对齐 Flutter _buildNameField「配置描述（选填）」
                        label = { Text("配置描述（选填）") },
                        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                        modifier = Modifier.fillMaxWidth(),
                        minLines = 2,
                        maxLines = 4,
                    )
                }

                // ── 精灵选择 ──
                item {
                    Card(
                        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter TeamMemberEditor 卡片）
                        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                        onClick = { showPetPicker = true },
                        shape = RoundedCornerShape(Tokens.Radius.Xl),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        modifier = Modifier
                            .fillMaxWidth()
                            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                    ) {
                        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                            // 卡内标题：titleSmall SemiBold letterSpacing(-0.22).sp（复刻模式规范 #3）
                            Text(
                                "精灵",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                letterSpacing = Tokens.Text.LetterSpacing.Title,
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            if (uiState.selectedPet != null) {
                                val pet = uiState.selectedPet!!
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Box(
                                        modifier = Modifier
                                            .size(10.dp)
                                            .clip(RoundedCornerShape(Tokens.Radius.Chip))
                                            .background(LoyThemeColors.Primary),
                                    )
                                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                                    Text(
                                        text = "${pet.petName} (#${pet.pokedexNo})",
                                        style = MaterialTheme.typography.bodyMedium,
                                    )
                                }
                                // B4-8 形态切换（多形态精灵显示；选项已排除首领形态，见
                                // UiState.selectableForms）：就地换形态不重选精灵，清技能+血脉回退。
                                if (uiState.selectableForms.size > 1) {
                                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                                    ExposedDropdownMenuBox(
                                        expanded = formMenuExpanded,
                                        onExpandedChange = { formMenuExpanded = it },
                                    ) {
                                        OutlinedTextField(
                                            value = pet.formName.ifEmpty { "默认形态" },
                                            onValueChange = {},
                                            readOnly = true,
                                            label = { Text("形态") },
                                            trailingIcon = {
                                                ExposedDropdownMenuDefaults.TrailingIcon(expanded = formMenuExpanded)
                                            },
                                            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .menuAnchor(),
                                        )
                                        ExposedDropdownMenu(
                                            expanded = formMenuExpanded,
                                            onDismissRequest = { formMenuExpanded = false },
                                        ) {
                                            uiState.selectableForms.forEach { form ->
                                                DropdownMenuItem(
                                                    text = {
                                                        Text(
                                                            form.formName.ifEmpty { "默认形态" } +
                                                                if (form.id == pet.id) "（当前）" else "",
                                                        )
                                                    },
                                                    onClick = {
                                                        formMenuExpanded = false
                                                        viewModel.changePetForm(form)
                                                    },
                                                )
                                            }
                                        }
                                    }
                                }
                            } else {
                                Text("点击选择精灵", style = MaterialTheme.typography.bodySmall, color = LoyThemeColors.TextTertiary)
                            }
                            // B4-8「使用已有配置回灌」（对齐 Web PetSelectionDialog 工具行入口；
                            // Android 放置差异：入口在精灵卡内而非选宠弹层内，语义同——载入整组养成方案）。
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            TextButton(onClick = { showBuildPicker = true }) {
                                Icon(Icons.Default.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(Tokens.Spacing.Chip))
                                Text("使用已有配置", style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                }

                // ── 性格选择 ──
                item {
                    Card(
                        // HarmonyUtilityCard 模式（对齐 Flutter TeamMemberEditor 卡片）
                        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                        onClick = { showNaturePicker = true },
                        shape = RoundedCornerShape(Tokens.Radius.Xl),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        modifier = Modifier
                            .fillMaxWidth()
                            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                    ) {
                        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                            // 卡内标题：titleSmall SemiBold letterSpacing(-0.22).sp（复刻模式规范 #3）
                            Text(
                                "性格",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                letterSpacing = Tokens.Text.LetterSpacing.Title,
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            Text(
                                text = uiState.selectedNature,
                                style = MaterialTheme.typography.bodyMedium,
                            )
                        }
                    }
                }

                // ── 技能选择（4槽位） ──
                item {
                    Card(
                        // HarmonyUtilityCard 模式（对齐 Flutter TeamMemberEditor 卡片）
                        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                        shape = RoundedCornerShape(Tokens.Radius.Xl),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        modifier = Modifier
                            .fillMaxWidth()
                            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                    ) {
                        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                            // 卡内标题：titleSmall SemiBold letterSpacing(-0.22).sp（复刻模式规范 #3）
                            Text(
                                "技能（最多4个）",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                letterSpacing = Tokens.Text.LetterSpacing.Title,
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                                for (i in 0..3) {
                                    val skill = uiState.selectedSkills.getOrNull(i)
                                    Surface(
                                        // 已选技能槽 → 弹技能详情浮窗（对齐 Flutter SkillDetailPopup）；
                                        // 空槽位 → 打开技能选择浮窗并联动清除详情（对齐 Flutter onSkillPanelOpen）。
                                        onClick = {
                                            if (skill != null) {
                                                skillDetailSkill = skill
                                            } else {
                                                skillDetailSkill = null
                                                skillPanelOpen = true
                                            }
                                        },
                                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                                        color = if (skill != null) LoyThemeColors.Primary.copy(alpha = 0.12f)
                                        else LoyThemeColors.SurfaceSecondary,
                                        modifier = Modifier
                                            .weight(1f)
                                            .height(80.dp),
                                    ) {
                                        Column(
                                            horizontalAlignment = Alignment.CenterHorizontally,
                                            verticalArrangement = Arrangement.Center,
                                            modifier = Modifier.fillMaxSize(),
                                        ) {
                                            if (skill != null) {
                                                val skillPinyin = SkillAssetMap.getPinyin(skill.name)
                                                SkillIcon(
                                                    pinyin = skillPinyin,
                                                    skillName = skill.name,
                                                    type = skill.type,
                                                    size = 36.dp,
                                                )
                                                Spacer(Modifier.height(Tokens.Spacing.Chip))
                                                Text(
                                                    text = skill.name,
                                                    style = MaterialTheme.typography.bodySmall,
                                                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                                                    maxLines = 2,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            } else {
                                                Icon(Icons.Default.Add, contentDescription = null, tint = LoyThemeColors.TextTertiary)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // ── 技能详情浮窗（2026-08-27 移出列表流：页面顶部悬浮渲染，见 Scaffold Box 底部） ──

                // ── 血脉 ──
                item {
                    Card(
                        // HarmonyUtilityCard 模式（对齐 Flutter TeamMemberEditor 卡片）
                        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                        onClick = { showBloodlinePicker = true },
                        shape = RoundedCornerShape(Tokens.Radius.Xl),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        modifier = Modifier
                            .fillMaxWidth()
                            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                    ) {
                        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                            // 卡内标题：titleSmall SemiBold letterSpacing(-0.22).sp（复刻模式规范 #3）
                            Text(
                                "血脉",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                letterSpacing = Tokens.Text.LetterSpacing.Title,
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            Text(
                                // 空 = 未设置 → 显示游戏默认（形态首个系别；2026-11-20 用户口径）
                                text = uiState.selectedBloodline.ifEmpty {
                                    BloodlineSemantics.nameOfElement(uiState.selectedPet?.primaryType ?: "")
                                        ?: "默认（首个系别）"
                                },
                                style = MaterialTheme.typography.bodyMedium,
                                color = if (uiState.selectedBloodline.isEmpty()) LoyThemeColors.TextTertiary else LoyThemeColors.TextPrimary,
                            )
                        }
                    }
                }

                // ── 咕噜球（仅"契约的形状"特性持有者；对齐 Flutter BallSelector，插入血脉之后） ──
                val petWithBallTrait = uiState.selectedPet
                if (petWithBallTrait?.traitName?.contains("契约的形状") == true) {
                    item {
                        Card(
                            // HarmonyUtilityCard 模式（对齐 Flutter TeamMemberEditor 卡片）
                            elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                            shape = RoundedCornerShape(Tokens.Radius.Xl),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                            modifier = Modifier
                                .fillMaxWidth()
                                .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                        ) {
                            Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                                BallSelector(
                                    value = uiState.selectedBallType,
                                    onSelect = { viewModel.onBallTypeSelected(it) },
                                )
                            }
                        }
                    }
                }

                // ── 个体值（IV） ──
                item {
                    Card(
                        // HarmonyUtilityCard 模式（对齐 Flutter TeamMemberEditor 卡片）
                        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                        shape = RoundedCornerShape(Tokens.Radius.Xl),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        modifier = Modifier
                            .fillMaxWidth()
                            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                    ) {
                        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                            // 复用 IvSelector（对齐 Flutter lib/widgets/iv_selector.dart）：
                            // 4 档用户视角值 7/8/9/10 → ×6 内部存储（0/42/48/54/60），
                            // 最多同时选中 3 项拦截 + 「已选 N/3」计数（GameConstants 单一真相源）。
                            IvSelector(
                                ivs = mapOf(
                                    "hp" to uiState.ivHp,
                                    "attack" to uiState.ivAttack,
                                    "magicAttack" to uiState.ivMagicAttack,
                                    "defense" to uiState.ivDefense,
                                    "magicDefense" to uiState.ivMagicDefense,
                                    "speed" to uiState.ivSpeed,
                                ),
                                onIvChange = viewModel::onIvChange,
                            )
                        }
                    }
                }

                // ── 标签 ──
                item {
                    Card(
                        // HarmonyUtilityCard 模式（对齐 Flutter TeamMemberEditor 卡片）
                        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                        onClick = { showTagPicker = true },
                        shape = RoundedCornerShape(Tokens.Radius.Xl),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        modifier = Modifier
                            .fillMaxWidth()
                            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                    ) {
                        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                            // 卡内标题：titleSmall SemiBold letterSpacing(-0.22).sp（复刻模式规范 #3）
                            Text(
                                "标签",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                letterSpacing = Tokens.Text.LetterSpacing.Title,
                            )
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            if (uiState.selectedTags.isEmpty()) {
                                Text("点击选择标签", style = MaterialTheme.typography.bodySmall, color = LoyThemeColors.TextTertiary)
                            } else {
                                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                                    uiState.selectedTags.forEach { tag ->
                                        Surface(
                                            shape = RoundedCornerShape(Tokens.Radius.Chip),
                                            color = LoyThemeColors.Primary.copy(alpha = 0.1f),
                                        ) {
                                            Text(
                                                text = tag,
                                                style = MaterialTheme.typography.labelSmall,
                                                color = LoyThemeColors.Primary,
                                                modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // ── 精灵选择弹窗（复用公共 PetSelectSheet，对齐 DamageCalc/Transmission 等页面；
        //    原内联 PetPickerDialog 为纯文本列表降级，无属性筛选/立绘网格/防抖，已删除） ──
        if (showPetPicker) {
            PetSelectSheet(
                pets = uiState.allPets,
                onSelect = { uid ->
                    // PetSelectSheet 选中回调传 form_uid，这里转回 PetForm 再交 VM。
                    // B4-8：改走 onPetPicked（换精灵按新形态属性集回退血脉，对齐 Web handlePickPet）。
                    uiState.allPets.firstOrNull { it.id == uid }?.let { pet ->
                        viewModel.onPetPicked(pet)
                    }
                    // 精灵切换后技能池已变，联动关闭技能浮窗与详情浮窗
                    //（对齐 Flutter _showPetSelectionDialog：_isSkillPanelOpen=false）。
                    skillPanelOpen = false
                    skillDetailSkill = null
                    showPetPicker = false
                },
                onDismiss = { showPetPicker = false },
            )
        }

        // ── B4-8「使用已有配置回灌」弹层（共享 BuildPickerSheet）：选中即整体载入
        //    精灵/形态/性格/IV/血脉/球/技能，保留当前描述/标签/公开身份字段。 ──
        if (showBuildPicker) {
            BuildPickerSheet(
                builds = uiState.savedBuilds,
                onSelect = { source ->
                    showBuildPicker = false
                    viewModel.applyExistingBuild(source)
                },
                onDismiss = { showBuildPicker = false },
            )
        }

        // ── 技能选择浮窗（2026-08-27 对齐 Flutter 交互：连续选择不关闭、首空位填入、
        //    再点已选取消；满槽提示；血脉技能替换/自动切换血脉） ──
        if (skillPanelOpen) {
            SkillPickerDialog(
                skills = uiState.petSkillPool,
                selectedSkills = uiState.selectedSkills,
                searchQuery = skillSearchQuery,
                onSearchQueryChange = { skillSearchQuery = it },
                onSelect = { skill ->
                    viewModel.togglePoolSkill(skill.id)
                    // 每次点击都展示被点技能详情浮窗（对齐 Flutter _commitSkillChange）。
                    skillDetailSkill = skill
                },
                onDismiss = {
                    // 关闭浮窗联动清除详情浮窗（对齐 Flutter _closeSkillPanel）。
                    skillPanelOpen = false
                    skillSearchQuery = ""
                    skillDetailSkill = null
                },
                // 技能选择器分类方式（2026-10-04 用户设置，DataStore → UiState 下传）。
                skillGroupMode = uiState.skillGroupMode,
            )
        }

        // ── 性格选择弹窗 ──
        if (showNaturePicker) {
            NaturePickerDialog(
                selected = uiState.selectedNature,
                onSelect = { viewModel.selectNature(it) },
                onDismiss = { showNaturePicker = false },
            )
        }

        // ── 血脉选择弹窗（选项命名统一为「X系血脉」，首领血脉按精灵有无首领形态门控） ──
        if (showBloodlinePicker) {
            BloodlinePickerDialog(
                selected = uiState.selectedBloodline,
                // 空血脉 = 未设置 → 高亮游戏默认（形态首个系别；2026-11-20 用户口径）
                primaryType = uiState.selectedPet?.primaryType ?: "",
                showLeader = uiState.allPets.any {
                    it.petName == uiState.selectedPet?.petName && it.formType == "leader"
                },
                onSelect = { viewModel.selectBloodline(it) },
                onDismiss = { showBloodlinePicker = false },
            )
        }

        // ── 标签选择弹窗 ──
        if (showTagPicker) {
            TagPickerDialog(
                selected = uiState.selectedTags,
                // 2026-11-21 补「搬运」：与「转载」同义（用户裁定打任一词、筛任一词都要能搜到；
                // 服务端 expand_tag_synonyms 展开同组匹配，Web kPetBuildDefaultTags 同步）。
                allTags = listOf("联攻", "联防", "辅助", "中转", "原创", "转载", "搬运"),
                onToggle = { viewModel.toggleTag(it) },
                onDismiss = { showTagPicker = false },
            )
        }

        // ── 技能详情浮窗（页面顶部悬浮，对齐 Flutter SkillDetailPopup Positioned top:0） ──
        // 右上角关闭；「移除」为 Android 补充交互（清该槽位、空位保留）。
        skillDetailSkill?.let { skill ->
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .align(Alignment.TopCenter),
            ) {
                SkillDetailPopupCard(
                    skill = skill,
                    navController = navController,
                    pet = uiState.selectedPet,
                    onRemove = {
                        viewModel.removeSkill(skill.id)
                        skillDetailSkill = null
                    },
                    onClose = { skillDetailSkill = null },
                )
            }
        }
        }

        // ── 登录引导对话框（公开模式未登录，对齐 Flutter _showLoginGuideDialog） ──
        // 未登录不落本地保存（对齐 Flutter：401 前置检查在保存前，避免歧义提示）；
        // 「去登录」跳转 login 路由（LoginRegisterScreen），「取消」关闭中止保存。
        if (uiState.showLoginGuideDialog) {
            AlertDialog(
                onDismissRequest = viewModel::dismissLoginGuideDialog,
                icon = { Icon(Icons.Filled.Lock, contentDescription = null, tint = LoyThemeColors.Primary) },
                title = { Text("登录后分享配置") },
                text = { Text("分享精灵配置到广场需要登录账号，未登录时只能保存在本地。") },
                confirmButton = {
                    TextButton(onClick = {
                        viewModel.dismissLoginGuideDialog()
                        navController.navigate("login")
                    }) {
                        Text("去登录", color = LoyThemeColors.Primary)
                    }
                },
                dismissButton = {
                    TextButton(onClick = viewModel::dismissLoginGuideDialog) {
                        Text("取消", color = LoyThemeColors.TextSecondary)
                    }
                },
            )
        }
    }
}

// ── 技能选择弹窗（带分类筛选 + 3 列网格，对齐 Flutter _buildSkillSelectionOverlay） ──
@Composable
private fun SkillPickerDialog(
    skills: List<Skill>,
    selectedSkills: List<Skill?>,
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    onSelect: (Skill) -> Unit,
    onDismiss: () -> Unit,
    /** 技能选择器分类方式（2026-10-04 用户设置；默认按习得方式）。 */
    skillGroupMode: SkillGroupMode = SkillGroupMode.LEARN_METHOD,
) {
    // 筛选标签索引（0=全部, 1..n=按 SkillGrouping.sectionOrder 顺序；模式切换重置防索引错位）。
    var filterIndex by remember(skillGroupMode) { mutableIntStateOf(0) }
    val selectedIds = selectedSkills.filterNotNull().map { it.id }.toSet()

    // 技能池分节（2026-10-04 收敛 SkillGrouping 单一实现，替代本文件旧基础/技能石/血脉三桶；
    // learnMethod 兼容映射在 SkillGrouping → SkillLearnMethod，L2-011 语义不变）。
    // 搜索词在节内过滤；「全部」= 分节呈现（节标题带数量，空节跳过），具体筛选 = 单节平铺。
    val visibleSections = remember(skills, filterIndex, searchQuery, skillGroupMode) {
        val grouped = filterIndex == 0
        val sections = SkillGrouping.buildSections(skills, skillGroupMode)
        val picked = if (grouped) sections else listOfNotNull(sections.getOrNull(filterIndex - 1))
        picked
            // 已选技能保留在池中高亮（对齐 Flutter：再点取消选中），不从列表排除。
            .map { section ->
                // 统一搜索核心（ADR-121）：字段=技能名，口径与全应用一致（空查询返回原列表）
                section.copy(skills = SearchCore.filter(section.skills, searchQuery) { listOf(it.name) })
            }
            .filter { it.skills.isNotEmpty() }
    }
    val totalCount = visibleSections.sumOf { it.skills.size }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("选择技能") },
        text = {
            Column {
                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = onSearchQueryChange,
                    placeholder = { Text("搜索技能…") },
                    leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                    singleLine = true,
                    shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                // 分类筛选标签栏（learn_method=全部/基础/技能石/血脉；category=全部/攻击/状态/防御/血脉）
                SkillFilterBar(
                    filterLabels = SkillGrouping.filterLabels(skillGroupMode),
                    selectedIndex = filterIndex,
                    onChanged = { filterIndex = it },
                    onClose = onDismiss,
                )
                if (totalCount == 0) {
                    Text(
                        text = "该分类暂无技能",
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextTertiary,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(Tokens.Spacing.Xl),
                    )
                }
                // 3 列技能网格（SkillIcon + 名称 + 威力，已选高亮，对齐 Flutter SkillPoolCard）；
                // 「全部」分节呈现：节标题整行占位（maxLineSpan），各节互斥去重 key 全局唯一。
                LazyVerticalGrid(
                    columns = GridCells.Adaptive(minSize = 180.dp),
                    contentPadding = PaddingValues(Tokens.Spacing.Sm),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    modifier = Modifier.heightIn(max = 360.dp),
                ) {
                    val grouped = filterIndex == 0
                    visibleSections.forEach { section ->
                        if (grouped) {
                            item(key = "section_header_${section.id.name}", span = { GridItemSpan(maxLineSpan) }) {
                                Text(
                                    text = "${section.id.zhLabel} · ${section.skills.size}",
                                    fontSize = Tokens.Text.CaptionSize,
                                    fontWeight = FontWeight.Medium,
                                    color = LoyThemeColors.TextTertiary,
                                )
                            }
                        }
                        items(section.skills, key = { it.id }) { skill ->
                            SkillPoolCard(
                                skill = skill,
                                selected = skill.id in selectedIds,
                                onClick = { onSelect(skill) },
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

// ── 性格选择弹窗（30 种标准性格，对齐 Flutter natureOptions / PetNature.kt natureOptions） ──
@Composable
private fun NaturePickerDialog(
    selected: String,
    onSelect: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("选择性格") },
        text = {
            // 数据源：PetNature.kt natureOptions（30 项，含 name + modifier）。
            // 修复（2026-08-21）：原硬编码列表含英文「impish」及重复项「天真/马虎/浮躁」，
            // 改为统一数据源后与 Flutter 目录完全一致。
            LazyColumn(modifier = Modifier.heightIn(max = 400.dp), verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip)) {
                items(natureOptions) { option ->
                    Surface(
                        onClick = { onSelect(option.name) },
                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                        color = if (option.name == selected) LoyThemeColors.PrimarySoft else MaterialTheme.colorScheme.surface,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = option.name,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = if (option.name == selected) FontWeight.Bold else FontWeight.Normal,
                            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
                        )
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

// ── 血脉选择弹窗（2026-09-14 命名统一为「X系血脉」，与队伍编辑面板/系别反查映射一致；
//    命名口径：血脉名 = 属性中文名 +「系血脉」（血脉由属性衍生），与 Tokens.Type.zhNames 一致
//    （ground→地、ghost→幽、dark→恶）；旧存档「石/幽灵/恶魔系血脉」在反查表中保留兼容。
//    注意旧名单「地血脉/幽血脉/恶血脉」（无「系」）无法被 bloodlineJsonOf 关键词反查，导阵容码会断链） ──
@Composable
private fun BloodlinePickerDialog(
    selected: String,
    primaryType: String,
    showLeader: Boolean,
    onSelect: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    // 2026-11-08 收敛（ADR-317）：选项唯一来源 = Rust `lineupBloodTable`（经
    // BloodlineSemantics.typeChoices），本处不再硬编码列表——原副本停在 18 号血脉。
    // 2026-11-20：游戏不存在「无血脉」；空 = 未设置，显示/选择按首个系别兜底。
    val typeBloodlines = remember { BloodlineSemantics.typeChoices().map { it.second } }
    val effectiveSelected = selected.ifEmpty { BloodlineSemantics.nameOfElement(primaryType) ?: "" }
    val bloodlines = buildList {
        addAll(typeBloodlines)
        // 首领血脉仅对存在首领形态的精灵提供（对齐 Flutter canHaveLeader）。
        if (showLeader) add("首领血脉")
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("选择血脉") },
        text = {
            LazyColumn(modifier = Modifier.heightIn(max = 400.dp), verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip)) {
                items(bloodlines) { bl ->
                    Surface(
                        onClick = { onSelect(bl) },
                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                        color = if (bl == effectiveSelected) {
                            LoyThemeColors.PrimarySoft
                        } else {
                            MaterialTheme.colorScheme.surface
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = bl,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = if (bl == effectiveSelected) {
                                FontWeight.Bold
                            } else {
                                FontWeight.Normal
                            },
                            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
                        )
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

// ── 标签选择弹窗 ──
@Composable
private fun TagPickerDialog(
    selected: List<String>,
    allTags: List<String>,
    onToggle: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("选择标签") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                allTags.forEach { tag ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(
                            checked = tag in selected,
                            onCheckedChange = { onToggle(tag) },
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(tag, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("确定") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("取消") } },
    )
}

// ── 技能详情浮窗（本页等效私有组件，样式对齐 PetDetailScreen.SkillDetailPopupCard / Flutter SkillDetailPopup） ──
// 实际实现效果：
// - 容器：不透明 surface 底 + Md 圆角 + 主色 30% 边框 + 阴影浮起
//   （2026-09-30 修透明 bug：SurfaceSecondary = 黑 5% 半透明 hover 叠层令牌，
//   禁止单独作浮窗底色，须与共享 SkillDetailOverlay / Web colors.surface 同用不透明 surface）
// - 顶部右对齐关闭按钮（Close 18dp）
// - 内容：技能名（粗体）+ 属性 TypeChip + 分类·威力行 + 能耗/命中行（有值才显示）
//   + 描述（最多 3 行省略，改用 [TermRichText] 解析 `<desc_id=N>名词</>` 标记：「传动」名词
//   弹窗额外提供跳转传动模拟按钮）
// - 底部「移除」按钮（Android 交互补充：槽位无取消选中入口，Flutter 靠点技能池切换选中）
@Composable
private fun SkillDetailPopupCard(
    skill: Skill,
    // 「传动」名词弹窗内跳转按钮需要导航能力（2026-09-14 · p3-3，来源页 key = 配置编辑）。
    navController: NavController,
    // 当前形态（用于跳转传动页时携带 `?form=`，实现形态级预选）；可空：未命中时
    // 传动页按无参进入（不预选），不会崩溃。
    pet: PetForm?,
    onRemove: () -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val popupShape = RoundedCornerShape(Tokens.Radius.Md)
    Box(
        modifier = modifier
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
                        contentDescription = "关闭",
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
                    "${skillCategoryZh(skill.category)} · 威力 ${skill.power}"
                } else {
                    skillCategoryZh(skill.category)
                },
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextSecondary,
            )
            // 能耗/命中行（有值才显示；cost=0 与 maxHits=null 时省略该行）
            val statParts = buildList {
                if (skill.cost > 0) add("能耗 ${skill.cost}")
                skill.maxHits?.let { add("命中 $it 次") }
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
                    // 配置编辑来源：带精灵（`?form=` = 当前形态 form_uid），不带技能；
                    // 来源页 key = 配置编辑。本页编辑态由 VM（绑定 NavBackStackEntry）承载，
                    // 跳转后再返回同一 VM 实例复用，无需跳转前回写。
                    termAction = { term ->
                        TermTransmissionAction(
                            term = term,
                            onClick = {
                                navController.navigate(
                                    transmissionRoute(
                                        form = pet?.id,
                                        from = TransmissionSourcePages.PET_BUILD_EDIT,
                                    ),
                                )
                            },
                        )
                    },
                )
            }
            // 底部操作：移除该技能（Android 补充交互，见组件头注释）
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = onRemove) {
                    Text("移除", color = MaterialTheme.colorScheme.error)
                }
            }
        }
    }
}

/** 技能分类 → 中文（对齐 PetDetailScreen.skillCategoryZh）。 */
private fun skillCategoryZh(category: String): String = when (category) {
    "physical" -> "物理"
    "magical" -> "魔法"
    "status" -> "变化"
    "defense" -> "防御"
    else -> category
}