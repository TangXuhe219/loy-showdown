package com.loyshowdown.app.overlay

import android.content.Context
import com.loyshowdown.app.R
import org.json.JSONObject

/**
 * 面板缺口码（`PanelSnapshot.gaps`）的解析与本地化（P2.3b，2026-11-04）。
 *
 * ## 为什么要本地化一层
 *
 * 契约只保证**机读码**稳定（`turn_unavailable` / `enemy:3:identity_unavailable` …），
 * 展示层负责翻成人话。这样 Rust 侧加码不会牵动 UI 文案表散落，UI 改文案也不用动核心。
 *
 * ## 边界
 *
 * 只做「码 → 文案」与去重/截断。**不得**在这里补值或改判定（L1-019）。
 */
internal object PanelSnapshotCodes {

    /** 从快照 JSON 取 gaps（空/损坏 ⇒ 空表，不抛）。 */
    fun gaps(snapshotJson: String): List<String> = runCatching {
        if (snapshotJson.isBlank()) return emptyList()
        val arr = JSONObject(snapshotJson).optJSONArray("gaps") ?: return emptyList()
        (0 until arr.length()).mapNotNull { i -> arr.optString(i).takeIf { it.isNotBlank() } }
    }.getOrDefault(emptyList())

    /**
     * 取某侧协议确证的出场槽（1..6；null = 未判定）。
     *
     * 只读 `activeSlot.value`，不看 `reason`——未判定时 Rust 已给 null + `active_unconfirmed`，
     * 调用方按 null 展示「出战未判定」即可（**不要**在这里回落槽 1）。
     */
    fun activeSlot(snapshotJson: String, side: String): Int? = runCatching {
        if (snapshotJson.isBlank()) return null
        val sideObj = JSONObject(snapshotJson).optJSONObject(side) ?: return null
        val slotObj = sideObj.optJSONObject("activeSlot") ?: return null
        if (slotObj.isNull("value")) return null
        slotObj.optInt("value", 0).takeIf { it in 1..6 }
    }.getOrNull()

    /**
     * 取某侧每个槽位的技能面来源（`skillsKind`，1..6）。
     *
     * 契约 §3：`carried` / `pool` / `engine` / `assumed` / `none`。展示层只据此决定
     * 「是否标推测」，**不得**据此改技能排序或补值（L1-019）。
     */
    fun skillsKindBySlot(snapshotJson: String, side: String): Map<Int, String> = runCatching {
        if (snapshotJson.isBlank()) return emptyMap()
        val slots = JSONObject(snapshotJson).optJSONObject(side)?.optJSONArray("slots")
            ?: return emptyMap()
        buildMap {
            for (i in 0 until slots.length()) {
                val row = slots.optJSONObject(i) ?: continue
                val slot = row.optInt("slot", 0)
                val kind = row.optString("skillsKind").takeIf { it.isNotBlank() } ?: continue
                if (slot in 1..6) put(slot, kind)
            }
        }
    }.getOrDefault(emptyMap())

    /**
     * 缺口码 → 用户可读文案（同类合并，最多 [limit] 条）。
     *
     * 形如 `enemy:3:identity_unavailable` 的槽级码会归并成「敌方名单未到」，
     * 避免一个缺口刷 6 行（槽号对用户无意义，且会让面板像调试台）。
     *
     * ADR-264 D6：文案走 `res/values(-en)/strings.xml`（`overlay_gap_*` / `overlay_side_*`），
     * 不再硬编码中文——与桌面 `panelGapLabels(t, …)` 同语义、同键名（CORR-UI-024 收尾）。
     */
    fun labels(context: Context, gaps: List<String>, limit: Int = 3): List<String> {
        val out = LinkedHashSet<String>()
        for (raw in gaps) {
            val code = raw.substringAfterLast(':')
            val side = when {
                raw.startsWith("my:") -> context.getString(R.string.overlay_side_my)
                raw.startsWith("enemy:") -> context.getString(R.string.overlay_side_enemy)
                else -> ""
            }
            val text = when (code) {
                "turn_unavailable" -> context.getString(R.string.overlay_gap_turn_unavailable)
                "identity_unavailable" -> context.getString(R.string.overlay_gap_identity_unavailable, side)
                "form_unavailable" -> context.getString(R.string.overlay_gap_form_unavailable, side)
                "active_unconfirmed" -> context.getString(R.string.overlay_gap_active_unconfirmed, side)
                // 2026-11-04（CORR-BATTLE-052 续）：有在场证据但该宠已阵亡（hp<=0，终态不回滚）。
                // 必须与 `active_unconfirmed`（没证据）分列——否则用户把「死者占位」误读成「名单未到」。
                "active_fainted" -> context.getString(R.string.overlay_gap_active_fainted, side)
                "hp_unavailable", "hp_max_unavailable" ->
                    context.getString(R.string.overlay_gap_hp_unavailable, side)
                "skill_face_unavailable" ->
                    context.getString(R.string.overlay_gap_skill_face_unavailable, side)
                else -> raw // 未知码原样显示（便于发现契约新增未接文案）
            }
            out += text
            if (out.size >= limit) break
        }
        return out.toList()
    }

    // ── v2 消费解析器（ADR-351 P3 Batch B · 2026-11-17）──────────────────────
    //
    // 纪律（D5-③）：快照字段缺席（旧 .so / 装配未接 / JSON 损坏）一律返回 null/空，
    // **禁止抛异常**——消费端按「缺证 ⇒ `—`/`?` 或保持现值」渲染，不得崩、不得回落本地推导。

    /** 某侧根对象（缺席/损坏 ⇒ null）。 */
    private fun sideObj(snapshotJson: String, side: String): JSONObject? {
        if (snapshotJson.isBlank()) return null
        return JSONObject(snapshotJson).optJSONObject(side)
    }

    /** 某侧某槽（slot 1..6；越界/缺席 ⇒ null）。 */
    private fun slotObj(snapshotJson: String, side: String, slot: Int): JSONObject? {
        if (slot !in 1..6) return null
        val slots = sideObj(snapshotJson, side)?.optJSONArray("slots") ?: return null
        for (i in 0 until slots.length()) {
            val row = slots.optJSONObject(i) ?: continue
            if (row.optInt("slot", 0) == slot) return row
        }
        return null
    }

    /**
     * B1：出战位显示下标（0 基；`-1` = 死者待换人空态）。
     *
     * null = 快照缺席 / 引擎下标未接（`engine_active_index_unavailable`）——消费端
     * 按缺证处理（保持现值），**禁止**回落本地推导（旧 `resolveDisplayCurrent` 已删）。
     */
    fun displayCurrent(snapshotJson: String, side: String): Int? = runCatching {
        val dc = sideObj(snapshotJson, side)?.optJSONObject("displayCurrent") ?: return null
        if (dc.isNull("value")) null else dc.optInt("value")
    }.getOrNull()

    /** B10：面板焦点裁决结果（`pinned=false` = 跟随场上）。 */
    data class FocusView(val pinned: Boolean, val side: String, val slot: Int)

    /**
     * B10：读快照焦点（Rust `resolve_focus` 单点：钉选槽阵亡/不存在 ⇒ 回落跟随场上）。
     * null = 快照缺席/未判定（消费端不得据此清钉选）。
     */
    fun focus(snapshotJson: String): FocusView? = runCatching {
        if (snapshotJson.isBlank()) return null
        val obj = JSONObject(snapshotJson).optJSONObject("focus") ?: return null
        if (obj.optString("kind") == "pinned") {
            FocusView(pinned = true, side = obj.optString("side"), slot = obj.optInt("slot", 0))
        } else {
            FocusView(pinned = false, side = "", slot = 0)
        }
    }.getOrNull()

    /**
     * B5：槽级 HP 全行显示串（我方 `2层冻结/85/333` / 敌方 `4层冻结/15%/100%`）。
     * null = 快照缺席 ⇒ 消费端按缺证渲染 `—`（D5-③），禁止本地拼串。
     */
    fun hpLine(snapshotJson: String, side: String, slot: Int): String? = runCatching {
        val line = slotObj(snapshotJson, side, slot)?.optJSONObject("hpLine") ?: return null
        if (line.isNull("value")) null else line.optString("value").takeIf { it.isNotBlank() }
    }.getOrNull()

    /** B12 分桶单行（label = 效果名；stacks = 层数）。 */
    data class BuffRowView(val label: String, val stacks: Int)

    /** B12：displayStyle 分桶（`stat_level` 拆一层 + 其余状态效果；Rust 单点分桶）。 */
    data class BuffBucketsView(
        val statLevels: List<BuffRowView>,
        val statusEffects: List<BuffRowView>,
    )

    /**
     * B12：读槽级 buff 分桶。null = 快照缺席/该槽无账（buffs 未装配）⇒ 消费端空渲染。
     */
    fun buffBuckets(snapshotJson: String, side: String, slot: Int): BuffBucketsView? =
        runCatching {
            val buckets = slotObj(snapshotJson, side, slot)?.optJSONObject("buffBuckets")
                ?: return null
            if (buckets.isNull("value")) return null
            val value = buckets.optJSONObject("value") ?: return null
            fun rows(key: String): List<BuffRowView> {
                val arr = value.optJSONArray(key) ?: return emptyList()
                return (0 until arr.length()).mapNotNull { i ->
                    val row = arr.optJSONObject(i) ?: return@mapNotNull null
                    BuffRowView(label = row.optString("label"), stacks = row.optInt("stacks", 0))
                }
            }
            BuffBucketsView(statLevels = rows("statLevels"), statusEffects = rows("statusEffects"))
        }.getOrNull()

    /** B2 速度行（text = 全行显示串；hasEvidence = false ⇒ 缺证形态 `速 —`，UI 灰显）。 */
    data class SpeedLineView(val text: String, val hasEvidence: Boolean)

    /**
     * B2：敌方速度区间全行（`速 a~b?` 族；Rust 单点成文）。
     * null = 快照缺席 ⇒ 消费端按 `速 —` 灰显（D5-③）。
     */
    fun speedLine(snapshotJson: String): SpeedLineView? = runCatching {
        val line = sideObj(snapshotJson, "enemy")?.optJSONObject("speedLine") ?: return null
        if (line.isNull("value")) return null
        SpeedLineView(
            text = line.optString("value").takeIf { it.isNotBlank() } ?: return null,
            // reason 非空 = 缺证占位形态（`速 —` + speed_no_evidence），非实测区间。
            hasEvidence = line.isNull("reason") || line.optString("reason").isBlank(),
        )
    }.getOrNull()

    /** B4 个体单槽（stat = 引擎 stat key；value = 原始档 {0,7,8,9,10}）。 */
    data class IvSlotView(val stat: String, val value: Int)

    /**
     * B4：敌方配置推断五槽（双源仲裁后形态；Rust `panel_truth::arbitrate_config` 单点
     * 仲裁 + `panel_display::config_row` 成文——广场优先 / 反解完全收窄接管 / 矛盾全 ?）。
     * `natureUp/Down` = 引擎 stat key（如 `attack`/`magicAttack`；null = 未解出）；
     * `ivSlots` 恒 3 槽（null = 该槽未解出）；`source` = engine|plaza|none；
     * `reason` = 机读码（belief_solved / belief_contradicts_plaza / config_unresolved / null）。
     */
    data class ConfigRowView(
        val natureUp: String?,
        val natureDown: String?,
        val ivSlots: List<IvSlotView?>,
        val display: String,
        val source: String,
        val reason: String?,
    )

    /**
     * B4：读敌方侧配置五槽。null = 快照缺席/损坏（D5-③：消费端按全 `?` 固定槽渲染，
     * **不崩、不回落本地推导**——双源优先级只存在于 Rust）。
     */
    fun configRow(snapshotJson: String): ConfigRowView? = runCatching {
        val row = sideObj(snapshotJson, "enemy")?.optJSONObject("configRow") ?: return null
        if (row.isNull("value")) return null
        val v = row.optJSONObject("value") ?: return null
        val slotsArr = v.optJSONArray("ivSlots")
        val slots: List<IvSlotView?> = if (slotsArr == null) {
            emptyList()
        } else {
            (0 until slotsArr.length()).map { i ->
                val s = slotsArr.optJSONObject(i) ?: return@map null
                val stat = s.optString("stat").takeIf { st -> !s.isNull("stat") && st.isNotBlank() }
                ?: return@map null
                IvSlotView(stat = stat, value = s.optInt("value", 0))
            }
        }
        ConfigRowView(
            natureUp = v.optString("natureUp").takeIf { !v.isNull("natureUp") && it.isNotBlank() },
            natureDown = v.optString("natureDown").takeIf { !v.isNull("natureDown") && it.isNotBlank() },
            ivSlots = slots,
            display = v.optString("display"),
            source = row.optString("source").ifBlank { "none" },
            reason = row.optString("reason").takeIf { !row.isNull("reason") && it.isNotBlank() },
        )
    }.getOrNull()

    /** B3② 单行（name = 技能名对位键；text null = 该行不显示）。 */
    data class DamageLineView(val name: String, val text: String?)

    /**
     * B3②：伤害折算行（敌方 hpMax 口径；Rust 单点换算）。
     * 空表 = 快照缺席/无行 ⇒ 消费端按「无区间」渲染（D5-③）。
     */
    fun damageHpMaxLines(snapshotJson: String): List<DamageLineView> = runCatching {
        if (snapshotJson.isBlank()) return emptyList()
        val sourced = JSONObject(snapshotJson).optJSONObject("damageHpMaxLines") ?: return emptyList()
        if (sourced.isNull("value")) return emptyList()
        val arr = sourced.optJSONArray("value") ?: return emptyList()
        (0 until arr.length()).mapNotNull { i ->
            val row = arr.optJSONObject(i) ?: return@mapNotNull null
            val name = row.optString("name").takeIf { it.isNotBlank() } ?: return@mapNotNull null
            DamageLineView(name = name, text = if (row.isNull("text")) null else row.optString("text"))
        }
    }.getOrDefault(emptyList())

    /**
     * B8：军师行显示串（`建议 X · 胜率 Y%`；Rust 单点成文）。
     * null = 无建议行/快照缺席 ⇒ 该块不渲染（不占位）。
     */
    fun advisorLine(snapshotJson: String): String? = runCatching {
        if (snapshotJson.isBlank()) return null
        val line = JSONObject(snapshotJson).optJSONObject("advisorLine") ?: return null
        if (line.isNull("value")) null else line.optString("value").takeIf { it.isNotBlank() }
    }.getOrNull()

    /**
     * B7：占位过滤后的**协议携带面**显示技（Rust 单表 `placeholder_skills` 过滤；
     * 空表 = 已知但全被过滤，null = 技能面未知/快照缺席——三态不得混淆）。
     *
     * 当前消费方：协议面渲染随完整面板迁移批接入（C 档 HUD 的技能池渲染**引擎推断面**，
     * 不走本字段，见 [SkillNameGuards] 文件头）；本解析器先行锁定键名契约 + 单测。
     */
    fun displaySkills(snapshotJson: String, side: String, slot: Int): List<String>? = runCatching {
        val skills = slotObj(snapshotJson, side, slot)?.optJSONObject("displaySkills")
            ?: return null
        if (skills.isNull("value")) {
            null
        } else {
            val arr = skills.optJSONArray("value") ?: return null
            (0 until arr.length()).map { i -> arr.optString(i) }
        }
    }.getOrNull()

    /** B6 单卡（round = 回合号；current = 本回合未收束；lines = 逐行中文显示串）。 */
    data class RoundCardView(val round: Int, val current: Boolean, val lines: List<String>)

    /**
     * B6：回合动态卡（Rust `build_rounds_view` 单点成文：cast/damage/switch/death 句式、
     * 空回合留痕、取尾）。null = 快照缺席 ⇒ 消费端按缺证处理（`—` 行），不回落本地文案。
     */
    fun rounds(snapshotJson: String): List<RoundCardView>? = runCatching {
        if (snapshotJson.isBlank()) return null
        val sourced = JSONObject(snapshotJson).optJSONObject("rounds") ?: return null
        if (sourced.isNull("value")) return null
        val value = sourced.optJSONObject("value") ?: return null
        val cards = value.optJSONArray("cards") ?: return null
        (0 until cards.length()).mapNotNull { i ->
            val card = cards.optJSONObject(i) ?: return@mapNotNull null
            val lines = card.optJSONArray("lines")
            RoundCardView(
                round = card.optInt("round", 0),
                current = card.optBoolean("current", false),
                lines = if (lines == null) {
                    emptyList()
                } else {
                    (0 until lines.length()).map { lines.optString(it) }
                },
            )
        }
    }.getOrNull()
}
