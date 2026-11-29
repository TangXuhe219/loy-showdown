package com.loyshowdown.feature.battleui

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.NatureIvInference
import com.loyshowdown.core.data.model.NatureIvInferencer
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.SharedLineupMember
import com.loyshowdown.core.data.model.SpeedLineAnalyzer
import com.loyshowdown.core.data.model.SpeedLineData
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.TeamSlot
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.TeamRepository
import com.loyshowdown.feature.battleui.contract.FloatingBallController
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 对战助手 ViewModel —— 对齐 Flutter battle_assistant_provider（分析型战斗助手）。
 *
 * 页面功能（对齐 Flutter battle_assistant_page）：
 * - Step 1 我方阵容：从本地队伍预选/切换（满 6 只才可分析）
 * - Step 2 敌方精灵：6 槽顺序填充（点击空槽追加 / 点击已填槽重选 / 长按或 × 清除，
 *   清除语义「末位移来再移除」紧凑无洞，对齐 Flutter setEnemyFormAt / clearEnemyFormAt）
 * - 速度线预览：SpeedLineAnalyzer（我方确定速度点 + 敌方理论区间）
 * - 敌方性格 IV 推断：NatureIvInferencer（三性格候选 + IV 0-60）
 * - 首发建议：速度线兜底（推荐我方最快 + 备选 + 预测敌方首发，对齐 Flutter _generateLeadSuggestion 降级路径）
 * - Step 3 首发选择：双方各选 1 只（null = 未选定，双方都选定才可「开始对局」）
 *   （悬浮窗对战链路已串联 [TODO-悬浮对战链路·已串联]：startWithBattleData 传阵容/首发/敌方数据；
 *   确认首发→WhoFirstPanel→状态机推进到 BATTLE；残留：谁先手数据接入 Rust Core 战斗引擎）
 *
 * 战略画像（敌方满 6 时社区模板匹配）：EnemyConfigMatcher 已在
 * MainActivity.onWhoFirstSelected 中接入 /formation-templates/match，
 * 预选敌方通过 PetRepository.findFormIdByName 反查 formId 后参与匹配。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-013（数据访问收敛 Repository 层）
 */
@HiltViewModel
class BattleAssistantViewModel @Inject constructor(
    private val petRepository: PetRepository,
    private val teamRepository: TeamRepository,
    private val floatingBallController: FloatingBallController,
) : ViewModel() {

    /** 敌方 6 槽（null = 空位；顺序填充不允许跳槽，对齐 Flutter 锁图标语义）。 */
    val enemySlotsSize = 6

    /** UI 状态。 */
    data class UiState(
        val isLoading: Boolean = false,
        val savedTeams: List<Team> = emptyList(),
        val availablePets: List<PetForm> = emptyList(),
        /** 当前选择的我方队伍（null = 未选）。 */
        val myTeam: Team? = null,
        /** 我方完整槽位（form + slot 配置，供速度线确定点计算）。 */
        val mySlots: List<Pair<PetForm, TeamSlot>> = emptyList(),
        /** 敌方 6 槽精灵（null = 空位）。 */
        val enemyPets: List<PetForm?> = List(6) { null },
        /** 速度线数据（双方有选择即计算，无需分析）。 */
        val speedLine: SpeedLineData? = null,
        /** 敌方性格 IV 推断（分析后产生）。 */
        val inferences: List<NatureIvInference> = emptyList(),
        /** 首发建议文本（分析后产生，速度线兜底）。 */
        val leadSuggestion: String? = null,
        /** 我方首发索引（Step 3，null = 未选定，对齐 Flutter _myLeadIndex 初始 null）。 */
        val myStarterIndex: Int? = null,
        /** 敌方首发索引（Step 3，null = 未选定，对齐 Flutter _enemyLeadIndex 初始 null）。 */
        val enemyStarterIndex: Int? = null,
        val error: String? = null,
        /** 广场导入结果轻提示（零命中/部分命中；Snackbar 展示。ADR-064 AD-2）。 */
        val plazaImportMessage: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 初始化：加载队伍与精灵数据，预选首支满 6 队伍（对齐 Flutter initState 预选 selectedTeam）。 */
    fun initialize() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true)
            try {
                petRepository.initialize()
                teamRepository.initialize()
                val teams = teamRepository.loadAllTeams()
                val pets = petRepository.getAllPets()
                // 预选首支满 6 的队伍（对齐 Flutter：仅满 6 只才预选）。
                val firstFullTeam = teams.firstOrNull { team ->
                    team.slots.count { it.petFormId != null } >= 6
                }
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    savedTeams = teams,
                    availablePets = pets,
                )
                if (firstFullTeam != null) {
                    selectMyTeam(firstFullTeam)
                }
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[BattleAssistantViewModel] 初始化失败: $e")
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    error = "数据加载失败: ${e.message}",
                )
            }
        }
    }

    /** 选择我方队伍（对齐 Flutter _showTeamPicker → 切换阵容并重置我方首发）。 */
    fun selectMyTeam(team: Team) {
        viewModelScope.launch {
            val slots = team.slots.mapNotNull { slot ->
                val uid = slot.petFormId ?: return@mapNotNull null
                petRepository.getPetById(uid)?.let { it to slot }
            }
            _uiState.value = _uiState.value.copy(
                myTeam = team,
                mySlots = slots,
                myStarterIndex = null,
                // 切换阵容后重置分析结果与双方首发（对齐 Flutter 联动重置）。
                inferences = emptyList(),
                leadSuggestion = null,
                error = null,
            )
            refreshSpeedLine()
        }
    }

    /**
     * 从广场阵容批量填充敌方 6 槽（ADR-064 AD-2；对齐 Web `onPickPlazaMembers`）。
     *
     * 语义（逐条对齐 Web）：
     * 1. `lineup.members` 依序填充（快照成员序即槽位序），最多 6 只满槽即止；
     * 2. 每成员经 [PetRepository.resolveFormByName] 做 **form 级**匹配（CORR-RECOG-003：
     *    `(petName, formName)` 同时一致；形态名缺失/未命中回退默认形态）；
     * 3. 未命中成员**跳过不占槽位**，后续成员前移补位；
     * 4. 填充后清除旧分析与敌方首发（对齐 Web 清 analysis/inferences/leadSuggestion/enemyLead）；
     * 5. 零命中 → 警告；部分命中 → 信息提示（对齐 Web toast 两分支）。
     *
     * 空槽清洗：填充为**覆盖式**（先清空再按序填），避免残留旧槽与新阵容混排。
     */
    fun fillEnemyFromPlaza(members: List<SharedLineupMember>, title: String) {
        viewModelScope.launch {
            val resolved = mutableListOf<PetForm>()
            for (member in members) {
                if (resolved.size >= enemySlotsSize) break
                val form = petRepository.resolveFormByName(member.petName, member.formName)
                if (form != null) resolved.add(form)
            }
            val slots = List(enemySlotsSize) { i -> resolved.getOrNull(i) }
            _uiState.value = _uiState.value.copy(
                enemyPets = slots,
                enemyStarterIndex = null,
                inferences = emptyList(),
                leadSuggestion = null,
                plazaImportMessage = when {
                    resolved.isEmpty() -> "「$title」未命中图鉴，未能填充"
                    resolved.size < members.size -> "已填充 ${resolved.size}/${members.size} 只"
                    else -> null
                },
            )
            refreshSpeedLine()
            Log.i(
                "LoyShowdown",
                "[BattleAssistantVM] 广场导入「$title」：命中 ${resolved.size}/${members.size}",
            )
        }
    }

    /** Snackbar 展示后清除广场导入提示（防重组重复弹出）。 */
    fun consumePlazaImportMessage() {
        _uiState.value = _uiState.value.copy(plazaImportMessage = null)
    }

    /**
     * 设置敌方指定槽位精灵（对齐 Flutter setEnemyFormAt）。
     *
     * 语义：
     * - slotIndex < 已填数量 → 原位替换（点击已填槽重选）
     * - slotIndex == 已填数量 → 末尾追加（点击空槽，顺序填充不允许跳槽）
     * - slotIndex > 已填数量 → 忽略（不允许跳槽，对齐 Flutter 超出忽略）
     */
    fun setEnemyFormAt(slotIndex: Int, form: PetForm) {
        val state = _uiState.value
        val filledCount = state.enemyPets.count { it != null }
        if (slotIndex > filledCount || slotIndex >= state.enemyPets.size) return
        val newEnemy = state.enemyPets.toMutableList().apply { set(slotIndex, form) }
        _uiState.value = state.copy(enemyPets = newEnemy, enemyStarterIndex = null)
        refreshSpeedLine()
    }

    /**
     * 清除敌方指定槽位精灵（对齐 Flutter clearEnemyFormAt：末位移来再移除，紧凑无洞）。
     *
     * 最后一个已填精灵移到被清除的位置，末尾置空，避免清除中间槽位留下空洞
     * （紧凑列表语义：非空槽永远连续排在前部，对齐 Flutter enemyForms 列表）。
     * 清除后重置双方首发与分析结果。
     */
    fun removeEnemyPet(index: Int) {
        val state = _uiState.value
        if (index !in state.enemyPets.indices) return
        val enemy = state.enemyPets
        // 空位无需清除（紧凑语义下已填槽 index 恒 < 已填数量，防御越界）。
        if (index >= enemy.count { it != null }) return
        val newEnemy = enemy.toMutableList()
        val lastFilledIndex = newEnemy.indexOfLast { it != null }
        if (lastFilledIndex != index) {
            newEnemy[index] = newEnemy[lastFilledIndex]
        }
        newEnemy[lastFilledIndex] = null
        _uiState.value = state.copy(
            enemyPets = newEnemy,
            myStarterIndex = null,
            enemyStarterIndex = null,
            inferences = emptyList(),
            leadSuggestion = null,
        )
        refreshSpeedLine()
    }

    /** 实时刷新速度线（双方有选择即计算，对齐 Flutter hasSelection 语义）。 */
    private fun refreshSpeedLine() {
        val state = _uiState.value
        val enemyForms = state.enemyPets.filterNotNull()
        if (state.mySlots.isEmpty() && enemyForms.isEmpty()) {
            _uiState.value = state.copy(speedLine = null)
            return
        }
        _uiState.value = state.copy(
            speedLine = SpeedLineAnalyzer.analyze(state.mySlots, enemyForms),
        )
    }

    /** 分析门控：我方满 6 + 敌方满 6（对齐 Flutter canAnalyze）。 */
    fun canAnalyze(): Boolean {
        val s = _uiState.value
        return s.mySlots.size >= 6 && s.enemyPets.all { it != null }
    }

    /**
     * 开始分析：速度线 + 性格 IV 推断 + 首发建议。
     *
     * 首发建议（ADR-032 S1 · 2026-08-30 升级）：先同步给速度线兜底文案，
     * 再异步调 Rust FFI `starter_analysis`（四维评分 + softmax 概率，与悬浮
     * 链路同一 [StarterAnalysisHelper] 实现，L2-011）覆盖为深度版；
     * FFI 失败保留速度线兜底（V5 不阻断）。
     */
    fun analyze() {
        val state = _uiState.value
        if (!canAnalyze()) {
            _uiState.value = state.copy(error = "需要双方阵容各满 6 只才能分析")
            return
        }
        val myForms = state.mySlots.map { it.first }
        val enemyForms = state.enemyPets.filterNotNull()
        // 速度线（刷新确保最新）
        val speedLine = SpeedLineAnalyzer.analyze(state.mySlots, enemyForms)
        // 性格 IV 推断（敌方区间 → 三候选 + IV 0-60）
        val inferences = NatureIvInferencer.inferAll(enemyForms, speedLine.enemyRanges)
        // 首发建议（速度线兜底，FFI 完成后覆盖）
        val suggestion = buildLeadSuggestion(speedLine)
        _uiState.value = state.copy(
            speedLine = speedLine,
            inferences = inferences,
            leadSuggestion = suggestion,
            error = null,
        )
        // 深度首发分析：starter_analysis 四维评分 + 敌方预测概率
        viewModelScope.launch {
            val analysis = StarterAnalysisHelper.analyze(petRepository, myForms, enemyForms)
            if (analysis != null) {
                _uiState.value = _uiState.value.copy(
                    leadSuggestion = StarterAnalysisHelper.renderText(analysis, myForms, enemyForms),
                )
            }
        }
    }

    /** 首发建议兜底文本（速度线口径，ADR-032 V5：FFI 失败时保留）。 */
    private fun buildLeadSuggestion(speedLine: SpeedLineData): String {
        val mySorted = speedLine.myPoints.sortedByDescending { it.speed }
        val enemySorted = speedLine.enemyRanges.sortedByDescending { it.max }
        if (mySorted.isEmpty() || enemySorted.isEmpty()) {
            return "双方阵容不完整，暂无法给出首发建议。"
        }
        val lead = mySorted.first()
        val backup = mySorted.getOrNull(1)
        val predictedEnemy = enemySorted.first()
        return buildString {
            append("推荐首发：${lead.petName}（速度 ${lead.speed}）")
            if (backup != null) append("\n备选：${backup.petName}（速度 ${backup.speed}）")
            append("\n预测敌方首发：${predictedEnemy.petName}（速度区间 ${predictedEnemy.min}~${predictedEnemy.max}）")
        }
    }

    /** 选择双方首发（Step 3，对齐 Flutter 双方首发行点击，null → 选中）。 */
    fun setStarter(side: Int, index: Int) {
        val state = _uiState.value
        _uiState.value = when (side) {
            0 -> state.copy(myStarterIndex = index)
            else -> state.copy(enemyStarterIndex = index)
        }
    }

    /** 开始对局门控：双方首发都已选定（对齐 Flutter _myLeadIndex != null && _enemyLeadIndex != null）。 */
    fun canStartBattle(): Boolean {
        val s = _uiState.value
        return s.myStarterIndex != null && s.enemyStarterIndex != null
    }

    /** 重置全部（对齐 Flutter AppBar 重置按钮：清空敌方/分析/首发）。 */
    fun resetAll() {
        _uiState.value = _uiState.value.copy(
            enemyPets = List(6) { null },
            myStarterIndex = null,
            enemyStarterIndex = null,
            inferences = emptyList(),
            leadSuggestion = null,
            speedLine = null,
            error = null,
        )
    }

    /** 清除错误提示。 */
    fun clearError() {
        _uiState.value = _uiState.value.copy(error = null)
    }

    /** 启动悬浮球服务（契约注入 app 壳 FloatingBallService，battle-ui 不依赖具体实现）。 */
    fun startFloatingBall(context: android.content.Context) {
        floatingBallController.start(context)
    }

    /**
     * 启动悬浮球服务并传入战斗预选数据（2026-08-26 · 悬浮对战链路串联）。
     *
     * 将 BattleAssistantScreen 中已选的我方队伍、双方首发索引、敌方阵容打包为 Bundle，
     * 经 [FloatingBallController.startWithBattleData] 传递给 FloatingBallService，
     * 供识别完成后增强 LineupSelectionPanel 载荷（预选队伍匹配 + 首发高亮）。
     *
     * 调用前置条件：[canStartBattle] 为 true（双方首发已选定）。
     */
    fun startFloatingBallWithData(context: android.content.Context) {
        val state = _uiState.value
        val team = state.myTeam ?: return
        val myStarter = state.myStarterIndex ?: return
        val enemyStarter = state.enemyStarterIndex ?: return

        // 构建敌方阵容 JSON（[{name,form}]，最多 6 个非空精灵）
        val enemyPetsArray = org.json.JSONArray().apply {
            state.enemyPets.filterNotNull().forEach { pet ->
                put(org.json.JSONObject().apply {
                    put("name", pet.petName)
                    put("form", pet.formName)
                })
            }
        }

        val extras = android.os.Bundle().apply {
            putString(FloatingBallController.EXTRA_TEAM_ID, team.id)
            putInt(FloatingBallController.EXTRA_MY_STARTER_INDEX, myStarter)
            putInt(FloatingBallController.EXTRA_ENEMY_STARTER_INDEX, enemyStarter)
            putString(FloatingBallController.EXTRA_ENEMY_PETS_JSON, enemyPetsArray.toString())
        }
        floatingBallController.startWithBattleData(context, extras)
    }
}
