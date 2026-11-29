package com.loyshowdown.feature.battleui

import android.content.Context
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.BloodlineSemantics
import com.loyshowdown.core.data.model.DecodedPetInfo
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.ResonanceMagics
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.online.SkillMechanicJson
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.TeamSlot
import com.loyshowdown.core.data.constants.GameConstants
import com.loyshowdown.core.data.model.bloodIdToBloodlineName
import com.loyshowdown.core.data.model.decodeLineupCode
import com.loyshowdown.core.data.model.encodeLineupCode
import com.loyshowdown.core.data.model.natureIdToModifier
import com.loyshowdown.core.data.model.natureIdToName
import com.loyshowdown.core.data.repository.BattleHistoryRepository
import com.loyshowdown.core.data.repository.BattleUploadRepository
import com.loyshowdown.core.data.repository.BugReportRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.data.repository.TeamRepository
import com.loyshowdown.core.data.service.MappingDetector
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import uniffi.loy_showdown_ffi.FfiIndividualValues
import uniffi.loy_showdown_ffi.FfiPetBaseStats
import uniffi.loy_showdown_ffi.battleEnd
import uniffi.loy_showdown_ffi.battleStart
import uniffi.loy_showdown_ffi.battleStepBoth
import uniffi.loy_showdown_ffi.calculatePetStats

/** 技能可学方法白名单（P1-8 · 对齐参考端 skill_pool_loader：只载 base/level_up/stone/skill_stone，
 *  排除 bloodline/legend 血脉与传说技能；数据源 pet_form_skills.learn_method）。 */
private val DEBUG_BATTLE_SKILL_METHODS: Set<String> = setOf("base", "level_up", "stone", "skill_stone")

/**
 * Team 槽位 → JSON（P1-3 上局阵容固化）。
 *
 * 实际实现效果：只序列化左右互搏需要的字段（petFormId / 技能 id / 性格 / 血脉 / 随机槽位 /
 * 共鸣魔法道具），不含 IV / 咕噜球 / canonicalJson（互搏局个体值恒满 60、不落球），
 * 保证「loadTeam 时固化 → saveLastBattle 持久化 → 队伍删除/改名后 teamFromSlotsJson 重建」无损。
 */
private fun teamSlotsToJson(team: Team): String {
    val slots = JSONArray()
    for (slot in team.slots) {
        val o = JSONObject()
        slot.petFormId?.let { o.put("pet", it) }
        if (slot.slotType != "normal") o.put("slotType", slot.slotType)
        slot.randomType?.let { o.put("randomType", it) }
        if (slot.skills.isNotEmpty()) o.put("skills", JSONArray(slot.skills.filter { it > 0 }))
        slot.nature?.let { o.put("nature", it) }
        slot.bloodline?.let { o.put("bloodline", it) }
        slots.put(o)
    }
    val root = JSONObject().put("slots", slots)
    team.resonanceMagicItemId?.let { root.put("magic", it) }
    return root.toString()
}

/** 槽位 JSON → Team（teamSlotsToJson 逆操作；解析失败返回 null，调用方回退本地队伍匹配）。 */
private fun teamFromSlotsJson(json: String?, name: String): Team? {
    if (json == null) return null
    return try {
        val root = JSONObject(json)
        val arr = root.optJSONArray("slots")
        val slotList = if (arr == null) {
            emptyList()
        } else {
            (0 until arr.length()).map { i ->
                val o = arr.getJSONObject(i)
                val skills = o.optJSONArray("skills")?.let { ja ->
                    (0 until ja.length()).mapNotNull { j -> ja.optInt(j).takeIf { it > 0 } }
                } ?: emptyList()
                TeamSlot(
                    petFormId = if (o.isNull("pet")) null else o.optString("pet"),
                    skills = skills,
                    nature = if (o.isNull("nature")) null else o.optString("nature"),
                    bloodline = if (o.isNull("bloodline")) null else o.optString("bloodline"),
                    slotType = o.optString("slotType", "normal"),
                    randomType = if (o.isNull("randomType")) null else o.optString("randomType"),
                )
            }
        }
        Team(
            name = name,
            slots = slotList,
            resonanceMagicItemId = if (root.isNull("magic")) null else root.optInt("magic", -1).takeIf { it >= 0 },
        )
    } catch (e: Exception) {
        Log.w("LoyShowdown", "[DebugBattleViewModel] 上局阵容 JSON 解析失败: $e")
        null
    }
}

/**
 * 左右互搏 ViewModel —— 对齐 Flutter DebugBattlePage（本地互搏调试）。
 *
 * 实际实现效果（2026-08-22 重写，从「选精灵 + AI 自动对战」改为
 * 「选 2 支队伍 + 手动替双方操作」；2026-08-25 起逐步对齐 Flutter DebugBattlePage 全量，
 * 2026-09-03 行源修正——历史注释误标 Web SelfCombatPage；本域为 A 类未复刻，
 * 基准来源 = Flutter `debug_battle_page.dart` 形态下限（2026-09-16 更正：原注释引用的「验收基准唯一」
 * 口径已废止，基准归属以 `docs/基准与溯源注册表_v1.md` 为准）：
 * - 阶段机：SETUP（队伍1/队伍2 从本地队伍列表载入 6 槽）→
 *   SELECT_STARTER（双方各选 1 只首发）→ BATTLE（双栏手动操作：
 *   每栏选技能/换人，点「执行回合」结算一次）→ FINISHED。
 * - 引擎：Rust battle-core。新增 FFI `battleStepBoth(action0, action1)`
 *   （core/ffi battle_session::step_both）：两侧动作均手动解析，
 *   不做 AI 决策（对齐 Flutter 双栏手动操作语义）。
 * - 2026-08-25 补齐（对齐 Flutter debug_battle_page；历史注释误标 Web，2026-09-03 行源修正）：
 *   - 快照历史回放（每次 step 返回 JSON 入栈，ReplayBar 步进/自动播放）
 *   - 明暗分支技能选择（快照 skills[].is_choice_skill/描述（ADR-371 含特性授予），skill_choice 参数）
 *   - 夺目技能重选暂停-恢复（FFI pending_skill_reselect + rechoose_skill 恢复指令）
 *   - 主场方选择（battleStart 快照 home_side_idx）
 *   - 快速填充 / 重演上局（SharedPreferences 保存上局队伍与快照）
 *   - 对局记录保存（BattleHistoryRepository）+ ADR-027 上传（BattleUploadRepository）
 *   - 导出调试信息（剪贴板）/ Bug 上报（真实提交，P0-4/P1-1 已落地）
 *   - 2026-09-03 下线「AI 军师（队伍1）」：参考端 DebugBattle 为纯手动双方无任何 AI
 *     （该功能移植自 Web，用户裁断 10.6 不多不少 → 移除）
 *
 * ✅ 符合 L1-013（统一经 Rust Core 接口）、L2-017（FFI 放 Dispatchers.IO）
 */
@HiltViewModel
class DebugBattleViewModel @Inject constructor(
    private val petRepository: PetRepository,
    private val teamRepository: TeamRepository,
    /** B3：首领形态/技能池单点解析（与 AI 对战同源投影，L1-016 禁双口径）。 */
    private val battleTeamSpecBuilder: com.loyshowdown.core.data.repository.BattleTeamSpecBuilder,
    private val bugReportRepository: BugReportRepository,
    /** P2-11 阵容码导入未知映射检测/上报（core.data.service，服务端 /api/mapping/report）。 */
    private val mappingDetector: MappingDetector,
    /** ADR-296：左右互搏对局落本地历史（Web SelfCombat 同口径 `manual_record`；落库后自动同步云端）。 */
    private val battleHistoryRepository: BattleHistoryRepository,
    @ApplicationContext private val context: Context,
) : ViewModel() {

    companion object {
        private const val TAG = "DebugBattleViewModel"
        /** 上局快照 SharedPreferences 键（快速填充 / 重演上局）。 */
        private const val PREFS_LAST_BATTLE = "debug_battle_last"
        private const val KEY_LAST_TEAM0 = "last_team0"
        private const val KEY_LAST_TEAM1 = "last_team1"
        private const val KEY_LAST_TURNS = "last_turns"
        private const val KEY_LAST_HOME = "last_home_side"
        private const val KEY_LAST_SNAPSHOTS = "last_snapshots"
        /** P1-3 上局队伍本地 ID（Team.id；阵容码导入侧为 code_* 伪 ID，null=旧数据未关联）。 */
        private const val KEY_LAST_TEAM0_ID = "last_team0_id"
        private const val KEY_LAST_TEAM1_ID = "last_team1_id"
        /** P1-3 上局阵容槽位 JSON（loadTeam 时固化；队伍删除/改名后可无损重建，对齐 Flutter 内嵌 teamSpec）。 */
        private const val KEY_LAST_TEAM0_SLOTS = "last_team0_slots"
        private const val KEY_LAST_TEAM1_SLOTS = "last_team1_slots"
        /** 阵容码导入侧队伍的伪 ID 前缀（非本地已保存队伍，快速填充按参考端分支提示）。 */
        private const val CODE_IMPORT_PREFIX = "code_"
        /** 快照序列 JSON 分隔符（SOH 控制符，JSON 序列化不会产生）。 */
        private const val LAST_SNAP_SEP = "\u0001"
        /** UI 偏好 SharedPreferences（P2-6 六维折叠等跨会话 UI 状态）。 */
        private const val PREFS_UI = "debug_battle_ui"
        /** 六维数值对比折叠键（默认展开=false）。 */
        private const val KEY_UI_STATS_COLLAPSED = "ui_stats_collapsed"

        /**
         * 战斗助手「本地推演」跳转快照（内存单例，同进程传递；Android 本地推演链路，
         * 非 Flutter DebugBattle 元素——参考端战斗助手无「推演成互搏手动局」入口）。
         * BattleAssistantScreen 构造后写入，DebugBattle 初始化时消费并清空。
         */
        @Volatile
        var pendingAssistantLaunch: AssistantLaunchData? = null
    }

    /** 战斗助手推演开局数据（Android 本地推演链路：直接读快照进双方手动对局；非 Flutter DebugBattle 元素）。 */
    data class AssistantLaunchData(
        /** 我方队伍（含 6 槽 + 共鸣）。 */
        val myTeam: Team,
        /** 敌方 6 槽精灵（null = 空槽）。 */
        val enemyPets: List<PetForm?>,
        /** 我方首发下标。 */
        val myStarter: Int,
        /** 敌方首发下标。 */
        val enemyStarter: Int,
        /** 主场方（默认 0）。 */
        val homeSideIdx: Int = 0,
    )

    /** 走查阶段（对齐 Flutter DebugBattlePhase：setup → selectStarter → battle → finished）。 */
    enum class Phase { SETUP, SELECT_STARTER, BATTLE, FINISHED }

    /** 对战中每侧的精灵（含技能 + 运行时状态）。 */
    data class SidePet(
        val pet: PetForm,
        val skills: List<Skill>,
        // ── 运行时状态（battleStart/battleStepBoth 回合 JSON 同步）──
        val currentHp: Int = 0,
        val maxHp: Int = 0,
        // 能量默认 0/0 哨兵（引擎侧按特性初始化 energy/energy_cap；
        // battleStart/battleStepBoth 快照同步后才有真实值，Screen 以 energyCap > 0 防御空态）。
        val energy: Int = 0,
        val energyCap: Int = 0,
        val fainted: Boolean = false,
        /** 状态效果列表（Rust state_to_json pet.status_effects，2026-08-24 FFI 补全）。 */
        val statusEffects: List<StatusEffectUi> = emptyList(),
        /** 增益减益列表（Rust pet.stat_buffs）。 */
        val statBuffs: List<StatBuffUi> = emptyList(),
        /** 特性增益（特性名 → 层数，Rust pet.trait_buffs）。 */
        val traitBuffs: Map<String, Int> = emptyMap(),
        /**
         * 特性增益展示文本（特性名 → 「物攻+100%」等规范写法，Rust pet.trait_buff_labels；
         * 未覆盖的键缺省 → chips 回退「名称×层数」）。
         */
        val traitBuffLabels: Map<String, String> = emptyMap(),
        /** 六维（Rust pet.stats）。 */
        val stats: PetStatsUi? = null,
        /** 特性名（Rust spec.trait_name）。 */
        val traitName: String? = null,
        /** 本回合是否触发过特性（Rust pet.trait_triggered_this_turn；引擎埋点 P1-2b 已镜像
         * 22/24 处 hook 标记，burn_tick/on_after_damage_taken 只读查询型 hook 残留未标 → P1-22）。 */
        val traitTriggeredThisTurn: Boolean = false,
        /** 被动数值标签（Rust pet.trait_passive_label；坦德无厌「物攻+120%」等被动查询特性，仅当前出战精灵有值）。 */
        val traitPassiveLabel: String? = null,
        /** 萌化层数（Rust pet.moe_stacks）。 */
        val moeStacks: Int = 0,
        /** 先制修正（Rust pet.priority_delta）。 */
        val priorityDelta: Int = 0,
        /** B3：是否已首领化（Rust pet.is_leader_transformed；共鸣暂停横幅按真值分叉文案）。 */
        val isLeaderTransformed: Boolean = false,
        /**
         * 技能覆写（Rust pet.skill_overrides，P0-2 效果总览 9 源：能耗/威力/连击永久变化；
         * 非平凡覆写才有条目）。效果总览按 runtimeSkills 聚合 uniform 非零值展示。
         */
        val skillOverrides: List<SkillOverrideUi> = emptyList(),
        /** 下次技能能耗修正（Rust pet.next_skill_cost_delta，null=无）。 */
        val nextSkillCostDelta: Int? = null,
        /** 下次攻击能耗修正（Rust pet.next_attack_cost_delta，null=无）。 */
        val nextAttackCostDelta: Int? = null,
        /** 下次攻击威力加成（Rust pet.next_attack_power_flat_bonus，null=无）。 */
        val nextAttackPowerBonus: Int? = null,
        /** 命格中文名（来源 TeamSlot.bloodline，快照透传语义用）。 */
        val bloodline: String? = null,
        /**
         * 性格名（中文三段式「固执 物攻+ 魔攻-」；来源 TeamSlot.nature / 阵容码导入）。
         * 开局快照六维展开用（P1-14：对齐参考端「性格生效、个体值恒满个体 60」语义）。
         */
        val nature: String? = null,
        /** 命格类型（"type" / "leader"，Rust pet.bloodline_type，运行时同步展示）。 */
        val bloodlineType: String? = null,
        /** 命格属性元素（系别血脉才有值，Rust pet.bloodline_element）。 */
        val bloodlineElement: String? = null,
        /**
         * 引擎技能列表（Rust state_to_json pet.skills[]，含首领化授予的 extra_skills，
         * 技能索引 4~6 可被夺目重选/明暗分支选择引用；null = 尚未同步引擎快照）。
         */
        val engineSkills: List<EngineSkillUi>? = null,
    )

    /**
     * 引擎技能 UI 表示（Rust state_to_json pet.skills[]）。
     *
     * 明暗分支（ADR-371：判定与描述均随快照下发，不再按名调 FFI——那查不到
     * 「特性授予」场景，如长久保存制法给聚能加暗分支偷能）：
     * - [isChoiceSkill] 是否明暗分支（快照 is_choice_skill = 固有**或授予**）；
     * - [choiceLightDescription]/[choiceDarkDescription] 明/暗分支描述（快照
     *   light/dark_description；null = 无文案，弹窗走通用兜底）。
     */
    data class EngineSkillUi(
        val name: String,
        val power: Int,
        val energyCost: Int,
        /** B3：引擎实际能耗（特性减能/覆写/印记后；Rust pet.skills[].effective_cost，缺省回退基础能耗）。 */
        val effectiveCost: Int,
        val isChoiceSkill: Boolean = false,
        val choiceLightDescription: String? = null,
        val choiceDarkDescription: String? = null,
    )

    /** 技能覆写 UI 表示（Rust state_to_json pet.skill_overrides[]，P0-2 效果总览）。 */
    data class SkillOverrideUi(
        /** 被覆写技能名。 */
        val skillName: String,
        /** 能耗永久变化量（正=增，负=减）。 */
        val costDelta: Int,
        /** 威力永久变化量。 */
        val powerDelta: Int,
        /** 连击次数变化量。 */
        val hitCountDelta: Int,
    )

    /** 状态效果 UI 表示（Rust state_to_json pet.status_effects[]）。 */
    data class StatusEffectUi(
        /** 状态类型：poison / burn / freeze / parasite / stun / paralysis。 */
        val statusType: String,
        /** 层数。 */
        val stacks: Int,
    )

    /** 增益减益 UI 表示（Rust state_to_json pet.stat_buffs[]）。 */
    data class StatBuffUi(
        /** 显示标签（如「攻击上升」「物防下降」「特性·蓄电」「常驻·机械变式」）。 */
        val label: String,
        /** 层数。 */
        val stacks: Int,
        /** 极性：buff / debuff / other。 */
        val kind: String,
        /** 是否永久（来源 permanent_buffs/permanent_debuffs，Rust snapshot 2026-09-02 新增）。 */
        val permanent: Boolean = false,
        /** 正负极性（按 key 类型推断；Negative→负，其余正/中性）。P0-2 效果总览着色用。 */
        val positive: Boolean = true,
        /**
         * 展示文本（「物攻+100%」等规范写法，2026-09-21 新增；Rust `display`）。
         * 引擎按每层 ±10%（属性）/ ±10（速度·威力）换算，客户端禁止自行换算（L1-018）。
         * 缺省 null → 回退「label + stacks」自组装。
         */
        val display: String? = null,
    )

    /** 队伍级印记（Rust state_to_json side.pos_mark/neg_mark/extra_*，2026-09-02 P0-2 解析）。 */
    data class MarkUi(
        /** 印记英文标识（wet/dragon/charge/wind/electric/photo/attack/sprout/slow/spirit/meteor/poison/thorn/electric_induction/dark_surge）。 */
        val type: String,
        /** 层数。 */
        val stacks: Int,
        /** 正负（pos_mark/extra_pos_marks → true；neg 侧 → false）。 */
        val isPositive: Boolean,
    )

    /** 六维属性（Rust state_to_json pet.stats）。 */
    data class PetStatsUi(
        val hp: Int,
        val attack: Int,
        val magicAttack: Int,
        val defense: Int,
        val magicDefense: Int,
        val speed: Int,
    )

    /** 强制换人暂停信息（Rust state_to_json 顶层 pending_switch，choice=null 表示等待玩家选择）。 */
    data class PendingSwitchInfo(
        /** 可选精灵索引列表（存活且非当前出战，complete_switch 的 pet_index 取自此列表）。 */
        val aliveIndices: List<Int>,
        /** 是否为阵亡换人。 */
        val isFaint: Boolean,
    )

    /** 进化方向暂停信息（Rust state_to_json 顶层 pending_evolution_direction，choice=null 表示等待玩家选择）。 */
    data class PendingEvolutionInfo(
        /** 需要选择进化方向的精灵 ID。 */
        val petId: String,
        /** 进化方向名（形态名数组；Rust 未输出 directions 时为空，UI 用 pet_name+下标兜底）。 */
        val directions: List<String>,
    )

    /** 夺目技能重选暂停信息（Rust state_to_json 顶层 pending_skill_reselect，2026-08-25 FFI 补全）。 */
    data class PendingSkillReselectInfo(
        /** 需要重选的一方（0=队伍1 / 1=队伍2）。 */
        val sideIdx: Int,
        /** 当前出战精灵名。 */
        val petName: String,
        /** 首领化授予的额外技能名（技能索引 4~6，对齐 WASM pending extra_skills）。 */
        val extraSkills: List<String>,
    )

    /** 一侧的完整状态（队伍 + 当前操作选择）。 */
    data class SideState(
        val teamName: String = "",
        val pets: List<SidePet> = emptyList(),
        /** 当前在场精灵下标（首发/阵亡换人由引擎自动更新，UI 以引擎 JSON current_idx 为准）。 */
        val currentIndex: Int = 0,
        /** 首发下标（SELECT_STARTER 阶段选定；P2-4「重置对局直接重开」回用首发）。 */
        val starterIndex: Int = 0,
        /** 队伍级印记（主印记 pos_mark/neg_mark + 共存 extra_*，Rust state_to_json，P0-2 效果总览）。 */
        val marks: List<MarkUi> = emptyList(),
        /** 已选技能下标（null = 未选）。 */
        val pendingSkillIndex: Int? = null,
        /** 已选换人目标下标（null = 未选；与技能互斥）。 */
        val pendingSwitchIndex: Int? = null,
        /** 明暗分支选择（"light" / "dark"；E8，仅所选技能 isChoiceSkill 时使用，null = 未选）。 */
        val pendingSkillChoice: String? = null,
        /** 是否已 armed 共鸣魔法（对齐 Flutter 共鸣开关：执行回合时 use_resonance=true）。 */
        val pendingUseResonance: Boolean = false,
        /** 生命格（引擎 lives）。 */
        val lives: Int = 0,
        /**
         * 队伍共鸣魔法名（Rust state_to_json side.resonance_magic_name，2026-08-24 起由
         * FFI 输出 + syncSideState 同步；快照透传共鸣名后即有值）。
         */
        val resonanceMagicName: String? = null,
        /** 共鸣剩余次数（Rust side.resonance_uses_left；-1 = 旧 .so 未输出，见 [canUseResonance]）。 */
        val resonanceUsesLeft: Int = -1,
        /** 共鸣冷却剩余回合（Rust side.resonance_cooldown）。 */
        val resonanceCooldown: Int = 0,
        /** 共鸣魔法道具 ID（来源 Team.resonanceMagicItemId，快照透传用）。 */
        val resonanceMagicItemId: Int? = null,
        /** 来源队伍本地 ID（Team.id；阵容码导入侧为 code_* 伪 ID，null = 未关联本地队伍）。P1-3 上局恢复用。 */
        val teamId: String? = null,
        /** loadTeam 时固化的槽位 JSON（P1-3：上局记录持久化，本地队伍删除/改名后可按此无损重建阵容）。 */
        val teamSlotsJson: String? = null,
        /** 强制换人暂停（choice=null 等待玩家选择；null = 无暂停）。 */
        val pendingSwitch: PendingSwitchInfo? = null,
        /** 进化方向暂停（choice=null 等待玩家选择；null = 无暂停）。 */
        val pendingEvolution: PendingEvolutionInfo? = null,
        /** 夺目技能重选暂停（Rust pending_skill_reselect；null = 无暂停）。 */
        val pendingSkillReselect: PendingSkillReselectInfo? = null,
        /**
         * P2-5 夺目技能重选已选引擎技能下标（pendingSkillReselect != null 时有效；
         * 「执行回合」按此提交 rechoose_skill，null = 未选（提交时兜底引擎技能 0））。
         */
        val pendingReselectSkillIndex: Int? = null,
    )

    /** UI 状态。 */
    data class UiState(
        val phase: Phase = Phase.SETUP,
        val availablePets: List<PetForm> = emptyList(),
        val savedTeams: List<Team> = emptyList(),
        val team1: SideState = SideState(),
        val team2: SideState = SideState(),
        val turnCount: Int = 0,
        val logLines: List<String> = emptyList(),
        val battleFinished: Boolean = false,
        val winner: Int? = null,
        /** 当前天气（Rust state_to_json 顶层 weather；null/none = 无天气）。 */
        val weather: String? = null,
        /** 天气持续回合数。 */
        val weatherTurns: Int = 0,
        /** 主场方索引（null = 无主场；SETUP 用户可先选，battleStart 时写入快照）。 */
        val homeSideIdx: Int? = null,
        val loading: Boolean = false,
        val error: String? = null,
        // ── 2026-08-25 回放 / 上局（对齐 Flutter debug_battle_page；军师已于 2026-09-03 下线）──
        /** 快照历史（每次 battleStart/battleStepBoth 返回的完整 JSON，含 log；回放驱动源）。 */
        val snapshots: List<String> = emptyList(),
        /** 是否处于回放模式（历史快照遍历，退出后回到最新）。 */
        val replayMode: Boolean = false,
        /** 回放显示索引（0..snapshots.lastIndex；null = 显示最新）。 */
        val replayIndex: Int = 0,
        /** 回放自动播放中。 */
        val isAutoReplaying: Boolean = false,
        /** 回放速度（0.5 / 1 / 2）。 */
        val replaySpeed: Double = 1.0,
        /** 上局可用（快速填充 / 重演上局；SETUP 展示按钮）。 */
        val hasLastBattle: Boolean = false,
        /** 上局总回合数（重演按钮文案）。 */
        val lastBattleTurns: Int? = null,
        /** 上局快照可回放（快照数 > 1 → 重演进入只读回放）。 */
        val lastBattleReplayable: Boolean = false,
        /**
         * 共鸣魔法后暂停标志（对齐 Flutter isAwaitingResonancePause）：
         * 本回合共鸣 toggle 确认执行后引擎在 2.1 共鸣效果生效处暂停
         * （pause_after_resonance=true），UI 显示暂停横幅并允许玩家重选技能，
         * 再次点「执行回合」从 switchPhase 恢复完成整回合。
         */
        val resonancePause: Boolean = false,
        /**
         * 回合报告列表（P0-1 结构化渲染，对齐 Flutter turnReports 语义）：
         * 每回合包含引擎结构化事件行（events）与原文日志（logs）。
         * 由 runStepBoth 增量构建（本回合新增 events/logs），回放从快照重建。
         */
        val turnReports: List<TurnReportUi> = emptyList(),
        /**
         * P1-1 结算行多选（对齐 Flutter debug_battle_page _selectedLineKeys/_isSelectMode）：
         * key = "回合{turn}:{rowIndex}"，rowIndex 为该回合平铺展示行序号
         * （顺序与 UI 渲染一致：结构化事件行 → 引擎日志行 → 状态变化 diff 行）。
         * 长按某行进入选择模式；导出选中内容成功 / 选中清空 / 重置对局时复位。
         */
        val selectedLineKeys: Set<String> = emptySet(),
        /** 是否处于结算行选择模式（长按某行后进入；清空/导出/重置退出）。 */
        val lineSelectMode: Boolean = false,
        /** P2-6 六维数值对比折叠（对齐 Flutter debugBattleUiPrefs，跨会话持久化；默认展开）。 */
        val statsCollapsed: Boolean = false,
    ) {
        /** B3：任一精灵已首领化（共鸣暂停横幅按真值分叉文案，进化失败不再谎报「已完成」）。 */
        val leaderTransformed: Boolean
            get() = team1.pets.any { it.isLeaderTransformed } || team2.pets.any { it.isLeaderTransformed }
    }

    /** 回合报告（P0-1 · 对齐 Flutter TurnReport：events + logs + 状态变化 diff）。 */
    data class TurnReportUi(
        val turn: Int,
        /** 结构化事件行（events 增量 → 类型化行，含阶段头分组）。 */
        val eventLines: List<ReportEventLineUi>,
        /** 回合前后快照 diff 行（── 状态变化 ──，对齐 Flutter _formatSnapshotDiff）。 */
        val snapshotLines: List<ReportEventLineUi>,
        /** 本回合原文日志（引擎 log 增量，调试参考；与事件分开计数）。 */
        val logLines: List<String>,
    )

    /** 结构化事件行（对齐 Flutter FormattedLine：type/text/isWarning/indent）。 */
    data class ReportEventLineUi(
        /** 事件类型（phase/damage/faint/switch/resonance/status/…，UI 按此着色）。 */
        val kind: String,
        val text: String,
        val isWarning: Boolean = false,
        val indent: Int = 0,
    )

    /** 导出结果（P1-1）：[text] 剪贴板内容；[hadSelection] 是否「有选中行」导出（UI 据此选文案并清空选中）。 */
    data class DebugExportResult(
        val text: String,
        val hadSelection: Boolean,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    // ── Bug 上报状态机（对齐 Flutter bugReportProvider：Idle→Submitting→Success/Error）──

    /** Bug 上报弹窗状态。 */
    sealed interface BugReportUi {
        data object Idle : BugReportUi
        data object Submitting : BugReportUi
        data class Success(val message: String) : BugReportUi
        data class Error(val message: String) : BugReportUi
    }

    private val _bugReportUi = MutableStateFlow<BugReportUi>(BugReportUi.Idle)
    val bugReportUi: StateFlow<BugReportUi> = _bugReportUi.asStateFlow()

    /** 对局中点击「汇报 Bug」的累积时间戳（提交时随包发送，帮助定位时刻）。 */
    private val _bugClickTimestamps = mutableListOf<Long>()

    /** 记录一次点击「汇报 Bug」入口（对局中仅标记，结束对局后可提交）。 */
    fun recordBugClick() {
        _bugClickTimestamps.add(System.currentTimeMillis())
    }

    /** P2-9 清空已累积的点击标记（对齐 Flutter finished 弹窗前 provider.reset()：只保留最后一次标记）。 */
    fun resetBugMarkers() {
        _bugClickTimestamps.clear()
    }

    /** 提交 Bug 报告（真实 POST /bug-reports，requireAuth；对齐 Flutter submit）。 */
    fun submitBugReport(category: String, description: String) {
        val cur = _bugReportUi.value
        if (cur is BugReportUi.Submitting) return
        val desc = description.trim()
        if (desc.isEmpty()) {
            _bugReportUi.value = BugReportUi.Error("请填写问题描述")
            return
        }
        viewModelScope.launch {
            _bugReportUi.value = BugReportUi.Submitting
            // P2-10 载荷对齐参考端 BugReportSubmitRequest：room_id='debug-battle'、
            // match_id 为空、category=apiValue、click_timestamps；turn_logs 参考端不传（null）。
            val clickTimestampsJson = if (_bugClickTimestamps.isNotEmpty()) {
                JSONArray(_bugClickTimestamps).toString()
            } else {
                null
            }
            runCatching {
                bugReportRepository.submit(
                    description = desc,
                    category = category,
                    clickTimestampsJson = clickTimestampsJson,
                    roomId = "debug-battle",
                )
            }.onSuccess {
                _bugClickTimestamps.clear()
                _bugReportUi.value = BugReportUi.Success("已提交，会尽快定位问题，感谢您的反馈")
            }.onFailure {
                Log.w("LoyShowdown", "[$TAG.submitBugReport] ${it.message}", it)
                _bugReportUi.value = BugReportUi.Error(it.message ?: "提交失败，请重试")
            }
        }
    }

    /** 重置 Bug 上报状态（弹窗关闭后调用，准备下一次上报）。 */
    fun resetBugReport() {
        _bugReportUi.value = BugReportUi.Idle
    }

    /** 共鸣 toggle 开启后的一次性「共鸣后暂停」请求（下一次 executeTurn 消费并复位；
     *  对齐 Flutter 共鸣确认后置 pauseAfterResonance=true 的语义）。 */
    private var _resonancePauseRequest: Boolean = false

    /** 开局开场白日志（startBattle 写入，与引擎 log 拼接成完整对局日志；resetBattle 清空）。 */
    private var introLines: List<String> = emptyList()

    /** ADR-296：本局左右互搏是否已落历史（防重复落库；startBattle/resetBattle 复位）。 */
    private var historySaved = false

    /** 初始化：确保 PetRepository / TeamRepository 就绪 + 读上局信息。 */
    suspend fun initialize() {
        petRepository.initialize()
        teamRepository.initialize()
        val pets = petRepository.getAllPets()
        val teams = teamRepository.loadAllTeams()
        val last = loadLastBattle()
        Log.d("LoyShowdown", "[$TAG.initialize] pets=${pets.size}, teams=${teams.size}")
        _uiState.value = _uiState.value.copy(
            availablePets = pets,
            savedTeams = teams,
            hasLastBattle = last != null,
            // P1-3：恢复上局按钮的回合数/可回放标记（跨进程重启后进入 SETUP 也显示「N 回合」）
            lastBattleTurns = last?.turnCount,
            lastBattleReplayable = last?.snapshots?.size?.let { it > 1 } ?: false,
            // P2-6：恢复六维折叠偏好（默认展开；读取失败保持默认）
            statsCollapsed = runCatching {
                context.getSharedPreferences(PREFS_UI, Context.MODE_PRIVATE)
                    .getBoolean(KEY_UI_STATS_COLLAPSED, false)
            }.getOrDefault(false),
        )
    }

    // ── 上局持久化（快速填充 / 重演上局；对齐 Flutter loadLastBattleRecord，SharedPreferences 存储）──

    /** 上局信息（队伍名 + 回合数 + 主场 + 快照序列 + P1-3 固化阵容）。 */
    data class LastBattle(
        val team0Name: String,
        val team1Name: String,
        val turnCount: Int,
        val homeSideIdx: Int?,
        val snapshots: List<String>,
        /** 队伍本地 ID（Team.id；阵容码导入侧为 code_* 伪 ID，null=旧数据）。P1-3 快速填充 ID 优先匹配。 */
        val team0Id: String? = null,
        val team1Id: String? = null,
        /** 上局阵容槽位 JSON（loadTeam 时固化；重演时本地队伍删除/改名也可无损重建，对齐 Flutter 内嵌 teamSpec）。 */
        val team0Slots: String? = null,
        val team1Slots: String? = null,
    )

    private fun loadLastBattle(): LastBattle? = try {
        val prefs = context.getSharedPreferences(PREFS_LAST_BATTLE, Context.MODE_PRIVATE)
        val t0 = prefs.getString(KEY_LAST_TEAM0, null) ?: return null
        val t1 = prefs.getString(KEY_LAST_TEAM1, null) ?: return null
        val snapshots = prefs.getString(KEY_LAST_SNAPSHOTS, null)
            ?.split(LAST_SNAP_SEP)
            ?.filter { it.isNotBlank() } ?: emptyList()
        LastBattle(
            team0Name = t0,
            team1Name = t1,
            turnCount = prefs.getInt(KEY_LAST_TURNS, 0),
            homeSideIdx = if (prefs.contains(KEY_LAST_HOME)) prefs.getInt(KEY_LAST_HOME, 0) else null,
            snapshots = snapshots,
            team0Id = prefs.getString(KEY_LAST_TEAM0_ID, null),
            team1Id = prefs.getString(KEY_LAST_TEAM1_ID, null),
            team0Slots = prefs.getString(KEY_LAST_TEAM0_SLOTS, null),
            team1Slots = prefs.getString(KEY_LAST_TEAM1_SLOTS, null),
        )
    } catch (e: Exception) {
        Log.w("LoyShowdown", "[$TAG.loadLastBattle] 解析失败: $e")
        null
    }

    private fun saveLastBattle(snapshots: List<String>, turnCount: Int, homeSideIdx: Int?) {
        val s = _uiState.value
        if (s.team1.teamName.isBlank() && s.team2.teamName.isBlank()) return
        try {
            val edit = context.getSharedPreferences(PREFS_LAST_BATTLE, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_LAST_TEAM0, s.team1.teamName)
                .putString(KEY_LAST_TEAM1, s.team2.teamName)
                .putInt(KEY_LAST_TURNS, turnCount)
            if (homeSideIdx != null) {
                edit.putInt(KEY_LAST_HOME, homeSideIdx)
            } else {
                edit.remove(KEY_LAST_HOME)
            }
            edit.putString(KEY_LAST_SNAPSHOTS, snapshots.joinToString(LAST_SNAP_SEP))
            // P1-3：固化队伍 ID 与阵容槽位（重演/快速填充不依赖本地队伍存活；旧数据缺省删键兼容）
            putStringOrRemove(edit, KEY_LAST_TEAM0_ID, s.team1.teamId)
            putStringOrRemove(edit, KEY_LAST_TEAM1_ID, s.team2.teamId)
            putStringOrRemove(edit, KEY_LAST_TEAM0_SLOTS, s.team1.teamSlotsJson)
            putStringOrRemove(edit, KEY_LAST_TEAM1_SLOTS, s.team2.teamSlotsJson)
            edit.apply()
        } catch (e: Exception) {
            Log.w("LoyShowdown", "[$TAG.saveLastBattle] 写入失败: $e")
        }
    }

    private fun putStringOrRemove(edit: android.content.SharedPreferences.Editor, key: String, value: String?) {
        if (value != null) edit.putString(key, value) else edit.remove(key)
    }

    /**
     * 快速填充（上局阵容配置；对齐 Flutter DebugBattleSetupPhase 快速填充按钮）。
     *
     * P1-3 修复：按「ID 优先、名称回退」匹配本地已保存队伍（改名/重装后 ID 仍命中）；
     * 未命中时返回参考端风格的分支提示文案（由 UI Toast 展示），不再静默跳过。
     * 返回 null = 无提示（至少一侧填充成功且无缺失）。
     */
    fun quickFill(): String? {
        val last = loadLastBattle() ?: return null
        val state = _uiState.value
        val t0 = matchSavedTeam(last.team0Id, last.team0Name)
        val t1 = matchSavedTeam(last.team1Id, last.team1Name)
        t0?.let { loadTeam(0, it) }
        t1?.let { loadTeam(1, it) }
        _uiState.value = _uiState.value.copy(
            homeSideIdx = last.homeSideIdx ?: state.homeSideIdx,
            error = null,
        )
        // 参考端 _onQuickFillTapped / _quickFillFromLastBattle 的分支反馈文案。
        val filled0 = t0 != null
        val filled1 = t1 != null
        val import0 = last.team0Id?.startsWith(CODE_IMPORT_PREFIX) == true
        val import1 = last.team1Id?.startsWith(CODE_IMPORT_PREFIX) == true
        return when {
            filled0 && filled1 -> null
            !filled0 && !filled1 && import0 && import1 ->
                "阵容码导入阵容不可快速填充，请先保存阵容"
            !filled0 && !filled1 && last.team0Id == null && last.team1Id == null ->
                "上局阵容未关联本地队伍，请通过「从已有阵容选择」录新一局以启用快速填充"
            !filled0 && !filled1 ->
                "上局双方阵容均已被删除，请手动选择"
            filled0 && !filled1 ->
                if (import1) "阵容码导入阵容不可快速填充，请先保存阵容"
                else "队伍2 上局阵容已被删除，请手动选择"
            !filled0 && filled1 ->
                if (import0) "阵容码导入阵容不可快速填充，请先保存阵容"
                else "队伍1 上局阵容已被删除，请手动选择"
            else -> null
        }
    }

    /** 在本地已保存队伍中匹配上局队伍：ID 优先（改名免疫），名称回退（旧记录兼容）。 */
    private fun matchSavedTeam(id: String?, name: String?): Team? {
        val saved = _uiState.value.savedTeams
        return saved.firstOrNull { id != null && it.id == id }
            ?: saved.firstOrNull { name != null && it.name == name }
    }

    /**
     * 重演上局（对齐 Flutter onReplayLastBattle：带上局阵容进入首发选择；有历史快照则进只读回放）。
     *
     * P1-3 修复：优先用上局固化的槽位 JSON 重建双方阵容（对齐 Flutter 从内嵌 teamSpec 重演，
     * 不依赖本地队伍存活/名称）；旧记录（无槽位 JSON）回退本地队伍按 ID/名称匹配。
     */
    fun replayLast() {
        val last = loadLastBattle() ?: return
        val state = _uiState.value
        val t0 = last.team0Slots?.let { teamFromSlotsJson(it, last.team0Name) }
            ?: matchSavedTeam(last.team0Id, last.team0Name)
        val t1 = last.team1Slots?.let { teamFromSlotsJson(it, last.team1Name) }
            ?: matchSavedTeam(last.team1Id, last.team1Name)
        if (t0 == null || t1 == null) {
            _uiState.value = state.copy(error = "上局阵容信息缺失，无法重演")
            return
        }
        viewModelScope.launch {
            // 只读回放不需要 Rust 会话（遍历历史快照）；清理可能残留的旧会话
            withContext(Dispatchers.IO) { battleEnd() }
            loadTeam(0, t0)
            loadTeam(1, t1)
            if (last.snapshots.size > 1) {
                // 直接进入只读回放（引擎会话已结束，仅遍历历史快照）
                // P0-1：历史快照重建结构化回合报告（回放面板复用同一渲染）。
                val reports = rebuildTurnReports(last.snapshots)
                _uiState.value = _uiState.value.copy(
                    phase = Phase.BATTLE,
                    snapshots = last.snapshots,
                    turnReports = reports,
                    replayMode = true,
                    replayIndex = last.snapshots.lastIndex,
                    homeSideIdx = last.homeSideIdx,
                    error = null,
                )
                applySnapshot(last.snapshots.last(), replay = true)
            } else {
                _uiState.value = _uiState.value.copy(
                    phase = Phase.SELECT_STARTER,
                    homeSideIdx = last.homeSideIdx ?: _uiState.value.homeSideIdx,
                    error = null,
                )
            }
        }
    }

    /** 从本地队伍载入一侧 6 槽（对齐 Flutter setup 从已有阵容选择）。 */
    fun loadTeam(side: Int, team: Team) {
        viewModelScope.launch {
            val state = _uiState.value
            val sidePetList = buildSidePets(team)
            val newSide = SideState(
                teamName = team.name,
                pets = sidePetList,
                resonanceMagicItemId = team.resonanceMagicItemId,
                // P1-3：固化来源 ID + 槽位 JSON（saveLastBattle 持久化；重演/快速填充不依赖本地队伍存活）
                teamId = team.id.ifBlank { null },
                teamSlotsJson = teamSlotsToJson(team),
            )
            _uiState.value = if (side == 0) state.copy(team1 = newSide) else state.copy(team2 = newSide)
            Log.d("LoyShowdown", "[$TAG.loadTeam] side=$side team=${team.name} 槽位数=${sidePetList.size}")
        }
    }

    // ── 阵容码导入/导出（对齐 Flutter DebugBattleSetupPhase 阵容码输入区；复用 core.data.model LineupCode 编解码）──

    /**
     * 导入阵容码到一侧（对齐 Flutter _importBothLineupCodes）：decodeLineupCode → 按 pokedexNo 匹配本地精灵
     * → 填充槽位（精灵/技能/血脉/性格/共鸣）。性格由 natureId → 中文三段式归一（供开局快照
     * 六维展开，P1-14）；个体值按参考端 DebugBattle 语义不进互搏局（初始化恒满个体 60）。
     * 失败（非法码/精灵缺失）返回 false 并置 error。
     */
    fun importLineupCode(side: Int, code: String): Boolean {
        val trimmed = code.trim()
        if (trimmed.isEmpty()) {
            _uiState.value = _uiState.value.copy(error = "阵容码为空")
            return false
        }
        val decoded = decodeLineupCode(trimmed)
        if (decoded == null) {
            _uiState.value = _uiState.value.copy(error = "阵容码解析失败，请检查后重试")
            return false
        }
        viewModelScope.launch {
            val pets = _uiState.value.availablePets
            val slots = decoded.pets.take(6).map { info ->
                // 随机精灵位（baseConfId=10000+unit_type 哨兵）：仅记录随机结构 + 指定属性
                if (info.isRandom) {
                    TeamSlot(slotType = "random", randomType = info.randomType)
                } else {
                    val pet = pets.firstOrNull { it.pokedexNo == info.baseConfId }
                    if (pet == null) {
                        Log.w("LoyShowdown", "[$TAG.importLineupCode] 精灵 baseConfId=${info.baseConfId} 本地未找到，跳过")
                        TeamSlot()
                    } else {
                        TeamSlot(
                            petFormId = pet.id,
                            skills = info.skillIds.filter { it > 0 },
                            nature = natureIdToModifier[info.natureId]?.let { (inc, dec) ->
                                // natureIdToModifier 的值为英文 stat key（attack/magicAttack…），须归一为
                                // 中文（物攻/魔攻…）再拼性格串，否则 Rust parse_nature_modifier / 队伍编辑器
                                // 无法解析（GameConstants.statKeyToZh，兼容存量脏数据原样返回）。
                                "${natureIdToName[info.natureId] ?: ""} ${GameConstants.statKeyToZh(inc)}+ ${GameConstants.statKeyToZh(dec)}-"
                            },
                            bloodline = bloodIdToBloodlineName(info.bloodId),
                        )
                    }
                }
            } + List(6 - decoded.pets.size.coerceAtMost(6)) { TeamSlot() }
            // P2-11：未知/错误映射检测 + 静默上报（对齐参考端 UnknownMappingReporter：匿名、
            // fire-and-forget 到 /api/mapping/report；失败静默不影响导入）。
            try {
                val detection = mappingDetector.detect(trimmed, decoded)
                detection.reports.forEach { mappingDetector.reportMapping(it) }
                if (detection.reports.isNotEmpty()) {
                    Log.i("LoyShowdown", "[$TAG.importLineupCode] 已上报未知/错误映射 ${detection.reports.size} 条")
                }
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[$TAG.importLineupCode] 未知映射检测/上报跳过: ${e.message}")
            }
            // 全未匹配提示（对齐 Flutter「队伍N阵容码解析成功但未匹配到任何精灵」warning）。
            val matchedCount = slots.count { it.petFormId != null || it.slotType == "random" }
            if (decoded.pets.isNotEmpty() && matchedCount == 0) {
                Log.w("LoyShowdown", "[$TAG.importLineupCode] 队伍${side + 1} 阵容码解析成功但未匹配到任何精灵")
                _uiState.value = _uiState.value.copy(error = "队伍${side + 1}阵容码解析成功但未匹配到任何精灵")
                return@launch
            }
            val team = Team(
                id = "$CODE_IMPORT_PREFIX${System.currentTimeMillis()}",
                name = "阵容码导入${side + 1}",
                slots = slots,
                resonanceMagicItemId = decoded.magicId,
            )
            loadTeam(side, team)
            _uiState.value = _uiState.value.copy(error = null)
        }
        return true
    }

    /**
     * 导出当前侧阵容码（对齐 Flutter exportLineupCodeFromTeamSpec；剪贴板由 UI 层复制）。
     * 空队伍返回 null。技能按本地 Skill.id 编码（与 TeamEdit 一致，round-trip 稳定）。
     */
    fun exportLineupCode(side: Int): String? {
        val s = _uiState.value
        val sideState = if (side == 0) s.team1 else s.team2
        val pets = mutableListOf<DecodedPetInfo>()
        for (sp in sideState.pets) {
            pets.add(
                DecodedPetInfo(
                    baseConfId = sp.pet.pokedexNo,
                    bloodId = bloodlineNameToBloodId(sp.bloodline),
                    natureId = 1,
                    ivAttributes = emptyList(),
                    skillIds = sp.skills.map { it.id }.filter { it > 0 } + List(4) { 0 },
                    posAttrType = 0,
                    negAttrType = 0,
                ),
            )
        }
        if (pets.isEmpty()) return null
        val lineup = com.loyshowdown.core.data.model.DecodedLineup(
            version = 1,
            petNum = pets.size,
            pets = pets.take(6),
            magicId = sideState.resonanceMagicItemId,
            teamType = 0,
        )
        return encodeLineupCode(lineup)
    }

    /** 血脉名称 → 游戏血脉 ID（bloodIdToBloodlineName 反表；空/未知返回 1 = 普通系血脉）。 */
    private fun bloodlineNameToBloodId(bloodline: String?): Int {
        if (bloodline.isNullOrBlank()) return 1
        for (id in 1..30) {
            if (bloodIdToBloodlineName(id) == bloodline) return id
        }
        return 1
    }

    // ── 战斗助手「本地推演」（Android 本地推演链路：快照直开双方手动对局；非 Flutter DebugBattle 元素）──

    /** 消费战斗助手跳转快照（DebugBattleScreen 初始化后调用；无则忽略）。 */
    fun consumeAssistantLaunchIfPresent() {
        val launch = pendingAssistantLaunch ?: return
        pendingAssistantLaunch = null
        launchAssistantBattle(launch)
    }

    /** 从战斗助手数据直接开局（我方/敌方阵容 + 首发 → battleStart → BATTLE 阶段）。 */
    fun launchAssistantBattle(launch: AssistantLaunchData) {
        viewModelScope.launch {
            try {
                if (_uiState.value.availablePets.isEmpty()) {
                    petRepository.initialize()
                    _uiState.value = _uiState.value.copy(
                        availablePets = petRepository.getAllPets(),
                        savedTeams = teamRepository.loadAllTeams(),
                    )
                }
                val mySide = buildSidePets(launch.myTeam)
                val enemySlots = launch.enemyPets.map { p ->
                    if (p == null) TeamSlot() else TeamSlot(petFormId = p.id)
                }
                val enemySide = buildSidePets(Team(name = "敌方", slots = enemySlots))
                if (mySide.isEmpty() || enemySide.isEmpty()) {
                    _uiState.value = _uiState.value.copy(error = "推演阵容不完整，请回战斗助手补全")
                    return@launch
                }
                _uiState.value = _uiState.value.copy(
                    phase = Phase.SETUP,
                    team1 = SideState(teamName = launch.myTeam.name, pets = mySide, resonanceMagicItemId = launch.myTeam.resonanceMagicItemId),
                    team2 = SideState(teamName = "敌方", pets = enemySide),
                    homeSideIdx = launch.homeSideIdx,
                )
                setStarter(0, launch.myStarter.coerceIn(0, mySide.lastIndex))
                setStarter(1, launch.enemyStarter.coerceIn(0, enemySide.lastIndex))
                goToStarter()
                startBattle()
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[$TAG.launchAssistantBattle] 推演开局异常: $e")
                _uiState.value = _uiState.value.copy(error = "推演开局失败: ${e.message}")
            }
        }
    }

    /** 选首发（SELECT_STARTER 阶段）。P2-4：同时记录 starterIndex 供「重置对局直接重开」回用首发。 */
    fun setStarter(side: Int, index: Int) {
        val state = _uiState.value
        val sideState = if (side == 0) state.team1 else state.team2
        if (index !in sideState.pets.indices) return
        _uiState.value = if (side == 0) {
            state.copy(team1 = sideState.copy(currentIndex = index, starterIndex = index))
        } else {
            state.copy(team2 = sideState.copy(currentIndex = index, starterIndex = index))
        }
    }

    /** 双方就绪判定（各满 6 槽 + 各选首发）。 */
    fun canStart(): Boolean {
        val s = _uiState.value
        return s.team1.pets.isNotEmpty() && s.team2.pets.isNotEmpty() &&
            s.team1.currentIndex in s.team1.pets.indices &&
            s.team2.currentIndex in s.team2.pets.indices
    }

    /** 双方队伍就绪后进入首发确认阶段（对齐 Flutter setup → selectStarter）。 */
    fun goToStarter() {
        val state = _uiState.value
        if (state.team1.pets.isEmpty() || state.team2.pets.isEmpty()) {
            _uiState.value = state.copy(error = "请先为双方选择完整队伍")
            return
        }
        _uiState.value = state.copy(phase = Phase.SELECT_STARTER, error = null)
    }

    /** 设置主场方（SETUP 阶段，battleStart 时写入快照；对齐 Flutter home_side_idx 选择）。 */
    fun setHomeSide(idx: Int) {
        _uiState.value = _uiState.value.copy(homeSideIdx = idx)
    }

    /** 六维数值对比折叠开关（P2-6 · 对齐 Flutter debugBattleUiPrefsProvider.setStatsCollapsed，跨会话持久化）。 */
    fun toggleStatsCollapsed() {
        val next = !_uiState.value.statsCollapsed
        _uiState.value = _uiState.value.copy(statsCollapsed = next)
        try {
            context.getSharedPreferences(PREFS_UI, Context.MODE_PRIVATE)
                .edit().putBoolean(KEY_UI_STATS_COLLAPSED, next).apply()
        } catch (e: Exception) {
            Log.w("LoyShowdown", "[$TAG.toggleStatsCollapsed] 持久化失败: ${e.message}")
        }
    }

    /** 开始对局：构建双方 6 槽快照 → battleStart（进入 BATTLE 阶段）。 */
    fun startBattle() {
        val state = _uiState.value
        // ADR-296：新局复位落库标记（同一 VM 可连打多局）
        historySaved = false
        if (!canStart()) {
            _uiState.value = state.copy(error = "请先为双方选择完整队伍并确认首发")
            return
        }
        viewModelScope.launch {
            _uiState.value = state.copy(loading = true, error = null, replayMode = false)
            try {
                val snapJson = buildSnapshotJson(state.team1, state.team2, state.homeSideIdx)
                Log.d("LoyShowdown", "[$TAG.startBattle] 快照构建完成，开始 battleStart")
                val initJson = withContext(Dispatchers.IO) {
                    // 互搏双方均手动操作，AI 不参与决策；ai_grade 传最弱档兜底
                    battleStart(snapJson, "Free")
                } ?: throw IllegalStateException("Rust 开局失败")

                val initObj = JSONObject(initJson)
                val initLog = parseLog(initObj)
                // 同步双方初始运行时状态（HP/能量/阵亡/在场索引/命格）
                val synced1 = syncSideState(state.team1, initObj, 0)
                val synced2 = syncSideState(state.team2, initObj, 1)
                val snapshots = listOf(initJson)
                // 存上局（快速填充 / 重演上局用；快照序列随回合推进持续更新）
                saveLastBattle(snapshots, 0, state.homeSideIdx)
                // 开场白（与引擎 log 拼接成完整对局日志；重置对局后重建）
                introLines = buildList {
                    add("══════════ 左右互搏开始 ══════════")
                    add("队伍1: ${state.team1.teamName}（首发 ${state.team1.pets.getOrNull(state.team1.currentIndex)?.pet?.petName}）")
                    add("队伍2: ${state.team2.teamName}（首发 ${state.team2.pets.getOrNull(state.team2.currentIndex)?.pet?.petName}）")
                    add("")
                    addAll(initLog)
                }
                _uiState.value = _uiState.value.copy(
                    phase = Phase.BATTLE,
                    loading = false,
                    turnCount = 0,
                    team1 = synced1,
                    team2 = synced2,
                    weather = initObj.optString("weather", null)?.takeIf { it != "null" && it != "none" && it.isNotEmpty() },
                    weatherTurns = initObj.optInt("weather_turns", 0),
                    homeSideIdx = if (initObj.isNull("home_side_idx")) null else initObj.optInt("home_side_idx", -1).takeIf { it >= 0 },
                    snapshots = snapshots,
                    hasLastBattle = true,
                    lastBattleTurns = 0,
                    lastBattleReplayable = false,
                    logLines = introLines,
                )
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[$TAG.startBattle] 开局异常: $e")
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = "开局失败: ${e.message}",
                )
            }
        }
    }

    /** 开局前把首发精灵移到列表首位（与快照/引擎槽序一致，防 syncSideState 逐槽错配；currentIndex 归 0）。 */
    private fun reorderStarterToFront(side: SideState): SideState {
        val idx = side.currentIndex
        if (idx <= 0 || idx >= side.pets.size) return side
        val pets = side.pets.toMutableList()
        pets.add(0, pets.removeAt(idx))
        return side.copy(pets = pets, currentIndex = 0)
    }

    // ── BATTLE 阶段操作 ──

    /** 选择技能（清空换人选择；明暗分支选择由 [selectSkillChoice] 另行提交）。
     *  P2-5：夺目技能重选暂停中（pendingSkillReselect != null）技能区点击 = 记录重选下标，
     *  由「执行回合」统一提交 rechoose_skill（对齐 Flutter banner + 技能区续选，不再弹模态）。 */
    fun selectSkill(side: Int, skillIndex: Int) {
        val state = _uiState.value
        val sideState = if (side == 0) state.team1 else state.team2
        val reselectPending = sideState.pendingSkillReselect != null
        val base = if (side == 0) {
            if (reselectPending) {
                state.copy(team1 = sideState.copy(pendingReselectSkillIndex = skillIndex, pendingSwitchIndex = null, pendingSkillChoice = null))
            } else {
                state.copy(team1 = sideState.copy(pendingSkillIndex = skillIndex, pendingSwitchIndex = null, pendingSkillChoice = null))
            }
        } else {
            if (reselectPending) {
                state.copy(team2 = sideState.copy(pendingReselectSkillIndex = skillIndex, pendingSwitchIndex = null, pendingSkillChoice = null))
            } else {
                state.copy(team2 = sideState.copy(pendingSkillIndex = skillIndex, pendingSwitchIndex = null, pendingSkillChoice = null))
            }
        }
        _uiState.value = base
    }

    /** 选择明暗分支（E8，所选技能 isChoiceSkill 时；"light" / "dark"，对齐 Flutter skill_choice_sheet）。 */
    fun selectSkillChoice(side: Int, choice: String) {
        val state = _uiState.value
        val sideState = if (side == 0) state.team1 else state.team2
        if (sideState.pendingSkillIndex == null) return
        _uiState.value = if (side == 0) {
            state.copy(team1 = sideState.copy(pendingSkillChoice = choice))
        } else {
            state.copy(team2 = sideState.copy(pendingSkillChoice = choice))
        }
    }

    /** 选择换人目标（清空技能选择）。 */
    fun selectSwitch(side: Int, petIndex: Int) {
        val state = _uiState.value
        val sideState = if (side == 0) state.team1 else state.team2
        val target = if (side == 0) {
            state.copy(team1 = sideState.copy(pendingSwitchIndex = petIndex, pendingSkillIndex = null))
        } else {
            state.copy(team2 = sideState.copy(pendingSwitchIndex = petIndex, pendingSkillIndex = null))
        }
        _uiState.value = target
    }

    /** 切换一侧的共鸣 armed 状态（对齐 Flutter 共鸣开关：勾选后执行回合 use_resonance=true）。 */
    fun toggleResonance(side: Int, enabled: Boolean) {
        val state = _uiState.value
        val sideState = if (side == 0) state.team1 else state.team2
        _uiState.value = if (side == 0) {
            state.copy(team1 = sideState.copy(pendingUseResonance = enabled))
        } else {
            state.copy(team2 = sideState.copy(pendingUseResonance = enabled))
        }
        // 共鸣开启（armed）→ 标记「下一次执行回合请求共鸣后暂停」：对齐 Flutter
        // _onResonanceToggle（确认后置 pauseAfterResonance=true 并执行回合），引擎在
        // 2.1 共鸣效果生效处暂停，UI 分步展示 + 玩家可重选技能后再恢复整回合。
        // 关闭（取消 armed）→ 撤销未消费的暂停请求。
        if (enabled) {
            _resonancePauseRequest = true
        } else {
            _resonancePauseRequest = false
        }
    }

    /**
     * 共鸣可用判定（对齐 Flutter canUseResonance：有魔法 + 次数>0 + 冷却<=0 + 非暂停）。
     *
     * Rust FFI state_to_json 已于 2026-08-24 输出 uses_left/cooldown（syncSideState 同步）；
     * resonance_magic_name 仍需 FFI 输出（Android Team 模型亦无共鸣列，当前 null）——
     * 因此 [SideState.resonanceUsesLeft] >= 0 时严格判定（次数/冷却 + magic 非空）；
     * 旧 .so（无字段 → usesLeft 默认 -1）退化回可共鸣（引擎对非法共鸣会兜底拒绝）。
     */
    fun canUseResonance(side: SideState): Boolean {
        return if (side.resonanceUsesLeft < 0) {
            true
        } else {
            side.resonanceUsesLeft > 0 &&
                side.resonanceCooldown <= 0 &&
                !side.resonanceMagicName.isNullOrBlank()
        }
    }

    /** 清除一侧的待提交动作（含共鸣 armed 与明暗分支选择）。 */
    fun clearPending(side: Int) {
        val state = _uiState.value
        val sideState = if (side == 0) state.team1 else state.team2
        _uiState.value = if (side == 0) {
            state.copy(
                team1 = sideState.copy(
                    pendingSkillIndex = null,
                    pendingSwitchIndex = null,
                    pendingUseResonance = false,
                    pendingSkillChoice = null,
                ),
            )
        } else {
            state.copy(
                team2 = sideState.copy(
                    pendingSkillIndex = null,
                    pendingSwitchIndex = null,
                    pendingUseResonance = false,
                    pendingSkillChoice = null,
                ),
            )
        }
    }

    /** 执行回合：组装双方 action → battleStepBoth 结算一次（手动逐回合）。
     *  共鸣暂停恢复调用：resonancePause=true 时再次执行（玩家重选技能后），
     *  引擎从 switchPhase 继续完成整回合（无新暂停请求，见 [UiState.resonancePause]）。
     *  P2-5：夺目技能重选暂停（pendingSkillReselect）由本方法统一以 rechoose_skill 恢复，
     *  不再经独立弹窗提交（对齐 Flutter banner + 技能区续选 + 执行回合）。 */
    fun executeTurn() {
        val state = _uiState.value
        if (state.phase != Phase.BATTLE || state.battleFinished || state.loading || state.replayMode) return
        // 共鸣 toggle 开启后的暂停请求：仅消费一次（armed 执行本回合请求引擎共鸣后暂停；
        // 恢复调用不带请求 → 引擎从 switchPhase 继续）。共鸣在 [toggleResonance] 置位。
        val requestResonancePause = _resonancePauseRequest
        _resonancePauseRequest = false
        Log.d("LoyShowdown", "[$TAG.executeTurn] requestResonancePause=$requestResonancePause resonancePause=${state.resonancePause}")
        // 双方必须各就绪一个动作（默认技能 0 兜底，对齐 Flutter 未选时的默认出招）
        runStepBoth(
            actionFor(0, state.team1, requestResonancePause),
            actionFor(1, state.team2, requestResonancePause),
        )
    }

    /** 本侧本回合提交动作：夺目技能重选暂停（P2-5）→ 提交 rechoose_skill（index = 已选，兜底引擎技能 0）；
     *  否则普通技能/换人动作（含共鸣 armed 与暂停请求）。 */
    private fun actionFor(sideIdx: Int, side: SideState, requestResonancePause: Boolean): String {
        if (side.pendingSkillReselect != null) {
            val idx = side.pendingReselectSkillIndex ?: 0
            Log.d("LoyShowdown", "[$TAG.actionFor] side=$sideIdx 夺目重选技能 index=$idx")
            return """{"type":"rechoose_skill","side_idx":$sideIdx,"skill_index":$idx}"""
        }
        return buildAction(side, requestResonancePause)
    }

    /**
     * 完成一侧强制换人（Rust 暂停协议 2026-08-23 契约：pending_switch 且 choice=null 时引擎暂停
     * 等待玩家选择，普通动作（use_skill 等）不推进，需提交 complete_switch 继续）。
     * 另一方若也有 pending 则由引擎保持暂停；否则用其已选/默认动作一并提交（step_both 需双方动作）。
     * @param petIndex alive_indices 中的实际精灵索引（对齐 Flutter completePlayerSwitch(idx)）。
     */
    fun completeForcedSwitch(side: Int, petIndex: Int) {
        val state = _uiState.value
        if (state.replayMode) return
        val sideState = if (side == 0) state.team1 else state.team2
        if (sideState.pendingSwitch == null) return
        Log.d("LoyShowdown", "[$TAG.completeForcedSwitch] side=$side pet_index=$petIndex")
        val complete = """{"type":"complete_switch","pet_index":$petIndex}"""
        val other = if (side == 0) state.team2 else state.team1
        runStepBoth(
            if (side == 0) complete else buildAction(other),
            if (side == 1) complete else buildAction(other),
        )
    }

    /** 选择一侧进化方向（direction = directions 下标；对齐 Flutter completePlayerEvolution(idx)）。 */
    fun chooseEvolution(side: Int, direction: Int) {
        val state = _uiState.value
        if (state.replayMode) return
        val sideState = if (side == 0) state.team1 else state.team2
        if (sideState.pendingEvolution == null) return
        Log.d("LoyShowdown", "[$TAG.chooseEvolution] side=$side direction=$direction")
        val choose = """{"type":"choose_evolution","direction":$direction}"""
        val other = if (side == 0) state.team2 else state.team1
        runStepBoth(
            if (side == 0) choose else buildAction(other),
            if (side == 1) choose else buildAction(other),
        )
    }

    /**
     * 执行一次 step_both 结算并同步状态（普通执行回合 / 强制换人 / 进化方向 / 夺目重选共用）。
     * 成功后：追加快照历史、更新渲染字段、回放元数据、上局持久化。
     * P2-13（2026-09-03）：不再写对局历史/上传（对齐参考端 DebugBattle 纯本地，仅 SP 上局记录）。
     */
    private fun runStepBoth(action0: String, action1: String) {
        val state = _uiState.value
        if (state.phase != Phase.BATTLE || state.battleFinished || state.loading || state.replayMode) return
        viewModelScope.launch {
            _uiState.value = state.copy(loading = true)
            try {
                Log.d("LoyShowdown", "[$TAG.runStepBoth] action0=$action0, action1=$action1")
                val resultJson = withContext(Dispatchers.IO) {
                    battleStepBoth(action0, action1)
                } ?: throw IllegalStateException("Rust 回合执行失败")

                val result = JSONObject(resultJson)
                val turn = result.optInt("turn", state.turnCount + 1)
                val finished = result.optBoolean("finished", false)
                // 共鸣魔法后暂停：引擎在 2.1 共鸣效果生效处暂停（pause_after_resonance=true，
                // 回合未结束 turn 未推进）。对齐 Flutter 暂停语义：不生成回合快照/不存上局
                // （回放按回合步进），仅同步渲染状态（共鸣效果/新技能已生效），UI 显示暂停
                // 横幅，玩家重选技能后再点「执行回合」恢复（引擎从 switchPhase 继续）。
                val resonancePaused = result.optBoolean("pause_after_resonance", false) && !finished
                if (resonancePaused) {
                    applySnapshot(result.toString(), finished = false)
                    return@launch
                }
                // 快照历史：每次推进入栈（回放驱动源；对齐 Flutter replay 快照机制）
                val snapshots = state.snapshots + resultJson
                saveLastBattle(snapshots, turn, result.opt("home_side_idx")?.takeIf { !result.isNull("home_side_idx") }?.toString()?.toIntOrNull() ?: state.homeSideIdx)
                // 渲染：统一经 applySnapshot（回放退出后回到最新同源）
                applySnapshot(result.toString(), finished)
                // P0-1 回合报告：快照推进后重建结构化报告列表（事件行 + 原文日志）。
                val reports = rebuildTurnReports(snapshots)
                _uiState.value = _uiState.value.copy(
                    snapshots = snapshots,
                    turnReports = reports,
                    lastBattleTurns = turn,
                    lastBattleReplayable = snapshots.size > 1,
                )
                // ADR-296：终局落本地历史（`manual_record`，与 Web SelfCombat 同口径；
                // 落库后 BattleHistoryRepository.save 自动入全模式同步队列）。
                if (finished) saveSelfPlayHistory()
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[$TAG.runStepBoth] 回合执行异常: $e")
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = "回合执行失败: ${e.message}",
                )
            }
        }
    }

    /**
     * ADR-296：左右互搏终局 → 本地对局历史（`manual_record`，与 Web `SelfCombatPage` 同口径）。
     *
     * 为什么需要：此前互搏局不落历史 ⇒ 统一对局记录里 Android 缺「左右互搏」模式，
     * 也无法跨端同步（Web 有、Android 没有）。落库走 `BattleHistoryRepository.save`，
     * 该漏斗会自动入全模式同步队列。
     *
     * 口径：队伍1 = 我方（与服务端/Web 约定一致），`winner==0` → win / `1` → loss / 未知 → unknown；
     * 回合内容取 `turnReports`（结构化事件行 + 原文日志），本机无回放帧（详情页如实显示）。
     */
    private suspend fun saveSelfPlayHistory() {
        if (historySaved) return
        historySaved = true
        val s = _uiState.value
        val turns = s.turnReports.map { report ->
            (report.eventLines.map { it.text } + report.logLines).take(200)
        }
        val record = BattleHistoryRepository.BattleRecord(
            id = java.util.UUID.randomUUID().toString(),
            myTeamName = s.team1.teamName.ifBlank { "队伍1" },
            enemyTeamName = s.team2.teamName.ifBlank { "队伍2" },
            result = when (s.winner) {
                0 -> "win"
                1 -> "loss"
                else -> "unknown"
            },
            matchType = "manual_record",
            totalTurns = s.turnCount,
            endedAt = java.time.Instant.now().toString(),
            turns = turns,
            myTeamSnapshotJson = sideSnapshotJson(s.team1),
            opponentTeamSnapshotJson = sideSnapshotJson(s.team2),
            isAiOpponent = false,
            assistantGuided = false,
        )
        runCatching { battleHistoryRepository.save(record) }
            .onFailure { Log.w(TAG, "左右互搏记录落库失败: ${it.message}") }
    }

    /** 一侧阵容 → 历史快照 JSON（`{pets:[{name, form_name, slot_index}]}`；只写已配置的槽）。 */
    private fun sideSnapshotJson(side: SideState): String {
        val pets = org.json.JSONArray()
        side.pets.forEachIndexed { index, sp ->
            pets.put(
                org.json.JSONObject().apply {
                    put("name", sp.pet.petName)
                    sp.pet.formName.takeIf { it.isNotBlank() }?.let { put("form_name", it) }
                    put("slot_index", index)
                },
            )
        }
        return org.json.JSONObject().put("pets", pets).toString()
    }

    /**
     * 重置对局（对齐 Flutter resetToBattleStart，P2-4 · 2026-09-03 用户裁断「完全对齐」）：
     * 保留双方阵容/首发（starterIndex）/主场方，清空回合态后**直接重开**（再次 battleStart，
     * 引擎重建回回合 0）——不回落 SETUP、不要求重选首发；首发未选/队伍为空按参考端守卫空操作。
     */
    fun resetBattle() {
        val state = _uiState.value
        if (state.phase == Phase.SETUP || state.phase == Phase.SELECT_STARTER) return
        val s1 = state.team1
        val s2 = state.team2
        if (s1.pets.isEmpty() || s2.pets.isEmpty()) return
        if (s1.starterIndex !in s1.pets.indices || s2.starterIndex !in s2.pets.indices) return
        viewModelScope.launch {
            withContext(Dispatchers.IO) { battleEnd() }
            introLines = emptyList()
            _resonancePauseRequest = false
            historySaved = false
            _uiState.value = _uiState.value.copy(
                turnCount = 0,
                logLines = emptyList(),
                battleFinished = false,
                winner = null,
                loading = false,
                error = null,
                snapshots = emptyList(),
                turnReports = emptyList(),
                replayMode = false,
                replayIndex = 0,
                isAutoReplaying = false,
                resonancePause = false,
                // P1-1：重置对局同步清空结算行选中与选择模式（对齐 Flutter _clearSelection）。
                selectedLineKeys = emptySet(),
                lineSelectMode = false,
                team1 = s1.copy(
                    // P2-4：回用首发出战（引擎推进后 currentIndex 漂移，此处复位到 starterIndex）
                    currentIndex = s1.starterIndex,
                    pendingSkillIndex = null,
                    pendingSwitchIndex = null,
                    pendingUseResonance = false,
                    pendingSkillChoice = null,
                    pendingSwitch = null,
                    pendingEvolution = null,
                    pendingSkillReselect = null,
                    pendingReselectSkillIndex = null,
                ),
                team2 = s2.copy(
                    currentIndex = s2.starterIndex,
                    pendingSkillIndex = null,
                    pendingSwitchIndex = null,
                    pendingUseResonance = false,
                    pendingSkillChoice = null,
                    pendingSwitch = null,
                    pendingEvolution = null,
                    pendingSkillReselect = null,
                    pendingReselectSkillIndex = null,
                ),
            )
            // 直接重开本局（重建引擎回回合 0；快照/回合报告/回放归零）
            startBattle()
        }
    }

    // ── 回放（对齐 Flutter debug_battle_replay_controls：快照历史遍历，不重跑引擎）──

    /** 进入回放（从最新快照开始；无快照忽略）。 */
    fun enterReplay() {
        val s = _uiState.value
        if (s.snapshots.isEmpty()) return
        _uiState.value = s.copy(
            replayMode = true,
            replayIndex = s.snapshots.lastIndex,
            isAutoReplaying = false,
        )
        applySnapshot(s.snapshots.last(), finished = s.battleFinished, replay = true)
    }

    /** 退出回放（回到最新快照渲染）。 */
    fun exitReplay() {
        val s = _uiState.value
        val latest = s.snapshots.lastOrNull() ?: return
        _uiState.value = s.copy(replayMode = false, replayIndex = 0, isAutoReplaying = false)
        applySnapshot(latest, finished = s.battleFinished)
        // 回放中报告可能被按步截取，退出后恢复全量（快照序列不变时仅重建展示层）。
        val reports = rebuildTurnReports(s.snapshots)
        _uiState.value = _uiState.value.copy(turnReports = reports)
    }

    /** 回放步进（delta=±1；边界钳制）。 */
    fun stepReplay(delta: Int) {
        val s = _uiState.value
        if (!s.replayMode || s.snapshots.isEmpty()) return
        val target = (s.replayIndex + delta).coerceIn(0, s.snapshots.lastIndex)
        if (target == s.replayIndex) return
        _uiState.value = s.copy(replayIndex = target)
        applySnapshot(s.snapshots[target], finished = false, replay = true)
        // P0-1：报告按回放进度截取（截至当前快照；对齐参考端 replayTurnReports 逐步累积）。
        applyReportsUpTo(target)
    }

    /** 回放跳转（进度条，对齐 Flutter replay_controls 跳步）。 */
    fun jumpReplay(step: Int) {
        val s = _uiState.value
        if (!s.replayMode || s.snapshots.isEmpty()) return
        val target = step.coerceIn(0, s.snapshots.lastIndex)
        // P2-5「拖动不暂停」（2026-09-16 对齐参考端 debug_battle_replay_controls:186-191：
        // 拖动跳步前先暂停自动回放，否则拖动目标会被自动步进立即覆盖）
        _uiState.value = s.copy(replayIndex = target, isAutoReplaying = false)
        applySnapshot(s.snapshots[target], finished = false, replay = true)
        applyReportsUpTo(target)
    }

    /** 用前 [upTo]（含）快照重建回合报告并写入 UiState（回放步进按进度展示）。 */
    private fun applyReportsUpTo(upTo: Int) {
        val s = _uiState.value
        val reports = rebuildTurnReports(s.snapshots.subList(0, upTo + 1))
        _uiState.value = _uiState.value.copy(turnReports = reports)
    }

    /** 切换自动回放（Web onToggleAuto；到末尾自动停止）。 */
    fun toggleAutoReplay() {
        val s = _uiState.value
        if (!s.replayMode || s.snapshots.isEmpty()) return
        _uiState.value = s.copy(isAutoReplaying = !s.isAutoReplaying)
    }

    /** 设置回放速度（0.5 / 1 / 2，Web SPEEDS）。 */
    fun setReplaySpeed(speed: Double) {
        _uiState.value = _uiState.value.copy(replaySpeed = speed)
    }

    // 2026-09-03 下线：原「AI 军师建议（对队伍1，searchBestAction）」整体移除——参考端
    // DebugBattle（左右互搏）为纯手动双方、无任何 AI；该功能系从 Web 移植的多余项
    // （用户裁断 10.6「不多不少」→ 对齐 Flutter）。相关 requestAdvice/parseAdviceText/
    // localFallbackAdvice 与 UiState.adviceText/isAnalyzingAdvice 一并删除。

    // ── 导出调试信息 / Bug 上报（对齐 Flutter _exportToClipboard / BugReportDialog）──

    /** 导出调试信息文本（队伍 + 阵容码 + 状态 + 回合结算；P1-1 支持结算行选择性导出）。 */
    fun buildDebugExport(): DebugExportResult {
        val s = _uiState.value
        val sb = StringBuilder()
        if (s.team1.pets.isNotEmpty()) {
            sb.appendLine("══ 队伍1 阵容 ══")
            sb.appendLine("${s.team1.teamName}：${s.team1.pets.joinToString("、") { it.pet.petName }}")
            sb.appendLine()
        }
        if (s.team2.pets.isNotEmpty()) {
            sb.appendLine("══ 队伍2 阵容 ══")
            sb.appendLine("${s.team2.teamName}：${s.team2.pets.joinToString("、") { it.pet.petName }}")
            sb.appendLine()
        }
        val display = displaySnapshotJson()
        if (display != null) {
            sb.appendLine("══ 对局状态 ══")
            sb.appendLine("阶段: ${if (s.replayMode) "回放" else s.phase}")
            sb.appendLine("回合: ${s.turnCount}")
            s.homeSideIdx?.let { sb.appendLine("主场方: ${if (it == 0) "队伍1" else "队伍2"}") }
            s.weather?.let { sb.appendLine("天气: $it${if (s.weatherTurns > 0) "(${s.weatherTurns})" else ""}") }
            sb.appendLine("队伍1命格: ${s.team1.lives} | 队伍2命格: ${s.team2.lives}")
            s.winner?.let { sb.appendLine("胜者: 队伍${it + 1}") }
            sb.appendLine()
            // P1-1 结算行多选导出（对齐 Flutter _exportToClipboard）：
            // - 有选中行 → 仅导出选中行（按回合分组，行文本与 UI 展示一致）；
            // - 无选中且已有结构化报告 → 全部回合结算（每回合原始日志分组）；
            // - 无结构化报告（旧 .so / 未执行回合）→ 保留整段日志兜底。
            when {
                s.selectedLineKeys.isNotEmpty() -> {
                    sb.appendLine("═══ 选中行（${s.selectedLineKeys.size}行）═══")
                    appendSelectedSettlementLines(sb, s.turnReports)
                }
                s.turnReports.isNotEmpty() -> {
                    sb.appendLine("═══ 全部回合结算 ═══")
                    for (report in s.turnReports) {
                        sb.appendLine("── 回合 ${report.turn} ──")
                        report.logLines.forEach { sb.appendLine("  $it") }
                        sb.appendLine()
                    }
                }
                else -> s.logLines.forEach { sb.appendLine(it) }
            }
        }
        return DebugExportResult(text = sb.toString(), hadSelection = s.selectedLineKeys.isNotEmpty())
    }

    /** 展开某回合的可选结算行文本（顺序与 UI 渲染一致：事件行 → 引擎日志行 → 状态变化行；警告行带 ⚠️ 前缀）。 */
    private fun turnDisplayRowTexts(report: TurnReportUi): List<String> = buildList {
        report.eventLines.forEach { add(if (it.isWarning) "⚠️ ${it.text}" else it.text) }
        report.logLines.forEach { add(it) }
        report.snapshotLines.forEach { add(if (it.isWarning) "⚠️ ${it.text}" else it.text) }
    }

    /** 按选中行 key 输出选中行（对齐 Flutter _appendSelectedLines：回合升序分组 + 行文本）。 */
    private fun appendSelectedSettlementLines(sb: StringBuilder, reports: List<TurnReportUi>) {
        val byTurn = sortedMapOf<Int, MutableList<String>>()
        for (key in _uiState.value.selectedLineKeys) {
            val colon = key.indexOf(':')
            if (colon < 0) continue
            val turn = key.substring(0, colon).removePrefix("回合").toIntOrNull() ?: continue
            val lineIdx = key.substring(colon + 1).toIntOrNull() ?: continue
            val report = reports.firstOrNull { it.turn == turn } ?: continue
            val rows = turnDisplayRowTexts(report)
            if (lineIdx in rows.indices) {
                byTurn.getOrPut(turn) { mutableListOf() }.add(rows[lineIdx])
            }
        }
        for ((turn, lines) in byTurn) {
            sb.appendLine("── 回合 $turn ──")
            lines.forEach { sb.appendLine("  $it") }
            sb.appendLine()
        }
    }

    /** 当前显示快照 JSON（回放模式取历史快照；否则最新）。 */
    private fun displaySnapshotJson(): String? {
        val s = _uiState.value
        return if (s.replayMode) {
            s.snapshots.getOrNull(s.replayIndex)
        } else {
            s.snapshots.lastOrNull()
        }
    }

    /** 清除错误提示。 */
    fun clearError() {
        _uiState.value = _uiState.value.copy(error = null)
    }

    // ── P1-1 结算行多选（对齐 Flutter debug_battle_page _onLineLongPress/_onLineTap）──

    /** 长按结算行：进入选择模式并选中该行。 */
    fun onSettlementLineLongPress(lineKey: String) {
        _uiState.value = _uiState.value.copy(
            lineSelectMode = true,
            selectedLineKeys = _uiState.value.selectedLineKeys + lineKey,
        )
    }

    /** 选择模式下点击结算行：切换选中；清空后退出选择模式。 */
    fun onSettlementLineTap(lineKey: String) {
        val s = _uiState.value
        val next = if (lineKey in s.selectedLineKeys) {
            s.selectedLineKeys - lineKey
        } else {
            s.selectedLineKeys + lineKey
        }
        _uiState.value = s.copy(selectedLineKeys = next, lineSelectMode = next.isNotEmpty())
    }

    /** 清空结算行选中并退出选择模式（导出成功 / 需要复位时调用）。 */
    fun clearSettlementSelection() {
        _uiState.value = _uiState.value.copy(selectedLineKeys = emptySet(), lineSelectMode = false)
    }

    // ── 私有辅助 ──

    /** 从队伍构建 6 槽（对齐 Flutter setup：队伍成员 → 技能池）。 */
    private suspend fun buildSidePets(team: Team): List<SidePet> {
        val pets = _uiState.value.availablePets
        return team.slots.mapNotNull { slot ->
            val uid = slot.petFormId ?: return@mapNotNull null
            val pet = pets.firstOrNull { it.id == uid } ?: return@mapNotNull null
            // 优先用队伍槽位已存技能；为空回退前 4 攻击技能
            val skills = if (slot.skills.isNotEmpty()) {
                slot.skills.mapNotNull { id -> petRepository.getSkillById(id) }
                    .ifEmpty { attackSkills(pet.id) }
            } else {
                attackSkills(pet.id)
            }
            SidePet(
                pet = pet,
                skills = skills,
                bloodline = slot.bloodline,
                nature = slot.nature,
            )
        }.take(6)
    }

    /** 精灵前 4 攻击技能 + 聚能注入（对齐 Flutter injectGatherEnergySkill：0 能耗回能技能，回合节奏一致）。
     *  技能源（P1-8）：skillsForFormWithMethod（含 learn_method 列），仅保留可学白名单
     *  base/level_up/stone/skill_stone（排除 bloodline/legend，对齐参考端 skill_pool_loader 只载规则）。 */
    private suspend fun attackSkills(formUid: String): List<Skill> {
        val methodOk: (String) -> Boolean = { m ->
            // 空串兜底放行（旧查询无该列 / 未知方法不误杀）；血脉/传说技能不入技能池。
            m.isBlank() || m in DEBUG_BATTLE_SKILL_METHODS
        }
        val attacks = petRepository.skillsForFormWithMethod(formUid)
            .filter { methodOk(it.learnMethod) }
            .filter { it.power > 0 && (it.category == "physical" || it.category == "magical") }
            .distinctBy { it.name }
            .take(4)
        // 聚能不再由客户端注入（2026-09-21）：引擎在精灵战斗状态构造处单点注入
        // （`battle_core::models::common_skill`，runtime 索引 = 携带技能数），
        // 三端/联机/离线同源；客户端从 state JSON 的 skills 数组直接读（末位即聚能）。
        return attacks
    }

    /** 构建一侧动作 JSON：换人优先，否则用已选技能（默认技能 0）；共鸣 armed 时 use_resonance=true；
     *  明暗分支（E8）所选技能 isChoiceSkill 时携带 skill_choice（缺省 Light 由引擎兜底）。
     *  @param requestResonancePause 本侧共鸣 toggle 开启后的暂停请求（true = 引擎共鸣生效后暂停，
     *  对齐 Flutter pauseAfterResonance；恢复调用传 false）。 */
    private fun buildAction(side: SideState, requestResonancePause: Boolean = false): String {
        val useResonance = side.pendingUseResonance
        val pauseKey = if (requestResonancePause && useResonance) """, "pause_after_resonance": true""" else ""
        side.pendingSwitchIndex?.let { switchIdx ->
            return """{"type":"switch_pet","pet_index":$switchIdx,"use_resonance":$useResonance$pauseKey}"""
        }
        val skillIdx = side.pendingSkillIndex?.takeIf { it >= 0 } ?: 0
        val choice = side.pendingSkillChoice?.takeIf { it == "light" || it == "dark" }
        return if (choice != null) {
            """{"type":"use_skill","skill_index":$skillIdx,"use_resonance":$useResonance,"skill_choice":"$choice"$pauseKey}"""
        } else {
            """{"type":"use_skill","skill_index":$skillIdx,"use_resonance":$useResonance$pauseKey}"""
        }
    }

    /**
     * 从回合 JSON 同步一侧运行时状态（HP/能量/阵亡/在场索引/命格）。
     *
     * 对齐 Flutter TurnReport 回合前后快照语义：Android 以 Rust state_to_json 的
     * sides[i].pets 为准，逐槽按 instance 顺序对齐（首发契约 2026-09-03：pets 保持队伍
     * 槽序不变、首发由 side.current_idx 指定，数组永不移位 → 引擎槽序 == UI 槽序）。
     */
    private fun syncSideState(side: SideState, json: JSONObject, sideIdx: Int): SideState {
        val sides = json.optJSONArray("sides") ?: return side
        if (sideIdx >= sides.length()) return side
        val sideJson = sides.getJSONObject(sideIdx)
        val petsArr = sideJson.optJSONArray("pets") ?: return side
        val syncedPets = mutableListOf<SidePet>()
        for (i in 0 until petsArr.length()) {
            val p = petsArr.getJSONObject(i)
            val base = side.pets.getOrNull(i) ?: continue
            // 状态效果 / 增益减益（wire 契约：status_type / label·stacks·kind）
            val statusEffects = p.optJSONArray("status_effects")?.let { arr ->
                (0 until arr.length()).mapNotNull { idx ->
                    val se = arr.optJSONObject(idx) ?: return@mapNotNull null
                    StatusEffectUi(statusType = se.optString("status_type"), stacks = se.optInt("stacks"))
                }
            } ?: emptyList()
            val statBuffs = p.optJSONArray("stat_buffs")?.let { arr ->
                (0 until arr.length()).mapNotNull { idx ->
                    val sb = arr.optJSONObject(idx) ?: return@mapNotNull null
                    StatBuffUi(
                        label = sb.optString("label"),
                        stacks = sb.optInt("stacks"),
                        kind = sb.optString("kind"),
                        permanent = sb.optBoolean("permanent", false),
                        positive = sb.optBoolean("positive", true),
                        display = sb.optString("display").takeIf { it.isNotEmpty() },
                    )
                }
            } ?: emptyList()
            // 技能覆写（Rust pet.skill_overrides_list，P0-2 效果总览 9 源；
            // ADR-078 P0：`skill_overrides` 键归 TS 的 Map 形态，数组形态分键本键）
            val skillOverrides = p.optJSONArray("skill_overrides_list")?.let { arr ->
                (0 until arr.length()).mapNotNull { idx ->
                    val so = arr.optJSONObject(idx) ?: return@mapNotNull null
                    SkillOverrideUi(
                        skillName = so.optString("skill_name"),
                        costDelta = so.optInt("cost_delta", 0),
                        powerDelta = so.optInt("power_delta", 0),
                        hitCountDelta = so.optInt("hit_count_delta", 0),
                    )
                }
            } ?: emptyList()
            // 特性增益（特性名 → 层数）
            val traitBuffs = p.optJSONObject("trait_buffs")?.let { tb ->
                buildMap { tb.keys().forEach { k -> put(k, tb.optInt(k)) } }
            } ?: emptyMap()
            // 特性增益展示文本（特性名 → 「物攻+100%」；缺省键走原始写法）
            val traitBuffLabels = p.optJSONObject("trait_buff_labels")?.let { tl ->
                buildMap { tl.keys().forEach { k -> put(k, tl.optString(k)) } }
            } ?: emptyMap()
            // 六维
            val stats = p.optJSONObject("stats")?.let { s ->
                PetStatsUi(
                    hp = s.optInt("hp"), attack = s.optInt("attack"), magicAttack = s.optInt("magic_attack"),
                    defense = s.optInt("defense"), magicDefense = s.optInt("magic_defense"), speed = s.optInt("speed"),
                )
            }
            // 引擎技能列表（含首领化授予的 extra_skills；明暗分支标记 + 明/暗描述经 FFI 查询）
            val engineSkills = p.optJSONArray("skills")?.let { arr ->
                (0 until arr.length()).mapNotNull { idx ->
                    val sk = arr.optJSONObject(idx) ?: return@mapNotNull null
                    val name = sk.optString("name")
                    val isChoice = sk.optBoolean("is_choice_skill", false)
                    EngineSkillUi(
                        name = name,
                        power = sk.optInt("power", 0),
                        energyCost = sk.optInt("energy_cost", 0),
                        // B3：技能可用性/展示改吃引擎 effective_cost（此前用基础 energy_cost，
                        // 特性减能/覆写后 chip 会被错误禁用或放行，与引擎合法动作不一致）。
                        effectiveCost = sk.optInt("effective_cost", sk.optInt("energy_cost", 0)),
                        // ADR-371：明暗判定 + 描述均读快照（is_choice_skill 已升级为
                        // 固有或授予；描述随快照下发，按名 FFI 查询已退役）
                        isChoiceSkill = isChoice,
                        choiceLightDescription = if (sk.has("light_description") && !sk.isNull("light_description")) {
                            sk.optString("light_description").takeIf { it.isNotBlank() }
                        } else {
                            null
                        },
                        choiceDarkDescription = if (sk.has("dark_description") && !sk.isNull("dark_description")) {
                            sk.optString("dark_description").takeIf { it.isNotBlank() }
                        } else {
                            null
                        },
                    )
                }
            }
            syncedPets.add(
                base.copy(
                    currentHp = p.optInt("hp", base.currentHp),
                    maxHp = p.optInt("max_hp", base.maxHp),
                    energy = p.optInt("energy", base.energy),
                    energyCap = p.optInt("energy_cap", base.energyCap),
                    fainted = p.optBoolean("fainted", base.fainted),
                    statusEffects = statusEffects,
                    statBuffs = statBuffs,
                    traitBuffs = traitBuffs,
                    traitBuffLabels = traitBuffLabels,
                    stats = stats,
                    traitName = p.optString("trait_name").takeIf { it.isNotBlank() && it != "null" },
                    traitTriggeredThisTurn = p.optBoolean("trait_triggered_this_turn", false),
                    traitPassiveLabel = p.optString("trait_passive_label").takeIf { it.isNotBlank() && it != "null" },
                    moeStacks = p.optInt("moe_stacks", 0),
                    priorityDelta = p.optInt("priority_delta", 0),
                    skillOverrides = skillOverrides,
                    nextSkillCostDelta = if (p.isNull("next_skill_cost_delta")) null else p.optInt("next_skill_cost_delta"),
                    isLeaderTransformed = p.optBoolean("is_leader_transformed", false),
                    nextAttackCostDelta = if (p.isNull("next_attack_cost_delta")) null else p.optInt("next_attack_cost_delta"),
                    nextAttackPowerBonus = if (p.isNull("next_attack_power_flat_bonus")) null else p.optInt("next_attack_power_flat_bonus"),
                    bloodlineType = p.optString("bloodline_type").takeIf { it.isNotBlank() && it != "null" },
                    bloodlineElement = p.optString("bloodline_element").takeIf { it.isNotBlank() && it != "null" },
                    engineSkills = engineSkills ?: base.engineSkills,
                )
            )
        }
        // 引擎首发/阵亡换人后 current_idx 已更新（快照首发移至第 0 只，与索引一致）。
        // 共鸣字段（uses_left/cooldown/resonance_magic_name）Rust FFI state_to_json 已于
        // 2026-08-24 起输出（ffi lib.rs side 级），此处自动同步；旧 .so 无字段时回退保留既有值。
        // （共鸣魔法名仅开局快照带 resonance_magic 的队伍有值；共鸣专属确认文案依赖它。）
        return side.copy(
            pets = syncedPets,
            currentIndex = sideJson.optInt("current_idx", side.currentIndex),
            lives = sideJson.optInt("lives", side.lives),
            // 队伍级印记（P0-2 效果总览：主印记 + 共存印记，正/负各自列表）
            marks = parseMarks(sideJson),
            resonanceMagicName = sideJson.optString("resonance_magic_name").takeIf { it.isNotBlank() }
                ?: side.resonanceMagicName,
            resonanceUsesLeft = sideJson.optInt("resonance_uses_left", -1).takeIf { it >= 0 }
                ?: side.resonanceUsesLeft,
            resonanceCooldown = sideJson.optInt("resonance_cooldown", 0).takeIf { it >= 0 }
                ?: side.resonanceCooldown,
            // 暂停字段（Rust 契约 2026-08-23）：choice=null 时本侧等待玩家选择；无 pending 时清空。
            pendingSwitch = parsePendingSwitch(json, sideIdx),
            pendingEvolution = parsePendingEvolution(json, sideIdx),
            pendingSkillReselect = parsePendingSkillReselect(json, sideIdx),
        )
    }

    /** 解析顶层 pending_skill_reselect（Rust state_to_json 2026-08-25 契约：
     *  `{"side_idx":N,"pet_name":"...","extra_skills":["技能1",...]}`；
     *  无字段或 side_idx 不符返回 null 容错（旧 .so 不输出）。 */
    private fun parsePendingSkillReselect(json: JSONObject, sideIdx: Int): PendingSkillReselectInfo? {
        val obj = json.optJSONObject("pending_skill_reselect") ?: return null
        if (obj.optInt("side_idx", -1) != sideIdx) return null
        val extra = obj.optJSONArray("extra_skills")?.let { arr ->
            (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { s -> s.isNotBlank() } }
        } ?: emptyList()
        return PendingSkillReselectInfo(
            sideIdx = sideIdx,
            petName = obj.optString("pet_name").ifBlank { "精灵" },
            extraSkills = extra,
        )
    }

    /**
     * 解析顶层 pending_switch（Rust state_to_json 新增字段，2026-08-23 契约同步）：
     * `{"side_idx":0,"alive_indices":[1,2],"is_faint":true,"choice":null}`。
     * - choice=null（或缺失）表示暂停中等待玩家选择（弹窗）；
     * - side_idx 与本侧不符 / 字段整体缺失（Rust .so 尚未重建）返回 null 容错。
     */
    private fun parsePendingSwitch(json: JSONObject, sideIdx: Int): PendingSwitchInfo? {
        val obj = json.optJSONObject("pending_switch") ?: return null
        if (obj.optInt("side_idx", -1) != sideIdx) return null
        // choice != null 表示该暂停已被处理（玩家已选/引擎自决），不再弹窗
        if (!obj.isNull("choice")) return null
        val alive = obj.optJSONArray("alive_indices")?.let { arr ->
            (0 until arr.length()).map { arr.optInt(it) }
        } ?: emptyList()
        return PendingSwitchInfo(
            aliveIndices = alive,
            isFaint = obj.optBoolean("is_faint", false),
        )
    }

    /** 解析顶层 pending_evolution_direction（choice=null 等待玩家选择；side_idx 不符/字段缺失返回 null）。 */
    private fun parsePendingEvolution(json: JSONObject, sideIdx: Int): PendingEvolutionInfo? {
        val obj = json.optJSONObject("pending_evolution_direction") ?: return null
        if (obj.optInt("side_idx", -1) != sideIdx) return null
        if (!obj.isNull("choice")) return null
        val directions = obj.optJSONArray("directions")?.let { arr ->
            (0 until arr.length()).map { arr.optString(it) }
        } ?: emptyList()
        return PendingEvolutionInfo(
            petId = obj.optString("pet_id"),
            directions = directions,
        )
    }

    /**
     * 构建双方 6 槽快照 JSON（对齐 battle_start SnapBattle 格式，双方各 6 只 + 共鸣魔法名 + 主场方）。
     *
     * 首发契约（2026-09-03）：pets 按队伍槽序原样下发，首发经 side.current_idx 指定
     * （Rust build_state 注入 current_idx；参考端语义 = 顺序恒定 + current 索引）。
     * 不再把首发移到数组最前——否则引擎槽序 ≠ UI 槽序，逐槽状态回写会串位。
     */
    private suspend fun buildSnapshotJson(team1: SideState, team2: SideState, homeSideIdx: Int? = null): String {
        // B3：两侧投影补充（首领形态 + 可学习池）一次解析复用。
        val extras = resolveProjectionExtras(team1.pets + team2.pets)
        val my = JSONObject().put("pets", buildPetsJson(team1.pets, extras))
        // 首发（当前出战）索引：对齐参考端 selectStarter 语义；缺省 0 由引擎兜底。
        my.put("current_idx", team1.currentIndex)
        team1.resonanceMagicItemId?.let { id ->
            ResonanceMagics.byItemId(id)?.name?.let { my.put("resonance_magic", it) }
        }
        val enemy = JSONObject().put("pets", buildPetsJson(team2.pets, extras))
        enemy.put("current_idx", team2.currentIndex)
        team2.resonanceMagicItemId?.let { id ->
            ResonanceMagics.byItemId(id)?.name?.let { enemy.put("resonance_magic", it) }
        }
        val snap = JSONObject().put("my", my).put("enemy", enemy)
        // 主场方（回合末先结算特性与状态效果；对齐 Flutter home_side_idx 选择）
        homeSideIdx?.takeIf { it in 0..1 }?.let { snap.put("home_side_idx", it) }
        return snap.toString()
    }

    /**
     * 一侧 6 只精灵快照（保持队伍槽序，不做任何重排）。
     *
     * 六维下发口径（P1-14 · 对齐参考端 battle_state_initializer：种族值基值 + 满个体 + 性格）：
     * 快照六维 = Rust calculatePetStats(种族值基值, 满个体 60, 槽位性格) 展开后的成品值 —— 引擎
     * 信任快照成品值、不在内部重算（core/ffi SnapPet 契约，to_specs 将六标量原样搬入 PetStatsSpec）。
     * 个体值按参考端 DebugBattle 语义恒满个体（其初始化 IndividualValues.balancedMax()=60，
     * 玩家 IV 不进互搏局）；性格取 slot.nature（中文三段式「固执 物攻+ 魔攻-」，null/中性=无修正）。
     * 能量/能量上限由引擎按特性初始化，此处不传；首发由 [buildSnapshotJson] 的 side.current_idx 指定。
     */
    /** B3：单只精灵投影补充（首领形态 + 可学习池；键 = PetForm.id）。 */
    private data class PetProjectionExtra(
        val leaderForms: List<com.loyshowdown.core.data.model.PetForm>,
        val poolSkills: List<com.loyshowdown.core.data.model.Skill>,
    )

    /**
     * B3（2026-10-27 · 审计 B3-1）：经 BattleTeamSpecBuilder 单点解析首领形态与可学习池
     * （与 AI 对战同源，L1-016 禁投影双口径）。失败降级空值（快照仍可开局，仅无首领化/授予）。
     */
    private suspend fun resolveProjectionExtras(pets: List<SidePet>): Map<String, PetProjectionExtra> {
        val formsById = runCatching {
            petRepository.initialize()
            petRepository.getAllPets().associateBy { it.id }
        }.getOrElse {
            Log.w("LoyShowdown", "[DebugBattleVM] 图鉴加载失败，首领/池投影降级空: $it")
            emptyMap()
        }
        val out = HashMap<String, PetProjectionExtra>()
        for (sp in pets) {
            if (out.containsKey(sp.pet.id)) continue
            val extra = runCatching {
                val resolved = battleTeamSpecBuilder.resolveBattlePet(sp.pet, slot = null, formsById = formsById)
                PetProjectionExtra(resolved.leaderForms, petRepository.skillsForForm(sp.pet.id))
            }.getOrElse {
                Log.w("LoyShowdown", "[DebugBattleVM] 投影解析失败(${sp.pet.petName}): $it")
                PetProjectionExtra(emptyList(), emptyList())
            }
            out[sp.pet.id] = extra
        }
        return out
    }

    private suspend fun buildPetsJson(pets: List<SidePet>, extras: Map<String, PetProjectionExtra>): JSONArray {
        val arr = JSONArray()
        pets.forEach { sp ->
            val bloodline = BloodlineSemantics.resolve(sp.bloodline)
            // 实际六维 = Rust calculatePetStats 同源公式展开（性格生效、IV 满个体 60）；FFI 计算放 IO。
            val stats = withContext(Dispatchers.IO) {
                calculatePetStats(
                    FfiPetBaseStats(
                        sp.pet.hp, sp.pet.attack, sp.pet.magicAttack,
                        sp.pet.defense, sp.pet.magicDefense, sp.pet.speed,
                    ),
                    FfiIndividualValues(60, 60, 60, 60, 60, 60),
                    sp.nature?.ifBlank { null },
                )
            }
            val pet = JSONObject()
                .put("name", sp.pet.petName)
                .put("types", JSONArray(listOfNotNull(sp.pet.primaryType, sp.pet.secondaryType)))
                .put("trait_name", sp.pet.traitName ?: JSONObject.NULL)
                .put("hp", stats.hp)
                .put("attack", stats.attack)
                .put("magic_attack", stats.magicAttack)
                .put("defense", stats.defense)
                .put("magic_defense", stats.magicDefense)
                .put("speed", stats.speed)
                .put("skills", buildSkillsJson(sp.skills))
            // 命格语义（血脉技能门控 + 展示）
            bloodline.first?.let { pet.put("bloodline_type", it) }
            bloodline.second?.let { pet.put("bloodline_element", it) }
            // B3（2026-10-27 · 审计 B3-1）：首领形态投影——单首领也下发 leader_forms
            //（引擎 has_leader_form 只认该字段，此前快照完全未发 ⇒ 进化之力早退
            //「非首领血脉」）；多首领（分支）加发 has_branch_evolution + 方向信息。
            extras[sp.pet.id]?.let { extra ->
                extra.leaderForms.takeIf { it.isNotEmpty() }?.let { leaders ->
                    pet.put("leader_forms", JSONArray(leaders.map { it.formName.ifBlank { it.petName } }))
                    when (leaders.size) {
                        1 -> leaders[0].traitName?.takeIf { it.isNotBlank() }?.let { pet.put("leader_trait_name", it) }
                        else -> {
                            pet.put("has_branch_evolution", true)
                            pet.put(
                                "leader_form_infos",
                                JSONArray(leaders.map { lf ->
                                    JSONObject()
                                        .put("name", lf.formName.ifBlank { lf.petName })
                                        .put("trait_name", lf.traitName ?: JSONObject.NULL)
                                        .put("types", JSONArray(listOfNotNull(lf.primaryType, lf.secondaryType)))
                                }),
                            )
                        }
                    }
                }
                // 可学习技能池（夺目授予候选；此前快照无此字段 ⇒ 池=携带 4 技，授予恒 0）。
                extra.poolSkills.takeIf { it.isNotEmpty() }?.let { pet.put("skill_pool", buildSkillsJson(it)) }
            }
            arr.put(pet)
        }
        return arr
    }

    /**
     * 技能 → 引擎快照 JSON。
     *
     * 技能判定字段（2026-09-21 补齐）：引擎机制（蓄力 / 连击 / 打断 / 迸发 / 应对）
     * 由这组字段驱动。此前仅上报 6 个基础字段，Rust `SnapSkill` 取默认值（全 false）
     * → 蓄力技能被当普通技能当回合直接释放（用户实证）。字段名与 FFI/wasm
     * 快照契约（`core/boundary-common/src/snapshot.rs`）一致。
     */
    private fun buildSkillsJson(skills: List<Skill>): JSONArray {
        val arr = JSONArray()
        for (s in skills) {
            val obj = JSONObject()
                .put("name", s.name)
                .put("power", s.power)
                .put("type", s.type)
                .put("category", s.category)
                .put("priority", s.priority)
                // 能耗真值透传（2026-10-31）：0 能耗保留 0；状态技同样按真实能耗。
                .put("energy_cost", s.cost.coerceAtLeast(0))
                .put("has_additional_effects", s.hasAdditionalEffects)
                .put("transmission", s.transmission)
                .put("has_burst", s.hasBurst)
                .put("counter_type", s.counterType)
                .put("is_combo", s.isCombo)
                .put("is_interrupt", s.isInterrupt)
                .put("is_charge_skill", s.isChargeSkill)
                .put("is_swift", s.isSwift)
                // 数据源 skills.is_common 恒 0 且模型未映射 → 恒 false（非静默：已在交付说明登记）
                .put("is_common", false)
            s.maxHits?.let { obj.put("max_hits", it) }
            // 巧变范围（JSON 字符串 → 对象；空串/非法 JSON 跳过，引擎视为非巧变技能）
            SkillMechanicJson.parseQiaoBianScope(s.qiaoBianScope)?.let { obj.put("qiao_bian_scope", it) }
            // 技能自带冷却（面板回合数；0 = 无。2026-09-25 新增，现状仅「入梦」）
            obj.put("self_cooldown", s.selfCooldown)
            arr.put(obj)
        }
        return arr
    }

    /** 从回合 JSON 提取日志行。 */
    private fun parseLog(json: JSONObject): List<String> {
        val log = json.optJSONArray("log")
        if (log == null || log.length() == 0) return emptyList()
        return (0 until log.length()).map { log.getString(it) }
    }

    /**
     * 队伍级印记解析（Rust state_to_json side 对象，P0-2 效果总览）：
     * 主印记 pos_mark/neg_mark + 共存印记 extra_pos_marks/extra_neg_marks。
     * 每项 `{type, stacks}`；type 为英文标识（wet/dragon/…/dark_surge）。
     */
    private fun parseMarks(sideJson: JSONObject): List<MarkUi> {
        val marks = mutableListOf<MarkUi>()
        fun collect(key: String, isPositive: Boolean) {
            val arr = sideJson.optJSONArray(key) ?: return
            for (i in 0 until arr.length()) {
                val m = arr.optJSONObject(i) ?: continue
                marks.add(MarkUi(type = m.optString("type"), stacks = m.optInt("stacks", 1), isPositive = isPositive))
            }
        }
        // 主印记（单对象，null 表示无）
        sideJson.optJSONObject("pos_mark")?.let { marks.add(MarkUi(type = it.optString("type"), stacks = it.optInt("stacks", 1), isPositive = true)) }
        sideJson.optJSONObject("neg_mark")?.let { marks.add(MarkUi(type = it.optString("type"), stacks = it.optInt("stacks", 1), isPositive = false)) }
        collect("extra_pos_marks", true)
        collect("extra_neg_marks", false)
        return marks
    }

    /**
     * 由快照序列重建回合报告列表（P0-1 结构化渲染）。
     *
     * **回合边界语义**（对齐 Flutter controller 暂停-恢复 + 参考端逐自然回合一条）：
     * - 引擎 `turn` 仅在整回合完成（execute_turn 2.6）后 +1；强制换人/进化方向/夺目
     *   重选等暂停发生在回合内 → 暂停中间态快照的 turn 与前一快照相同（未推进）。
     * - 参考端一次暂停-恢复只产生一条 TurnReport（reusePendingPositions，含暂停前事件）。
     *   故此处：turn 未推进的快照增量先**缓冲**；遇 turn 推进或 finished 才结算为一组
     *   （组内 events/logs = 缓冲 + 本快照增量）。首快照为开局初始态（无新增），从第 2 项起。
     *
     * 快照 diff（── 状态变化 ──）：每组结算时对比「组起始状态快照」与「本快照」
     *   sides[i].pets 逐槽 HP/能量/阵亡变化（对齐 Flutter _formatSnapshotDiff）。
     *
     * 事件转文本行：按 kind 生成可读行 + 类型标签（UI 着色），并带
     * 阶段头分组与异常警告标记（对齐 Flutter turn_report_formatter 骨架）。
     */
    private fun rebuildTurnReports(snapshots: List<String>): List<TurnReportUi> {
        if (snapshots.size < 2) return emptyList()
        val reports = mutableListOf<TurnReportUi>()
        var prevEventsLen = 0
        var prevLogLen = 0
        // 回合边界判定：前一快照 turn（首快照 turn=1 开局态；turn 变化 = 结算一组）
        var prevTurn = JSONObject(snapshots[0]).optInt("turn", 1)
        // 当前组缓冲（暂停中间态增量，turn 未推进时累积，结算时并入）
        var pendingEvents = mutableListOf<ReportEventLineUi>()
        var pendingLogs = mutableListOf<String>()
        // 当前组起始状态快照（组内首个增量前一刻 = 上一结算态；用于快照 diff before）
        var beforeRaw = snapshots[0]
        for (i in 1 until snapshots.size) {
            val cur = JSONObject(snapshots[i])
            val turn = cur.optInt("turn", prevTurn + 1)
            val finished = cur.optBoolean("finished", false)
            val curEvents = cur.optJSONArray("events") ?: JSONArray()
            val curLog = parseLog(cur)
            val deltaEvents = (prevEventsLen until curEvents.length()).mapNotNull { idx ->
                formatEventLine(curEvents.optJSONObject(idx))
            }
            val deltaLogs =
                if (curLog.size > prevLogLen) curLog.subList(prevLogLen, curLog.size) else emptyList()
            // turn 推进 或 分胜负 → 本快照为结算提交；否则为回合内暂停中间态
            val isSettlement = turn != prevTurn || finished
            if (isSettlement) {
                val events = pendingEvents + deltaEvents
                val logs = pendingLogs + deltaLogs
                if (events.isNotEmpty() || logs.isNotEmpty()) {
                    val snapshotLines = formatSnapshotDiff(beforeRaw, snapshots[i])
                    reports.add(
                        TurnReportUi(
                            turn = turn,
                            eventLines = events,
                            snapshotLines = snapshotLines,
                            logLines = logs,
                        )
                    )
                }
                pendingEvents = mutableListOf()
                pendingLogs = mutableListOf()
                // 本组结束状态 = 下一组起始状态（diff before）
                beforeRaw = snapshots[i]
            } else {
                pendingEvents += deltaEvents
                pendingLogs += deltaLogs
            }
            prevTurn = turn
            prevEventsLen = curEvents.length()
            prevLogLen = curLog.size
        }
        return reports
    }

    /**
     * 快照 diff 行（── 状态变化 ──，对齐 Flutter turn_report_formatter._formatSnapshotDiff）：
     * 对比 before/after 双方 sides[i].pets 逐槽：存活→阵亡输出力竭；存活且 HP/能量变化
     * 输出 `HP a→b / max 能量 c→d`。无任何变化时仅保留标题行。
     */
    private fun formatSnapshotDiff(beforeRaw: String, afterRaw: String): List<ReportEventLineUi> {
        val lines = mutableListOf<ReportEventLineUi>()
        val title = ReportEventLineUi(kind = "snapshot", text = "── 状态变化 ──", indent = 0)
        var changed = false
        val before = runCatching { JSONObject(beforeRaw) }.getOrNull() ?: return listOf(title)
        val after = runCatching { JSONObject(afterRaw) }.getOrNull() ?: return listOf(title)
        for (side in 0..1) {
            val beforeSide = before.optJSONArray("sides")?.optJSONObject(side)
            val afterSide = after.optJSONArray("sides")?.optJSONObject(side)
            val beforePets = beforeSide?.optJSONArray("pets") ?: continue
            val afterPets = afterSide?.optJSONArray("pets") ?: continue
            val sideLabel = if (side == 0) "方0" else "方1"
            for (idx in 0 until afterPets.length()) {
                val ap = afterPets.optJSONObject(idx) ?: continue
                if (idx >= beforePets.length()) break
                val bp = beforePets.optJSONObject(idx) ?: continue
                val name = ap.optString("name", "?")
                val beforeHp = bp.optInt("hp", 0)
                val afterHp = ap.optInt("hp", 0)
                val beforeFainted = bp.optBoolean("fainted", false)
                val afterFainted = ap.optBoolean("fainted", false)
                // 存活→阵亡：力竭行
                if (afterFainted && !beforeFainted) {
                    lines.add(
                        ReportEventLineUi(
                            kind = "snapshot",
                            text = "$sideLabel $name: ${beforeHp}→0 (力竭)",
                            indent = 1,
                        )
                    )
                    changed = true
                    continue
                }
                // 存活且 HP / 能量有变化（阵亡态 HP 归 0 不算变化，避免与力竭行重复）
                if (!afterFainted && (beforeHp != afterHp || bp.optInt("energy", 0) != ap.optInt("energy", 0))) {
                    lines.add(
                        ReportEventLineUi(
                            kind = "snapshot",
                            text = "$sideLabel $name: HP ${beforeHp}→${afterHp} / ${ap.optInt("max_hp", afterHp)}" +
                                "  能量 ${bp.optInt("energy", 0)}→${ap.optInt("energy", 0)}",
                            indent = 1,
                        )
                    )
                    changed = true
                }
            }
        }
        return if (changed) listOf(title) + lines else listOf(title)
    }

    /** 单个结构化事件 → 展示行（kind=类型标签供着色；文本尽量可读）。 */
    private fun formatEventLine(e: JSONObject?): ReportEventLineUi? {
        if (e == null) return null
        val kind = e.optString("kind", "unknown")
        val phase = e.optString("phase", "")
        return when (kind) {
            "phase_start" -> ReportEventLineUi(
                kind = "phase",
                text = "[${e.optString("phase_code")} ${e.optString("phase_label")}]",
                indent = 0,
            )
            "damage" -> {
                val dmg = e.optInt("damage", 0)
                val attacker = e.optString("attacker_id", "?")
                val defender = e.optString("defender_id", "?")
                val skill = e.optString("skill_name", "")
                val hpAfter = e.optInt("defender_hp_after", -1)
                val combo = if (e.optInt("hit_count", 1) > 1) "（连击${e.optInt("hit_count")}次）" else ""
                val crit = if (e.optBoolean("crit", false)) " [暴击]" else ""
                val counter = if (e.optBoolean("is_counter_success", false)) "应对！" else ""
                // 异常标记：实际伤害 0（技能可能未命中/被免疫），非应对反击时标警告。
                ReportEventLineUi(
                    kind = "damage",
                    text = "$counter$attacker → $defender「$skill」$combo$crit | 伤害 $dmg" +
                        (if (hpAfter >= 0) "，剩余HP $hpAfter" else ""),
                    isWarning = dmg == 0 && !e.optBoolean("is_counter_success", false),
                    indent = 1,
                )
            }
            "faint" -> ReportEventLineUi(
                kind = "faint",
                text = "${e.optString("pet_id", "?")} 倒下！",
                indent = 1,
            )
            "revive" -> ReportEventLineUi(
                kind = "revive",
                text = "${e.optString("pet_id", "?")} 复活！HP: ${e.optInt("hp_after", 0)}",
                indent = 1,
            )
            "switch" -> ReportEventLineUi(
                kind = "switch",
                text = "换人: ${e.optString("old_pet_id", "?")} → ${e.optString("new_pet_id", "?")}",
                indent = 1,
            )
            "resonance" -> ReportEventLineUi(
                kind = "resonance",
                text = "共鸣魔法触发: ${resonanceTypeLabel(e.optString("resonance_type", "?"))}",
                indent = 1,
            )
            "leader_transform" -> ReportEventLineUi(
                kind = "transform",
                text = "${e.optString("pet_id", "?")} 首领化！",
                indent = 1,
            )
            "form_transform" -> ReportEventLineUi(
                kind = "transform",
                text = "${e.optString("pet_id", "?")} 形态转化！",
                indent = 1,
            )
            "status_applied" -> ReportEventLineUi(
                kind = "status",
                text = "${e.optString("pet_id", "?")} 获得 ${e.optString("status_type", "?")} ${e.optInt("stacks", 1)}层",
                indent = 1,
            )
            "status_tick" -> ReportEventLineUi(
                kind = "status",
                text = "${e.optString("pet_id", "?")} ${e.optString("status_type", "?")} 伤害: ${e.optInt("damage", 0)}",
                indent = 1,
            )
            "status_cleared" -> ReportEventLineUi(
                kind = "status",
                text = "${e.optString("pet_id", "?")} 状态已清除",
                indent = 1,
            )
            "weather_changed" -> ReportEventLineUi(
                kind = "weather",
                text = "天气变化: ${e.optString("weather", "?")}，持续 ${e.optInt("turns", 0)} 回合",
                indent = 1,
            )
            "mark_applied" -> ReportEventLineUi(
                kind = "mark",
                text = "印记附加: ${e.optString("mark_type", "?")} ${e.optInt("stacks", 1)}层",
                indent = 1,
            )
            "mark_consumed" -> ReportEventLineUi(
                kind = "mark",
                text = "印记消耗: ${e.optString("mark_type", "?")} ${e.optInt("stacks", 1)}层",
                indent = 1,
            )
            "stat_stage_changed" -> ReportEventLineUi(
                kind = "stat",
                text = "${e.optString("pet_id", "?")} ${e.optString("stat_name", "?")} ${e.optInt("delta", 0)}",
                indent = 1,
            )
            "trait_triggered" -> ReportEventLineUi(
                kind = "trait",
                text = "${e.optString("pet_id", "?")} 特性[${e.optString("trait_name", "?")}]: ${e.optString("effect_brief", "")}",
                indent = 1,
            )
            "skill_used" -> {
                val counter = if (e.optBoolean("is_counter_success", false)) "应对！" else ""
                ReportEventLineUi(
                    kind = "skill",
                    text = "$counter${e.optString("pet_id", "?")} 使用「${e.optString("skill_name", "?")}」(${e.optString("category", "")})",
                    indent = 1,
                )
            }
            else -> ReportEventLineUi(
                kind = "other",
                text = if (phase.isNotEmpty()) "[$phase] ${e.toString()}" else e.toString(),
                indent = 1,
            )
        }
    }

    /**
     * 从快照 JSON 统一同步渲染字段（回放步进 / 回合结算 / 开局共用）。
     *
     * [finished] 仅由引擎结果决定（回放历史快照带 finished 由 [replayFinished] 传入）；
     * 非回放时清空本侧待提交选择（明暗/共鸣/技能/换人），回放时保持只读。
     */
    private fun applySnapshot(raw: String, finished: Boolean = false, replay: Boolean = false) {
        val json = JSONObject(raw)
        val turn = json.optInt("turn", _uiState.value.turnCount)
        val log = parseLog(json)
        val winner = json.optInt("winner", -1).takeIf { it in 0..1 }
        val team1 = syncSideState(_uiState.value.team1, json, 0)
        val team2 = syncSideState(_uiState.value.team2, json, 1)
        val clearAction = { side: SideState ->
            side.copy(
                pendingSkillIndex = null,
                pendingSwitchIndex = null,
                pendingUseResonance = false,
                pendingSkillChoice = null,
                // P2-5：夺目重选下标仅本回合有效（随快照推进消费/清空；重选暂停由 sync 重新解析）
                pendingReselectSkillIndex = null,
            )
        }
        _uiState.value = _uiState.value.copy(
            turnCount = turn,
            battleFinished = finished,
            winner = winner,
            loading = false,
            // 共鸣魔法后暂停标志（仅实时对局；回放旧快照可能含该字段，不回放展示）
            resonancePause = !replay && json.optBoolean("pause_after_resonance", false) && !finished,
            weather = json.optString("weather", null)?.takeIf { it != "null" && it != "none" && it.isNotEmpty() },
            weatherTurns = json.optInt("weather_turns", 0),
            homeSideIdx = if (json.isNull("home_side_idx")) null else json.optInt("home_side_idx", -1).takeIf { it >= 0 },
            logLines = introLines + log,
            phase = if (finished && !replay) Phase.FINISHED else _uiState.value.phase,
            team1 = if (replay) team1 else clearAction(team1),
            team2 = if (replay) team2 else clearAction(team2),
            // 回合成功结算后清除错误横幅（对齐 Flutter 操作成功清空 errorMessage）
            error = null,
        )
    }
}
