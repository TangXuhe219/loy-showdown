package com.loyshowdown.core.data.model.online

import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.TeamSlot
import com.loyshowdown.core.data.repository.PetRepository
import org.json.JSONArray
import org.json.JSONObject
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 联机队伍规格构建器 —— 将本地 [Team] 序列化为服务端 `TeamSpec` JSON。
 *
 * 契约依据：《Android_联机客户端链路对齐检查表_20260824.md》§1.3。
 *
 * 实现效果（2026-08-24）：
 * - 六维发送**基础种族值**（PetForm.hp/attack/...），个体值由服务端按种族值展开
 *   （对齐 Dart 基线 battle_state_mapper._protoPetToCore：以 pet.maxHp 为 baseStats
 *   + IndividualValues.balancedMax()；Rust 端目前仅消费 max_hp，见对齐表 Srv-P0-1）。
 * - 性格名（nature_name）取槽位性格；特性名（trait_name）取形态特性；
 * - 技能展开：槽位技能 ID → PetRepository.skillsForForm → SkillSpec
 *   （判定字段 is_combo/is_interrupt/is_charge_skill/has_burst/has_additional_effects 按库内真值
 *   上报；2026-09-21 修复此前硬编码 false 导致蓄力/连击/打断/迸发判定在服务端丢失）；
 * - 血脉（bloodline_*）：Rust convert_pet 暂不消费，且 Android 仅存血脉名无系别/元素，
 *   本轮省略（对齐表 Srv-P2 挂起）；
 * - 共鸣魔法：resonance_magic = 队伍共鸣道具 ID 映射名称（104001 光合治愈 /
 *   104002 愿力强化 / 104007 进化之力）。
 *
 * ✅ 符合 L1-001~003（纯数据映射）、L1-013（IO 经 Repository）
 */
@Singleton
class OnlineTeamSpecBuilder @Inject constructor(
    private val petRepository: PetRepository,
) {

    /** 共鸣魔法道具 ID → 名称（对齐 Team.resonanceMagicItemId 注释）。 */
    private val resonanceMagicNames = mapOf(
        104001 to "光合治愈",
        104002 to "愿力强化",
        104007 to "进化之力",
    )

    /**
     * 构建 `TeamSpec` JSON（含完整精灵数据，服务端权威消费）。
     *
     * 空槽/无效精灵跳过；队伍全空返回 `{name, pets:[]}`（由上层拦截空队伍）。
     */
    suspend fun build(team: Team): JSONObject {
        val pets = JSONArray()
        for (slot in team.slots) {
            val formUid = slot.petFormId ?: continue
            val form = petRepository.getPetById(formUid) ?: continue
            pets.put(buildPetSpec(slot, form))
        }
        val resonance = team.resonanceMagicItemId?.let { resonanceMagicNames[it] }
        return JSONObject().apply {
            put("name", team.name.ifBlank { "我的队伍" })
            put("pets", pets)
            if (resonance != null) put("resonance_magic", resonance)
        }
    }

    /** 槽位 + 形态 → PetSpec JSON（字段名与 battle-protocol PetSpec serde 对齐，snake_case）。 */
    private suspend fun buildPetSpec(slot: TeamSlot, form: PetForm): JSONObject {
        val skills = JSONArray()
        val pickedSkills = pickSkills(form.id, slot.skills)
        for (s in pickedSkills) {
            skills.put(buildSkillSpec(s))
        }
        return JSONObject().apply {
            put("id", form.id)
            put("name", form.petName)
            form.formName.takeIf { it.isNotBlank() }?.let { put("form_name", it) }
            // 基础种族值（服务端展开个体值；HP 单独用于入场 max_hp）。
            put("max_hp", form.hp)
            put("attack", form.attack)
            put("magic_attack", form.magicAttack)
            put("defense", form.defense)
            put("magic_defense", form.magicDefense)
            put("speed", form.speed)
            slot.nature?.takeIf { it.isNotBlank() }?.let { put("nature_name", it) }
            form.traitName?.takeIf { it.isNotBlank() }?.let { put("trait_name", it) }
            form.leaderTraitName?.takeIf { it.isNotBlank() }?.let { put("leader_trait_name", it) }
            slot.ballType?.takeIf { it.isNotBlank() }?.let { put("ball_type", it) }
            put("skills", skills)
        }
    }

    /** 技能 ID 列表 → 形态可学技能展开（去重、取前 4，对齐本地对战 buildSkillsJson）。 */
    private suspend fun pickSkills(formUid: String, skillIds: List<Int>): List<Skill> {
        val all = petRepository.skillsForForm(formUid)
        return if (skillIds.isEmpty()) {
            all.distinctBy { it.id }.take(4)
        } else {
            all.filter { it.id in skillIds }.distinctBy { it.id }.take(4)
        }
    }

    /**
     * Skill → SkillSpec JSON（convert_skill 消费字段全量对齐）。
     *
     * 判定字段口径（2026-09-21 修复）：`has_additional_effects` / `has_burst` /
     * `is_combo` / `is_interrupt` / `is_charge_skill` 此前**硬编码 false**
     * （原注释「缺失的高级标记位给默认值」），而 Android `Skill` 模型早已由
     * `PetRepository` 从种子库映射出真值 → 上报值恒假，服务端引擎丢失蓄力 / 连击 /
     * 打断 / 迸发判定（用户实证：蓄力技能一回合直接释放）。现按真值上报，
     * 与 Web `teamToServerSpec.skillToServerSpec` 逐字段同口径（L1-012 同名同义）。
     *
     * 2026-09-21 追加：`is_swift` 已由数据侧补齐（skills.is_swift，见
     * `tools/backfill_skill_mechanic_flags.py`）并经 FFI 透出，此处改为上报真值。
     * 仍恒 false 的一项（数据源全 0，非静默）：`is_common`（模型未映射且库内全 0）。
     */
    private fun buildSkillSpec(s: Skill): JSONObject = JSONObject().apply {
        put("id", s.id.toString())
        put("name", s.name)
        put("power", s.power)
        put("type", s.type)
        put("category", s.category)
        put("priority", s.priority)
        // 与本地对战 buildSkillsJson 一致：无威力技能不耗能。
        put("cost", if (s.power > 0) s.cost.coerceAtLeast(1) else 0)
        s.maxHits?.let { put("max_hits", it) }
        put("has_additional_effects", s.hasAdditionalEffects)
        put("transmission", s.transmission)
        put("has_burst", s.hasBurst)
        put("counter_type", s.counterType)
        put("is_combo", s.isCombo)
        put("is_interrupt", s.isInterrupt)
        put("is_charge_skill", s.isChargeSkill)
        put("is_swift", s.isSwift)
        put("is_common", false)
        // 巧变范围（JSON 字符串 → 对象；空串/非法 JSON 跳过 = 非巧变技能）
        SkillMechanicJson.parseQiaoBianScope(s.qiaoBianScope)?.let { put("qiao_bian_scope", it) }
        // 技能自带冷却（面板回合数；0 = 无。2026-09-25 新增，现状仅「入梦」）
        put("self_cooldown", s.selfCooldown)
    }
}
