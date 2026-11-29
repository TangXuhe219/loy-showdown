package com.loyshowdown.app.overlay.hud

import com.loyshowdown.app.overlay.EnemyPossibleConfig
import com.loyshowdown.app.overlay.LegalActionUi
import com.loyshowdown.app.overlay.OverlayPet
import com.loyshowdown.app.overlay.OverlaySkill
import com.loyshowdown.app.overlay.OverlayStatBuff
import com.loyshowdown.app.overlay.OverlayState
import com.loyshowdown.app.overlay.OverlayStatusEffect
import com.loyshowdown.app.overlay.OverlayWishStrike
import com.loyshowdown.app.overlay.ThreatRowUi

/**
 * HUD **本机自检数据**（不连协议、不写库、不上传）。
 *
 * 为什么需要：C 形态 HUD 的渲染链要在「协议已进入 BATTLE」时才走，而定位视觉问题
 * （块间距 / 页脚 / 点选 / 贴图）时不该逼用户每改一次就打一局。本文件提供一份
 * **合成快照**，只喂给 [HudController.render]，让六块全部按真实几何/真实布局数据上屏。
 *
 * 三条纪律：
 * 1. **必须标自检**：军师行与印记行都带 `[自检]`，屏上任何一眼都能看出不是真对局
 *    （避免"看着像真数据"被误当战绩，L1-019 的同一顾虑）；
 * 2. **不产生副作用**：不写 prefs、不写 ledger、不改探针/引擎状态——只调用渲染；
 * 3. **形态与真实一致**：场景用真实的 `battle_4skills`、出战位/回合/技能面字段都填，
 *    否则测不到真实分支（例如 `protocolActiveMy == null` 会让 pills 显示 `—`，掩盖几何问题）。
 *
 * ✅ L1-003（纯数据构造，不含业务计算）、L1-019（自检值显式标注，不与真值混淆）
 */
object HudSelfTest {

    /** 自检军师行（一眼可辨）。 */
    const val ADVISOR_LINE_TAG = "[自检] 合成数据 · 非真实对局"

    /** 自检印记行（展开后能看到）。 */
    const val MARK_TAG = "[自检] 合成"

    private fun skill(
        name: String,
        power: Int,
        energy: Int,
        dmg: Int,
        pctMin: Double,
        pctMax: Double,
        observed: Boolean,
        type: String = "fire",
        category: String = "魔法",
    ) = OverlaySkill(
        name = name,
        power = power,
        type = type,
        category = category,
        energyCost = energy,
        damage = dmg,
        hpPercent = pctMax,
        hpPercentMin = pctMin,
        hpPercentMax = pctMax,
        isObserved = observed,
    )

    /**
     * 合成面板快照（`panel_snapshot/v2` 形状；ADR-351 P3 后 HUD 的 hpLine/buffBuckets/
     * speedLine/damageHpMaxLines/configRow 都从快照消费——自检同样走**真实解析链**，
     * 顺带锁住键名契约。速度行故意缺席 ⇒ 走 `速 —` 缺证分支，正是实机叠字那一行的
     * 用例。B4 配置行 = 双源仲裁批后的快照消费形态（source=plaza，内容与下方
     * `enemyPossibleConfigs` 自检值同口径：固执 + 三个 10 = 推断行最宽内容，容器宽度
     * 按此验证；IV 值域 = 原始档 {0,7,8,9,10}）。
     */
    private val panelSnapshotJson = """
        {"schema":"panel_snapshot/v2","epoch":1,"turn":3,
         "my":{"slots":[
           {"slot":1,
            "hpLine":{"value":"2层冻结/428/531","source":"protocol","reason":null},
            "buffBuckets":{"value":{
              "statLevels":[{"label":"[自检] 合成-攻击","stacks":1,"category":"stat_buff","buffId":1}],
              "statusEffects":[
                {"label":"[自检] 合成-灼烧","stacks":2,"category":"debuff","buffId":2},
                {"label":"[自检] 合成-护盾","stacks":1,"category":"buff","buffId":3},
                {"label":"冻结","stacks":2,"category":"special_stack","buffId":4}]},
              "source":"protocol","reason":null}}]},
         "enemy":{"slots":[
           {"slot":1,
            "hpLine":{"value":"23%","source":"protocol","reason":null},
            "buffBuckets":{"value":{
              "statLevels":[
                {"label":"[自检] 合成-速度","stacks":-1,"category":"stat_buff","buffId":5},
                {"label":"[自检] 合成-魔防","stacks":-2,"category":"stat_buff","buffId":6}],
              "statusEffects":[
                {"label":"[自检] 合成-中毒","stacks":2,"category":"debuff","buffId":7},
                {"label":"[自检] 合成-冰冻","stacks":1,"category":"special_stack","buffId":8},
                {"label":"[自检] 合成-易伤","stacks":3,"category":"debuff","buffId":9}]},
              "source":"protocol","reason":null}}],
           "configRow":{"value":{
              "natureUp":"attack","natureDown":"magicAttack",
              "ivSlots":[
                {"stat":"hp","value":10},
                {"stat":"attack","value":10},
                {"stat":"speed","value":10}],
              "display":"物攻+/魔攻-｜生命10 物攻10 速度10"},
            "source":"plaza","reason":null}},
         "damageHpMaxLines":{"value":[
            {"name":"敌技一","text":"138~154?"},
            {"name":"敌技二","text":"112~127?"},
            {"name":"敌技三","text":"96~112?"},
            {"name":"敌技四","text":"165~186?"},
            {"name":"敌技五","text":"80~96?"},
            {"name":"敌技六","text":"58~69?"},
            {"name":"愿力冲击","text":"202~234?"}],
            "source":"engine","reason":null}}
    """.trimIndent()

    /**
     * 合成快照：我方 4 技（给 chips 用）、敌方 7 技（给技能池滚动 + 页脚用）、
     * 印记各若干行（给折叠块用）、威胁 2 行（给 pills 第 4 行用）。
     */
    fun state(): OverlayState {
        val mySkills = listOf(
            skill("自检技一", 80, 3, 132, 24.0, 26.0, observed = true, type = "water"),
            skill("自检技二", 60, 2, 96, 17.0, 19.0, observed = true, type = "grass"),
            skill("自检技三", 100, 4, 168, 31.0, 33.0, observed = true),
            skill("自检变化", 0, 1, 0, 0.0, 0.0, observed = true),
        )
        val enemySkills = listOf(
            skill("敌技一", 90, 3, 141, 26.0, 29.0, observed = true, type = "ice"),
            skill("敌技二", 75, 3, 118, 21.0, 24.0, observed = true, type = "rock"),
            skill("敌技三", 65, 2, 102, 18.0, 21.0, observed = false, type = "wind"),
            skill("敌技四", 110, 4, 172, 31.0, 35.0, observed = true, type = "electric"),
            skill("敌技五", 55, 2, 88, 15.0, 18.0, observed = false, type = "dark"),
            skill("敌技六", 40, 1, 64, 11.0, 13.0, observed = true, type = "normal"),
            skill("敌技七", 0, 2, 0, 0.0, 0.0, observed = false, type = "light"),
        )
        val me = OverlayPet(
            // 用真实物种名：自检也要走「头像查表 → PetHeadImage」全链路（批 A① 验证点）；
            // 自检标识由军师/印记行的 [自检] 前缀承担，pills 行本身不含名字文本
            name = "迪莫",
            hp = 428,
            maxHp = 531,
            hpPercent = 81.0,
            speed = 128,
            level = 60,
            energy = 4,
            energyCap = 10,
            skills = mySkills,
            statusEffects = listOf(
                OverlayStatusEffect(type = "$MARK_TAG-灼烧", stacks = 2),
                OverlayStatusEffect(type = "$MARK_TAG-护盾", stacks = 1),
                // R2-3 用例：冻结层数 ⇒ 我方 HP 行呈 `2层冻结/428/531`
                OverlayStatusEffect(type = "冻结", stacks = 2),
            ),
            statBuffs = listOf(OverlayStatBuff(label = "$MARK_TAG-攻击", stacks = 1)),
        )
        val foe = OverlayPet(
            name = "深蓝鲸",
            hp = 120,
            maxHp = 531,
            hpPercent = 23.0,
            speed = 0,          // 0 = 未知 ⇒ pills 显示 `速 —`，正是实机叠字那一行
            level = 60,
            skills = enemySkills,
            // 批 A 自检用例：愿力冲击投影行（池块末行 + 详情含「应对后」区间与图形区间条）
            wishStrike = OverlayWishStrike(
                index = 7,
                power = 150,
                type = "dragon",
                category = "魔法",
                hpPercentMin = 38.0,
                hpPercentMax = 44.0,
                counterHpPercentMin = 52.0,
                counterHpPercentMax = 60.0,
                elementSource = "counter_projection",
            ),
            statusEffects = listOf(
                OverlayStatusEffect(type = "$MARK_TAG-中毒", stacks = 2),
                OverlayStatusEffect(type = "$MARK_TAG-冰冻", stacks = 1),
                OverlayStatusEffect(type = "$MARK_TAG-易伤", stacks = 3),
            ),
            statBuffs = listOf(
                OverlayStatBuff(label = "$MARK_TAG-速度", stacks = -1),
                OverlayStatBuff(label = "$MARK_TAG-魔防", stacks = -2),
            ),
        )
        return OverlayState(
            scene = "battle_4skills",
            phase = "BATTLE",
            tier = "master_below",
            confidence = 1.0,
            myPlayerName = "自检",
            enemyPlayerName = "自检",
            my = listOf(me),
            enemy = listOf(foe),
            turn = 3,
            myCurrentIdx = 0,
            enemyCurrentIdx = 0,
            myLives = 1,
            enemyLives = 1,
            panelSnapshotJson = panelSnapshotJson,
            // 协议槽号 1 基（PanelSnapshot.activeSlot 契约）：自检填槽 1 = 首只。
            // 旧值 0 不是合法槽 ⇒ activeBySlot 恒 null，pills 显「—」，测不到真实读数分支。
            protocolActiveMy = 1,
            protocolActiveEnemy = 1,
            protocolEpoch = 1L,
            enemyPossibleConfigs = listOf(
                EnemyPossibleConfig(
                    petIndex = 0,
                    // R3-5/R6 用例（原始出处）：真性格（固执=物攻+/魔攻-）+ **极限个体=
                    // 三个两位数**（生命10/物攻10/速度10——推断行最宽内容，容器宽度按此
                    // 验证）。B4 双源仲裁批后 HUD 行内容改读快照 `configRow`（内容同口径，
                    // 见上方合成快照）；本字段保留仅作广场源数据形态的对照展示，
                    // HUD 渲染路径已不消费。
                    natureName = "固执",
                    ivBoostedStats = listOf("生命", "物攻", "速度"),
                    bloodlineLabel = null,
                    skillNames = emptyList(),
                    ivs = listOf(10, 10, 0, 0, 0, 10),
                ),
            ),
            legalActions = listOf(
                LegalActionUi("self_test_1", "自检技一", 3, "", true),
                LegalActionUi("self_test_2", "自检技二", 2, "", true),
                LegalActionUi("self_test_3", "自检技三", 4, "", true),
            ),
            threatRows = listOf(
                ThreatRowUi(
                    name = "敌技四", damage = 172, min = 158, max = 186,
                    hpPctMin = 29.8, hpPctMax = 35.0, koTurns = 2,
                ),
                ThreatRowUi(
                    name = "敌技一", damage = 141, min = 130, max = 152,
                    hpPctMin = 24.5, hpPctMax = 28.6, koTurns = 3,
                ),
            ),
        )
    }
}
