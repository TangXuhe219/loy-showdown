package com.loyshowdown.feature.team.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.BallType
import com.loyshowdown.core.data.model.BloodlineSemantics
import com.loyshowdown.core.data.model.DecodedLineup
import com.loyshowdown.core.data.model.DecodedPetInfo
import com.loyshowdown.core.data.model.PetBaseStats
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.PetPositionAnalyzer
import com.loyshowdown.core.data.model.PositionAnalysisInput
import com.loyshowdown.core.data.model.PositionTraitInfo
import com.loyshowdown.core.data.model.SharedLineup
import com.loyshowdown.core.data.model.SharedLineupComment
import com.loyshowdown.core.data.model.SharedLineupMember
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillCategory
import com.loyshowdown.core.data.model.SkillEffect
import com.loyshowdown.core.data.model.SkillInfo
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.TeamCoverage
import com.loyshowdown.core.data.model.TeamPositionSummary
import com.loyshowdown.core.data.model.TeamSlot
import com.loyshowdown.core.data.model.TypeChartAnalyzer
import com.loyshowdown.core.data.model.encodeLineupCode
import com.loyshowdown.core.data.model.parseBloodlineId
import com.loyshowdown.core.data.model.parseNatureId
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.SocialRepository
import com.loyshowdown.core.data.repository.TeamRepository
import com.loyshowdown.core.ui.components.GameEmbedData
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.loy_showdown_ffi.getFullTypeChart

/**
 * 阵容广场详情 ViewModel —— 详情 + 评论 + 互动 + 六维分析（对齐 Flutter plazaLineupDetailProvider + lineupCommentsProvider）。
 *
 * 实际实现效果（2026-08-21）：
 * - 详情 GET /social/lineups/{id}（含完整快照 + 互动状态 likedByMe/dislikedByMe）
 * - 评论 GET /social/lineups/{id}/comments（含二级回复树，匿名可看）
 * - 互动（点赞/点踩/复制）为 toggle 语义，成功后重拉详情刷新个性化状态
 * - 发评论 POST /social/lineups/{id}/comments，支持 parentCommentId 回复；成功后重拉评论列表
 * - 匿名游客点互动/发评论时抛出「未登录」错误，UI 引导登录（对齐 Flutter 弹登录对话框）
 * - 阵容六维分析（对齐 Flutter _LineupAnalysisSection）：chart 取 Rust getFullTypeChart
 *   解析产物，成员经 PetRepository 按 petFormUid 反查 PetForm/Skill 构造 [PositionAnalysisInput]
 *   （本地缺数据的成员跳过，对齐 Flutter buildTeamFromSharedLineup 跳过语义），
 *   六维由 PetPositionAnalyzer 纯函数计算，UI 组件只渲染
 * - 作者本人可见「编辑 / 取消分享」（isOwnedBy 判断，对齐 Flutter AppBar actions）
 * - 评论点赞/拉黑：接口已对齐 Flutter 语义（[TODO-服务端] 评论点赞路由 battle-server 未注册）
 * - 失败不崩溃：错误写入 [UiState.error] / [UiState.actionMessage]
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）、L1-013（网络 IO 收敛 Repository）
 */
@HiltViewModel
class PlazaLineupDetailViewModel @Inject constructor(
    private val socialRepository: SocialRepository,
    private val authRepository: AuthRepository,
    private val petRepository: PetRepository,
    private val teamRepository: TeamRepository,
    /** B4-8 阵容评论举报：与文章/配装投稿评论同一端点（POST /comments/report）。 */
    private val articleRepository: com.loyshowdown.core.data.repository.ArticleRepository,
) : ViewModel() {

    data class UiState(
        val isLoading: Boolean = true,
        val lineup: SharedLineup? = null,
        val comments: List<SharedLineupComment> = emptyList(),
        val error: String? = null,
        /** 互动/发评论的临时操作状态（null=空闲），用于 UI 反馈。 */
        val actionMessage: String? = null,
        val isActionLoading: Boolean = false,
        // ── 阵容六维分析（对齐 Flutter _LineupAnalysisSection，2026-08-21 新增）──
        /** 18×18 属性克制矩阵（chart[attack][defend]，Rust core getFullTypeChart 解析产物）。 */
        val typeChart: Map<String, Map<String, TypeChartAnalyzer.Relation>> = emptyMap(),
        /** 系别反查快照（ADR-312：抵抗面 chip 点击轻提示数据源，克制表加载后预生成）。 */
        val typeHints: TypeChartAnalyzer.TypeMatchupHints = TypeChartAnalyzer.TypeMatchupHints(),
        /** 阵容定位聚合（PetPositionAnalyzer.analyzeTeamPositions 产物，板块 1/2 数据源）。 */
        val teamPositions: TeamPositionSummary? = null,
        /** 队伍弱点计数：属性英文名 → 被克制精灵数（板块 3/4 数据源）。 */
        val teamWeaknessCounts: Map<String, Int> = emptyMap(),
        /** 队伍抵抗面计数：属性英文名 → 受益精灵数（板块 5 数据源）。 */
        val teamResistanceCounts: Map<String, Int> = emptyMap(),
        /** 队伍打击面（板块 6 数据源；详情页已有服务端打击面板块，展示时传 showCoverage=false）。 */
        val teamPetCoverage: TeamCoverage? = null,
        /** 六维分析可用成员数（本地反查成功的成员；0 时 UI 隐藏分析板块）。 */
        val analysisMemberCount: Int = 0,
        /** 当前登录用户是否为该阵容作者（决定 AppBar 编辑/取消分享按钮显隐）。 */
        val isOwner: Boolean = false,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 当前已加载的阵容 ID（防止重复加载）。 */
    private var loadedLineupId: String? = null

    /** 技能查询缓存（按 formUid，避免六维分析重复 FFI 查询，对齐 TeamEditViewModel）。 */
    private val skillsCache = mutableMapOf<String, List<Skill>>()

    /** 加载详情 + 评论。 */
    fun loadDetail(lineupId: String) {
        if (loadedLineupId == lineupId && _uiState.value.lineup != null) return
        loadedLineupId = lineupId
        viewModelScope.launch {
            _uiState.value = UiState(isLoading = true)
            try {
                val token = authRepository.getAccessTokenValue()
                val lineup = socialRepository.getLineup(lineupId, token)
                val comments = try {
                    socialRepository.getLineupComments(lineupId, token)
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PlazaDetailVM] 评论加载失败，降级空列表: $e")
                    emptyList()
                }
                // 作者判断：对齐 Flutter `ref.watch(currentAccountProvider)?.id`。
                val currentAccountId = authRepository.localSession()?.account?.id
                _uiState.value = UiState(
                    isLoading = false,
                    lineup = lineup,
                    comments = comments,
                    isOwner = lineup.isOwnedBy(currentAccountId),
                )
                Log.i("LoyShowdown", "[PlazaDetailVM] 详情+${comments.size} 条评论加载成功")
                // 六维分析依赖详情快照，加载成功后异步计算（失败不阻塞详情展示）。
                computeAnalysis(lineup)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaDetailVM] 详情加载失败: $e")
                _uiState.value = UiState(isLoading = false, error = e.message)
            }
        }
    }

    /**
     * 阵容六维分析计算（对齐 Flutter _LineupAnalysisSection._load）：
     * 1. chart = Rust getFullTypeChart 解析产物；
     * 2. 成员按 petFormUid 经 PetRepository 反查 PetForm + 技能详情构造 [PositionAnalysisInput]，
     *    本地缺数据的成员跳过（对齐 Flutter buildTeamFromSharedLineup 返回 null 跳过语义）；
     * 3. 六维由 PetPositionAnalyzer 纯函数计算后写入 UiState，UI 组件只渲染。
     */
    private fun computeAnalysis(lineup: SharedLineup) {
        viewModelScope.launch {
            try {
                val chart = withContext(Dispatchers.IO) {
                    TypeChartAnalyzer.parseChart(getFullTypeChart())
                }
                val inputs = buildAnalysisInputs(lineup.members)
                // ADR-312：系别反查快照与克制表同批生成（静态，不随成员变化）
                val typeHints = TypeChartAnalyzer.matchupHints(chart)
                if (inputs.isEmpty()) {
                    _uiState.value = _uiState.value.copy(
                        typeChart = chart,
                        typeHints = typeHints,
                        analysisMemberCount = 0,
                    )
                    return@launch
                }
                val positions = PetPositionAnalyzer.analyzeTeamPositions(chart, inputs)
                val weaknessCounts = PetPositionAnalyzer.teamWeaknessCounts(chart, inputs)
                val resistanceCounts = PetPositionAnalyzer.teamResistanceCounts(chart, inputs)
                val petCoverage = PetPositionAnalyzer.teamCoverage(chart, inputs)
                _uiState.value = _uiState.value.copy(
                    typeChart = chart,
                    typeHints = typeHints,
                    teamPositions = positions,
                    teamWeaknessCounts = weaknessCounts,
                    teamResistanceCounts = resistanceCounts,
                    teamPetCoverage = petCoverage,
                    analysisMemberCount = inputs.size,
                )
                Log.i("LoyShowdown", "[PlazaDetailVM] 六维分析完成: members=${inputs.size}")
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[PlazaDetailVM] 六维分析失败（不阻塞详情展示）: $e")
            }
        }
    }

    /**
     * 快照成员 → 本地 PetForm（uid 精确优先 → form 级名称兜底）。
     *
     * 跨端 uid **不同源**（Web `computeWebFormUid` 缺 pokedex_no，与 Android/Flutter 库内
     * form_uid 不互通；`teamSync`/`formationTemplates` 已登记该数据源差距）——仅按 uid 匹配
     * 会使 Web 分享的阵容在 Android 端整只成员丢失（六维分析缺员/阵容码缺槽），而 Web 侧
     * 有名称兜底可正常显示（`resolveSnapshotMembers`）。本函数补齐同一兜底，且按
     * **form 级**（CORR-RECOG-003：`(petName, formName)` 同时一致）而非仅默认形态，
     * 与 ADR-064 AD-3 的 `PetRepository.resolveFormByName` 同源。
     */
    private suspend fun resolveMemberForm(member: SharedLineupMember): PetForm? =
        runCatching { petRepository.getPetById(member.petFormUid) }.getOrNull()
            ?: petRepository.resolveFormByName(member.petName, member.formName)

    /**
     * 快照成员 → 定位分析输入列表（对齐 Flutter _sharedMemberToPetBuild）：
     * - petFormUid → PetForm（本地种子库反查，取 baseStats/types/traitName）；
     *   跨端 uid 失配时按 form 级名称兜底（见 [resolveMemberForm]）；
     * - 技能按快照 skillNames 从该形态可学技能中反查完整 [SkillInfo]（分类/威力参与攻向分布与打击面）；
     * - 本地查不到 PetForm 的成员跳过（Flutter 同语义）。
     */
    private suspend fun buildAnalysisInputs(members: List<SharedLineupMember>): List<PositionAnalysisInput> {
        if (members.isEmpty()) return emptyList()
        petRepository.initialize()
        return members.mapNotNull { member ->
            val pet = resolveMemberForm(member)
                ?: run {
                    Log.d("LoyShowdown", "[PlazaDetailVM] 六维分析跳过（本地缺 ${member.petName} 数据）")
                    return@mapNotNull null
                }
            val skills = cachedSkillsFor(pet.id)
                .filter { it.name in member.skillNames }
                .map { it.toSkillInfo() }
            PositionAnalysisInput(
                petName = pet.petName,
                formName = pet.formName,
                baseStats = PetBaseStats(
                    hp = pet.hp,
                    attack = pet.attack,
                    magicAttack = pet.magicAttack,
                    defense = pet.defense,
                    magicDefense = pet.magicDefense,
                    speed = pet.speed,
                ),
                types = listOfNotNull(pet.primaryType, pet.secondaryType),
                skills = skills,
                // 特性仅传名称（描述未加载 [TODO]，对齐 TeamEditViewModel.toPositionInput）。
                trait = pet.traitName?.let { PositionTraitInfo(name = it) },
                ballType = BallType.None,
                bloodlineType = member.bloodlineType,
            )
        }
    }

    /** 技能详情（缓存优先，避免重复 FFI 查询，对齐 TeamEditViewModel.cachedSkillsFor）。 */
    private suspend fun cachedSkillsFor(formUid: String): List<Skill> {
        skillsCache[formUid]?.let { return it }
        val skills = runCatching { petRepository.skillsForForm(formUid) }
            .getOrDefault(emptyList())
            .distinctBy { it.id }
        skillsCache[formUid] = skills
        return skills
    }

    // ── 技能详情浮层（2026-09-30：配置卡片技能格点击弹通用 SkillDetailOverlay，对齐 Web SkillDetailPopup）──

    /** 技能详情浮层状态：skill = 完整技能（浮层渲染），formUid = 反查命中形态（传动跳转 `?form=` 形态级预选）。 */
    data class SkillDetailState(val skill: Skill, val formUid: String?)

    private val _skillDetail = MutableStateFlow<SkillDetailState?>(null)
    val skillDetail: StateFlow<SkillDetailState?> = _skillDetail.asStateFlow()

    /**
     * 技能格点击 → 按成员反查形态可学技能中命中名字的完整 [Skill]，弹详情浮层。
     * 本地图鉴未命中形态或技能时静默不弹（对齐 Web 目录未命中格子不可点）。
     */
    fun onSkillDetailClick(member: SharedLineupMember, skillName: String) {
        viewModelScope.launch {
            petRepository.initialize()
            val pet = resolveMemberForm(member) ?: return@launch
            val skill = cachedSkillsFor(pet.id).firstOrNull { it.name == skillName } ?: return@launch
            _skillDetail.value = SkillDetailState(skill = skill, formUid = pet.id)
        }
    }

    fun dismissSkillDetail() {
        _skillDetail.value = null
    }

    /**
     * 描述资源引用（B58）点击 → 详情路由解析（对齐 Web deep-link：pet=`pets/{formUid}`
     * 定位卡片所示形态；skill=`skill/{id}`）。解析失败返回 null（UI 静默不跳转，
     * 引用卡片仍可展示——对齐 Web navigateToKind 失败静默）。
     */
    suspend fun resolveGameEmbedRoute(embed: GameEmbedData): String? {
        if (embed.kind != GameEmbedData.KIND_PET && embed.kind != GameEmbedData.KIND_SKILL) return null
        petRepository.initialize()
        return when (embed.kind) {
            GameEmbedData.KIND_PET ->
                petRepository.resolveFormForEmbed(embed.formUid, embed.name, embed.formName)
                    ?.let { "pets/${it.id}" }
            else -> petRepository.findSkillIdForEmbed(embed.formUid, embed.name)?.let { "skill/$it" }
        }
    }

    /** 技能结构化效果（详情浮层注入，对齐 TeamEditViewModel.skillEffectsForSkill）。 */
    suspend fun skillEffectsForSkill(skillUid: String?): List<SkillEffect> =
        skillUid?.let { petRepository.skillEffects(it) } ?: emptyList()

    /** Skill → 分析器技能输入（对齐 TeamEditViewModel.Skill.toSkillInfo 的转换语义）。 */
    private fun Skill.toSkillInfo() = SkillInfo(
        name = name,
        description = description,
        category = when (category) {
            "physical" -> SkillCategory.Physical
            "magical" -> SkillCategory.Magical
            "defense" -> SkillCategory.Defense
            else -> SkillCategory.Status
        },
        type = type,
        power = power.takeIf { it > 0 },
        priority = priority,
    )

    // ── 阵容码导出（复制阵容码，对齐 Flutter exportLineupCodeFromSharedLineup） ──

    /**
     * 从分享阵容快照生成阵容码（对齐 Flutter plaza_lineup_detail_page._onCopyLineupCode）。
     *
     * 快照只存标识符（petFormUid / 性格名 / 血脉 / 技能 uid），需先经本地种子库反查游戏 ID：
     * - petFormUid → PetRepository.getPetById 反查 [PetForm]，baseConfId = pokedexNo；
     *   反查失败跳过该成员（[TODO-映射]：与六维分析同一跳过语义，对齐 Flutter buildTeamFromSharedLineup）
     * - natureName（含加减项完整名）→ [parseNatureId] 取性格短名映射游戏性格 ID
     * - bloodlineType/bloodlineElement → 拼血脉中文名 → [parseBloodlineId]
     * - skillUids（服务端 game skill uid）→ [PetRepository.getSkillByGameId] 反查本地 Skill 取 id；
     *   无法解析 / 反查失败留 0（空技能槽），[TODO-技能映射]：服务端 skill_uid 与本地
     *   game_skill_id 的对应关系待确认（Flutter 侧按技能名反查，字段语义可能不同）
     *
     * 共鸣魔法不携带（magicId = null，[TODO-魔法映射]：与 TeamEditViewModel.buildExportLineupCode
     * 一致；Flutter 侧经 resonanceMagicToMagicId 映射服务端 resonance_magic_name）。
     *
     * @return 阵容码字符串；成员为空或全部反查失败时返回 null（UI 提示「无法生成阵容码」）
     */
    suspend fun buildLineupCodeFromShared(lineup: SharedLineup): String? {
        if (lineup.members.isEmpty()) return null
        petRepository.initialize()
        val pets = mutableListOf<DecodedPetInfo>()
        for (member in lineup.members) {
            val pet = resolveMemberForm(member)
            if (pet == null) {
                Log.d("LoyShowdown", "[PlazaDetailVM] 阵容码导出跳过（本地缺 ${member.petName} 数据）")
                continue
            }
            val natureId = if (member.natureName.isNotBlank()) {
                parseNatureId(member.natureName)
            } else {
                1
            }
            val bloodId = bloodlineNameOf(member)?.let { parseBloodlineId(it) } ?: 1
            // 技能槽：取前 4 个，无法反查的槽位置 0（空技能槽）。
            val mappedSkills = member.skillUids.take(4).map { uid ->
                val gameId = uid?.trim()?.toIntOrNull()
                if (gameId != null) {
                    runCatching { petRepository.getSkillByGameId(gameId) }.getOrNull()?.id ?: 0
                } else {
                    0
                }
            }
            val skillIds = mappedSkills + List(4 - mappedSkills.size) { 0 }
            pets.add(
                DecodedPetInfo(
                    baseConfId = pet.pokedexNo,
                    bloodId = bloodId,
                    natureId = natureId,
                    ivAttributes = emptyList(),
                    skillIds = skillIds,
                    posAttrType = 0,
                    negAttrType = 0,
                )
            )
        }
        if (pets.isEmpty()) return null
        return encodeLineupCode(
            DecodedLineup(
                version = 1,
                petNum = pets.size,
                pets = pets,
                magicId = null,
                teamType = 0,
            )
        )
    }

    /**
     * 快照血脉字段 → 血脉中文名（供 [parseBloodlineId] 使用）。
     *
     * 对齐 Flutter pet_form_spec_converter 的血脉序列化语义：
     * - bloodlineType = 'type'（系别血脉）：bloodlineElement 为 ElementType 英文名
     *   （如 grass/fire/ground），经 BloodlineSemantics（Rust BLOOD_TABLE）取血脉中文名
     *   （ground→地系血脉、ghost→幽系血脉、dark→恶系血脉，1=普通系血脉）
     * - bloodlineType = 'leader'：首领血脉
     * - 其余（null/未知）：null（不猜，L1-019）
     */
    private fun bloodlineNameOf(member: SharedLineupMember): String? = when (member.bloodlineType) {
        "leader" -> "首领血脉"
        "type" -> member.bloodlineElement?.lowercase()?.let { BloodlineSemantics.nameOfElement(it) }
        else -> null
    }

    /** 刷新详情（互动后更新 likedByMe 等个性化状态）。 */
    private fun refreshDetail() {
        val id = loadedLineupId ?: return
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                val lineup = socialRepository.getLineup(id, token)
                _uiState.value = _uiState.value.copy(lineup = lineup)
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[PlazaDetailVM] 详情刷新失败: $e")
            }
        }
    }

    /** 刷新评论（发评论成功后）。 */
    private fun refreshComments() {
        val id = loadedLineupId ?: return
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                val comments = socialRepository.getLineupComments(id, token)
                _uiState.value = _uiState.value.copy(comments = comments)
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[PlazaDetailVM] 评论刷新失败: $e")
            }
        }
    }

    /** 点赞 toggle（未登录抛「未登录」错误）。 */
    fun toggleLike() {
        runAction("点赞") { socialRepository.toggleLineupLike(requireId(), it) }
    }

    /** 点踩 toggle。 */
    fun toggleDislike() {
        runAction("点踩") { socialRepository.toggleLineupDislike(requireId(), it) }
    }

    /** 复制 toggle。 */
    fun toggleCopy() {
        runAction("复制") { socialRepository.toggleLineupCopy(requireId(), it) }
    }

    /** 评论点赞 toggle（对齐 Flutter SocialNotifier.toggleCommentLike）。 */
    fun toggleCommentLike(commentId: String) {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再点赞")
                socialRepository.toggleLineupCommentLike(commentId, token)
                refreshComments()
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[PlazaDetailVM] 评论点赞失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message)
            }
        }
    }

    /**
     * 评论举报（B4-8 接真实端点，替换「开发中」占位）：POST /comments/report
     * （阵容评论与文章/配装投稿评论共用同一举报端点，复用 ArticleRepository；
     * 对齐 Web api/commentReport 与 PlazaPetBuildDetailViewModel.reportComment 同模式）。
     * 未登录/理由为空/失败 → onResult(false)，UI SnackBar 提示。
     */
    fun reportComment(commentId: String, reason: String, onResult: (Boolean) -> Unit) {
        val token = authRepository.getAccessTokenValue() ?: run {
            onResult(false)
            return
        }
        val trimmed = reason.trim()
        if (trimmed.isEmpty()) {
            onResult(false)
            return
        }
        viewModelScope.launch {
            try {
                articleRepository.reportComment(commentId, trimmed, token)
                Log.i("LoyShowdown", "[PlazaLineupDetailVM] 举报提交成功 commentId=$commentId")
                onResult(true)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaLineupDetailVM] 举报失败: $e")
                onResult(false)
            }
        }
    }

    /** 拉黑评论作者（对齐 Flutter SocialNotifier.blockUser）。 */
    fun blockUser(accountId: String) {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再拉黑")
                socialRepository.blockUser(accountId, token)
                _uiState.value = _uiState.value.copy(actionMessage = "已拉黑该用户")
                Log.i("LoyShowdown", "[PlazaDetailVM] 拉黑成功: accountId=$accountId")
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[PlazaDetailVM] 拉黑失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message)
            }
        }
    }

    /**
     * 取消分享（软删除阵容，作者本人）。
     *
     * 对齐 Flutter SocialNotifier.unshareLineup：仅取消广场展示，保留本地队伍。
     * 成功后：
     * - 本地关联队伍（source_team_local_id 命中）is_shared 置 0、sharedLineupId 保留
     *   （对齐 Flutter updateTeamSocialFields(isShared=0) + 2026-07-26 用户确认「保留 shared_lineup_id」）；
     * - lineup 置空，UI 显示「阵容未找到」空态（对齐 Flutter 刷新后不存在）。
     */
    fun unshareLineup() {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再取消分享")
                socialRepository.unshareLineup(requireId(), token)
                // 取消分享成功 → 回写本地队伍：is_shared=0（保留 sharedLineupId，对齐 Flutter）。
                val sourceLocalId = _uiState.value.lineup?.sourceTeamLocalId
                if (!sourceLocalId.isNullOrBlank()) {
                    val local = teamRepository.loadAllTeams().find { it.id == sourceLocalId }
                    if (local != null) {
                        teamRepository.saveTeam(local.copy(isShared = false))
                    }
                }
                _uiState.value = _uiState.value.copy(
                    lineup = null,
                    actionMessage = "已取消分享",
                )
                Log.i("LoyShowdown", "[PlazaDetailVM] 取消分享成功")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaDetailVM] 取消分享失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message)
            }
        }
    }

    /**
     * S18 作者编辑（B4-2-尾，对齐 Web S18 / Flutter _onEditLineup）。
     *
     * 实际实现效果：
     * - ① 本地命中：本人队伍库中 sharedLineupId 或 sourceTeamLocalId 命中 → 直跳
     *   `team_edit?teamId=<本地id>`（不重复落库）；
     * - ② 快照重建：未命中（换机/删本地）→ 从 members 重建 Team 落库（新 UUID）→
     *   跳编辑页复核。槽位映射：petFormUid 反查 PetForm（失败透传 uid）、技能经
     *   getSkillByGameId 反查本地 id（留 0 空槽）、IV 加点中文名拉满 60、血脉经
     *   bloodlineNameOf 还原中文名；title/description/sharedLineupId 随队保留。
     * 未登录 / 非作者 / 全部反查失败 → onUnavailable(msg)（UI SnackBar）。
     */
    fun prepareEdit(onReady: (String) -> Unit, onUnavailable: (String) -> Unit) {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再编辑")
                val lineup = _uiState.value.lineup ?: throw Exception("阵容未加载")
                if (!uiState.value.isOwner) throw Exception("仅作者本人可编辑")
                petRepository.initialize()

                // ① 本地命中（sharedLineupId 优先，source_team_local_id 兜底）。
                val teams = teamRepository.loadAllTeams()
                val local = teams.find { it.sharedLineupId == lineup.id }
                    ?: lineup.sourceTeamLocalId?.let { sid -> teams.find { it.id == sid } }
                if (local != null) {
                    Log.i("LoyShowdown", "[PlazaDetailVM] S18 编辑：本地命中 ${local.id}")
                    onReady(local.id)
                    return@launch
                }

                // ② 快照重建落库（2026-10-27：按 slot_index 落位 + 还原随机槽）。
                val slotArray = MutableList<TeamSlot?>(6) { null }
                lineup.members.forEachIndexed { seq, m ->
                    val idx = (m.slotIndex ?: seq).coerceIn(0, 5)
                    if (slotArray[idx] != null) return@forEachIndexed
                    slotArray[idx] = run {
                        val form = resolveMemberForm(m)
                        val skillIds = m.skillUids.take(4).mapNotNull { uid ->
                            uid?.trim()?.toIntOrNull()?.let { gameId ->
                                runCatching { petRepository.getSkillByGameId(gameId) }.getOrNull()?.id
                            }
                        }
                        val pad = skillIds + List(4 - skillIds.size) { 0 }
                        TeamSlot(
                            petFormId = form?.id ?: m.petFormUid,
                            skills = pad,
                            nature = m.natureName.ifBlank { null },
                            bloodline = bloodlineNameOf(m),
                            ballType = BallType.fromKey(m.ballType)
                                .takeIf { it != BallType.None }?.key,
                            ivHp = if ("生命" in m.ivBoostedStats) 60 else 0,
                            ivAttack = if ("物攻" in m.ivBoostedStats) 60 else 0,
                            ivMagicAttack = if ("魔攻" in m.ivBoostedStats) 60 else 0,
                            ivDefense = if ("物防" in m.ivBoostedStats) 60 else 0,
                            ivMagicDefense = if ("魔防" in m.ivBoostedStats) 60 else 0,
                            ivSpeed = if ("速度" in m.ivBoostedStats) 60 else 0,
                        )
                    }
                }
                for (rs in lineup.randomSlots) {
                    val idx = rs.slotIndex.coerceIn(0, 5)
                    if (slotArray[idx] == null) {
                        slotArray[idx] = TeamSlot(slotType = "random", randomType = rs.randomType)
                    }
                }
                val slots = slotArray.map { it ?: TeamSlot() }
                val rebuilt = Team(
                    id = java.util.UUID.randomUUID().toString(),
                    name = lineup.title,
                    slots = slots,
                    description = lineup.description.orEmpty(),
                    sharedLineupId = lineup.id,
                )
                teamRepository.saveTeam(rebuilt)
                Log.i("LoyShowdown", "[PlazaDetailVM] S18 编辑：快照重建落库 ${rebuilt.id}")
                onReady(rebuilt.id)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaDetailVM] S18 编辑准备失败: $e")
                onUnavailable(e.message ?: "编辑准备失败")
            }
        }
    }

    /** 发评论（支持回复）。 */
    fun postComment(content: String, parentCommentId: String? = null) {
        viewModelScope.launch {
            val id = requireId()
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再发表评论")
                _uiState.value = _uiState.value.copy(isActionLoading = true)
                socialRepository.postLineupComment(id, content, parentCommentId, token)
                refreshComments()
                _uiState.value = _uiState.value.copy(
                    isActionLoading = false,
                    actionMessage = "评论成功",
                )
                Log.i("LoyShowdown", "[PlazaDetailVM] 评论成功")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaDetailVM] 评论失败: $e")
                _uiState.value = _uiState.value.copy(
                    isActionLoading = false,
                    actionMessage = e.message,
                )
            }
        }
    }

    /** 清除操作提示（UI 展示 SnackBar 后调用）。 */
    fun consumeActionMessage() {
        _uiState.value = _uiState.value.copy(actionMessage = null)
    }

    /** 统一互动执行：取 token → 调接口 → 刷新详情 → 记录结果。 */
    private fun runAction(actionName: String, call: suspend (String) -> Any) {
        viewModelScope.launch {
            val id = requireId()
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再$actionName")
                _uiState.value = _uiState.value.copy(isActionLoading = true)
                call(token)
                refreshDetail()
                _uiState.value = _uiState.value.copy(
                    isActionLoading = false,
                    actionMessage = "${actionName}成功",
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaDetailVM] ${actionName}失败: $e")
                _uiState.value = _uiState.value.copy(
                    isActionLoading = false,
                    actionMessage = e.message,
                )
            }
        }
    }

    private fun requireId(): String =
        loadedLineupId ?: throw IllegalStateException("阵容 ID 未加载")
}
