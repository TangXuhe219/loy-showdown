package com.loyshowdown.core.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDownward
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.Pets
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.PetSpeciesAnalyzer
import com.loyshowdown.core.data.model.PetSpeciesFeature
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillMatch
import com.loyshowdown.core.data.model.TraitMatch
import com.loyshowdown.core.data.repository.PetAliasRepository
import com.loyshowdown.core.data.search.SearchCore
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 精灵选择底部面板（搜索防抖 + 属性筛选 + 立绘网格 + 结果计数）。
 *
 * 全端唯一的精灵选择组件：伤害计算 / 阵容传递 / 对战助手 / 军师 / 配置编辑 / 队伍编辑
 * 等需要从全量精灵中选择的页面共享（L2-011 / L2-018）。
 *
 * 行为对齐参考端 Flutter `PetSelectionDialog`：
 * - 搜索防抖 300ms（`_debounce`），匹配精灵名 / 形态名 / 属性中文名·英文名；
 * - 属性筛选多选 OR（`_selectedTypes`），选中态品牌色底 + 品牌色文字，附「清除属性」；
 * - 下方为立绘网格（参考端 4 列 / childAspectRatio 0.7），每项展示立绘 + 名称 + 属性图标；
 * - 结果计数「共 N 只精灵」；
 * - 空态提示；「随机精灵」入口（可选，大师以下对局）；
 * - 首领形态排除（对齐参考端类注释：leader 不可配置/选择，组件层统一过滤）；
 * - 「选择已有精灵配置」入口（可选，2026-09-16 新增，对齐 Flutter PetSelectionDialog
 *   onPickExistingBuild：从已保存配置整载性格/IV/血脉/技能）。
 *
 * 2026-09-18 补（用户报告：弹层内精灵顺序与图鉴列表不一致、且缺少筛选）：
 * - **排序**：按图鉴号升/降序切换，默认**降序**（对齐 Flutter `PetSortConfig.defaultConfig`
 *   与 Web `PetSelectionDialog` 的 `sortAsc = false`）；
 * - **特性筛选**：不限 / 不可进化 / 最高阶 / 多形态 / 分支进化 / 首领化，判定复用
 *   [PetSpeciesAnalyzer]（物种级，与图鉴页同源，L2-011），不在此复制家族分析；
 * - 登记为**相对参考端弹层的有意增强**（§10.9）：Flutter 弹层本身无排序 / 特性 UI，
 *   其候选顺序来自上游已按图鉴号降序排好的列表，Android 弹层直收形态行故需自持该能力。
 *
 * 2026-11-07 增补（用户需求，ADR-301；与 Web PetSelectionDialog 同批同口径）：
 * - **特性筛选默认「最高阶」**：PVP 正常只携带常驻最高阶（用户口径 2026-09-30，与
 *   [com.loyshowdown.core.data.model.ChainFinalForms] 同源）；需看低阶的调用点
 *   （ADR-129 图鉴指认等）经 [defaultFeature] 传 [PetSpeciesFeature.Any]。
 * - **按技能反查精灵**：`skillSearch` 命中技能名 → 搜索框下方「匹配技能」chip 行；
 *   选中后网格切换为该技能学习者（`formsLearningSkill` 形态级反查）。
 *   **学习者范围跟随特性筛选**（用户 2026-11-07 二轮澄清）：默认「最高阶」→ 只留链顶点物种
 *   （对齐技能详情页 onlyHighest 默认）；「不限」→ 全部学习者；其他特性值按物种级判定过滤。
 *   名字结果非空时网格保持名字结果；名字零命中且技能命中时自动选中首个 chip。
 * - **「从盒子选择」入口**（`onPickFromBox`，精灵盒子 ADR-295）：快捷入口行第三按钮。
 *
 * 令牌化：间距 / 圆角取 Tokens，属性色 / 中文名取 Tokens.Type。
 *
 * @param pets 候选精灵列表（Android 侧按形态行传入，含 18 系）
 * @param onDismiss 关闭回调
 * @param onSelect 选中回调（form_uid）
 * @param onSelectRandom 「随机精灵」回调（非 null 时显示随机入口）
 * @param onPickExistingBuild 「选择已有精灵配置」回调（非 null 时显示配置入口）
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun PetSelectSheet(
    pets: List<PetForm>,
    onDismiss: () -> Unit,
    onSelect: (String) -> Unit,
    /**
     * 带技能上下文的选中回调（2026-11-07）：触发于①用户点选技能卡（学习者视图）
     * ②多条件搜索下存在「唯一匹配」技能。入参 =（form_uid, 技能本地 id 列表即 game_skill_id）。
     * 调用方据此把技能写入槽位；不传 → 行为不变（等同 [onSelect]）。
     */
    onSelectWithSkill: ((String, List<Int>) -> Unit)? = null,
    /**
     * 「随机精灵」回调（非 null 时搜索框下方显示随机入口）。
     * 大师以下对局可选择随机精灵位：不绑定具体精灵，由游戏随机抽取。
     */
    onSelectRandom: (() -> Unit)? = null,
    /**
     * 「选择已有精灵配置」回调（非 null 时显示配置入口，2026-09-16 新增）。
     * 语义对齐 Flutter PetSelectionDialog.onPickExistingBuild：入口点击不返回精灵本身，
     * 由调用方弹出已保存配置列表、把整份养成方案（性格/IV/血脉/技能）载入目标槽位。
     */
    onPickExistingBuild: (() -> Unit)? = null,
    /**
     * 「从盒子选择」回调（2026-11-07 新增，ADR-301；非 null 时快捷入口行显示第三按钮）。
     * 点击后由调用方弹出盒子列表（BoxPickerSheet），本组件不内建数据装载。
     */
    onPickFromBox: (() -> Unit)? = null,
    /**
     * 按技能反查——技能匹配（2026-11-07 新增，ADR-301；null = 该调用点不启用）。
     * 入参 =（查询串，当前特性筛选命中的图鉴号集合）；出参 = 匹配技能 + 可学物种数。
     * 第二参 = 本组件 `featurePokedexNos`（null = 「不限」→ 计全部物种；非空只计集合内物种），
     * 学习者范围跟随特性筛选（用户 2026-11-07 二轮澄清：默认「最高阶」→ 只计最高阶物种），
     * 与 Web chip 计数同口径；数据由调用方从 Repository 取（core/ui 无 Hilt，L1-003）。
     */
    skillSearch: (suspend (String, Set<Int>?) -> List<SkillMatch>)? = null,
    /**
     * 按技能反查——某技能的学习者形态列表（与 [skillSearch] 成对；null = 不启用）。
     */
    formsLearningSkill: (suspend (Skill) -> List<PetForm>)? = null,
    /**
     * 按特性反查——特性匹配（2026-11-07 三轮新增；null = 不启用）。
     * 匹配域 = 特性名/描述/效果正文（与外部图鉴搜索同口径，「连击」经描述命中）；
     * 第二参同 [skillSearch]（特性拥有者计数跟随特性筛选）。
     */
    traitSearch: (suspend (String, Set<Int>?) -> List<TraitMatch>)? = null,
    /**
     * 按特性反查——携带某特性的形态列表（与 [traitSearch] 成对；null = 不启用）。
     */
    formsWithTrait: (suspend (String) -> List<PetForm>)? = null,
    /**
     * 特性筛选默认值（2026-11-07 起默认 [PetSpeciesFeature.HighestStage]，ADR-301）；
     * 需浏览/指认低阶形态的调用点显式传 [PetSpeciesFeature.Any]。
     */
    defaultFeature: PetSpeciesFeature = PetSpeciesFeature.HighestStage,
    /**
     * 弹层标题（默认「选择精灵」；ADR-129 图鉴指认入口传「指认：这是哪只精灵？」）。
     * 置于末位且带默认值 → 既有调用点行为不变。
     */
    title: String = "选择精灵",
) {
    var searchQuery by remember { mutableStateOf("") }
    // 搜索防抖（300ms，对齐 Flutter PetSelectionDialog._debounce）：
    // 避免每次按键都触发全量过滤；连续输入时重新计时。
    var debouncedQuery by remember { mutableStateOf("") }
    LaunchedEffect(searchQuery) {
        kotlinx.coroutines.delay(300)
        debouncedQuery = searchQuery.trim()
    }
    // 属性筛选（多选 OR：任一选中属性命中主/副属性即保留，对齐 Flutter _selectedTypes）。
    val selectedTypes = remember { mutableStateListOf<String>() }

    // 特性筛选（物种级，2026-09-18 新增；2026-11-07 起默认「最高阶」，ADR-301——
    // PVP 正常只携带常驻最高阶，指认等需看低阶的调用点经 defaultFeature 传 Any）。
    var featureFilter by remember { mutableStateOf(defaultFeature) }
    // 排序方向：false = 图鉴号降序（默认，对齐 Flutter PetSortConfig.defaultConfig）。
    var sortAsc by remember { mutableStateOf(false) }

    // 物种级聚合（与图鉴页同源：PetSpeciesAnalyzer，L2-011）。
    // 只随候选集变化重算一次，避免每次输入关键词都重新分析 594 形态。
    val speciesAnalysis = remember(pets) { PetSpeciesAnalyzer.analyzeSpecies(pets) }
    // ADR-129：别名索引变更计数（本人指认 / WS 晋升 / 启动拉取）——纳入下方记忆化键，
    // 保证别名兜底与「索引变化」同步重算（本组件无 Hilt，直读进程内只读流）。
    val aliasRevision by PetAliasRepository.revisionFlow.collectAsState()
    // 命中特性的图鉴号集合；「不限」为 null（跳过特征过滤）。
    val featurePokedexNos = remember(speciesAnalysis, featureFilter) {
        if (featureFilter == PetSpeciesFeature.Any) {
            null
        } else {
            speciesAnalysis.filter { it.matches(featureFilter) }.map { it.pokedexNo }.toSet()
        }
    }

    val filteredPets = remember(debouncedQuery, selectedTypes.toList(), pets, sortAsc, featurePokedexNos, aliasRevision) {
        // 首领形态排除（2026-09-16 对齐参考端 PetSelectionDialog 类注释口径）：
        // 首领形态不可在配置/选择阶段被选中，候选统一在组件层过滤 formType=='leader'
        // （is_leader_form 源列未填，formType 为权威推导，见 PetRepository.isLeaderForm 注释）。
        // 在共享组件单点过滤保证全部调用点（配置编辑/队伍编辑/伤害计算/传递/军师/助手）口径一致。
        val candidates = pets.filterNot { it.isLeaderForm }
        // 属性字段（中文名 + 英文枚举名；对齐 Flutter 搜索过滤）。
        // 原实现为「整串相等」（Tokens.Type.zhNames[type] == q || type.equals(q, true)），
        // 统一搜索核心（ADR-121）起并入字段列表走核心匹配（归一化 + 拼音 + 多关键词）。
        fun typeFields(type: String?): List<String> =
            if (type == null) emptyList()
            else listOf(Tokens.Type.zhNames[type.lowercase()] ?: type, type)

        // 统一搜索核心（ADR-121）：字段=精灵名/形态名/属性中文名/属性英文枚举名，口径与全应用一致
        //（空查询返回原列表引用；多关键词 AND 先行、全空回退 OR）。
        // ADR-129：主字段零命中时才用社区俗称兜底（filterWithAlias 二轮制 → 现有结果一字不变）。
        // 本组件位于 :core:ui（无 Hilt 依赖，无法注入 PetAliasRepository 实例），故直读
        // PetAliasRepository 的进程内只读索引（静态入口；唯一写入方 = 该仓库 refresh/submit）。
        SearchCore.filterWithAlias(
            candidates,
            debouncedQuery,
            fieldsOf = { pet ->
                listOf(pet.petName, pet.formName) +
                    typeFields(pet.primaryType) + typeFields(pet.secondaryType)
            },
            aliasFieldsOf = { pet ->
                PetAliasRepository.aliasesFor(pet.pokedexNo.toLong(), pet.petName, pet.formName)
            },
        )
            .filter { pet ->
                // 属性筛选 OR 语义：任一选中属性出现在主/副属性即通过。
                val matchesType = selectedTypes.isEmpty() || selectedTypes.any { sel ->
                    pet.primaryType.lowercase() == sel || pet.secondaryType?.lowercase() == sel
                }
                // 特性筛选为物种级判定 → 按图鉴号命中（形态行映射回物种，对齐 Flutter pet 级特征筛选）。
                val matchesFeature = featurePokedexNos == null || pet.pokedexNo in featurePokedexNos
                matchesType && matchesFeature
            }
            // 按图鉴号排序（同图鉴号的多形态按 form 行 id 稳定排列），方向可切换。
            .sortedWith(
                compareBy<PetForm> { if (sortAsc) it.pokedexNo else -it.pokedexNo }
                    .thenBy { it.id },
            )
    }

    // ── 按技能/特性反查精灵（2026-11-07 用户需求，ADR-301；三轮改两段式，与 Web 同口径）──
    var skillMatches by remember { mutableStateOf<List<SkillMatch>>(emptyList()) }
    // 多选累积（2026-11-07 用户设计，与 Web 同口径）：点技能卡只切换自身、不清空其它；
    // 网格 = 同时能学会全部已选技能的形态交集；搜索词变化**不清空**（支持分多次搜索累加）
    // 用 Map 累积持有 Skill 对象：重新搜索后旧技能不再出现在 skillMatches 里，
    // 但仍需保留其名字（状态条）与 id（交集/入槽）——用户口径「分多次搜索可累积」
    var selectedSkillMap by remember { mutableStateOf<Map<Int, Skill>>(emptyMap()) }
    val selectedSkillIds: Set<Int> = selectedSkillMap.keys
    var learnerForms by remember { mutableStateOf<List<PetForm>?>(null) }
    var traitMatches by remember { mutableStateOf<List<TraitMatch>>(emptyList()) }
    var selectedTrait by remember { mutableStateOf<String?>(null) }
    var ownerForms by remember { mutableStateOf<List<PetForm>?>(null) }

    // 查询变化：重置技能/特性选中（两段式——先呈现预选，用户点选后才进对应精灵视图）
    LaunchedEffect(debouncedQuery) {
        // 特性单选属于当前查询；已选技能保留（用户口径：分多次搜索可累积）
        selectedTrait = null
    }
    // 技能匹配（suspend Repository 查询；特性筛选联动 → 计数语义随筛选刷新，
    // 已选 chip 保留不清——切换筛选只刷新计数与网格）
    LaunchedEffect(debouncedQuery, featureFilter, skillSearch) {
        val query = debouncedQuery
        skillMatches = if (query.isNotBlank() && skillSearch != null) {
            skillSearch.invoke(query, featurePokedexNos)
        } else {
            emptyList()
        }
    }
    LaunchedEffect(selectedSkillMap, formsLearningSkill) {
        learnerForms = if (selectedSkillMap.isEmpty()) {
            null
        } else {
            selectedSkillMap.values.flatMap { skill -> formsLearningSkill?.invoke(skill).orEmpty() }
                .distinctBy { it.id }
        }
    }
    LaunchedEffect(debouncedQuery, featureFilter, traitSearch) {
        val query = debouncedQuery
        traitMatches = if (query.isNotBlank() && traitSearch != null) {
            traitSearch.invoke(query, featurePokedexNos)
        } else {
            emptyList()
        }
    }
    LaunchedEffect(selectedTrait, formsWithTrait) {
        ownerForms = selectedTrait?.let { trait -> formsWithTrait?.invoke(trait) }
    }

    /**
     * 学习者网格（选中技能后）：与名字结果同口径——首领形态排除 + 属性/特性筛选 + 图鉴号排序。
     * 特性筛选默认「最高阶」时经 featurePokedexNos 只留链顶点物种（对齐技能详情页
     * onlyHighest 默认，2026-09-13/09-14 链级修复口径）；「不限」→ 全部学习者。
     */
    val learnerDisplay = remember(learnerForms, selectedSkillIds, featurePokedexNos, selectedTypes.toList(), sortAsc) {
        // 多选累积 → 交集：某形态必须出现在**每个**已选技能的学习者列表里
        val required = selectedSkillIds.size
        val hitCount = learnerForms.orEmpty().groupingBy { it.id }.eachCount()
        learnerForms?.filter { required <= 1 || (hitCount[it.id] ?: 0) >= required }?.filter { !it.isLeaderForm }
            ?.filter { pet ->
                selectedTypes.isEmpty() || selectedTypes.any { sel ->
                    pet.primaryType.lowercase() == sel || pet.secondaryType?.lowercase() == sel
                }
            }
            ?.filter { pet -> featurePokedexNos == null || pet.pokedexNo in featurePokedexNos }
            ?.sortedWith(
                compareBy<PetForm> { if (sortAsc) it.pokedexNo else -it.pokedexNo }
                    .thenBy { it.id },
            )
    }

    /**
     * 特性拥有者网格（选中特性后）：携带该特性的形态，筛选/排序同学习者网格
     * （用户三轮：特性驱动的呈现默认最高阶——搜「连击」默认只留神圣狮鹫）。
     */
    val ownerDisplay = remember(selectedTrait, ownerForms, featurePokedexNos, selectedTypes.toList(), sortAsc) {
        ownerForms?.filter { !it.isLeaderForm }
            ?.filter { pet ->
                selectedTypes.isEmpty() || selectedTypes.any { sel ->
                    pet.primaryType.lowercase() == sel || pet.secondaryType?.lowercase() == sel
                }
            }
            ?.filter { pet -> featurePokedexNos == null || pet.pokedexNo in featurePokedexNos }
            ?.sortedWith(
                compareBy<PetForm> { if (sortAsc) it.pokedexNo else -it.pokedexNo }
                    .thenBy { it.id },
            )
    }

    /** 网格实际展示列表：技能学习者 / 特性拥有者 / 多条件交集优先，未选中时走名字搜索结果 */
    val displayPets = learnerDisplay ?: ownerDisplay ?: filteredPets

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        shape = RoundedCornerShape(topStart = Tokens.Radius.Xl, topEnd = Tokens.Radius.Xl),
    ) {
        Column(
            // 2026-11-05 P1 布局收敛：弹层定高为视口 85%（对齐 Web PetSelectionDialog
            // 「固定头 + 主体网格」形态），下方网格走 weight(1f) 占满剩余空间——
            // 原固定 400dp 网格在头部内容增多时被挤到下半屏。
            modifier = Modifier
                .fillMaxWidth()
                .fillMaxHeight(0.85f)
                .padding(horizontal = Tokens.Spacing.Md),
        ) {
            Text(
                text = title,
                fontWeight = FontWeight.Bold,
                fontSize = Tokens.Text.TitleLargeSize,
                modifier = Modifier.padding(bottom = Tokens.Spacing.Md - Tokens.Spacing.Xs),
            )

            // 搜索框收编基座（B54 W3）：40dp / pill / 令牌描边 / 内置清除
            LoySearchField(
                value = searchQuery,
                onValueChange = { searchQuery = it },
                // 占位文案随能力而定稿（2026-11-07 用户二轮）：启用技能反查的调用点提示可搜技能名
                hint = if (skillSearch != null) "搜索精灵或搜索技能反查精灵" else "搜索精灵名 / 形态名 / 类型",
                modifier = Modifier
                    // B3 走查定位（剧本输入搜索词过滤精灵，避免 594 只全列定位失败）。
                    .semantics { testTag = "search_pet_picker" }
                    .fillMaxWidth()
                    .padding(bottom = Tokens.Spacing.Md - Tokens.Spacing.Xs),
            )

            // 已选技能状态条（多选累积）：逐一点出（可单个取消）；网格 = 同时可学全部已选技能
            if (selectedSkillMap.isNotEmpty()) {
                Text(
                    text = "已选技能（精灵需同时可学）：" +
                        selectedSkillMap.values.joinToString("、") { it.name },
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.Primary,
                    modifier = Modifier
                        .semantics { testTag = "pet_picker_selected_skills" }
                        .padding(bottom = Tokens.Spacing.Xs),
                )
            }

            // 命中的技能/特性卡片区（2026-11-07 四轮，与 Web 同口径）：两段式第一段长在
            // 精灵预选区上方，带真实图标 + 名称 + 「N 只可学/N 只携带」——取代原一行小字 chip
            // （用户反馈「太隐蔽了太不清楚了」）。点卡片 → 网格换为该技能学习者/该特性携带者；
            // 再点同一张卡或重新搜索即可回去（无「上一步」按钮，用户口径不需要）。
            if (skillMatches.isNotEmpty() || traitMatches.isNotEmpty()) {
                Text(
                    text = "命中的技能 / 特性——点击查看对应精灵",
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                    modifier = Modifier.padding(bottom = Tokens.Spacing.Xs),
                )
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(bottom = Tokens.Spacing.Sm),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    skillMatches.forEach { match ->
                        val active = selectedSkillIds.contains(match.skill.id)
                        MatchCard(
                            active = active,
                            onClick = {
                                selectedSkillMap = if (active) {
                                    selectedSkillMap - match.skill.id
                                } else {
                                    selectedSkillMap + (match.skill.id to match.skill)
                                }
                                selectedTrait = null
                            },
                            testTag = "pet_picker_skill_chip_${match.skill.id}",
                            icon = {
                                SkillIcon(
                                    pinyin = null,
                                    skillName = match.skill.name,
                                    type = match.skill.type,
                                    size = 30.dp,
                                )
                            },
                            title = match.skill.name,
                            subtitle = "${match.learnerSpeciesCount} 只可学",
                        )
                    }
                    traitMatches.forEach { match ->
                        val active = selectedTrait == match.traitName
                        MatchCard(
                            active = active,
                            onClick = {
                                selectedTrait = if (active) null else match.traitName
                                selectedSkillMap = emptyMap()
                            },
                            testTag = "pet_picker_trait_chip_${match.traitName}",
                            icon = { TraitIcon(traitName = match.traitName, size = 30.dp) },
                            title = match.traitName,
                            subtitle = "${match.ownerSpeciesCount} 只携带",
                        )
                    }
                }
            }

            // 属性筛选（多选 OR，图标 + 中文，对齐 Flutter PetSelectionDialog FilterChip）。
            // 2026-11-05 P1：18+1 颗 chip 由 FlowRow 换行（≈3 行）收敛为单行横滚——
            // 头部高度减半，主体网格回归弹层视觉中心。
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(bottom = Tokens.Spacing.Sm),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                Tokens.Type.allNames.forEach { type ->
                    val zhName = Tokens.Type.zhNames[type] ?: type
                    val selected = selectedTypes.contains(type)
                    // 属性药丸（B54 W3）：裸 FilterChip（自涂 15% 底 + 自定圆角）→ 基座 + leading 属性图标
                    LoyFilterPill(
                        text = zhName,
                        selected = selected,
                        onClick = {
                            if (selected) selectedTypes.remove(type)
                            else selectedTypes.add(type)
                        },
                        leading = { TypeIcon(type = type, zhName = zhName, size = 16.dp) },
                    )
                }
                // 「清除属性」动作（B54 W3）：ActionChip/AssistChip 冒充按钮 → 基座 Secondary 小按钮
                if (selectedTypes.isNotEmpty()) {
                    LoyButton(
                        text = "清除属性",
                        onClick = { selectedTypes.clear() },
                        variant = LoyButtonVariant.Secondary,
                        size = LoyButtonSize.Sm,
                        icon = {
                            Icon(
                                Icons.Default.Clear,
                                contentDescription = null,
                                modifier = Modifier.size(Tokens.Spacing.Lg),
                            )
                        },
                    )
                }
            }

            // 特性筛选 + 图鉴号排序方向（2026-09-18 新增，见类 KDoc）。
            PetSelectToolRow(
                featureFilter = featureFilter,
                onFeatureFilterChange = { featureFilter = it },
                sortAsc = sortAsc,
                onToggleSort = { sortAsc = !sortAsc },
                modifier = Modifier.padding(bottom = Tokens.Spacing.Sm),
            )

            HorizontalDivider(color = LoyThemeColors.Divider, thickness = 1.dp)

            // 快捷入口行（2026-11-05 P1 布局收敛）：「选择已有配置」「随机精灵」「从盒子选择」
            // 压缩为单行紧凑按钮（原两块大横幅 + 副标题占 ≈128dp 把网格挤到下半屏；
            // 对齐 Web PetSelectionDialog 工具行内入口形态）。仅回调非空时渲染对应按钮。
            if (onPickExistingBuild != null || onSelectRandom != null || onPickFromBox != null) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = Tokens.Spacing.Xs, bottom = Tokens.Spacing.Sm),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    if (onPickExistingBuild != null) {
                        Surface(
                            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                            color = LoyThemeColors.Primary.copy(alpha = 0.08f),
                            modifier = Modifier.weight(1f),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.Center,
                                modifier = Modifier
                                    .clickable(onClick = onPickExistingBuild)
                                    .padding(
                                        vertical = Tokens.Spacing.Sm,
                                        horizontal = Tokens.Spacing.Xs,
                                    ),
                            ) {
                                Icon(
                                    Icons.Default.Tune,
                                    contentDescription = null,
                                    tint = LoyThemeColors.Primary,
                                    modifier = Modifier.size(18.dp),
                                )
                                Spacer(Modifier.width(Tokens.Spacing.Chip))
                                Text(
                                    text = "选择已有配置",
                                    color = LoyThemeColors.Primary,
                                    fontSize = Tokens.Text.CaptionSize,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                    if (onSelectRandom != null) {
                        Surface(
                            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                            color = LoyThemeColors.Primary.copy(alpha = 0.08f),
                            modifier = Modifier.weight(1f),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.Center,
                                modifier = Modifier
                                    .clickable(onClick = onSelectRandom)
                                    .padding(
                                        vertical = Tokens.Spacing.Sm,
                                        horizontal = Tokens.Spacing.Xs,
                                    ),
                            ) {
                                Icon(
                                    Icons.Default.Pets,
                                    contentDescription = null,
                                    tint = LoyThemeColors.Primary,
                                    modifier = Modifier.size(18.dp),
                                )
                                Spacer(Modifier.width(Tokens.Spacing.Chip))
                                Text(
                                    text = "随机精灵",
                                    color = LoyThemeColors.Primary,
                                    fontSize = Tokens.Text.CaptionSize,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                    // 从盒子选择（2026-11-07 新增，ADR-301）：精灵盒子真实精灵直选（与 Web 工具行入口同批）
                    if (onPickFromBox != null) {
                        Surface(
                            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                            color = LoyThemeColors.Primary.copy(alpha = 0.08f),
                            modifier = Modifier.weight(1f),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.Center,
                                modifier = Modifier
                                    .clickable(onClick = onPickFromBox)
                                    .padding(
                                        vertical = Tokens.Spacing.Sm,
                                        horizontal = Tokens.Spacing.Xs,
                                    ),
                            ) {
                                Icon(
                                    Icons.Default.Inventory2,
                                    contentDescription = null,
                                    tint = LoyThemeColors.Primary,
                                    modifier = Modifier.size(18.dp),
                                )
                                Spacer(Modifier.width(Tokens.Spacing.Chip))
                                Text(
                                    text = "从盒子选择",
                                    color = LoyThemeColors.Primary,
                                    fontSize = Tokens.Text.CaptionSize,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                }
            }

            if (displayPets.isEmpty()) {
                // 空态 + 两段式引导（2026-11-07 三轮）：命中技能/特性但未点选时提示从预选进入
                if (skillMatches.isNotEmpty() || traitMatches.isNotEmpty()) {
                    if (selectedSkillIds.isEmpty() && selectedTrait == null) {
                        Column(modifier = Modifier.weight(1f)) {
                            EmptyState(
                                icon = Icons.Filled.Search,
                                title = "没有找到匹配的精灵",
                            )
                            Text(
                                text = "命中了技能/特性——点击上方标签查看对应精灵",
                                fontSize = Tokens.Text.CaptionSize,
                                color = LoyThemeColors.TextTertiary,
                                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    } else {
                        // 选中态零结果：提示再点同一卡片回到预选（无「上一步」按钮，用户四轮口径）
                        Column(modifier = Modifier.weight(1f)) {
                            EmptyState(
                                icon = Icons.Filled.Search,
                                title = "没有找到匹配的精灵",
                            )
                            Text(
                                text = "再点一次上方卡片可回到预选",
                                fontSize = Tokens.Text.CaptionSize,
                                color = LoyThemeColors.TextTertiary,
                                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                } else {
                    // 空态占满剩余高度（与网格同一主体区，2026-11-05 P1）。
                    EmptyState(
                        icon = Icons.Filled.Search,
                        title = "没有找到匹配的精灵",
                        modifier = Modifier.weight(1f),
                    )
                }
            } else {
                Column(modifier = Modifier.weight(1f)) {
                    // 结果计数（对齐 Flutter PetSelectionDialog 「共 N 只精灵」）。
                    Text(
                        text = "共 ${displayPets.size} 只精灵",
                        fontSize = Tokens.Text.CaptionSize,
                        color = LoyThemeColors.TextSecondary,
                        modifier = Modifier.padding(
                            top = Tokens.Spacing.Sm,
                            bottom = Tokens.Spacing.Xs,
                        ),
                    )

                    // 立绘网格（对齐 Flutter：4 列 / 立绘 + 名称 + 属性图标）。
                    // 2026-11-05 P1：weight(1f) 占满弹层剩余高度（原固定 400dp 与头部争空间）。
                    LazyVerticalGrid(
                        columns = GridCells.Fixed(4),
                        contentPadding = PaddingValues(bottom = Tokens.Spacing.Xl),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f),
                    ) {
                        items(displayPets, key = { it.id }) { pet ->
                            PetSelectGridTile(
                                pet = pet,
                                onClick = {
                                    // 带技能：①用户点选了技能卡（学习者视图）②多条件唯一匹配技能；
                                    // 其余情形（名字搜索/特性携带者）保持原「只落形态」口径
                                    val toCarry = selectedSkillIds.toList()
                                    if (toCarry.isNotEmpty() && onSelectWithSkill != null) {
                                        onSelectWithSkill.invoke(pet.id, toCarry)
                                    } else {
                                        onSelect(pet.id)
                                    }
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * 命中技能/特性卡片（两段式第一段，2026-11-07 四轮；与 Web 卡片同形态）。
 *
 * 形态 = 真图标（SkillIcon / TraitIcon）+ 名称 + 副标题（N 只可学 / N 只携带），
 * 选中态品牌色描边 + 淡底。取代原「一行小字 FilterChip」（用户反馈太隐蔽）。
 */
@Composable
private fun MatchCard(
    active: Boolean,
    onClick: () -> Unit,
    testTag: String,
    icon: @Composable () -> Unit,
    title: String,
    subtitle: String,
) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
        color = if (active) LoyThemeColors.Primary.copy(alpha = 0.10f) else MaterialTheme.colorScheme.surface,
        border = androidx.compose.foundation.BorderStroke(
            1.dp,
            if (active) LoyThemeColors.Primary else LoyThemeColors.Divider,
        ),
        modifier = Modifier
            .widthIn(min = 132.dp)
            .semantics { this.testTag = testTag },
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            modifier = Modifier
                .clickable(onClick = onClick)
                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
        ) {
            icon()
            Column(modifier = Modifier.weight(1f, fill = false)) {
                Text(
                    text = title,
                    fontSize = Tokens.Text.BodySize,
                    fontWeight = FontWeight.SemiBold,
                    color = if (active) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = subtitle,
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextTertiary,
                    maxLines = 1,
                )
            }
        }
    }
}

/**
 * 特性筛选文案（core/ui 无资源目录，硬编码中文）。
 *
 * 口径与图鉴页 `pet_feature_*`（strings.xml）一致；枚举语义见 [PetSpeciesFeature]。
 */
private fun featureLabel(feature: PetSpeciesFeature): String = when (feature) {
    PetSpeciesFeature.Any -> "不限"
    PetSpeciesFeature.NoEvolution -> "不可进化"
    PetSpeciesFeature.HighestStage -> "最高阶"
    PetSpeciesFeature.MultiForm -> "多形态"
    PetSpeciesFeature.BranchEvolution -> "分支进化"
    PetSpeciesFeature.LeaderForm -> "首领化"
}

/**
 * 精灵选择工具行：特性筛选下拉 + 图鉴号排序方向切换（2026-09-18 新增）。
 *
 * - 特性下拉复用 [FilterDropdown]（与图鉴页同一交互，交互形式不对称会形成结构差异）；
 * - 排序方向按钮仅切换升/降序（默认降序，对齐 Flutter `PetSortConfig.defaultConfig`），
 *   排序字段固定为图鉴号——用户诉求是「与图鉴列表同顺序」，无需再开放任意排序字段；
 * - [modifier] 需带 `testTag` 供走查定位（`pet_picker_sort_toggle`）。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PetSelectToolRow(
    featureFilter: PetSpeciesFeature,
    onFeatureFilterChange: (PetSpeciesFeature) -> Unit,
    sortAsc: Boolean,
    onToggleSort: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var featureExpanded by remember { mutableStateOf(false) }

    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        FilterDropdown(
            label = "特性",
            selectedLabel = featureLabel(featureFilter),
            expanded = featureExpanded,
            onExpandedChange = { featureExpanded = it },
            options = PetSpeciesFeature.entries.map { it to featureLabel(it) },
            onSelect = onFeatureFilterChange,
            modifier = Modifier.weight(1f),
        )
        Text(
            text = "图鉴",
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextSecondary,
        )
        IconButton(
            onClick = onToggleSort,
            modifier = Modifier.semantics { testTag = "pet_picker_sort_toggle" },
        ) {
            Icon(
                imageVector = if (sortAsc) Icons.Default.ArrowUpward else Icons.Default.ArrowDownward,
                contentDescription = if (sortAsc) {
                    "图鉴号升序，点击切换为降序"
                } else {
                    "图鉴号降序，点击切换为升序"
                },
                tint = LoyThemeColors.Primary,
            )
        }
    }
}

/**
 * 立绘网格项（对齐 Flutter `_PetSelectionGridTile`）。
 *
 * 展示：精灵立绘 + 名称 + 属性图标（主/副）。
 * 令牌化：卡片圆角 / 间距 / 图标尺寸取 Tokens。
 */
@Composable
private fun PetSelectGridTile(
    pet: PetForm,
    onClick: () -> Unit,
) {
    // 精灵卡（B54 W3）：M3 Card → LoyCard(Elevated, onClick)
    LoyCard(
        variant = LoyCardVariant.Elevated,
        onClick = onClick,
        // B3 走查定位：按精灵名定位卡片（避免与搜索框 EditableText 文本歧义）。
        modifier = Modifier.semantics { testTag = "pet_card_${pet.petName}" },
        shape = RoundedCornerShape(Tokens.Radius.Md),
        contentPadding = PaddingValues(0.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(Tokens.Spacing.Xs),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // 立绘（对齐 Flutter PetSelectionDialog 立绘网格）。
            PetSpriteImage(
                pinyin = pet.spritePinyin,
                petName = pet.petName,
                type = pet.primaryType,
                size = 48.dp,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = pet.petName,
                fontSize = Tokens.Text.TinySize,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Row(verticalAlignment = Alignment.CenterVertically) {
                TypeIcon(
                    type = pet.primaryType,
                    zhName = Tokens.Type.zhNames[pet.primaryType.lowercase()] ?: pet.primaryType,
                    size = 12.dp,
                )
                pet.secondaryType?.let {
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    TypeIcon(type = it, zhName = Tokens.Type.zhNames[it.lowercase()] ?: it, size = 12.dp)
                }
            }
        }
    }
}
