package com.loyshowdown.feature.team.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.data.model.SharedPetBuild
import com.loyshowdown.core.data.model.SharedPetBuildComment
import com.loyshowdown.core.data.model.getAsJsonArrayOrNull
import com.loyshowdown.core.data.model.getAsJsonObjectOrNull
import com.loyshowdown.core.data.model.getIntOr
import com.loyshowdown.core.data.model.getStringOrEmpty
import com.loyshowdown.core.data.model.getStringOrNull
import com.loyshowdown.core.data.repository.ArticleRepository
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetBuildRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.SocialRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** 导入快照时 IV 拉满值（对齐编辑页 IvEditor 0-60 上限）。 */
private const val IV_MAX = 60

/**
 * 精灵培养投稿详情 ViewModel（P0-3，对齐 Flutter sharedPetBuildDetailProvider + petBuildCommentsProvider）。
 *
 * 实际实现效果（2026-09-01）：
 * - 详情 GET /social/pet-builds/{id}（完整版含 build_snapshot_json，匿名可浏览）
 * - 评论 GET /social/pet-builds/{id}/comments（Rust 服务端已组 replies 二级回复树）
 * - 互动（点赞/点踩/复制）toggle 语义：Rust 详情响应**无** likedByMe 等个性化状态，
 *   客户端基于 toggle 响应（active/count）本地维护（对齐 Web PetBuildDetailPage 交互）
 * - 发评论 POST /social/pet-builds/{id}/comments，支持 parentCommentId 回复；成功后重拉评论
 * - 匿名游客点互动/发评论时抛「请先登录」错误，UI 引导登录（对齐 Flutter 弹登录对话框）
 * - 撤回投稿 DELETE /social/pet-builds/{id}（作者本人二次确认后调用）；
 *   撤回成功后置 [UiState.withdrawn]，UI pop 返回（对齐 Flutter 撤回成功 Navigator.pop；
 *   仅撤广场投稿，本地配置不动——服务端未存储 source_build_local_id，无需回写）
 * - 作者本人可见 AppBar 编辑/撤回（isOwnedBy 判断，对齐 Flutter）
 * - 快照解析 [SnapshotInfo]：兼容 Flutter 旧契约（nature_name/iv_boosted_stats/skill_names/
 *   bloodline_type+element）与 Web/Android 新契约（nature/ivs/skills/bloodline）；
 *   技能 ID 反查经本地种子库（petName 定位精灵 → skillsForForm 匹配 id，失败兜底技能 ID）
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）、L1-013（网络 IO 收敛 Repository）
 */
@HiltViewModel
class PlazaPetBuildDetailViewModel @Inject constructor(
    private val socialRepository: SocialRepository,
    private val authRepository: AuthRepository,
    private val petRepository: PetRepository,
    private val petBuildRepository: PetBuildRepository,
    private val articleRepository: ArticleRepository,
) : ViewModel() {

    /** 快照展示模型（由 build_snapshot_json 解析，兼容新旧契约字段）。 */
    data class SnapshotInfo(
        val petName: String,
        val formName: String,
        val types: List<String>,
        val nature: String,
        val ivBoostedStats: List<String>,
        val bloodline: String?,
        val ballType: String?,
        val skills: List<SnapshotSkill>,
    )

    data class SnapshotSkill(val name: String, val type: String?)

    /**
     * 导入投稿配置到本地配装库（B4-2 补 `[TODO-导入]`，对齐 Web SnapshotData 消费语义）。
     *
     * 实际实现效果：[SnapshotInfo] → 本地 [PetBuild]（UUID 新 id）保存——
     * - IV：快照 `iv_boosted_stats`（中文属性名 生命/物攻/魔攻/物防/魔防/速度，Flutter 快照口径）
     *   命中的属性拉满 [IV_MAX]、其余 0（「已加点」意图，对齐 Web ivs>0 视为已加点）；
     * - 技能：按名落 skillNames（skillIds 留空，编辑页打开时按名反查自愈）；
     * - 形态：petName/formName 反查本地图鉴补 petFormId/familyId/主副属性（查不到留空由编辑页修正）。
     * 成功回调新 id（UI 跳编辑页）；失败回调 null（UI Toast）。
     */
    fun importSnapshotToBuilds(onResult: (String?) -> Unit) {
        val snap = _uiState.value.snapshot ?: run {
            onResult(null)
            return
        }
        viewModelScope.launch {
            try {
                val form = runCatching {
                    petRepository.initialize()
                    petRepository.getAllPets().firstOrNull {
                        it.petName == snap.petName || it.formName == snap.formName
                    }
                }.getOrNull()
                val boosted = snap.ivBoostedStats
                val build = PetBuild(
                    id = java.util.UUID.randomUUID().toString(),
                    petFormId = form?.id.orEmpty(),
                    petName = snap.petName,
                    formName = snap.formName,
                    familyId = form?.familyId.orEmpty(),
                    primaryType = snap.types.firstOrNull() ?: form?.primaryType ?: "normal",
                    secondaryType = snap.types.getOrNull(1),
                    nature = snap.nature.ifBlank { "无修正" },
                    bloodline = snap.bloodline.orEmpty(),
                    ballType = snap.ballType,
                    skillNames = snap.skills.map { it.name },
                    ivHp = if ("生命" in boosted) IV_MAX else 0,
                    ivAttack = if ("物攻" in boosted) IV_MAX else 0,
                    ivMagicAttack = if ("魔攻" in boosted) IV_MAX else 0,
                    ivDefense = if ("物防" in boosted) IV_MAX else 0,
                    ivMagicDefense = if ("魔防" in boosted) IV_MAX else 0,
                    ivSpeed = if ("速度" in boosted) IV_MAX else 0,
                )
                petBuildRepository.save(build)
                Log.i("LoyShowdown", "[PlazaPetBuildDetailVM] 快照导入成功 buildId=${build.id}")
                onResult(build.id)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaPetBuildDetailVM] 快照导入失败: $e")
                onResult(null)
            }
        }
    }

    data class UiState(
        val isLoading: Boolean = true,
        val build: SharedPetBuild? = null,
        val snapshot: SnapshotInfo? = null,
        val comments: List<SharedPetBuildComment> = emptyList(),
        val error: String? = null,
        /** 互动/发评论/撤回的临时操作提示（SnackBar 展示后 [consumeActionMessage] 清空）。 */
        val actionMessage: String? = null,
        val isActionLoading: Boolean = false,
        /** 当前登录用户是否为该投稿作者（决定 AppBar 编辑/撤回按钮显隐）。 */
        val isOwner: Boolean = false,
        /** 撤回成功事件：UI 监听到后 pop 返回（对齐 Flutter 撤回成功返回）。 */
        val withdrawn: Boolean = false,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 当前已加载的投稿 ID（防止重复加载）。 */
    private var loadedBuildId: String? = null

    /** 加载详情 + 评论 + 快照（幂等：同 ID 且已加载成功不重复请求）。 */
    fun loadDetail(buildId: String) {
        if (loadedBuildId == buildId && _uiState.value.build != null) return
        loadedBuildId = buildId
        viewModelScope.launch {
            _uiState.value = UiState(isLoading = true)
            try {
                val token = authRepository.getAccessTokenValue()
                val build = socialRepository.getPetBuild(buildId, token)
                val comments = try {
                    socialRepository.getPetBuildComments(buildId, token)
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[PlazaPetBuildDetailVM] 评论加载失败，降级空列表: $e")
                    emptyList()
                }
                val snapshot = parseSnapshot(build.buildSnapshotJson)
                // 作者判断：对齐 Flutter `ref.watch(currentAccountProvider)?.id`。
                val currentAccountId = authRepository.localSession()?.account?.id
                _uiState.value = UiState(
                    isLoading = false,
                    build = build,
                    snapshot = snapshot,
                    comments = comments,
                    isOwner = build.isOwnedBy(currentAccountId),
                )
                Log.i("LoyShowdown", "[PlazaPetBuildDetailVM] 详情+${comments.size} 条评论加载成功")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaPetBuildDetailVM] 详情加载失败: $e")
                _uiState.value = UiState(isLoading = false, error = e.message)
            }
        }
    }

    // ── 快照解析（build_snapshot_json → SnapshotInfo） ──

    /** 个体值对象 key → 加点属性中文名（对齐 Flutter iv_boosted_stats 中文约定）。 */
    private val IV_KEYS_TO_ZH = listOf(
        "hp" to "生命", "attack" to "物攻", "magicAttack" to "魔攻",
        "defense" to "物防", "magicDefense" to "魔防", "speed" to "速度",
    )

    /** 属性英文名 → 血脉中文单字（bloodline_type=type 时拼「X系血脉」；血脉名 = 属性中文名）。 */
    private fun elementZh(name: String): String? = when (name.lowercase()) {
        "grass" -> "草"; "fire" -> "火"; "water" -> "水"; "light" -> "光"
        "ground" -> "地"; "ice" -> "冰"; "dragon" -> "龙"; "electric" -> "电"
        "poison" -> "毒"; "bug" -> "虫"; "fighting" -> "武"; "flying" -> "翼"
        "cute" -> "萌"; "ghost" -> "幽"; "dark" -> "恶"; "machine" -> "机械"
        "phantom" -> "幻"
        else -> null
    }

    private suspend fun parseSnapshot(jsonStr: String?): SnapshotInfo? {
        if (jsonStr.isNullOrBlank()) return null
        val json = runCatching { JsonParser.parseString(jsonStr).asJsonObject }.getOrNull() ?: return null
        val types = json.getAsJsonArrayOrNull("types")
            ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
            .orEmpty()
        // 性格：Flutter 旧契约 nature_name 优先，兜底 Web/Android 新契约 nature。
        val nature = json.getStringOrEmpty("nature_name").ifEmpty { json.getStringOrEmpty("nature") }
        // 个体加点：旧契约 iv_boosted_stats（中文数组）优先；新契约 ivs 对象按 >0 提取。
        val ivBoostedStats = json.getAsJsonArrayOrNull("iv_boosted_stats")
            ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
            ?.takeIf { it.isNotEmpty() }
            ?: json.getAsJsonObjectOrNull("ivs")?.let { ivs ->
                IV_KEYS_TO_ZH.mapNotNull { (key, zh) -> if (ivs.getIntOr(key, 0) > 0) zh else null }
            }.orEmpty()
        val bloodline = bloodlineText(json)
        val ballType = json.getStringOrNull("ball_type")
        val skills = resolveSnapshotSkills(json, json.getStringOrEmpty("pet_name"))
        return SnapshotInfo(
            petName = json.getStringOrEmpty("pet_name"),
            formName = json.getStringOrEmpty("form_name"),
            types = types,
            nature = nature,
            ivBoostedStats = ivBoostedStats,
            bloodline = bloodline,
            ballType = ballType,
            skills = skills,
        )
    }

    /** 血脉文本（旧契约 bloodline_type+element；新契约 bloodline 直接存中文名）。 */
    private fun bloodlineText(json: JsonObject): String? {
        val type = json.getStringOrNull("bloodline_type") ?: return json.getStringOrNull("bloodline")
        return when (type) {
            "leader" -> "首领血脉"
            "type" -> {
                val element = json.getStringOrEmpty("bloodline_element")
                val zh = elementZh(element)
                if (zh != null) "${zh}系血脉" else null
            }
            else -> null
        }
    }

    /**
     * 快照技能解析：
     * - Flutter 旧契约 skill_names/skill_types（并行数组，null 空槽跳过）
     * - Web/Android 新契约 skills = 技能 ID 数组 → 本地种子库反查（petName 定位精灵 →
     *   skillsForForm 匹配 id）；反查失败兜底「技能 ID」（尽力而为，不阻塞详情展示）
     */
    private suspend fun resolveSnapshotSkills(json: JsonObject, petName: String): List<SnapshotSkill> {
        val names = json.getAsJsonArrayOrNull("skill_names")
        if (names != null && names.size() > 0) {
            val types = json.getAsJsonArrayOrNull("skill_types")
            return names.mapIndexedNotNull { i, elem ->
                if (elem.isJsonNull) null
                else SnapshotSkill(
                    name = elem.asString,
                    // JsonArray 无 getOrNull 扩展，手工越界保护
                    type = if (types != null && i < types.size()) types!!.get(i).takeUnless { it.isJsonNull }?.asString else null,
                )
            }
        }
        val ids = json.getAsJsonArrayOrNull("skills")
            ?.mapNotNull { if (it.isJsonPrimitive) runCatching { it.asInt }.getOrNull() else null }
            ?: return emptyList()
        // 新契约按精灵名定位本地图鉴（Android 发布快照未携带 pet_form_uid）。
        val pet = runCatching { petRepository.initialize(); petRepository.getAllPets().firstOrNull { it.petName == petName } }
            .getOrNull()
        if (pet == null) return ids.map { SnapshotSkill(name = "技能$it", type = null) }
        val pool = runCatching { petRepository.skillsForForm(pet.id) }.getOrDefault(emptyList())
        return ids.mapNotNull { id ->
            pool.find { it.id == id }?.let { SnapshotSkill(name = it.name, type = it.type) }
                ?: SnapshotSkill(name = "技能$id", type = null)
        }
    }

    // ── 互动 / 评论 / 撤回 ──
    fun toggleLike() {
        runInteraction("点赞") { token ->
            val result = socialRepository.togglePetBuildLike(requireId(), token)
            updateBuild { it.copy(likedByMe = result.active, likeCount = result.count) }
        }
    }

    /** 点踩 toggle（独立 toggle，互不干扰）。 */
    fun toggleDislike() {
        runInteraction("点踩") { token ->
            val result = socialRepository.togglePetBuildDislike(requireId(), token)
            updateBuild { it.copy(dislikedByMe = result.active, dislikeCount = result.count) }
        }
    }

    /** 记录复制（幂等，copy_count+1；复制动作由 UI 层完成剪贴板写入）。 */
    fun recordCopy() {
        runInteraction("复制") { token ->
            socialRepository.recordPetBuildCopy(requireId(), token)
            updateBuild { it.copy(copyCount = it.copyCount + 1) }
        }
    }

    /** 发评论（支持回复；成功后重拉评论列表，对齐 Flutter addComment → invalidate）。 */
    fun postComment(content: String, parentCommentId: String? = null) {
        viewModelScope.launch {
            val id = requireId()
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再发表评论")
                _uiState.value = _uiState.value.copy(isActionLoading = true)
                socialRepository.postPetBuildComment(id, content, parentCommentId, token)
                refreshComments()
                _uiState.value = _uiState.value.copy(
                    isActionLoading = false,
                    actionMessage = "评论成功",
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaPetBuildDetailVM] 评论失败: $e")
                _uiState.value = _uiState.value.copy(
                    isActionLoading = false,
                    actionMessage = e.message,
                )
            }
        }
    }

    /**
     * 撤回投稿（软删除，作者本人，二次确认后调用）。
     *
     * 对齐 Flutter _onDeleteBuild：仅撤广场投稿，本地精灵配置不动（Flutter
     * deletePetBuild 注释「撤回投稿后保留本地 pet_builds 配置不变」）；
     * Rust 服务端未存储 source_build_local_id，无需回写本地 isShared。
     * 成功后置 [UiState.withdrawn]，UI pop 返回。
     */
    fun unshareBuild() {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再撤回投稿")
                socialRepository.deletePetBuild(requireId(), token)
                _uiState.value = _uiState.value.copy(
                    withdrawn = true,
                    actionMessage = "已撤回投稿",
                )
                Log.i("LoyShowdown", "[PlazaPetBuildDetailVM] 撤回投稿成功")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaPetBuildDetailVM] 撤回投稿失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message)
            }
        }
    }

    /**
     * 举报评论（B4-2 接真实端点 POST /comments/report——端点按 comment_id 通用，
     * 培养投稿评论与文章评论同一端点；复用 [ArticleRepository]）。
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
                Log.i("LoyShowdown", "[PlazaPetBuildDetailVM] 举报提交成功 commentId=$commentId")
                onResult(true)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaPetBuildDetailVM] 举报失败: $e")
                onResult(false)
            }
        }
    }

    /** 刷新评论（发评论成功后）。 */
    private fun refreshComments() {
        val id = loadedBuildId ?: return
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                val comments = socialRepository.getPetBuildComments(id, token)
                _uiState.value = _uiState.value.copy(comments = comments)
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[PlazaPetBuildDetailVM] 评论刷新失败: $e")
            }
        }
    }

    /** 更新当前投稿（互动后本地维护个性化状态/计数）。 */
    private fun updateBuild(transform: (SharedPetBuild) -> SharedPetBuild) {
        _uiState.value = _uiState.value.copy(build = _uiState.value.build?.let(transform))
    }

    /** 统一互动执行：取 token → 调接口 → 记录结果。 */
    private fun runInteraction(actionName: String, call: suspend (String) -> Unit) {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再$actionName")
                _uiState.value = _uiState.value.copy(isActionLoading = true)
                call(token)
                _uiState.value = _uiState.value.copy(isActionLoading = false)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[PlazaPetBuildDetailVM] ${actionName}失败: $e")
                _uiState.value = _uiState.value.copy(
                    isActionLoading = false,
                    actionMessage = e.message,
                )
            }
        }
    }

    /** 拉黑评论作者（对齐 Flutter SocialNotifier.blockUser → POST /social/users/{id}/block）。 */
    fun blockUser(accountId: String) {
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("请先登录后再拉黑")
                socialRepository.blockUser(accountId, token)
                _uiState.value = _uiState.value.copy(actionMessage = "已拉黑该用户")
                Log.i("LoyShowdown", "[PlazaPetBuildDetailVM] 拉黑成功: accountId=$accountId")
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[PlazaPetBuildDetailVM] 拉黑失败: $e")
                _uiState.value = _uiState.value.copy(actionMessage = e.message)
            }
        }
    }

    /** 清除操作提示（UI 展示 SnackBar 后调用）。 */
    fun consumeActionMessage() {
        if (_uiState.value.actionMessage != null) {
            _uiState.value = _uiState.value.copy(actionMessage = null)
        }
    }

    /** 撤回事件消费（UI pop 后清空，防配置变更重复触发）。 */
    fun consumeWithdrawn() {
        if (_uiState.value.withdrawn) {
            _uiState.value = _uiState.value.copy(withdrawn = false)
        }
    }

    private fun requireId(): String =
        loadedBuildId ?: throw IllegalStateException("投稿 ID 未加载")
}
