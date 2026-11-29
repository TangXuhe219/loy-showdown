package com.loyshowdown.feature.battleui

import com.google.gson.JsonParser
import com.loyshowdown.core.data.model.BloodlineSemantics
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.TeamSlot
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * ADR-113 选秀反制人机模式 · 对局会话与纯辅助（P4 Android 批，2026-10-14）。
 *
 * 三个职责：
 * 1. [DraftBattleSessionStore]：选秀页 → 对战页的一次性会话载荷（Web 端走
 *    sessionStorage MATCH_SNAP_KEY，Android 同构实现 = 进程内单例存储 + 路由
 *    `draft=1` 旗标触发消费；consume 语义保证只开局一次）。
 * 2. [DraftBattleSupport.injectLivesIntoSnapshot]：命格注入纯函数（服务端 modeRules
 *    下发的 lives 透传进引擎快照 my/enemy 两侧，L1-018：客户端不硬编码规则数值）。
 * 3. [DraftBattleSupport] 其余纯换算：wiki 天分维键 → 槽位 IV 维、wiki 血脉名 →
 *    槽位血脉格式、选秀配置 → TeamSlot（满个体/自选 60 语义）。
 *
 * 纯逻辑无 Android 框架依赖（Gson/org 模型除外），可脱离平台单测（L2-004 / F12）。
 */
object DraftBattleSupport {

    /** wiki 维键（snake_case）→ 槽位个体值维键（与 TeamSlot.ivsMap 键同源）。 */
    private val STAT_KEY_TO_IV: Map<String, String> = mapOf(
        "hp" to "hp",
        "attack" to "attack",
        "magic_attack" to "magicAttack",
        "defense" to "defense",
        "magic_defense" to "magicDefense",
        "speed" to "speed",
    )

    /** wiki 天分维（天分 top-3，各 IV 60）→ 槽位 IV 维键集合（未知维忽略）。 */
    fun talentStatsToIvKeys(talentStats: List<String>): Set<String> =
        talentStats.mapNotNull { STAT_KEY_TO_IV[it] }.toSet()

    /**
     * wiki 血脉名（scenes.pvp.bloods.name，如「草」/「首领」/「奇异」）→ 槽位血脉格式。
     *
     * 实际实现效果（与 Web draftMaterialize.SPECIAL_BLOODLINE_SLOT 同口径）：
     * - 「首领」→「首领血脉」（引擎语义 leader）；
     * - 18 属性系字（草/火/水…）→「X系血脉」（经 [BloodlineSemantics] 校验可解析）；
     * - 特殊血脉（奇异/普通/污染等引擎不下发的名字）→ null（无血脉 → 引擎按主系兜底）。
     */
    fun bloodlineSlotValueOf(wikiBloodName: String?): String? {
        if (wikiBloodName.isNullOrBlank()) return null
        if (wikiBloodName == "首领") return "首领血脉"
        val candidate = "${wikiBloodName}系血脉"
        val resolved = BloodlineSemantics.resolve(candidate)
        return if (resolved.first != null) candidate else null
    }

    /**
     * 选秀配置 → 队伍槽位（我方反制配置与 AI wiki 物化共用单点）。
     *
     * 个体值口径（v1 与 Web 同口径的有意简化）：
     * - [ivKeys] 为空 = 均衡满个体（六维全 60，Web balancedIvs 兜底语义）；
     * - [ivKeys] 非空 = 自选天分（选中项 60、其余 0，本地真实加点语义）。
     *
     * [ballType]（2026-10-15 补 ADR-113 §2.1「咕噜球全开放」承诺项）：
     * BallType.name 字符串（null = 未指定）；仅「契约的形状」特性持有者可设，
     * 其余精灵恒 null（引擎仅该特性消费 ball_type）。
     */
    fun toTeamSlot(
        formUid: String,
        nature: String?,
        ivKeys: Set<String>,
        bloodline: String?,
        skillIds: List<Int>,
        ballType: String? = null,
    ): TeamSlot = TeamSlot(
        petFormId = formUid,
        skills = skillIds,
        nature = nature?.takeIf { it.isNotBlank() },
        bloodline = bloodline?.takeIf { it.isNotBlank() },
        ivHp = ivValue(ivKeys, "hp"),
        ivAttack = ivValue(ivKeys, "attack"),
        ivMagicAttack = ivValue(ivKeys, "magicAttack"),
        ivDefense = ivValue(ivKeys, "defense"),
        ivMagicDefense = ivValue(ivKeys, "magicDefense"),
        ivSpeed = ivValue(ivKeys, "speed"),
        ballType = ballType?.takeIf { it.isNotBlank() },
    )

    /** IV 取值：未选任何维 = 满个体（60）；否则选中维 60、未选维 0。 */
    private fun ivValue(ivKeys: Set<String>, key: String): Int =
        if (ivKeys.isEmpty()) 60 else if (key in ivKeys) 60 else 0

    /**
     * 引擎快照 my/enemy 两侧注入 lives（battleStart 前调用）。
     *
     * 实际实现效果：对 `{"my":{...},"enemy":{...}}` 两侧对象各加 `"lives": n`；
     * 引擎 SnapSide.lives 为 `#[serde(default)] Option`（缺省回落 PVP 默认 4），
     * 既有模式快照不带该字段零影响（ADR-113 §2.2 Rust Core 契约）。
     * 使用 Gson 解析（可 JVM 单测，org.json 在本地单测为 android.jar 桩）。
     */
    fun injectLivesIntoSnapshot(snapJson: String, lives: Int): String {
        val root = JsonParser.parseString(snapJson).asJsonObject
        for (side in listOf("my", "enemy")) {
            root.getAsJsonObject(side)?.addProperty("lives", lives)
        }
        return root.toString()
    }

    /** AI 共鸣魔法三型（快照 ffi 方言侧级 = 中文名；与 Web aiMagicTypeForCore 同一确定性规则）。 */
    private val AI_MAGIC_NAMES = listOf("光合治愈", "愿力强化", "进化之力")

    /**
     * 选秀 AI 队的共鸣魔法（2026-10-15 用户拍板「AI 侧需要带共鸣魔法」）。
     *
     * 实际实现效果：按 coreId **确定性**取三型之一（字符码逐位累加 % 3，与 Web
     * `aiMagicTypeForCore` 同一规则）——同一小轴每局同魔法，素材飞轮 coreId 维度可比。
     */
    fun enemyResonanceMagicFor(coreId: String): String {
        var sum = 0
        for (ch in coreId) sum = (sum + ch.code) % 3
        return AI_MAGIC_NAMES[sum]
    }

    /**
     * 敌方侧注入共鸣魔法（battleStart 前调用，与 lives 注入同链）。
     *
     * 实际实现效果：enemy 对象加 `"resonance_magic": "<中文名>"`（快照 ffi 侧级方言，
     * 与 BattleTeamSpecBuilder 写 my 同键同值域）；敌方未带时缺省不写 = 未携带。
     */
    fun injectEnemyResonanceMagic(snapJson: String, magicName: String): String {
        val root = JsonParser.parseString(snapJson).asJsonObject
        root.getAsJsonObject("enemy")?.addProperty("resonance_magic", magicName)
        return root.toString()
    }
}

/**
 * wiki 常见配装解析结果（「一键填入」与物化共用；2026-10-15 抽共享单点，
 * 选秀 PvE 与 3v3 真人征召两 VM 同源——L2-011）。
 */
data class WikiBuildResult(
    val nature: String?,
    val ivKeys: Set<String>,
    val bloodline: String?,
    /** PVP 携带率 top-4（∩ 可学面白名单）；零命中 = 空列表。 */
    val skillIds: List<Int>,
) {
    val hasReference: Boolean
        get() = nature != null || ivKeys.isNotEmpty() || bloodline != null || skillIds.isNotEmpty()
}

/**
 * wiki 常见配装解析（共享单点；数据源 TrainingReferenceIndex）。
 *
 * 实际实现效果（与原 DraftBattleViewModel.wikiBuildFor 同口径）：
 * 性格 = pvp 众数（升/降维 → natureStorageString）；天分 top3（各 IV 60）；
 * 血脉 = pvp 众数名 → 槽位格式；技能 = 携带率降序 ∩ 形态可学面白名单 top-4。
 */
suspend fun resolveWikiBuild(
    context: android.content.Context,
    petRepository: com.loyshowdown.core.data.repository.PetRepository,
    form: PetForm,
): WikiBuildResult {
    val hints = withContext(Dispatchers.IO) {
        com.loyshowdown.core.data.service.TrainingReferenceIndex.buildHints(context, form.id, form.petName)
    }
    val nature = hints
        ?.takeIf { !it.natureName.isNullOrEmpty() && it.natureUp != null && it.natureDown != null }
        ?.let {
            com.loyshowdown.core.data.service.TrainingReferenceIndex.natureStorageString(
                it.natureName!!, it.natureUp!!, it.natureDown!!,
            )
        }
    val ivKeys = DraftBattleSupport.talentStatsToIvKeys(hints?.talentStats ?: emptyList())
    val bloodName = withContext(Dispatchers.IO) {
        com.loyshowdown.core.data.service.TrainingReferenceIndex.formDataFor(context, form.id, form.petName)
    }?.pvp?.bloods?.firstOrNull()?.name
    val bloodline = DraftBattleSupport.bloodlineSlotValueOf(bloodName)
    val learnable = withContext(Dispatchers.IO) {
        petRepository.skillsForFormWithMethod(form.id)
            .filter { it.learnMethod.isBlank() || it.learnMethod in WIKI_SKILL_POOL_METHODS }
    }
    val usage = withContext(Dispatchers.IO) {
        com.loyshowdown.core.data.service.TrainingReferenceIndex.skillUsage(context, form.id, form.petName)
    }
    val skillIds = if (usage != null && learnable.any { (usage[it.id] ?: 0) > 0 }) {
        // 携带率降序 → 威力降序 → 名称升序（与 EnemyConfigMatcher G5 预填同口径）。
        learnable.sortedWith(
            compareByDescending<com.loyshowdown.core.data.model.Skill> { usage[it.id] ?: 0 }
                .thenByDescending { it.power }
                .thenBy { it.name },
        ).take(4).map { it.id }
    } else {
        emptyList()
    }
    return WikiBuildResult(nature, ivKeys, bloodline, skillIds)
}

/** 技能池学习方式白名单（Web SKILL_POOL_METHODS 同口径；wiki 配装过滤用）。 */
private val WIKI_SKILL_POOL_METHODS = setOf("base", "level_up", "stone", "skill_stone")

/** 选秀对局元数据（随对局持有，结束时上报 report-draft；draftToken 一次性）。 */
data class DraftMeta(
    /** 本局命格（服务端 modeRules 下发，已注入快照；此处保留供展示/上报链校验）。 */
    val lives: Int,
    /** 小轴标识（素材链贯穿：draft_generations → uploaded_battles raw.draft）。 */
    val coreId: String,
    /** 小轴池版本。 */
    val poolVersion: String,
    /** 一次性生成令牌（对局结束消费；重放 400，不重试）。 */
    val draftToken: String,
)

/** 选秀页 → 对战页的一次性开局载荷（playerTeam 不落库，随会话内存传递）。 */
data class PendingDraftBattle(
    /** 我方选秀队（3 槽，含反制配置；id 固定 "draft_battle" 标识非持久化队伍）。 */
    val playerTeam: Team,
    /** AI 选秀三只 formUid（保证「揭示的对手 = 实际对手」）。 */
    val enemyFormUids: List<String>,
    /** AI 三只的 wiki 常见配装槽位（与 enemyFormUids 同序）。 */
    val enemySlots: List<TeamSlot>,
    /** 对手展示名（落库 enemyTeamName / 结果页）。 */
    val enemyName: String,
    /** 选秀元数据（lives/coreId/poolVersion/draftToken）。 */
    val meta: DraftMeta,
    /** 选秀页已定首发（0..2；对战页快照就绪后自动确认，跳过首发确认页）。 */
    val starterIndex: Int,
)

/**
 * 选秀对局会话存储（进程内单例，Web sessionStorage MATCH_SNAP_KEY 的 Android 同构）。
 *
 * 生命周期：DraftBattleViewModel 开战前 put → 路由跳转 battle → BattleViewModel
 * 带参开局时 consume（一次性取走）。进程被杀后会话丢失 → 对战页报「选秀会话已失效」
 * （Web sessionStorage 可跨刷新、Android 内存态不可跨进程重建，为已登记的平台差异）。
 */
@Singleton
class DraftBattleSessionStore @Inject constructor() {

    @Volatile
    private var pending: PendingDraftBattle? = null

    /** 开战前写入会话载荷（覆盖式：后一次开局作废前一次未消费的载荷）。 */
    fun put(payload: PendingDraftBattle) {
        pending = payload
    }

    /** 一次性消费（取走即清空；未开局/进程重建后 = null）。 */
    fun consume(): PendingDraftBattle? = pending.also { pending = null }
}

/**
 * 3v3 选秀征召 → 在线对战的一次性队伍交接（2026-10-15 蛇形征召）。
 *
 * 实际实现效果：征召完成后写入我方 3 只终配置 [Team]（与配装提交同一份产物），
 * `online_battle` 路由（roomId+playerId 直连）消费转 ReadyPetUi 首发确认；
 * [consume] 仅同房间才取走（防跨局误取），取走即清。
 */
@Singleton
class PendingLiveDraftStore @Inject constructor() {

    @Volatile
    private var pending: Pair<String, Team>? = null

    /** 征召完成写入（覆盖式）。 */
    fun put(roomId: String, team: Team) {
        pending = roomId to team
    }

    /** 一次性消费（仅同 roomId；取走即清；不匹配/进程重建后 = null）。 */
    fun consume(roomId: String): Team? {
        val p = pending ?: return null
        if (p.first != roomId) return null
        pending = null
        return p.second
    }
}
