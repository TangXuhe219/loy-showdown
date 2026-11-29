package com.loyshowdown.feature.battleui

import org.json.JSONObject

/**
 * AI 军师建议五区块数据模型 + 解析器（M2 2-1 单源抽取，2026-09-18 · ADR-044 D1）。
 *
 * 自 [BattleViewModel] 嵌套类抽为包级顶层（原位保留字段与注释）：浮窗④
 * （FloatingBattleEngineManager → BattleOverlayPanel）与 AI 对战页
 * （BattleViewModel → BattleAdvicePanel）消费**同一** `session_advice` 五区块
 * JSON，解析器与模型必须单源（L2-011 禁复制粘贴 / L1-016 收敛不变量）。
 *
 * 字段对齐 Flutter battle_advisor.dart：BattleAdvice/ActionRecommendation/
 * EnemyPrediction/TendencyAnalysis，与 Rust `battle_ai::BattleAdviceOut` JSON
 * 一一对应（snake_case）；兜底默认（threat "low" / 置信 "低"）同时是 Windows
 * assistantAdviceBlocks.mapSessionAdviceJson 的对齐口径（L1-012 禁两端各造默认）。
 */

/** 军师完整分析（五区块，顺序对齐 BattleAdvicePanel）。 */
data class AdviceUi(
    val turn: Int,
    /** 局面总结（一句话，含胜率%/命数）。 */
    val situationSummary: String,
    /** 风险提示（null = 无特别风险，UI 不渲染该区块）。 */
    val riskAlert: String?,
    /** 我方操作建议。 */
    val myRecommendation: MyRecommendationUi,
    /** 敌方操作预测。 */
    val enemyPrediction: EnemyPredictionUi,
    /** 敌方博弈倾向。 */
    val tendency: TendencyUi,
    /**
     * 胜率不可采信（[honestWinRate] 判定产物）：各动作价值相同（模型未区分）或
     * 未终局却估值饱和到 ≈100%/0%。true 时所有胜率字段已置 null，UI 必须显「—」。
     *
     * 2026-11-02（ADR-253）：对齐桌面 2026-11-01「胜率恒 100%」修复（L1-019 ——
     * 平局产物是伪结论，不允许当结论静默展示）。
     */
    /**
     * **引擎侧停发原因（ADR-306 W2，机读）**：`engine_desync` = 引擎与协议回合失同步且
     * 自愈耗尽——此时 `myRecommendation` 各字段全空是**设计行为**（停发），不是「没算出来」。
     * UI 必须显示 [situationSummary]（原因说明），并**不得**回落本地启发式建议。
     */
    val unavailableReason: String? = null,
    val winRateUncalibrated: Boolean = false,
    /** 不可采信原因（仅 [winRateUncalibrated]=true 时有值，供 UI 括注）。 */
    val winRateUncalibratedNote: String? = null,
)

/** 我方操作建议。 */
data class MyRecommendationUi(
    /** 推荐操作展示名（技能名 / 换上·目标名）。 */
    val bestAction: String,
    /**
     * 估算胜率（0~1）。**null = 引擎未给 / 已被 [honestWinRate] 判为不可采信**
     * ——两种情形 UI 都显「—」，禁止回落 0.0（0% 是与 100% 对称的伪结论）。
     */
    val winRate: Double?,
    /** 推荐理由。 */
    val reason: String,
    /** 备选方案（按胜率降序，最多 3）。 */
    val alternatives: List<AlternativeUi>,
    /** 混合策略折叠表行（对齐 Flutter _buildMixedStrategyCollapsible：动作/操作胜率/GTO频率/长期胜率 四列；null = 未计算不渲染折叠区）。 */
    val mixedStrategy: List<MixedStrategyRowUi>?,
    /** 长期期望胜率（按混合策略加权的平均胜率，主徽标优先展示）。 */
    val longTermWinRate: Double?,
    /**
     * 局面基线胜率 V_root（ADR-083 优势口径）：= 根节点回传均值「按搜索策略走棋时
     * 当前局面的期望胜率」。null = 未跑真实 MCTS（止损短路/规则兜底），此时
     * [actionWinRateDeltas]/[actionVisits] 同为 null（固定胜率不是搜索证据）。
     */
    val baselineWinRate: Double?,
    /**
     * 动作优势表（动作名 → Δ = 动作胜率 − [baselineWinRate]，如 0.032 = +3.2pp；
     * 与 action_win_rates 同 key 集）。null = 基线缺失（不可计算 Δ）。
     */
    val actionWinRateDeltas: Map<String, Double>?,
    /**
     * 动作访问次数（动作名 → MCTS visits，与 action_win_rates 同 key 集）：
     * Δ 的置信度——二值回报下每动作几十次访问的 Δ 标准误约 ±7pp，
     * 消费方应连同本值解读，勿过度读取个位数 pp 差异。
     */
    val actionVisits: Map<String, Int>?,
    /**
     * 展示名 → 动作主键（`action_id_for`；与 [actionWinRateDeltas] 同 key 集）。
     *
     * ADR-206 D4：军师页两列同屏时主键必须是 action_id——展示名对明/暗分支与共鸣组合
     * 会撞名，拿名字当主键会互相覆盖。null = 旧引擎产物（消费端回落 `name:` 前缀）。
     */
    val actionIds: Map<String, String>? = null,
    /**
     * 决策标注（ADR-122 标注层，2026-10-15 · CORR-BATTLE-018）：引擎实算的
     * 事实提示（击杀威胁/死切机制/禁足/对位），只解释不决策，建议恒出搜索——
     * 取代旧三规则止损短路（假胜率 0.45/0.40/0.35 已废）。null/空 = 无提示。
     */
    val annotations: List<String>? = null,
)

/** 备选操作（[winRate] null = 引擎未给 / 判为不可采信，UI 显「—」）。 */
data class AlternativeUi(val name: String, val winRate: Double?)

/** 混合策略折叠表一行（freq 降序，对齐 Flutter sortedEntries）。 */
data class MixedStrategyRowUi(
    val name: String,
    /** 操作胜率（即时胜率；无则回退推荐胜率）。 */
    val actionWinRate: Double?,
    /** GTO 频率。 */
    val frequency: Double,
)

/** 敌方操作预测。 */
data class EnemyPredictionUi(
    val confidence: Double,
    /** 预测列表（概率降序，最多 3；空 = 数据不足）。 */
    val predictions: List<PredictedActionUi>,
)

/** 单个敌方预测动作。 */
data class PredictedActionUi(
    val name: String,
    val probability: Double,
    /** 威胁等级 "high"/"medium"/"low"。 */
    val threatLevel: String,
)

/** 敌方博弈倾向。 */
data class TendencyUi(
    val primaryStyle: String,
    val primaryLabel: String,
    val primaryProbability: Double,
    val secondaryStyle: String,
    val secondaryLabel: String,
    val secondaryProbability: Double,
    /** 置信度 "low"/"medium"/"high"。 */
    val confidence: String,
    val confidenceLabel: String,
    val confidenceDescription: String,
    /** 应对建议。 */
    val suggestion: String,
)

/**
 * 解析 FFI `session_advice` 五区块 JSON → [AdviceUi]（字段 snake_case，见
 * battle_ai::BattleAdviceOut）；null/非法 → null（UI 显示「暂无建议」）。
 *
 * 消费方：BattleViewModel.requestAdvice（AI 对战页）+ FloatingBattleEngineManager
 * launchAdvisor（浮窗④，M2 2-1 起）——同一入口同一解析，保证双面一致。
 * 可见性 public：app 模块（浮窗）跨模块消费（internal 仅模块内可见）。
 */
fun parseAdvice(raw: String?): AdviceUi? {
    if (raw.isNullOrBlank()) return null
    return try {
        val v = JSONObject(raw)
        val my = v.getJSONObject("my_recommendation")
        val pred = v.getJSONObject("enemy_prediction")
        val tend = v.getJSONObject("tendency")
        AdviceUi(
            turn = v.optInt("turn", 0),
            situationSummary = v.optString("situation_summary", ""),
            // ADR-306 W2：引擎侧停发原因（`engine_desync` 等）；空串 ⇒ null（正常建议）。
            unavailableReason = v.optString("reason", "").ifBlank { null },
            riskAlert = v.optString("risk_alert").ifBlank { null },
            myRecommendation = MyRecommendationUi(
                bestAction = my.optString("best_action", ""),
                winRate = my.optNullableDouble("win_rate"),
                reason = my.optString("reason", ""),
                alternatives = my.optJSONArray("alternatives")?.let { arr ->
                    buildList {
                        for (i in 0 until arr.length()) {
                            val a = arr.getJSONObject(i)
                            add(AlternativeUi(a.optString("name", ""), a.optNullableDouble("win_rate")))
                        }
                    }
                } ?: emptyList(),
                mixedStrategy = my.optJSONObject("mixed_strategy")?.let { ms ->
                    // 行 = 动作 → GTO 频率；操作胜率从 action_win_rates 同名取（无则回退推荐胜率）
                    val ar = my.optJSONObject("action_win_rates")
                    ms.keys().asSequence().map { name ->
                        MixedStrategyRowUi(
                            name = name,
                            actionWinRate = ar?.optDouble(name, Double.NaN)
                                ?.takeIf { !it.isNaN() },
                            frequency = ms.optDouble(name, 0.0),
                        )
                    }.sortedByDescending { it.frequency }.toList()
                },
                longTermWinRate = if (my.has("long_term_win_rate") && !my.isNull("long_term_win_rate")) {
                    my.optDouble("long_term_win_rate")
                } else null,
                // ADR-083 优势口径三件套：baseline/Δ 表/visits 表（null 语义对齐
                // Windows assistantAdviceBlocks —— 短路/兜底路径引擎侧恒 null）。
                baselineWinRate = if (my.has("baseline_win_rate") && !my.isNull("baseline_win_rate")) {
                    my.optDouble("baseline_win_rate")
                } else null,
                actionWinRateDeltas = my.optJSONObject("action_win_rate_deltas")?.let { d ->
                    buildMap {
                        d.keys().asSequence().forEach { k ->
                            d.optDouble(k, Double.NaN).takeIf { !it.isNaN() }?.let { v -> put(k, v) }
                        }
                    }
                },
                actionVisits = my.optJSONObject("action_visits")?.let { v ->
                    buildMap {
                        v.keys().asSequence().forEach { k -> put(k, v.optInt(k, 0)) }
                    }
                },
                actionIds = my.optJSONObject("action_ids")?.let { m ->
                    buildMap {
                        m.keys().asSequence().forEach { k ->
                            m.optString(k, "").takeIf { it.isNotEmpty() }?.let { id -> put(k, id) }
                        }
                    }
                },
                // ADR-122 标注层：决策标注（Rust 直出中文事实提示）。
                annotations = my.optJSONArray("annotations")?.let { arr ->
                    buildList {
                        for (i in 0 until arr.length()) {
                            val s = arr.optString(i, "")
                            if (s.isNotEmpty()) add(s)
                        }
                    }
                },
            ),
            enemyPrediction = EnemyPredictionUi(
                confidence = pred.optDouble("confidence", 0.0),
                predictions = pred.optJSONArray("predictions")?.let { arr ->
                    buildList {
                        for (i in 0 until arr.length()) {
                            val p = arr.getJSONObject(i)
                            add(
                                PredictedActionUi(
                                    name = p.optString("name", ""),
                                    probability = p.optDouble("probability", 0.0),
                                    threatLevel = p.optString("threat_level", "low"),
                                )
                            )
                        }
                    }
                } ?: emptyList(),
            ),
            tendency = TendencyUi(
                primaryStyle = tend.optString("primary_style", ""),
                primaryLabel = tend.optString("primary_label", ""),
                primaryProbability = tend.optDouble("primary_probability", 0.0),
                secondaryStyle = tend.optString("secondary_style", ""),
                secondaryLabel = tend.optString("secondary_label", ""),
                secondaryProbability = tend.optDouble("secondary_probability", 0.0),
                confidence = tend.optString("confidence", "low"),
                confidenceLabel = tend.optString("confidence_label", "低"),
                confidenceDescription = tend.optString("confidence_description", ""),
                suggestion = tend.optString("suggestion", ""),
            ),
        )
    } catch (_: Exception) {
        null
    }
}

/** 引擎摘要里的胜率括注（`（胜率 100%）`）——降级时须一并改写，防面板自相矛盾。 */
private val SUMMARY_WIN_RATE = Regex("（胜率\\s*\\d+(?:\\.\\d+)?%）")

/** 严格可空读：缺键 / 显式 null / 非数字 → null（**不用 0.0 兜底**）。 */
private fun JSONObject.optNullableDouble(key: String): Double? =
    if (!has(key) || isNull(key)) null else optDouble(key, Double.NaN).takeIf { it.isFinite() }

/**
 * 胜率诚实降级（2026-11-02 · ADR-253；对齐桌面 2026-11-01「胜率恒 100%」修复）。
 *
 * 判别两条（与桌面 `assistantBattleMirror` 同阈值，改阈值须三端同步）：
 * 1. **平局产物**：动作胜率极差 < 1pp ⇒ MCTS 的 best 只是平局排序产物，无判别力；
 * 2. **饱和产物**：对局未终局（[finished]=false）却给出 ≈100% / ≈0% ⇒ 搜索把局面
 *    当成了必胜/必败，同属无判别力。
 *
 * 命中后：所有胜率字段置 null（UI 显「—」）+ 摘要括注改写 + [AdviceUi.winRateUncalibrated]
 * 置位（UI 标「暂未校准」）；平局且 best 是「换上·X」时改选同档非换人动作
 * （换人有 buff / 印记 / 回合节奏代价，平局不优先）。
 *
 * 纯函数（L2-004），不改搜索算法本身（L1-003：决策仍在 Rust）。
 */
fun AdviceUi.honestWinRate(finished: Boolean = false): AdviceUi {
    val rec = myRecommendation
    val vals = buildList {
        rec.winRate?.takeIf { it.isFinite() }?.let { add(it) }
        rec.alternatives.forEach { a -> a.winRate?.takeIf { it.isFinite() }?.let { add(it) } }
        rec.mixedStrategy?.forEach { r ->
            r.actionWinRate?.takeIf { it.isFinite() }?.let { add(it) }
        }
    }
    if (vals.isEmpty()) return this
    val hi = vals.maxOrNull() ?: return this
    val lo = vals.minOrNull() ?: return this
    val spread = if (vals.size >= 2) hi - lo else 1.0
    val saturated = !finished && (hi >= 0.995 || lo <= 0.005)
    if (!((vals.size >= 2 && spread < 0.01) || saturated)) return this

    val top = hi
    // 平局优先非换人：同档（≥ top-1pp）且不是「换上·X」的备选。
    val tieBreakName = (rec.alternatives.asSequence()
        .filter { !it.name.startsWith("换上") && (it.winRate ?: -1.0) >= top - 0.01 }
        .map { it.name }
        .firstOrNull()
        ?: rec.mixedStrategy.orEmpty().asSequence()
            .filter { !it.name.startsWith("换上") && (it.actionWinRate ?: -1.0) >= top - 0.01 }
            .map { it.name }
            .firstOrNull())
    val bestAction = if (rec.bestAction.startsWith("换上") && tieBreakName != null) {
        tieBreakName
    } else {
        rec.bestAction
    }
    return copy(
        myRecommendation = rec.copy(
            bestAction = bestAction,
            winRate = null,
            alternatives = rec.alternatives.map { it.copy(winRate = null) },
            mixedStrategy = rec.mixedStrategy?.map { it.copy(actionWinRate = null) },
            longTermWinRate = null,
            actionWinRateDeltas = null,
        ),
        situationSummary = SUMMARY_WIN_RATE.replace(situationSummary, "（胜率 —）"),
        winRateUncalibrated = true,
        winRateUncalibratedNote = if (saturated) {
            "对局未终局但估值饱和到 100%/0%，不采信"
        } else {
            "各动作价值相同，模型未区分"
        },
    )
}
