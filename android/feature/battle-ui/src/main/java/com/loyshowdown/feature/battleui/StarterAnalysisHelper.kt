package com.loyshowdown.feature.battleui

import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.SpeedLineAnalyzer
import com.loyshowdown.core.data.model.TeamSlot
import com.loyshowdown.core.data.repository.PetRepository
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import uniffi.loy_showdown_ffi.starterAnalysis

/**
 * 首发分析公共助手（ADR-032 S1/S2a）。
 *
 * 悬浮链路（MainActivity.handleAnalyzeLead）与应用内链路（BattleAssistantViewModel）
 * 共用同一 FFI（starter_analysis：四维评分 + softmax 概率）与同一组装/渲染逻辑，
 * 禁止复制实现（L2-011）。
 *
 * 语义：**首发预测 ≠ 首发选择**——分析结果为纯参考呈现（敌预测 Top-3 概率 +
 * 我方建议 + 理由），实际双方首发以进入战斗后场上头像识别为准（S2b 首帧校准）。
 *
 * ✅ 符合 L1-003/013（评分下沉 Rust Core）、L2-011（双路径复用）、L2-017（FFI 走 IO）
 */
object StarterAnalysisHelper {

    /**
     * 面板/识别载荷槽位数组（name + form）→ [PetForm] 列表。
     *
     * 名字反查 formId（空名跳过、反查失败跳过），与原 MainActivity.analyzeLeadText
     * 的组装口径一致——此处为唯一实现。
     */
    suspend fun resolveForms(petRepo: PetRepository, arr: JSONArray?): List<PetForm> {
        if (arr == null) return emptyList()
        return buildList {
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val n = o.optString("name", "")
                if (n.isEmpty()) continue
                val formUid = runCatching {
                    petRepo.findFormIdByName(n, o.optString("form", ""))
                }.getOrNull().orEmpty()
                if (formUid.isEmpty()) continue
                petRepo.getPetById(formUid)?.let { add(it) }
            }
        }
    }

    /**
     * [PetForm] 列表 → starter_analysis 输入 JSON（种族值 + 属性 + 技能）。
     *
     * 技能类别映射：physical/magical 直传；其余（属性/状态技）归 status
     * （power 0 天然无伤害贡献，不影响评分）。
     */
    suspend fun buildTeamJson(petRepo: PetRepository, forms: List<PetForm>): String {
        val arr = JSONArray()
        for (form in forms) {
            val skills = runCatching { petRepo.skillsForForm(form.id) }.getOrDefault(emptyList())
            val skillsArr = JSONArray()
            for (s in skills) {
                val cat = when (s.category.lowercase()) {
                    "physical" -> "physical"
                    "magical", "magic", "special" -> "magical"
                    "defense", "defensive" -> "defense"
                    else -> "status"
                }
                skillsArr.put(
                    JSONObject()
                        .put("skill_type", s.type)
                        .put("power", s.power)
                        .put("category", cat)
                )
            }
            arr.put(
                JSONObject()
                    .put("id", form.id)
                    .put("speed", form.speed)
                    .put("attack", form.attack)
                    .put("magic_attack", form.magicAttack)
                    .put("defense", form.defense)
                    .put("magic_defense", form.magicDefense)
                    .put("max_hp", form.hp)
                    .put("type1", form.primaryType)
                    .apply { form.secondaryType?.let { put("type2", it) } }
                    .put("skills", skillsArr)
            )
        }
        return arr.toString()
    }

    /**
     * 完整首发分析调用：双侧组装 → FFI starterAnalysis（Rust 四维评分 + softmax）。
     *
     * @return 解析后的结果 JSONObject；FFI 返回 error / 异常 / 任一侧为空时返回
     *         null（调用方回退速度线文案，不阻断流程，ADR-032 V5）。
     */
    suspend fun analyze(
        petRepo: PetRepository,
        myForms: List<PetForm>,
        enemyForms: List<PetForm>,
    ): JSONObject? {
        if (myForms.isEmpty() || enemyForms.isEmpty()) return null
        return runCatching {
            val myJson = buildTeamJson(petRepo, myForms)
            val enemyJson = buildTeamJson(petRepo, enemyForms)
            val raw = withContext(Dispatchers.IO) { starterAnalysis(myJson, enemyJson) }
            val parsed = JSONObject(raw)
            if (parsed.has("error")) null else parsed
        }.getOrNull()
    }

    /**
     * 渲染面板文案：我方建议 Top-2（评分 + 概率）+ 敌方预测 Top-3（概率）。
     *
     * id（formId）经 [forms] 回填展示名；未命中显示原始 id（诊断用）。
     */
    fun renderText(analysis: JSONObject, myForms: List<PetForm>, enemyForms: List<PetForm>): String {
        fun nameOf(id: String, forms: List<PetForm>): String =
            forms.firstOrNull { it.id == id }?.let { f ->
                if (f.formName.isBlank()) f.petName else "${f.petName}·${f.formName}"
            } ?: id

        return buildString {
            analysis.optJSONArray("myRecommend")?.let { rec ->
                if (rec.length() > 0) {
                    val top = rec.optJSONObject(0) ?: return@let
                    append("建议首发：${nameOf(top.optString("id"), myForms)}")
                    append("（评分 ${"%.2f".format(top.optDouble("score"))} · 概率 ${pct(top)}）")
                }
                if (rec.length() > 1) {
                    val backup = rec.optJSONObject(1) ?: return@let
                    append("\n备选：${nameOf(backup.optString("id"), myForms)}")
                    append("（评分 ${"%.2f".format(backup.optDouble("score"))} · 概率 ${pct(backup)}）")
                }
            }
            analysis.optJSONArray("enemyPredict")?.let { pred ->
                if (pred.length() > 0) {
                    append("\n\n敌方最可能首发：")
                    for (i in 0 until minOf(3, pred.length())) {
                        val e = pred.optJSONObject(i) ?: continue
                        append("\n${i + 1}. ${nameOf(e.optString("id"), enemyForms)}（${pct(e)}）")
                    }
                }
            }
            append("\n\n实际首发以进入战斗后识别为准，仅供参考")
        }
    }

    /**
     * 建议/预测 Top-1 在阵容中的槽位索引（ADR-032 S2b：引擎临时首发值；
     * 进入战斗后由场上头像识别校准覆盖）。
     *
     * @param side "myRecommend" 或 "enemyPredict"；未命中 / 解析失败回退 0。
     */
    fun topSlotIndex(analysis: JSONObject, side: String, forms: List<PetForm>): Int {
        val id = analysis.optJSONArray(side)?.optJSONObject(0)?.optString("id") ?: return 0
        if (id.isNullOrEmpty()) return 0
        val idx = forms.indexOfFirst { it.id == id }
        return if (idx >= 0) idx else 0
    }

    /** 概率格式化（0.46 → "46%"）。 */
    private fun pct(entry: JSONObject): String =
        "${(entry.optDouble("prob", 0.0) * 100).toInt()}%"

    /**
     * 确认 / 自动推进的统一文本入口（2026-11-27 抽为单一实现）。
     *
     * 抽自 `MainActivity.analyzeLeadText` 与 `handleAnalyzeLead` 的文本段，供两条宿主共用：
     * - `MainActivity`（旧原生 UI 路径）；
     * - `FloatingBallService`（薄壳路径——WebShellActivity 不创建 MainActivity，
     *   面板「确认」回调此前的唯一消费者为空 ⇒ 真机点确认无反应）。
     *
     * 口径不变：敌方可见时走 FFI `starter_analysis`（四维评分 + softmax）；敌方隐藏或
     * FFI 失败回退速度线文案（纯参考，不阻断流程）。
     */
    suspend fun analyzeText(petRepo: PetRepository, payload: String): String {
        val json = runCatching { JSONObject(payload) }.getOrNull()
            ?: return "分析暂不可用，请重试"
        val enemyHidden = json.optBoolean("enemyHidden", false)
        val myForms = resolveForms(petRepo, json.optJSONArray("myLineup"))
        val enemyForms = resolveForms(petRepo, json.optJSONArray("enemyLineup"))
        if (enemyHidden) return speedLineText(myForms, enemyForms, enemyHidden = true)
        val analysis = analyze(petRepo, myForms, enemyForms)
        return if (analysis != null) {
            renderText(analysis, myForms, enemyForms)
        } else {
            speedLineText(myForms, enemyForms, enemyHidden = false)
        }
    }

    /** 速度线回退文案（原 MainActivity.analyzeLeadText 的唯一实现搬移）。 */
    fun speedLineText(
        myForms: List<PetForm>,
        enemyForms: List<PetForm>,
        enemyHidden: Boolean,
    ): String {
        if (myForms.size < 2) return "我方阵容不足，无法分析（请先补全槽位精灵）"
        val speedLine = SpeedLineAnalyzer.analyze(
            myForms.map { it to TeamSlot() },
            enemyForms,
        )
        val mySorted = speedLine.myPoints.sortedByDescending { it.speed }
        val enemySorted = speedLine.enemyRanges.sortedByDescending { it.max }
        val lead = mySorted.first()
        val backup = mySorted.getOrNull(1)
        return buildString {
            append("推荐首发：${lead.petName}（速度 ${lead.speed}）")
            if (backup != null) append("\n备选：${backup.petName}（速度 ${backup.speed}）")
            if (enemyHidden || enemySorted.isEmpty()) {
                append("\n敌方阵容不可见，无法预测敌方首发")
            } else {
                val pred = enemySorted.first()
                append("\n预测敌方首发：${pred.petName}（速度区间 ${pred.min}~${pred.max}）")
            }
        }
    }
}
