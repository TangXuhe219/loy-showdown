package com.loyshowdown.core.data.repository

import android.util.Log
import com.loyshowdown.core.data.model.BloodlineSemantics
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.ResonanceMagics
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.TeamSlot
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import uniffi.loy_showdown_ffi.FfiIndividualValues
import uniffi.loy_showdown_ffi.FfiPetBaseStats
import uniffi.loy_showdown_ffi.calculatePetStats

/**
 * 开局快照构建器（P1-14 · 2026-09-16 自 BattleViewModel 下沉，L1-003/L2-004：
 * 快照组装属业务逻辑，须在数据层且可脱离 UI 独立测试）。
 *
 * 双投影同源：一次解析产出「引擎 SnapBattle 入参」与「参考端 TeamSpec 快照」两份 JSON，
 * 保证落库快照 = 引擎实际入参，禁止两套口径（快照造假即 L1-019）。
 *
 * 契约锚点（逐一核对自参考端源码）：
 * - 引擎入参：core/ffi SnapPet（name/types/trait_name/hp/six stats/skills/nature_name/
 *   base_stats/leader_forms/bloodline_type/bloodline_element）。
 * - TeamSpec 快照：battle_protocol team_spec.dart（3 字段）+ pet_spec.dart（PetSpec 23 字段、
 *   DevolutionStageSpec 10 字段、LeaderFormSpec 6 字段、LeaderBaseStatsSpec 6 字段）。
 * - 六维折算：Rust calculatePetStats(种族值, 槽位 IV, 槽位性格)（对齐参考端 team_adapter.toPetSpec）。
 * - 血脉兜底（参考端 2026-07-13 规则）：不存在「无血脉」精灵，未选血脉 → 主系系别血脉。
 *
 * ✅ 符合 L1-003（业务逻辑下沉）、L1-013（IO 经 Repository 层）、L1-018（数值经 Rust Core 计算）
 */
@Singleton
class BattleTeamSpecBuilder @Inject constructor(
    private val petRepository: PetRepository,
) {

    /** JSON 可空字符串兜底（null → JSONObject.NULL，避免 put 重载歧义）。 */
    internal fun optStr(v: String?): Any = v ?: JSONObject.NULL

    /**
     * 单只精灵的对局解析结果：引擎入参与 TeamSpec 快照共用同一份解析。
     */
    data class ResolvedBattlePet(
        val form: PetForm,
        /** 队伍槽位（AI 生成敌队无槽位 = null：无 IV/性格/咕噜球配置）。 */
        val slot: TeamSlot?,
        /** 实际六维 [hp, atk, matk, def, mdef, spd]（有槽位 = IV×性格折算；无槽位 = 种族原值）。 */
        val stats: IntArray,
        val bloodlineType: String?,
        val bloodlineElement: String?,
        /** 家族首领形态（0 = 无；1 = 单首领；≥2 = 分支进化），按形态名排序保证稳定。 */
        val leaderForms: List<PetForm>,
        /** 退化链（初始形态 → 当前形态升序；单首领且非分支时末尾追加首领形态）。 */
        val chain: List<PetForm>,
        /** 正向进化目标形态（家族链"下一阶非首领形态"；null = 已是最终形态/无家族）。
         *  引擎 EvolutionForm 数据源（腾挪/保卫/好象坏象 特性消费）。 */
        val evolutionForm: PetForm?,
        /** 技能（引擎入参与 TeamSpec.skills 同源；空槽位取可学前 4）。 */
        val skills: List<Skill>,
        /** B3（2026-10-27 · 审计 B3-1）：可学习技能池（夺目等「授予池」数据源）。 */
        val skillPool: List<Skill>,
    )

    /**
     * 解析单只精灵（对齐参考端 team_adapter.toPetSpec 语义，见类注释）。
     */
    suspend fun resolveBattlePet(
        form: PetForm,
        slot: TeamSlot?,
        formsById: Map<String, PetForm>,
    ): ResolvedBattlePet {
        val bloodline = BloodlineSemantics.resolve(slot?.bloodline)
        // 血脉兜底：resolve 未命中（null/未知血脉名）时用主系作系别血脉
        val bloodlineType = bloodline.first ?: "type"
        val bloodlineElement = bloodline.second ?: form.primaryType
        // 实际六维：Rust 同源公式展开（性格生效）；FFI 计算放 IO（L2-017）。无槽位（AI 敌队）
        // 不做 IV 折算，直接用种族原值（与 Web randomTeamGenerator 同口径，不伪造个体配置）。
        val stats: IntArray = if (slot != null) {
            val s = withContext(Dispatchers.IO) {
                calculatePetStats(
                    FfiPetBaseStats(form.hp, form.attack, form.magicAttack, form.defense, form.magicDefense, form.speed),
                    FfiIndividualValues(slot.ivHp, slot.ivAttack, slot.ivMagicAttack, slot.ivDefense, slot.ivMagicDefense, slot.ivSpeed),
                    slot.nature?.ifBlank { null },
                )
            }
            intArrayOf(s.hp, s.attack, s.magicAttack, s.defense, s.magicDefense, s.speed)
        } else {
            intArrayOf(form.hp, form.attack, form.magicAttack, form.defense, form.magicDefense, form.speed)
        }
        // 家族首领形态（分支进化判定 = 多首领形态，对齐参考端 isBranchEvolution）；
        // familyId 空（数据缺口）不跨家族误匹配
        val leaderForms = if (form.familyId.isBlank()) {
            emptyList()
        } else {
            formsById.values
                .filter { it.familyId == form.familyId && it.isLeaderForm }
                .sortedBy { it.formName }
        }
        // 退化链：从当前形态沿 evolvesFromUid 头插追溯（升序）；单首领且非分支时末尾追加首领形态
        val ancestors = ArrayList<PetForm>()
        var cur: PetForm? = form
        var guard = 0
        while (cur != null && guard++ < 8) {
            ancestors.add(0, cur)
            cur = cur.evolvesFromUid?.let { formsById[it] }
        }
        val chain = if (leaderForms.size == 1) ancestors + leaderForms[0] else ancestors
        // 正向进化目标形态（对齐 Web buildEvolutionForm / Dart mapper 设计注释）：
        // 家族非首领形态按 evolutionStage 升序，取当前形态的**下一阶**；已是最终 → null
        val evolutionForm = if (form.familyId.isBlank()) {
            null
        } else {
            val stages = formsById.values
                .filter { it.familyId == form.familyId && !it.isLeaderForm }
                .sortedBy { it.evolutionStage }
            val pos = stages.indexOfFirst { it.id == form.id }
            if (pos >= 0 && pos + 1 < stages.size) stages[pos + 1] else null
        }
        // 技能：槽位配置优先，空配置取前 4 可学（引擎默认配招口径）
        val allSkills = petRepository.skillsForForm(form.id)
        val picked = if (slot == null || slot.skills.isEmpty()) {
            allSkills.distinctBy { it.id }.take(4)
        } else {
            allSkills.filter { it.id in slot.skills }.distinctBy { it.id }.take(4)
        }
        return ResolvedBattlePet(form, slot, stats, bloodlineType, bloodlineElement, leaderForms, chain, evolutionForm, picked, allSkills)
    }

    /**
     * 引擎 SnapPet JSON（引擎入参保真）：折算六维 + base_stats（种族值，浮窗伤害
     * 范围枚举消费）+ nature_name + 分支首领形态名（进化之力方向弹窗数据源）+ 血脉语义。
     */
    fun enginePetJson(rp: ResolvedBattlePet): JSONObject {
        val f = rp.form
        val pet = JSONObject()
            .put("name", f.petName)
            .put("types", JSONArray(listOfNotNull(f.primaryType, f.secondaryType)))
            .put("trait_name", optStr(f.traitName))
            .put("hp", rp.stats[0])
            .put("attack", rp.stats[1])
            .put("magic_attack", rp.stats[2])
            .put("defense", rp.stats[3])
            .put("magic_defense", rp.stats[4])
            .put("speed", rp.stats[5])
            .put("skills", engineSkillsJson(rp.skills))
        rp.slot?.nature?.ifBlank { null }?.let { pet.put("nature_name", it) }
        pet.put(
            "base_stats",
            JSONObject()
                .put("hp", f.hp).put("attack", f.attack).put("magic_attack", f.magicAttack)
                .put("defense", f.defense).put("magic_defense", f.magicDefense).put("speed", f.speed),
        )
        // 公式个体（ADR-383）：等级变化时引擎据此 + 种族值 + 性格全量重算六维。
        // 无槽位（AI 敌队/协议观测）= 不发（None）→ 引擎回退面板等比缩放。
        rp.slot?.let { slot ->
            pet.put(
                "ivs",
                JSONObject()
                    .put("hp", slot.ivHp).put("attack", slot.ivAttack).put("magic_attack", slot.ivMagicAttack)
                    .put("defense", slot.ivDefense).put("magic_defense", slot.ivMagicDefense).put("speed", slot.ivSpeed),
            )
        }
        // B3（2026-10-27 · ADR-201 D4 审计项）：leader_forms **单首领也下发**——引擎
        // has_leader_form 只认该字段，此前仅多首领（分支）下发 ⇒ 单首领精灵（如独角兽
        // 家族）进化之力在本地对战直接早退「非首领血脉」。空 form_name 用 petName 兜底
        //（库内首领形态 form_name 可为空，引擎 transform 以该名切换展示）。
        if (rp.leaderForms.isNotEmpty()) {
            pet.put("leader_forms", JSONArray(rp.leaderForms.map { it.formName.ifBlank { it.petName } }))
        }
        // 首领化特性（快照方言 leader_trait_name / leader_form_infos，2026-09-25
        // 审计 P0-2 修复配套）：此前快照未携带 ⇒ 本地对战首领化只翻标记不切特性。
        // 单首领形态直传特性名；分支进化下发方向信息（引擎按玩家所选方向应用
        // 特性/名称/属性，对齐 Dart effectiveTraitName）。
        when {
            rp.leaderForms.size == 1 ->
                pet.put("leader_trait_name", optStr(rp.leaderForms[0].traitName))
            rp.leaderForms.size > 1 -> pet.put(
                "leader_form_infos",
                JSONArray(rp.leaderForms.map { lf ->
                    JSONObject()
                        .put("name", lf.formName.ifBlank { lf.petName })
                        .put("trait_name", optStr(lf.traitName))
                        .put(
                            "types",
                            JSONArray(listOfNotNull(lf.primaryType, lf.secondaryType)),
                        )
                }),
            )
        }
        // B3（2026-10-27 · 审计 B3-1）：下发可学习技能池（夺目授予候选）——此前快照无
        // skill_pool ⇒ 引擎池=携带 4 技，候选恒空（「进化后没有额外 3 技能」根因之二）。
        if (rp.skillPool.isNotEmpty()) {
            pet.put("skill_pool", engineSkillsJson(rp.skillPool))
        }
        pet.put("bloodline_type", optStr(rp.bloodlineType))
        pet.put("bloodline_element", optStr(rp.bloodlineElement))
        // 体重（kg，区间中值）：体重挡位技能数据源（2026-09-25 体重管线）
        pet.put("weight", weightKg(f))
        // 正向进化目标形态（腾挪/保卫/好象坏象；家族链下一阶非首领形态）
        pet.put("evolution_form", evolutionFormJson(rp))
        return pet
    }


    /** 体重（引擎 kg 口径）：官方区间中值（克 → kg）；null = 未注入（体重技降级）。 */
    fun weightKg(f: PetForm): Any =
        if (f.weightMin == null && f.weightMax == null) {
            JSONObject.NULL
        } else {
            val min = (f.weightMin ?: f.weightMax) as Double
            val max = (f.weightMax ?: f.weightMin) as Double
            (min + max) / 2 / 1000.0
        }

    /** 开局快照产物（引擎输入 + 双方 TeamSpec 快照）。 */
    data class OpeningSnapshots(
        /** Rust SnapBattle 输入 JSON（`{"my":...,"enemy":...}`）。 */
        val snapJson: String,
        val enemyName: String,
        /** 我方 TeamSpec 快照 JSON（构建失败 null = 不落库不伪造，L1-019）。 */
        val mySpecJson: String?,
        /** 敌方 TeamSpec 快照 JSON。 */
        val enemySpecJson: String?,
    )

    /**
     * 开局快照组装（引擎 SnapBattle 输入 + 双方 TeamSpec 快照一次性同源构建）。
     * 我方按队伍槽序解析（空槽跳过）；敌方按 [enemyForms]（匹配页生成 / 随机兜底池），
     * 无个体配置（slot=null：种族原值 + 技能池前 4 兜底）。
     */
    suspend fun buildOpeningSnapshots(team: Team, enemyForms: List<PetForm>): OpeningSnapshots =
        buildOpeningSnapshots(team, enemyForms, enemySlots = List(enemyForms.size) { null })

    /**
     * 开局快照组装（敌方带槽位配置变体，ADR-113 选秀反制模式）。
     *
     * [enemySlots] 与 [enemyForms] 按下标对应（null = 该敌方精灵无个体配置）：
     * 选秀模式的 AI 三只由 wiki 常见配装物化（性格/天分 IV/血脉/携带率 top4 技能），
     * 经槽位走与我方完全相同的解析链（六维折算 + 血脉语义 + 技能配置），保证
     * 「引擎实际入参 = 落库 TeamSpec 快照」双投影同源口径不变（L1-019）。
     */
    suspend fun buildOpeningSnapshots(
        team: Team,
        enemyForms: List<PetForm>,
        enemySlots: List<TeamSlot?>,
    ): OpeningSnapshots {
        val formsById = withContext(Dispatchers.IO) { petRepository.getAllPets().associateBy { it.id } }
        // 我方（保持队伍槽序，空槽跳过）
        val myResolved = team.slots.mapNotNull { slot ->
            val uid = slot.petFormId ?: return@mapNotNull null
            val form = formsById[uid] ?: petRepository.getPetById(uid) ?: return@mapNotNull null
            resolveBattlePet(form, slot, formsById)
        }
        val mySide = JSONObject().put("pets", JSONArray(myResolved.map { enginePetJson(it) }))
        team.resonanceMagicItemId?.let { id ->
            ResonanceMagics.byItemId(id)?.name?.let { mySide.put("resonance_magic", it) }
        }
        // 敌方（带配置槽位 = 按配置折算；null 槽位 = 无个体配置，种族原值）
        val enemyResolved = enemyForms.mapIndexed { i, form ->
            resolveBattlePet(form, enemySlots.getOrNull(i), formsById)
        }
        val enemyName = "AI 对手"
        val enemySide = JSONObject().put("pets", JSONArray(enemyResolved.map { enginePetJson(it) }))
        val snapJson = "{\"my\":$mySide,\"enemy\":$enemySide}"
        val mySpec = teamSpecJson(team.name.ifBlank { "我的队伍" }, myResolved, team.resonanceMagicItemId)
        val enemySpec = teamSpecJson(enemyName, enemyResolved, null)
        return OpeningSnapshots(snapJson, enemyName, mySpec?.toString(), enemySpec?.toString())
    }

    /**
     * 参考端 TeamSpec 快照 JSON（契约 = battle_protocol：TeamSpec 3 字段 + PetSpec 23 字段，
     * 序列化键逐一核对自参考端 toJson 实现）。
     * skills 投影 Android Skill 模型可用字段（name/power/type/category/priority/cost/max_hits）；
     * 参考端 17 字段 SkillSpec 的传输/爆发/明暗/巧变等字段 Android 模型未建模，登记债不伪造。
     */
    fun teamSpecJson(name: String, pets: List<ResolvedBattlePet>, resonanceItemId: Int?): JSONObject? {
        if (pets.isEmpty()) return null
        val root = JSONObject()
            .put("name", name)
            .put("pets", JSONArray(pets.map { petSpecJson(it) }))
        resonanceItemId?.let { id ->
            ResonanceMagics.byItemId(id)?.name?.let { root.put("resonance_magic", it) }
        }
        return root
    }

    /** PetSpec（23 字段，键名逐一对齐参考端 pet_spec.dart toJson）。 */
    fun petSpecJson(rp: ResolvedBattlePet): JSONObject {
        val f = rp.form
        val isBranch = rp.leaderForms.size > 1
        val singleLeader = rp.leaderForms.singleOrNull()
        // initial_evolution_index（参考端口径）：有退化链时，单首领非分支 = 倒数第二位，否则 = 末位
        val chainLen = rp.chain.size
        val initialIdx = when {
            chainLen <= 1 -> null
            singleLeader != null && !isBranch -> chainLen - 2
            else -> chainLen - 1
        }
        return JSONObject()
            .put("id", f.packetFormId?.toString() ?: f.id)
            // ADR-247：统计形态身份（`PetForm.id` = 种子库 form_uid；名字只作展示）。
            // 服务端 uploaded 统计键只认 form_uid，昵称/改名不影响统计。
            .put("form_uid", f.id)
            .put("name", f.petName)
            .put("form_name", optStr(f.formName.ifBlank { null }))
            .put("max_hp", rp.stats[0])
            .put("attack", rp.stats[1])
            .put("magic_attack", rp.stats[2])
            .put("defense", rp.stats[3])
            .put("magic_defense", rp.stats[4])
            .put("speed", rp.stats[5])
            .put("type1", f.primaryType)
            .put("type2", optStr(f.secondaryType))
            .put("nature_name", optStr(rp.slot?.nature?.ifBlank { null }))
            .put("trait_name", optStr(f.traitName))
            .put("leader_trait_name", optStr(if (isBranch) null else singleLeader?.traitName))
            .put("leader_name", optStr(if (isBranch) null else singleLeader?.petName))
            .put("leader_base_stats", if (isBranch || singleLeader == null) JSONObject.NULL else baseStatsJson(singleLeader))
            .put("bloodline_type", optStr(rp.bloodlineType))
            .put("weight", weightKg(rp.form))
            .put("evolution_form", evolutionFormJson(rp))
            .put("bloodline_element", optStr(rp.bloodlineElement))
            .put("devolution_chain", devolutionChainJson(rp))
            .put("initial_evolution_index", initialIdx ?: JSONObject.NULL)
            .put("ball_type", optStr(rp.slot?.ballType?.takeIf { it.isNotBlank() && it != "none" }))
            .put("leader_forms", if (isBranch) JSONArray(rp.leaderForms.map { leaderFormSpecJson(it) }) else JSONObject.NULL)
            .put("skills", specSkillsJson(rp.skills))
            .apply {
                // 公式个体（ADR-383）：TeamSpec 侧同步携带；无槽位 = 缺省（None）。
                rp.slot?.let { slot ->
                    put(
                        "ivs",
                        JSONObject()
                            .put("hp", slot.ivHp).put("attack", slot.ivAttack).put("magic_attack", slot.ivMagicAttack)
                            .put("defense", slot.ivDefense).put("magic_defense", slot.ivMagicDefense).put("speed", slot.ivSpeed),
                    )
                }
            }
    }

    /** 六维对象（leader_base_stats 投影，键名对齐 LeaderBaseStatsSpec.toJson）。 */
    fun baseStatsJson(f: PetForm): JSONObject = JSONObject()
        .put("hp", f.hp).put("attack", f.attack).put("magic_attack", f.magicAttack)
        .put("defense", f.defense).put("magic_defense", f.magicDefense).put("speed", f.speed)

    /** 退化链（DevolutionStageSpec.toJson 键名；单形态精灵为 NULL）。 */
    fun devolutionChainJson(rp: ResolvedBattlePet): Any {
        if (rp.chain.size <= 1) return JSONObject.NULL
        return JSONArray(rp.chain.map { f ->
            JSONObject()
                .put("name", f.petName)
                .put("trait_name", optStr(f.traitName))
                .put("hp", f.hp).put("attack", f.attack).put("magic_attack", f.magicAttack)
                .put("defense", f.defense).put("magic_defense", f.magicDefense).put("speed", f.speed)
                .put("type1", f.primaryType)
                .put("type2", optStr(f.secondaryType))
        })
    }

    /** 正向进化目标形态（引擎 EvolutionForm / 协议 DevolutionStageSpec 同构键名；null 兜底）。 */
    fun evolutionFormJson(rp: ResolvedBattlePet): Any {
        val f = rp.evolutionForm ?: return JSONObject.NULL
        return JSONObject()
            .put("name", f.petName)
            .put("trait_name", optStr(f.traitName))
            .put("type1", f.primaryType)
            .put("type2", optStr(f.secondaryType))
            .put("hp", f.hp).put("attack", f.attack).put("magic_attack", f.magicAttack)
            .put("defense", f.defense).put("magic_defense", f.magicDefense).put("speed", f.speed)
    }

    /** 分支首领形态（LeaderFormSpec.toJson 键名；token_icon_path Android 无信物图标资源恒 null）。 */
    fun leaderFormSpecJson(f: PetForm): JSONObject = JSONObject()
        .put("name", f.petName)
        .put("base_stats", baseStatsJson(f))
        .put("type1", f.primaryType)
        .put("type2", optStr(f.secondaryType))
        .put("trait_name", optStr(f.traitName))
        .put("token_icon_path", JSONObject.NULL)

    /** 引擎 SnapSkill 投影（能量下限 1 兜底）。 */
    fun engineSkillsJson(skills: List<Skill>): JSONArray {
        val arr = JSONArray()
        for (s in skills) {
            arr.put(
                JSONObject()
                    .put("name", s.name)
                    .put("power", s.power)
                    .put("type", s.type)
                    .put("category", s.category)
                    .put("priority", s.priority)
                    // 能耗真值透传（2026-10-31）：0 能耗保留 0；状态技也按真实能耗
                    //（旧 `if (power>0) 1 else 0` 会把 3 能耗状态技当免费，且 0 能耗攻击技抬成 1）。
                    .put("energy_cost", s.cost.coerceAtLeast(0))
            )
        }
        return arr
    }

    /** TeamSpec.skills 投影（SkillSpec 可用字段子集，键名对齐参考端 skill_spec.dart toJson）。 */
    fun specSkillsJson(skills: List<Skill>): JSONArray {
        val arr = JSONArray()
        for (s in skills) {
            arr.put(
                JSONObject()
                    .put("name", s.name)
                    .put("power", s.power)
                    .put("type", s.type)
                    .put("category", s.category)
                    .put("priority", s.priority)
                    .put("cost", s.cost)
                    .put("max_hits", s.maxHits ?: JSONObject.NULL)
            )
        }
        return arr
    }

    companion object {
        private const val TAG = "BattleTeamSpecBuilder"
    }
}
