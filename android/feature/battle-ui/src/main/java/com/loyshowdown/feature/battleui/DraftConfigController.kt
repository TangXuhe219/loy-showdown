package com.loyshowdown.feature.battleui

import com.loyshowdown.core.data.model.BallType
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill

/**
 * 反制配置卡控制面（2026-10-15 抽取）：[DraftBattleScreen.PetConfigCard] 消费的
 * 配置操作最小接口——选秀 PvE（[DraftBattleViewModel]）与 3v3 真人征召
 * （[DraftLiveViewModel]）两套 VM 同构实现，配置卡一份实现两处复用（L2-011）。
 */
interface DraftConfigController {
    /** 当前形态对象（config.formUid → PetForm；防御性回落盲选形态）。 */
    fun formOfUid(formUid: String): PetForm?

    /** 家族非首领形态列表（形态切换下拉候选）。 */
    fun normalFormsOf(picked: PetForm): List<PetForm>

    /** 形态可学技能池（技能选择面板数据源）。 */
    suspend fun skillPoolFor(formUid: String): List<Skill>

    /** 切换形态（家族锁定；切换清空已选技能）。 */
    fun changeForm(index: Int, formUid: String)

    /** 「按常见配装一键填入」（wiki 口径）。 */
    fun applyCommonBuild(index: Int)

    /** 单只配置不可变更新。 */
    fun updateConfig(index: Int, transform: (DraftBattleViewModel.DraftPetConfig) -> DraftBattleViewModel.DraftPetConfig)

    /** 个体值维开关（最多 3 项）。 */
    fun toggleIv(index: Int, ivKey: String)

    /** 技能开关（最多 4 个）。 */
    fun toggleSkill(index: Int, skillId: Int)

    /** 咕噜球（None = 未指定 → 存 null）。 */
    fun updateBallType(index: Int, ball: BallType)
}

/**
 * [DraftBattleViewModel] → [DraftConfigController] 适配器（零侵入接既有 VM：
 * 不给 VM 逐方法加 override）。调用方以 `remember(vm) { vm.asDraftConfigController() }`
 * 持有，避免每次重组新建对象。
 */
fun DraftBattleViewModel.asDraftConfigController(): DraftConfigController {
    val vm = this
    return object : DraftConfigController {
        override fun formOfUid(formUid: String): PetForm? = vm.formOfUid(formUid)
        override fun normalFormsOf(picked: PetForm): List<PetForm> = vm.normalFormsOf(picked)
        override suspend fun skillPoolFor(formUid: String): List<Skill> = vm.skillPoolFor(formUid)
        override fun changeForm(index: Int, formUid: String) = vm.changeForm(index, formUid)
        override fun applyCommonBuild(index: Int) = vm.applyCommonBuild(index)
        override fun updateConfig(
            index: Int,
            transform: (DraftBattleViewModel.DraftPetConfig) -> DraftBattleViewModel.DraftPetConfig,
        ) = vm.updateConfig(index, transform)
        override fun toggleIv(index: Int, ivKey: String) = vm.toggleIv(index, ivKey)
        override fun toggleSkill(index: Int, skillId: Int) = vm.toggleSkill(index, skillId)
        override fun updateBallType(index: Int, ball: BallType) = vm.updateBallType(index, ball)
    }
}
