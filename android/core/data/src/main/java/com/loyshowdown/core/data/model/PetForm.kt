package com.loyshowdown.core.data.model

import com.loyshowdown.core.data.constants.PetAssetMap

/**
 * 精灵形态数据类。
 *
 * 对应 Rust core 中 PetForm 结构体。
 * 属性命名采用驼峰式，与 Rust 端 snake_case 通过 UniFFI 自动转换。
 *
 * @param id 形态唯一标识（种子库 form_uid，字符串）
 * @param pokedexNo 图鉴编号
 * @param petName 精灵名称
 * @param formName 形态名称
 * @param primaryType 主属性（英文枚举名，如 "light"、"water"）
 * @param secondaryType 副属性（可为 null）
 * @param hp 生命值
 * @param attack 物理攻击
 * @param magicAttack 魔法攻击
 * @param defense 物理防御
 * @param magicDefense 魔法防御
 * @param speed 速度
 * @param traitName 特性名称
 * @param leaderTraitName 统领特性名称（真实种子库无此列，恒为 null）
 * @param description 形态描述（seed_rust.db description 列）
 * @param evolvesFromUid 进化来源形态 UID（null = 基础形态/无进化来源）
 * @param familyId 家族 ID（同进化链共享）
 * @param evolutionStage 进化阶段（0 = 基础形态）
 * @param heightMin/heightMax 身高范围（厘米，可为 null）
 * @param weightMin/weightMax 体重范围（克，可为 null）
 */
data class PetForm(
    val id: String,
    val pokedexNo: Int,
    val petName: String,
    val formName: String,
    val primaryType: String,
    val secondaryType: String?,
    val hp: Int,
    val attack: Int,
    val magicAttack: Int,
    val defense: Int,
    val magicDefense: Int,
    val speed: Int,
    val traitName: String?,
    val leaderTraitName: String?,
    val description: String = "",
    val evolvesFromUid: String? = null,
    val familyId: String = "",
    val evolutionStage: Int = 0,
    val heightMin: Double? = null,
    val heightMax: Double? = null,
    val weightMin: Double? = null,
    val weightMax: Double? = null,
    /**
     * 是否首领形态。
     *
     * 2026-08-24（数据契约缺口修复）：源库 is_leader_form 列全表 594 行恒为 0（未填），
     * 实际由 [formType] == "leader" 推导（见 PetRepository.toPetForm），对齐 Flutter 以
     * formType 过滤首领语义。请勿再直接用 FFI 原始 isLeaderForm 值。
     */
    val isLeaderForm: Boolean = false,
    /**
     * 形态类型（default / variant / leader；对齐 Flutter PetForm.formType / pet_forms.form_type）。
     *
     * 2026-08-24（数据契约缺口修复）：种子库补 form_type 列并暴露到 FFI。权威区分普通/变体/首领
     * 形态（is_leader_form 列在源库部分行未填对——如"霜翼领主"form_type=leader 但 is_leader_form=0），
     * 形态选择/首领过滤应优先用此字段。
     */
    val formType: String = "default",
    /**
     * 数据包原始形态 ID（pak-public-kit 形态级 id；对齐 Flutter PetForm.packetFormId）。
     *
     * 2026-08-24（数据契约缺口修复）：种子库补列，当前数据源未填（恒 null），在线匹配 form.id
     * 契约字段就绪。
     */
    val packetFormId: Int? = null,
    /**
     * 游戏内精灵级 ID（pak-public-kit baseConfId；对齐 Flutter PetForm.gamePetId）。
     *
     * 2026-08-24（数据契约缺口修复）：种子库补列并暴露到 FFI；同 pokedex_no 多形态共享，
     * 辅助匹配溯源（如圣光/圣草/圣水迪莫共享同一 game_pet_id）。
     */
    val gamePetId: Int? = null,
    // ── i18n 英文列（ADR-010，为空则回退中文列） ──
    val petNameEn: String = "",
    val formNameEn: String = "",
    val traitNameEn: String = "",
    val leaderTraitNameEn: String = "",
    val descriptionEn: String = "",
    // ── 资源列（2026-08-28 资源透传契约补齐，直接透传 seed_rust.db 原始值，归一化交给消费端） ──
    /**
     * 精灵立绘资源路径（pet_forms.sprite_url，原始值可为 null）。
     *
     * 2026-08-28（资源透传契约补齐）：此前 FFI 未选取该列，UI 无法获知权威路径，
     * 只能依赖硬编码 `PetAssetMap`（精灵名→拼音）回退重构 `images/sprites/pets/JL_*.webp`。
     * 现直接透传 DB 原始值（格式多为旧目录 `assets/sprites/pets/JL_{pinyin}.png`），
     * 由消费端按平台资源布局归一化 + 回退，避免把平台路径约定耦合进数据层。
     */
    val spriteUrl: String? = null,
    /**
     * 精灵头像远程 URL（pet_forms.icon_url，可为 null）。
     *
     * 2026-08-28：透传 DB 原始 patchwiki 远程 URL（以 .png 结尾的图床链接）。
     * 与本地小头像（head/head_big）资源体系不同，消费端按需决定是否走网络。
     */
    val iconUrl: String? = null,
    // ── ADR-035（2026-08-31）图鉴扩展字段（seed_rust.db pet_forms 列，旧 seed.db 实拷） ──
    /**
     * 分布信息（pet_forms.distribution，可为 null；规则「保持原值不被更新」，
     * 对齐 Flutter Pet.distribution）。
     */
    val distribution: String? = null,
    /** 星光值（pet_forms.star_value，0=未知/无；对齐 Flutter PetForm.starValue）。 */
    val starValue: Int = 0,
    /** 洛克贝（pet_forms.review_price，0=未知/无；对齐 Flutter PetForm.reviewPrice）。 */
    val reviewPrice: Int = 0,
    /** 种族值总和（pet_forms.stat_total，0=未知/无；对齐 Flutter PetForm.statTotal）。 */
    val statTotal: Int = 0,
    /** 性别比（pet_forms.gender_ratio，空串=未知；对齐 Flutter PetForm.genderRatio）。 */
    val genderRatio: String = "",
    /** 蛋组（pet_forms.egg_group，空串=未知；对齐 Flutter PetForm.eggGroup）。 */
    val eggGroup: String = "",
    /** 天赋列表 JSON（pet_forms.talent_list，'[]'=无；对齐 Flutter PetForm.talentList）。 */
    val talentList: String = "[]",
    /** 话题列表 JSON（pet_forms.topic_list，'[]'=无；对齐 Flutter PetForm.topicList）。 */
    val topicList: String = "[]",
    /** 是否主形态（pet_forms.is_primary_form；对齐 Flutter PetForm.isPrimaryForm）。 */
    val isPrimaryForm: Boolean = false,
    /**
     * 进化等级条件（pet_forms.evolve_level，由 pet_evolution_chain 的 is_current 行派生；
     * 已含 "Lv." 前缀如 "Lv.16"，空 = 无等级条件；对齐 Flutter PetForm.evolveLevel）。
     */
    val evolveLevel: String = "",
    /**
     * 进化条件文本（pet_forms.evolve_condition，由 pet_evolution_chain 的 is_current 行派生；
     * 如 "无法进化"，空 = 无条件文本；对齐 Flutter PetForm.evolveCondition）。
     */
    val evolveCondition: String = "",
    /**
     * 特性身份键（ADR-262，2026-11-03）：指向 `traits.trait_uid`，精灵↔特性的唯一关联键。
     *
     * 同名不同效果的特性（如「游戏的本质」入场随机 1~6 点 vs 1~20 点）只能靠它区分；
     * 取特性描述应优先 `PetRepository.traitDescriptionByUid(traitUid)`，
     * `traitName` 降级为展示文本与旧数据兜底。
     *
     * 注意：本字段刻意放在**参数列表末尾**——插在中间会让既有位置参数构造静默错位
     * （两侧同为 `String?`，编译器不报错）。
     */
    val traitUid: String? = null,
) {
    // ── i18n 显示辅助（ADR-010，lang 非空且 _en 非空时显示英文，否则回退中文） ──

    /** 按当前语言返回精灵名称。 */
    fun displayName(lang: String): String =
        if (lang.startsWith("en") && petNameEn.isNotEmpty()) petNameEn else petName

    /** 按当前语言返回形态名称。 */
    fun displayFormName(lang: String): String =
        if (lang.startsWith("en") && formNameEn.isNotEmpty()) formNameEn else formName

    /** 按当前语言返回特性名称。 */
    fun displayTraitName(lang: String): String? {
        val zh = traitName ?: leaderTraitName
        val en = if (traitNameEn.isNotEmpty()) traitNameEn else leaderTraitNameEn
        return if (lang.startsWith("en") && en.isNotEmpty()) en else zh
    }

    /** 按当前语言返回描述。 */
    fun displayDescription(lang: String): String =
        if (lang.startsWith("en") && descriptionEn.isNotEmpty()) descriptionEn else description

    /**
     * 是否允许重复携带"复写/借用/取念"技能（仅牵线魔偶/帅帅魔偶家族，图鉴 373/374）。
     *
     * 对齐 Flutter `Pet.canDuplicateSkills`（pet_provider._buildPet 按 pokedexNo 识别，
     * petName 兜底；与 [Skill.isDuplicateAllowed] 配合：两者都为 true 才允许重复携带）。
     * 2026-08-24 数据层对齐：原 Android 无此字段，重复技能规则无法生效；
     * 2026-08-31 P1-3：补 Flutter `_kDuplicateSkillsPetNames` 名字兜底（pokedexNo 数据异常时两端一致）。
     */
    val canDuplicateSkills: Boolean
        get() = pokedexNo == 373 || pokedexNo == 374 ||
            petName == "牵线木偶" || petName == "帅帅魔偶"

    /**
     * 是否持有"契约的形状"特性（星尘虫/落星虫/陨星虫，图鉴 317-319）。
     *
     * 对齐 Flutter `Pet.hasBallTypeTrait`（按 trait.name 判断，不用 familyId——
     * familyId 由并查集动态编号不稳定）。持有者在入场时根据捕捉咕噜球获得不同效果，
     * 配置界面需展示咕噜球选择 UI。2026-08-24 收敛原散落硬编码
     * `traitName?.contains("契约的形状")` 判断到模型层（L1-007 单一数据源）。
     */
    val hasBallTypeTrait: Boolean
        get() = traitName == "契约的形状" || leaderTraitName == "契约的形状"

    /**
     * 立绘拼音（优先三维形态映射，其次 DB 权威 [spriteUrl]，最后 default 映射）。
     *
     * 2026-09-13（形态立绘修复）：透传 [formType] / [formName]，使 `PetAssetMap.resolvePinyin`
     * 能按形态三维 key 命中专属立绘——修复 leader/variant 形态立绘显示错误或缺失
     * （如满月砣首领化 `sprite_url` 为空时落爪子占位、圣代甜甜变体共用 default 立绘）。
     * 未知名返回 null（占位回退）。全仓 31 处立绘调用点共用此属性，改此一处即全覆盖。
     */
    val spritePinyin: String?
        get() = PetAssetMap.resolvePinyin(spriteUrl, petName, formType, formName)
}

/**
 * 技能数据类。
 *
 * 对应 Rust core 中 Skill 结构体。
 *
 * @param id 技能 ID
 * @param name 技能名称
 * @param power 技能威力
 * @param type 技能属性（英文枚举名）
 * @param category 技能分类（"physical" / "magical" / "defense" / "status"）
 * @param priority 先手度（正数优先出手）
 * @param cost 技能消耗（PP 值或能量值）
 * @param maxHits 最大命中次数（多段技能使用，null 表示单段）
 * @param description 技能描述（含 <desc_id=N> 等标记，展示时按纯文本处理）
 */
data class Skill(
    val id: Int,
    val name: String,
    val power: Int,
    val type: String,
    val category: String,
    val priority: Int,
    val cost: Int,
    val maxHits: Int?,
    val transmission: Int = 0,
    val description: String = "",
    /**
     * 学习方式（base / stone / bloodline / legend / level_up，源自 pet_form_skills.learn_method）。
     *
     * 技能池分组（全部/基础/技能石/血脉）数据源。普通查询（queryAllSkills）无此列，
     * 默认空串；仅 [PetRepository.skillsForFormWithMethod] 返回带分组的技能列表。
     */
    val learnMethod: String = "",
    /**
     * 学习等级（源自 pet_form_skills.learn_level；0 = 无等级）。
     *
     * 供基础技能卡「Lv.N」徽标展示（对齐 Flutter _SkillCard level 标签）。
     * 仅 [PetRepository.skillsForFormWithMethod] 返回带学习等级的技能列表，
     * 普通查询（queryAllSkills）无此列，恒为 0。
     */
    val learnLevel: Int = 0,
    /**
     * 防御减伤率（0.0~1.0，仅 category=defense 时有意义；对齐 Flutter Skill.defenseDamageReduction）。
     *
     * 例如 0.5 表示减伤 50%（受到的伤害 × 0.5）。数据源自 Rust SkillRow.defense_damage_reduction。
     */
    val defenseDamageReduction: Double = 0.0,
    /**
     * 应对类型（none / counter_defense / counter_status；对齐 Flutter CounterType）。
     *
     * 中文显示映射在 UI 层（counterTypeZh）。非 none 时详情页展示「应对效果」信息块。
     */
    val counterType: String = "none",
    /**
     * 应对成功时最终伤害的倍率（默认 1.0 = 无变化；对齐 Flutter Skill.counterDamageMultiplier）。
     *
     * 例如 2.0 表示应对成功后伤害翻倍。
     */
    val counterDamageMultiplier: Double = 1.0,
    /**
     * 应对成功时额外增加的威力数值（默认 0 = 无加成；对齐 Flutter Skill.counterPowerBonus）。
     *
     * 例如某技能应对成功后威力 +30，则设为 30。
     */
    val counterPowerBonus: Int = 0,
    /**
     * 应对成功时连击数的倍率（默认 1.0 = 无变化；对齐 Flutter Skill.counterHitMultiplier）。
     *
     * 仅当 [maxHits] 不为 null 时有意义。
     */
    val counterHitMultiplier: Double = 1.0,
    /**
     * 应对成功时连击数覆盖为固定值（null = 不覆盖，使用 [counterHitMultiplier] 计算；
     * 对齐 Flutter Skill.counterHitOverride）。
     *
     * 仅当 [maxHits] 不为 null 时有意义。
     */
    val counterHitOverride: Int? = null,
    /**
     * 技能稳定标识（内容哈希，跨库外键引用目标；对齐 Flutter Skill.uid / skills.skill_uid）。
     *
     * 2026-08-24（数据契约缺口修复）：种子库补 skill_uid 列；普通查询（queryAllSkills）返回，
     * 用于阵容码导出/广场详情等按 skill_uid 关联的链路。
     */
    val skillUid: String? = null,
    /**
     * 威力类型（null=无威力（防御/状态） / "fixed"=固定威力 / "variable"=可变威力；
     * 对齐 Flutter skills.power_type）。
     *
     * 2026-08-24（数据契约缺口修复）：种子库补 power_type 列；可变威力技能基础值在 [power]，
     * 动态描述在 [powerDescription]。
     */
    val powerType: String? = null,
    /**
     * 可变威力技能描述（power_description 列，如"威力随剩余能量变化"；固定/无威力技能为空串）。
     *
     * 2026-08-24（数据契约缺口修复）：动态威力技能契约字段，供技能详情/伤害计算消费。
     */
    val powerDescription: String = "",
    // ── i18n 英文列（ADR-010，为空则回退中文列） ──
    val nameEn: String = "",
    val descriptionEn: String = "",
    // ── 技能判定字段（D1 数据契约补齐，2026-08-31；对齐 Flutter Skill.hasAdditionalEffects 等） ──
    /** 是否有额外效果（skills.has_additional_effects，0/1）。 */
    val hasAdditionalEffects: Boolean = false,
    /** 是否有迸发效果（skills.has_burst，0/1）。 */
    val hasBurst: Boolean = false,
    /** 是否连击技能（skills.is_combo，0/1）。 */
    val isCombo: Boolean = false,
    /** 是否打断技能（skills.is_interrupt，0/1）。 */
    val isInterrupt: Boolean = false,
    /** 是否蓄力技能（skills.is_charge_skill，0/1）。 */
    val isChargeSkill: Boolean = false,
    /**
     * 是否迅捷技能（skills.is_swift，0/1）。
     *
     * 2026-09-21 新增：主动更换精灵入场时，引擎自动释放第一个能量足够的迅捷技能
     * （官方术语 desc_id=1005）。该列此前被 seed_rust.db 迁移脚本写死 0（从未被任何
     * 环节写入）、模型亦无此字段 → Android 端本地/联机对战迅捷机制全部失效。
     */
    val isSwift: Boolean = false,
    /**
     * 巧变范围（skills.qiao_bian_scope，JSON 字符串：`{"type","category","special"}`）。
     *
     * 2026-09-21 新增：空串 = 非巧变技能。构建引擎快照时解析为对象上报
     * （本地对战 / 联机对战同口径），引擎据此把技能变为范围内随机技能（能耗-1）。
     */
    val qiaoBianScope: String = "",
    /**
     * 技能自带冷却（skills.self_cooldown，面板回合数；0 = 无）。
     *
     * 2026-09-25 新增：官方技能表 `cd_round` 字段存在但大体未填（入梦官方记录为 0，
     * 官方文本却写「冷却2回合」），故改用自建列承载面板口径数字。语义：a 回合使用后
     * a+1 ~ a+N 不可用（a+N+1 恢复），与威慑/上锁/破防同一条冷却通道叠加。
     */
    val selfCooldown: Int = 0,
    // ── ADR-035（2026-08-31）技能判定字段 + 效果条目（seed_rust.db skills 列，旧 seed.db 实拷） ──
    /** 主动/被动（skills.usage，'active'/'passive'；对齐 Flutter Skill.usage）。 */
    val usage: String = "active",
    /** 每回合减耗（skills.cost_turn_reduction，如抛石 -5；对齐 Flutter SkillCost.turnReduction）。 */
    val costTurnReduction: Int = 0,
    /** 是否真实技能（skills.is_real_skill；对齐 Flutter Skill.isRealSkill）。 */
    val isRealSkill: Boolean = true,
    /** 是否多效果容器技能（skills.is_effect_container；对齐 Flutter Skill.isEffectContainer）。 */
    val isEffectContainer: Boolean = false,
    /** 图标相对路径（skills.icon_path，契约完整备用；UI 仍走 SkillAssetMap 拼音映射）。 */
    val iconPath: String = "",
    /** 备注（skills.notes，如特殊技能说明；对齐 Flutter Skill.notes）。 */
    val notes: String = "",
    /** 多效果容器拆分条目（skill_effects 表，按 skillUid 关联；对齐 Flutter Skill.effects）。 */
    val effects: List<SkillEffect> = emptyList(),
) {
    /**
     * 是否允许被牵线魔偶/帅帅魔偶家族重复携带（技能名 ∈ {复写, 借用, 取念}）。
     *
     * 对齐 Flutter `Skill.isDuplicateAllowed`（skill_provider/database.dart
     * `const {'复写', '借用', '取念'}.contains(name)`）。与 [PetForm.canDuplicateSkills]
     * 配合使用（消费处当前只按宠物侧放行，与 Flutter 一致；本字段为契约层对齐，
     * 2026-08-31 P1-3 补齐，供后续按技能侧判定时使用）。
     */
    val isDuplicateAllowed: Boolean
        get() = name == "复写" || name == "借用" || name == "取念"

    // ── i18n 显示辅助（ADR-010） ──

    /** 按当前语言返回技能名称。 */
    fun displayName(lang: String): String =
        if (lang.startsWith("en") && nameEn.isNotEmpty()) nameEn else name

    /** 按当前语言返回技能描述。 */
    fun displayDescription(lang: String): String =
        if (lang.startsWith("en") && descriptionEn.isNotEmpty()) descriptionEn else description
}

/**
 * 学习某技能的精灵形态（技能图鉴详情页用）。
 *
 * @param formUid 形态业务键（可跳转精灵详情）
 * @param petName 精灵名
 * @param formName 形态名
 * @param primaryType 主属性（英文枚举名）
 * @param learnMethod 学习方式（base/stone/bloodline/legend/level_up）
 * @param learnLevel 学习等级
 */
data class SkillLearner(
    val formUid: String,
    val petName: String,
    val formName: String,
    val primaryType: String,
    val learnMethod: String,
    val learnLevel: Int,
)

/**
 * 技能匹配结果（选宠弹层「按技能反查」chip 行，2026-11-07 ADR-301）。
 *
 * @param skill 命中的技能
 * @param learnerSpeciesCount 可学该技能的**物种**数（跟随特性筛选语义，与 Web chip 计数同口径；
 *                             物种级而非形态级——同物种多形态只计一次）
 */
data class SkillMatch(
    val skill: Skill,
    val learnerSpeciesCount: Int,
)

/**
 * 特性命中结果（选宠弹层「按特性反查」chip 行，2026-11-07 ADR-301 三轮）。
 *
 * 命中域与外部图鉴搜索同口径：特性名 / 特性描述 / 特性效果正文（用户澄清：
 * 「连击」经乘风连击**描述文本**命中，非特性名前缀）。
 *
 * @param traitName 特性名（去重键）
 * @param description 特性描述（chip title 提示）
 * @param ownerSpeciesCount 携带该特性的**物种**数（跟随特性筛选语义）
 */
data class TraitMatch(
    val traitName: String,
    val description: String?,
    val ownerSpeciesCount: Int,
)

/**
 * 队伍数据类。
 *
 * 包含队伍名称和 6 个槽位（每个槽位对应一只精灵的配置）。
 *
 * @param id 队伍唯一标识（UUID 字符串）
 * @param name 队伍名称（发布标题统一使用队伍名，对齐 Flutter 2026-07-27 用户确认）
 * @param slots 6 个槽位，每个槽位包含精灵 ID、技能、性格、血脉
 * @param isDirty 云同步脏标记（本地有改动待上传；云端恢复写入为 false）
 * @param resonanceMagicItemId 共鸣魔法道具 ID（BAG_ITEM_CONF.id：
 *   104001 光合治愈 / 104002 愿力强化 / 104007 进化之力；null = 未携带，
 *   对齐 Flutter Team.resonanceMagic）。持久化走 Rust teams.db（ADR-028）
 * @param tags 队伍标签（对齐 Flutter Team.tags；Rust teams.db tags 列）
 * @param description 队伍描述/发布描述（对齐 Flutter Team.publishDescription 纯文本降级；
 *   Rust teams.db description 列）
 * @param isShared 是否公开阵容（对齐 Flutter Team.isShared）
 * @param purpose 队伍用途：selfUse（自用）/ sharing（分享，公开阵容）。
 *   对齐 Flutter TeamPurpose，云同步 SavedTeamSpec.purpose 消费
 * @param sharedLineupId 分享阵容 ID（PG shared_lineups.id UUID；发布成功回写，
 *   取消分享保留。对齐 Flutter Team.sharedLineupId）
 * @param accountId 归属账号 ID（账号隔离 v56 语义：创建/保存写当前账号，未登录 null；
 *   列表按「当前账号 OR NULL」过滤，登录后 NULL 回填）
 */
data class Team(
    val id: String = "",
    val name: String = "",
    val slots: List<TeamSlot> = List(6) { TeamSlot() },
    val isDirty: Boolean = false,
    /**
     * 本地最后修改时间（Unix **秒**；0 = 未知/旧数据）。
     *
     * ADR-186 队伍跨端同步的合并令牌：与云端 `updated_at`（RFC3339）比较，决定
     * 「取云端」「保留本地并上传」还是「远端已删除」。旧实现只有 is_dirty，无法判断
     * 两份副本谁更新 ⇒ 只能全量覆盖（会冲掉别端刚改的配置）。
     */
    val updatedAt: Long = 0L,
    val resonanceMagicItemId: Int? = null,
    val tags: List<String> = emptyList(),
    val description: String = "",
    val isShared: Boolean = false,
    val purpose: String = "selfUse",
    val sharedLineupId: String? = null,
    val accountId: String? = null,
    /**
     * 发布状态（B23 二批 · ADR-234，2026-11-02；与 Web `teamStore.publishState` 同名同义）：
     * `none` 从未尝试 / `ok` 最近一次成功 / `failed` 最近一次失败（原因见 [lastPublishError]）。
     *
     * 为什么落库而非派生：旧徽标按 `isShared && sharedLineupId == null` 推断「发布失败」，
     * 失败原因与时间不可见（Web/Windows 有，Android 无）。真值 = Rust `teams.publish_state`。
     */
    val publishState: String = "none",
    /** 最近一次发布失败原因（`publishState == "failed"` 时有值）。 */
    val lastPublishError: String? = null,
    /** 最近一次发布尝试时刻（Unix 毫秒；null = 从未尝试）。 */
    val lastPublishAtMs: Long? = null,
)

/**
 * 队伍槽位数据类。
 *
 * 对应队伍中一个精灵位的完整配置。
 *
 * @param petFormId 精灵形态 ID（null 表示空位）
 * @param skills 技能槽位数组（2026-08-24 空位保留：顺序即 4 槽位，0 = 空位哨兵；
 *   最多 4 个非 0 技能；FFI 边界过滤 0、canonicalJson 持久化空位结构）
 * @param nature 性格名称
 * @param bloodline 血脉名称
 * @param ivHp/ivAttack/ivMagicAttack/ivDefense/ivMagicDefense/ivSpeed
 *   个体值（0-60，内部计算值；对齐 Flutter IndividualValues / team_draft 的 ivHp 等 6 项，
 *   玩家视角 7-10 需 ×6 换算为 42-60）
 */
data class TeamSlot(
    val petFormId: String? = null,
    val skills: List<Int> = emptyList(),
    /**
     * 原游戏技能 ID（4 槽位，0=空位哨兵；null=无数据）。
     *
     * 2026-08-27（导出保真，对齐 Flutter gameSkillIds）：阵容码导入时保留
     * 解码出的 game_skill_id，即使本地映射缺失/错误，导出仍用原 ID 还原
     * （映射修复前不丢数据）。canonicalJson 持久化，旧数据读兼容 null。
     */
    val gameSkillIds: List<Int>? = null,
    /**
     * 原游戏精灵 baseConfId（null=无数据）。
     *
     * 2026-08-27（导出保真，对齐 Flutter gameBaseConfId）：阵容码导入时
     * 保留原始游戏精灵 ID，导出优先用它（本地映射修复后导出与游戏一致）。
     * canonicalJson 持久化，旧数据读兼容 null。
     */
    val gameBaseConfId: Int? = null,
    val nature: String? = null,
    val bloodline: String? = null,
    /**
     * TeamCanonical 格式的完整槽位 JSON（优先使用，回退旧字段）。
     *
     * 注意（2026-08-23）：Rust FfiTeamSlot 无个体值/咕噜球字段，本字段作为
     * 持久化通道——TeamRepository.toFfiTeam 将槽位 iv_* / ball_type 写入
     * canonicalJson，loadTeam 时解析回 TeamSlot 字段（见 TeamRepository）。
     */
    val canonicalJson: String? = null,
    val ivHp: Int = 0,
    val ivAttack: Int = 0,
    val ivMagicAttack: Int = 0,
    val ivDefense: Int = 0,
    val ivMagicDefense: Int = 0,
    val ivSpeed: Int = 0,
    /**
     * 槽位类型：`normal`（常规精灵）/ `random`（随机精灵位）。
     *
     * 大师以下对局可选择随机精灵：随机槽位不绑定具体精灵（[petFormId] 为空），
     * 每局由游戏随机抽取，识别结果（实体+个体+性格+加点+技能）记录在对局记录而非队伍本身。
     * 旧数据缺省 normal（Rust 库幂等 ALTER 补列默认值，读兼容）。
     */
    val slotType: String = "normal",
    /**
     * 随机精灵指定属性（英文枚举名，如 "grass"/"fire"/"ground"；非随机槽位为 null）。
     *
     * 游戏内随机精灵可指定属性（阵容码 baseConfId=10000+unit_type 编码）。
     * UI 以「小爪子占位 + 属性图标」呈现随机槽位（游戏无随机精灵立绘资源）。
     */
    val randomType: String? = null,
    /**
     * 咕噜球类型（存 BallType.name 字符串；null = 未指定）。
     *
     * 仅"契约的形状"特性持有者（星尘虫/落星虫/陨星虫）可选，入场获得对应增益，
     * 对齐 Flutter team_members.ball_type。Rust FfiTeamSlot 无此字段，
     * 持久化走 canonicalJson（key "ball_type"，见 TeamRepository）。
     */
    val ballType: String? = null,
)

/** 6 项个体值 → Map（SkillConfigSheet 个体值滑条消费，键与 updateSlotIv 一致）。 */
fun TeamSlot.ivsMap(): Map<String, Int> = mapOf(
    "hp" to ivHp,
    "attack" to ivAttack,
    "magicAttack" to ivMagicAttack,
    "defense" to ivDefense,
    "magicDefense" to ivMagicDefense,
    "speed" to ivSpeed,
)

/**
 * 对战状态数据类。
 *
 * 由 Rust core 战斗引擎计算并返回的完整战场快照。
 *
 * @param myTeam 我方出战精灵列表
 * @param enemyTeam 敌方出战精灵列表
 * @param turn 当前回合数
 * @param weather 天气状态（"none" / "sunny" / "rainy" / ...）
 */
data class BattleState(
    val myTeam: List<BattlePet>,
    val enemyTeam: List<BattlePet>,
    val turn: Int,
    val weather: String,
)

/**
 * 战场精灵数据类。
 *
 * 表示对战中一只精灵的实时状态。
 *
 * @param formId 精灵形态 ID
 * @param name 精灵名称
 * @param currentHp 当前 HP
 * @param maxHp 最大 HP
 * @param energy 当前能量值
 * @param statusEffects 异常状态列表（如 "burn"、"freeze"）
 * @param type1 主属性
 * @param type2 副属性（可为 null）
 */
data class BattlePet(
    val formId: Int,
    val name: String,
    val currentHp: Int,
    val maxHp: Int,
    val energy: Int,
    val statusEffects: List<String>,
    val type1: String,
    val type2: String?,
)