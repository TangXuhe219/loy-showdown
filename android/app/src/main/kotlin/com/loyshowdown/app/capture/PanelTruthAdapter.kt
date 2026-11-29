package com.loyshowdown.app.capture

import org.json.JSONArray
import org.json.JSONObject

/**
 * 面板真值适配器（P2.3，2026-11-04）。
 *
 * ## 职责边界（单一职责，别往这儿加规则）
 *
 * 只做一件事：把**探针已经抽好的事实**折算成 `PanelInput` JSON，交给 Rust
 * `panel_snapshot_json()` 产出 `PanelSnapshot`。**不判断优先级、不猜值**——那些规则
 * 全在 `core/protocol-wire/src/panel_truth.rs`（单一实现，L1-016）。
 *
 * ## 为什么适配层在 Kotlin 而不在 Rust
 *
 * Android 的原始状态（roster/creature/skillPools/liveHp）由 Kotlin 侧解析并做槽序对齐；
 * 桌面端同一份 `PanelInput` 由 `BattleTruth` 折算。**契约一致、适配各端**，决策仍单点。
 *
 * ## 契约
 *
 * `docs/契约_PanelSnapshot_v1.md` §2：`{epoch, turn, engineActive, my[], enemy[]}`，
 * `SlotFact = {slot, name, formUid, onField, hp, hpMax, skills, skillsKind}`。
 */
internal object PanelTruthAdapter {

    /** 采集侧槽数（协议槽 1..6）。 */
    private const val SLOT_COUNT = 6

    /**
     * 组装 `PanelInput` JSON（v1 基础 + ADR-351 P3 Batch B 逐步并入 v2 字段）。
     *
     * 名字来源优先级（与全仓一致）：0x132c roster（物种名）> creature 块 > 0x3bc 昵称。
     * 出场位**只认协议 activeSlot**：命中槽给 `true`，其余给 `null`（未判定）——
     * 绝不把「其余槽」标成 `false`（那是在替协议下结论）。
     *
     * v2 输入键名以 Rust serde 序列化为准（`PanelInput` camelCase；已用临时 cargo 探针
     * 对拍 `core/protocol-wire` 序列化产物核对，2026-11-17）。
     */
    fun buildInputJson(state: ProtocolCaptureProbe.State): String {
        val extras = PanelTruthExtras.assemblyView(state.epoch)
        val my = buildSide(state, side = 0, extras)
        val enemy = buildSide(state, side = 1, extras)
        // B10 钉选（1..=6；Rust `resolve_focus` 单点裁决回落；null = 跟随场上）。
        val focus = PanelTruthExtras.carryFocus()
        return JSONObject()
            .put("epoch", state.epoch)
            // 回合号 0 = 本局还没收到（Rust 侧按 unknown 处理，不发明回合）
            .put("turn", state.turn.takeIf { it > 0 })
            .put("engineActive", false)
            .put("my", my)
            .put("enemy", enemy)
            // ── B10（ADR-351）：钉选焦点；双侧同钉时轮流携带（见 carryFocus 注释）。──
            .put(
                "focus",
                focus?.let { JSONObject().put("side", it.first).put("slot", it.second) }
                    ?: JSONObject.NULL,
            )
            // ── B1（ADR-351）：引擎侧出战下标（0 基；epoch 不符/未接 ⇒ null 不猜）。──
            .put("engineActiveMy", extras.engineActiveMy ?: JSONObject.NULL)
            .put("engineActiveEnemy", extras.engineActiveEnemy ?: JSONObject.NULL)
            // ── B2（ADR-351）：敌方速度行 + 出战名匹配键（引擎侧名字体系，与速度行同名源）。──
            .put("enemyActiveName", extras.enemyActiveName ?: JSONObject.NULL)
            .put(
                "speedRows",
                if (extras.speedRows.isEmpty()) JSONObject.NULL else JSONArray().apply {
                    extras.speedRows.forEach { r ->
                        put(
                            JSONObject()
                                .put("enemyName", r.enemyName)
                                .put("enemyObsMin", r.obsMin ?: JSONObject.NULL)
                                .put("enemyObsMax", r.obsMax ?: JSONObject.NULL)
                                .put("enemyTheoryMin", r.theoryMin ?: JSONObject.NULL)
                                .put("enemyTheoryMax", r.theoryMax ?: JSONObject.NULL),
                        )
                    }
                },
            )
            // ── B3②（ADR-351）：敌方技能/愿力行 pct→绝对值换算（defender = 我方出战位 maxHp）。
            //    口径①（damageRatioRows，per=most/hpPct）**不装配**：Android 无消费方且
            //    OverlaySkill 无 mostLikely/hpPct 字段，装配即造数（L1-019）——快照该字段
            //    保持 unknown，Windows 技能池窗消费时再接。──
            .put(
                "damageHpMaxRows",
                if (extras.damageHpMaxRows.isEmpty()) JSONObject.NULL else JSONArray().apply {
                    extras.damageHpMaxRows.forEach { r ->
                        put(
                            JSONObject()
                                .put("name", r.name)
                                .put("min", r.min ?: JSONObject.NULL)
                                .put("max", r.max ?: JSONObject.NULL),
                        )
                    }
                },
            )
            .put("defenderHpMax", extras.defenderHpMax ?: JSONObject.NULL)
            // ── B8（ADR-351）：军师建议（引擎推荐动作 + 胜率；显示串 Rust 单点成文）。──
            .put(
                "advisor",
                extras.advisorBestAction?.let { action ->
                    JSONObject()
                        .put("bestAction", action)
                        .put("winRate", extras.advisorWinRate ?: JSONObject.NULL)
                } ?: JSONObject.NULL,
            )
            // ── B6（ADR-351）：回合动态（原始行零改写直塞 + 名字表；文案 Rust 单点成文）。──
            .put(
                "rounds",
                roundsFactJson(
                    roundsRaw = state.protocolRoundsRaw,
                    clusterNames = state.clusterNames,
                    myRoster = state.myRoster,
                    enemyRoster = state.enemyRoster,
                    creatureMy = state.creatureMy,
                    creatureEnemy = state.creatureEnemy,
                    myLineup = state.myLineup,
                    enemyLineup = state.enemyLineup,
                ) ?: JSONObject.NULL,
            )
            .toString()
    }

    private fun buildSide(
        state: ProtocolCaptureProbe.State,
        side: Int,
        extras: PanelTruthExtras.AssemblyView,
    ): JSONArray {
        val roster = if (side == 0) state.myRoster else state.enemyRoster
        val creature = if (side == 0) state.creatureMy else state.creatureEnemy
        val nick = (if (side == 0) state.myLineup else state.enemyLineup)
            .split(' ')
            .filter { it.isNotBlank() }
        val activeSlot = if (side == 0) state.myActiveSlot else state.enemyActiveSlot
        val sideKey = if (side == 0) "my" else "enemy"
        val arr = JSONArray()
        for (slot in 1..SLOT_COUNT) {
            val row = roster.firstOrNull { it.slot == slot }
            val name = row?.name?.takeIf { it.isNotBlank() }
                ?: creature.getOrNull(slot - 1)?.takeIf { it.isNotBlank() }
                ?: nick.getOrNull(slot - 1)
            val hpRow = state.liveHp.firstOrNull { it.slot == slot && it.side == sideKey }
            val pool = state.skillPools.firstOrNull { it.slot == slot && it.side == sideKey }
            val skills = pool?.equippedNames?.filter { it.isNotBlank() }.orEmpty()
            // B5/B12（ADR-351）：协议 buff 账（ADR-198 Rust 单源）按 roster 簇→槽映射直映
            // `BuffFact`（字段一一对应，零改写）。缺簇映射 ⇒ null（unknown，L1-019 不猜）；
            // 映射到但账上无此宠 = 空账（Some(vec![])，冻结层数 0 / 分桶空）。
            val cluster = row?.clusterId?.takeIf { it > 0 }
            val buffs: Any = if (cluster != null) {
                JSONArray().apply {
                    state.buffPets.firstOrNull { it.clusterId == cluster }?.buffs.orEmpty()
                        .forEach { b ->
                            put(
                                JSONObject()
                                    .put("name", b.name)
                                    .put("stacks", b.stacks)
                                    .put("displayStyle", b.displayStyle)
                                    .put("category", b.category)
                                    .put("buffId", b.buffId)
                                    .put("hidden", b.hidden)
                                    .put("displayable", b.displayable),
                            )
                        }
                }
            } else {
                noteUnmappedBuff(state.epoch, sideKey, slot)
                JSONObject.NULL
            }
            arr.put(
                JSONObject()
                    .put("slot", slot)
                    .put("name", name)
                    // 形态键：0x132c roster 只给形态名，无 form_uid（契约允许 null）
                    .put("formUid", JSONObject.NULL)
                    .put("onField", if (activeSlot == slot) true else JSONObject.NULL)
                    .put("hp", hpRow?.hp ?: JSONObject.NULL)
                    .put("hpMax", hpRow?.hpMax?.takeIf { it > 0 } ?: JSONObject.NULL)
                    .put("skills", JSONArray(skills))
                    // SkillPoolRow.equippedNames = 0x131a「真实携带技能」（见探针注释），
                    // 不是 7 技候选池 ⇒ 必须标 carried；旧实现标 pool 会把真携带面降级。
                    .put("skillsKind", if (skills.isEmpty()) "none" else "carried")
                    // B1（ADR-351）：引擎侧阵亡标记（协议 HP 未知时参与「死者不出战」判定）。
                    .put(
                        "engineFainted",
                        PanelTruthExtras.fainted(sideKey, slot - 1) ?: JSONObject.NULL,
                    )
                    // B5/B12（ADR-351）：协议 buff 账（缺簇映射 = null 不猜；见上方注释）。
                    .put("buffs", buffs)
                    // B4（ADR-351 双源仲裁批 · 敌方侧独有）：广场 / 反解双源配置事实。
                    // 折算见 [PanelConfigFacts]（0-60 公式档 → 原始档映射已在该层完成）；
                    // 优先级仲裁（广场优先 / 反解收窄接管 / 矛盾不出错值）在 Rust
                    // `panel_truth::arbitrate_config` 单点——此处零仲裁（L1-016）。
                    // extras epoch 闸放行（跨局残留不进快照）；缺源槽位传 null 不猜。
                    .apply {
                        if (side == 1) {
                            put(
                                "plazaConfig",
                                extras.plazaBySlot[slot]?.let { p ->
                                    JSONObject()
                                        .put("natureName", p.natureName ?: JSONObject.NULL)
                                        .put("ivs", JSONArray(p.ivs))
                                } ?: JSONObject.NULL,
                            )
                            put(
                                "beliefConfig",
                                extras.beliefBySlot[slot]?.let { b ->
                                    JSONObject()
                                        .put("natureNames", JSONArray(b.natureNames))
                                        .put(
                                            "ivRanges",
                                            JSONArray().apply {
                                                b.ivRanges.forEach { (lo, hi) ->
                                                    put(
                                                        JSONArray()
                                                            .put(lo ?: JSONObject.NULL)
                                                            .put(hi ?: JSONObject.NULL),
                                                    )
                                                }
                                            },
                                        )
                                } ?: JSONObject.NULL,
                            )
                        }
                    },
            )
        }
        return arr
    }

    /** 缺簇映射留痕去重（每 (epoch, side, slot) 一条，防 1Hz 刷屏；装配线程独占）。 */
    private var buffUnmappedEpoch: Long = Long.MIN_VALUE
    private val buffUnmappedSeen = HashSet<String>()

    private fun noteUnmappedBuff(epoch: Long, side: String, slot: Int) {
        if (buffUnmappedEpoch != epoch) {
            buffUnmappedEpoch = epoch
            buffUnmappedSeen.clear()
        }
        if (buffUnmappedSeen.add("$side:$slot")) {
            android.util.Log.i(
                "LoyPanelAdapter",
                "buff 账簇映射缺失 side=$side slot=$slot（roster 无簇 ⇒ buffs=unknown，不猜）",
            )
        }
    }

    /**
     * B6：回合动态输入（`protocol_rounds_json` 顶层形状 + 名字表 + 取尾参数）。
     *
     * `closed` / `current` 原始 JSON 行**直塞零改写**（Rust `RoundRowFact` 与行契约
     * 逐字同名 snake_case）；名字回退链表 = cluster_names（Rust 单源簇名）+ roster 行 +
     * creature 槽序 + 名单昵称，全部由 Rust `panel_display::name_of` 单点消费。
     * 返回 null = 原始 JSON 缺席/损坏 ⇒ 快照 rounds unknown（不造空回合，L1-019）。
     */
    fun roundsFactJson(
        roundsRaw: String,
        clusterNames: Map<Long, String>,
        myRoster: List<ProtocolCaptureProbe.RosterRow>,
        enemyRoster: List<ProtocolCaptureProbe.RosterRow>,
        creatureMy: List<String>,
        creatureEnemy: List<String>,
        myLineup: String,
        enemyLineup: String,
        tail: Int = 12,
    ): JSONObject? {
        if (roundsRaw.isBlank()) return null
        return runCatching {
            val raw = JSONObject(roundsRaw)
            val names = JSONObject()
                .put("clusterNames", JSONArray().apply {
                    clusterNames.forEach { (cluster, name) ->
                        if (cluster > 0L && name.isNotBlank()) {
                            put(JSONObject().put("clusterId", cluster).put("name", name))
                        }
                    }
                })
                .put("roster", JSONArray().apply {
                    (myRoster + enemyRoster).forEach { r ->
                        if (r.clusterId > 0L) {
                            put(
                                JSONObject()
                                    .put("clusterId", r.clusterId)
                                    .put("slot", r.slot)
                                    .put("side", r.side)
                                    .put("name", r.name),
                            )
                        }
                    }
                })
                .put("creatureMy", JSONArray(creatureMy))
                .put("creatureEnemy", JSONArray(creatureEnemy))
                .put("lineupMy", JSONArray(myLineup.split(' ').filter { it.isNotBlank() }))
                .put("lineupEnemy", JSONArray(enemyLineup.split(' ').filter { it.isNotBlank() }))
            JSONObject()
                .put("roundNo", raw.optInt("round_no", 0))
                .put("closed", raw.optJSONArray("closed") ?: JSONArray())
                .put("current", raw.optJSONArray("current") ?: JSONArray())
                .put("tail", tail)
                .put("names", names)
        }.getOrNull()
    }
}
