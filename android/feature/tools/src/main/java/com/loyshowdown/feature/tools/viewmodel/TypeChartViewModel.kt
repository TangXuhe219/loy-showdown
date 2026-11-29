package com.loyshowdown.feature.tools.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.model.TypeComboScore
import com.loyshowdown.core.data.repository.AnalyticsRepository
import com.loyshowdown.core.data.repository.PetDimensionScoresRepository
import com.loyshowdown.core.data.repository.TypeComboScoresRepository
import com.loyshowdown.core.ui.theme.Tokens
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import uniffi.loy_showdown_ffi.getFullTypeChart

/**
 * 属性克制表 ViewModel（对齐 Flutter type_chart_page）。
 *
 * 数据源：Rust damage-core（UniFFI `getFullTypeChart`，18×18 完整矩阵），
 * 纯硬编码查表，无本地 DB 依赖。
 * 打击面计算器（ADR-262）：coverageMode 开启后防守方标记 = 派生集 coverageDefenders
 * （并集口径：被 ≥1 个已标记攻击方克制 ×2 即勾选；攻击方变化即重算），与 Web TypeChartPage 同名同义。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-013（克制数据经 Rust Core）
 */
@HiltViewModel
class TypeChartViewModel @Inject constructor(
    private val comboScoresRepo: TypeComboScoresRepository,
    private val analyticsRepo: AnalyticsRepository,
    private val dimsRepo: PetDimensionScoresRepository,
) : ViewModel() {

    /** 六维综合分门槛（P5；与 Web `typeMetaPotential.POTENTIAL_MIN_COMPOSITE` 同镜像，B 档下限）。 */
    private val potentialMinComposite = 40.0

    /** 每属性潜力展示数（服务端出 8，门槛后取 3）。 */
    private val potentialShowCount = 3

    /** 单格克制关系。 */
    enum class Relation { WEAK, RESIST, NORMAL }

    // ── 环境指数（ADR-133 P3/P4）──

    /** 环境指数代表精灵（该属性下上场计数 top）。 */
    data class MetaRep(val name: String, val formName: String, val count: Long)

    /** 潜力候选（P5 方向 c：联防 × 低使用；六维门槛在 VM 过滤后展示）。 */
    data class MetaPotential(val name: String, val formName: String, val counterScore: Int, val potentialRaw: Double)

    /** 单属性排行行（双指数由服务端折叠，端侧零计算）。 */
    data class MetaRow(
        val type: String,
        val pressureScore: Int,
        val counterScore: Int,
        val representatives: List<MetaRep>,
        val potential: List<MetaPotential> = emptyList(),
    )

    /** 时间序列分桶（7d/30d=日点、season=周点）。 */
    data class MetaBucket(val bucket: String, val pressure: Map<String, Int>, val counter: Map<String, Int>)

    /** 环境指数 UI 状态。 */
    data class MetaUiState(
        val loading: Boolean = false,
        val timeRange: String = "season",
        val expandedType: String? = null,
        /** 样本闸（拍板 4）：false = 整区隐藏，无灰显参考值。 */
        val sufficient: Boolean = false,
        val sampleGames: Long = 0,
        val rows: List<MetaRow> = emptyList(),
        val series: List<MetaBucket> = emptyList(),
    )

    /** 防守方视角的合成倍率分组项。 */
    data class ModifierBucket(
        val modifier: Double,
        val attackTypes: List<String>,
    )

    /** UI 状态。 */
    data class UiState(
        val isLoading: Boolean = true,
        /** 18×18 矩阵：chart[attack][defend] = Relation（键为英文属性名） */
        val chart: Map<String, Map<String, Relation>> = emptyMap(),
        /** 已选防守属性（最多 2 个） */
        val selectedDefense: List<String> = emptyList(),
        /** 防守方视角合成倍率分组（倍率降序） */
        val defenseBuckets: List<ModifierBucket> = emptyList(),
        /** 模拟防守属性的属性分行（ADR-131：组合宇宙预算表查表；null = 未命中/未加载） */
        val comboScore: TypeComboScore? = null,
        /** 组合宇宙总行数（「全 N 种」展示分母，端侧禁止硬编码 171） */
        val comboTotal: Int = 0,
        /** 环境指数分区（ADR-133；样本不足时 sufficient=false 整区隐藏） */
        val meta: MetaUiState = MetaUiState(),
        // ── 完整克制表标记（对齐 Flutter _markedAttackers/_markedDefenders） ──
        /** 已标记攻击方（点击表头列图标切换高亮） */
        val markedAttackers: Set<String> = emptySet(),
        /** 已标记防守方（点击表头行图标切换高亮） */
        val markedDefenders: Set<String> = emptySet(),
        // ── 打击面计算器（ADR-262，2026-11-03 用户口径；同日追加拍板：默认开启，与 Web 同名同义契约） ──
        /** 打击面计算开关：默认开启；开启后防守方 = 派生只读（不可手动标记），关闭回到手动标记（手动标记保留不丢失） */
        val coverageMode: Boolean = true,
        /** 打击面派生集（并集口径）：被 ≥1 个已标记攻击方克制 ×2 及以上的防守方属性；
         * coverageMode=false 时恒空（UI 显示 markedDefenders） */
        val coverageDefenders: Set<String> = emptySet(),
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 属性组合宇宙全表（ADR-131 预算表缓存；空表 = 未加载/加载失败 → 分数行隐藏）。 */
    private var comboRows: List<TypeComboScore> = emptyList()

    /** 六维综合分查表（潜力门槛用，本地产物；空表 = 全不过门槛不展示）。 */
    private var compositeByKey: Map<String, Double> = emptyMap()

    /** 全部属性（英文，遍历用；与种子库/damage-core 顺序一致）。 */
    val allTypes: List<String> = Tokens.Type.allNames

    init {
        viewModelScope.launch {
            try {
                val chart = withContext(Dispatchers.IO) {
                    parseChart(getFullTypeChart())
                }
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    chart = chart,
                )
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    error = e.message,
                )
            }
        }
        // 属性组合宇宙表（ADR-131）：独立产物，加载失败静默空表（属性分行隐藏）。
        viewModelScope.launch {
            comboRows = comboScoresRepo.loadRows()
            val state = _uiState.value
            _uiState.value = state.copy(
                comboTotal = comboRows.size,
                comboScore = comboOf(state.selectedDefense),
            )
        }
        loadTypeMeta("season")
    }

    // ── 环境指数（ADR-133 P3/P4）──

    /** 切换时间粒度（season/7d/30d；粒度随切换而变，图表位置不变——消费端约定）。 */
    fun switchMetaRange(timeRange: String) {
        if (_uiState.value.meta.timeRange == timeRange && _uiState.value.meta.rows.isNotEmpty()) return
        loadTypeMeta(timeRange)
    }

    /** 展开/收起某属性的分数波动图。 */
    fun toggleMetaExpanded(type: String) {
        val meta = _uiState.value.meta
        _uiState.value = _uiState.value.copy(
            meta = meta.copy(expandedType = if (meta.expandedType == type) null else type),
        )
    }

    private fun loadTypeMeta(timeRange: String) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(
                meta = _uiState.value.meta.copy(loading = true, timeRange = timeRange),
            )
            ensureCompositeMap()
            val meta = try {
                parseTypeMeta(analyticsRepo.getTypeMeta(0, timeRange, "high"), timeRange)
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[TypeChartViewModel] type-meta 加载失败（整区隐藏）: ${e.message}")
                _uiState.value = _uiState.value.copy(
                    meta = _uiState.value.meta.copy(loading = false, sufficient = false),
                )
                return@launch
            }
            _uiState.value = _uiState.value.copy(meta = meta)
        }
    }

    /** 响应 JSON → MetaUiState（宽松解析；缺字段容错，sufficient=false 消费端隐藏）。 */
    private fun parseTypeMeta(json: com.google.gson.JsonObject, timeRange: String): MetaUiState {
        val rows = json.getAsJsonArray("types")?.mapNotNull { el ->
            if (!el.isJsonObject) return@mapNotNull null
            val o = el.asJsonObject
            val type = o.get("type")?.takeIf { it.isJsonPrimitive }?.asString ?: return@mapNotNull null
            val reps = o.getAsJsonArray("representatives")?.mapNotNull { r ->
                if (!r.isJsonObject) return@mapNotNull null
                val ro = r.asJsonObject
                MetaRep(
                    name = ro.get("name")?.takeIf { it.isJsonPrimitive }?.asString ?: "",
                    formName = ro.get("form_name")?.takeIf { it.isJsonPrimitive }?.asString ?: "",
                    count = ro.get("count")?.takeIf { it.isJsonPrimitive }?.asLong ?: 0L,
                )
            } ?: emptyList()
            val potential = o.getAsJsonArray("potential")?.mapNotNull { p ->
                if (!p.isJsonObject) return@mapNotNull null
                val po = p.asJsonObject
                MetaPotential(
                    name = po.get("name")?.takeIf { it.isJsonPrimitive }?.asString ?: "",
                    formName = po.get("form_name")?.takeIf { it.isJsonPrimitive }?.asString ?: "",
                    counterScore = po.get("counter_score")?.takeIf { it.isJsonPrimitive }?.asInt ?: 0,
                    potentialRaw = po.get("potential_raw")?.takeIf { it.isJsonPrimitive }?.asDouble ?: 0.0,
                )
            } ?: emptyList()
            MetaRow(
                type = type,
                pressureScore = o.get("pressure_score")?.takeIf { it.isJsonPrimitive }?.asInt ?: 0,
                counterScore = o.get("counter_score")?.takeIf { it.isJsonPrimitive }?.asInt ?: 0,
                representatives = reps,
                potential = potential,
            )
        } ?: emptyList()
        val series = json.getAsJsonArray("series")?.mapNotNull { el ->
            if (!el.isJsonObject) return@mapNotNull null
            val o = el.asJsonObject
            fun mapOf(key: String): Map<String, Int> =
                o.getAsJsonObject(key)?.entrySet()
                    ?.mapNotNull { (k, v) -> if (v.isJsonPrimitive) k to v.asInt else null }
                    ?.toMap() ?: emptyMap()
            MetaBucket(
                bucket = o.get("bucket")?.takeIf { it.isJsonPrimitive }?.asString ?: "",
                pressure = mapOf("pressure"),
                counter = mapOf("counter"),
            )
        } ?: emptyList()
        // 潜力门槛（P5 方向 c）：六维综合 ≥ 阈值才保留（无数据不猜直接剔除），取前 N。
        val gatedRows = rows.map { r ->
            r.copy(
                potential = r.potential
                    .filter { p ->
                        val composite = compositeByKey["${normalizeNameForLookup(p.name)}|${p.formName}"]
                        composite != null && composite >= potentialMinComposite
                    }
                    .take(potentialShowCount),
            )
        }
        return MetaUiState(
            loading = false,
            timeRange = timeRange,
            expandedType = _uiState.value.meta.expandedType,
            sufficient = json.get("sufficient")?.takeIf { it.isJsonPrimitive }?.asBoolean ?: false,
            sampleGames = json.get("sample_games")?.takeIf { it.isJsonPrimitive }?.asLong ?: 0L,
            rows = gatedRows,
            series = series,
        )
    }

    /** 模拟防守属性的组合行查表（归一契约 TypeComboScore.keyOf；未命中 → null）。 */
    private fun comboOf(selected: List<String>): TypeComboScore? {
        val key = TypeComboScore.keyOf(selected)
        if (key.isEmpty()) return null
        return comboRows.firstOrNull { it.key == key }
    }

    /** 六维综合分查表装载（幂等；失败留空表 = 潜力栏不展示，不猜不兜底）。 */
    private suspend fun ensureCompositeMap() {
        if (compositeByKey.isNotEmpty()) return
        compositeByKey = try {
            dimsRepo.loadDimensions().values.associate { d ->
                "${normalizeNameForLookup(d.petName)}|${d.formName}" to d.composite
            }
        } catch (e: Exception) {
            Log.w("LoyShowdown", "[TypeChartViewModel] 六维查表装载失败（潜力栏隐藏）: ${e.message}")
            emptyMap()
        }
    }

    /** 名字归一（与 Web normalizeNameForLookup / PetHeadImage 同口径：trim + 去零宽）。 */
    private fun normalizeNameForLookup(name: String): String =
        name.trim().replace(Regex("[\\u200B-\\u200D\\uFEFF]"), "")

    /** 切换选中防守属性（最多 2 个；已选再点则取消）。 */
    fun toggleDefense(type: String) {
        val state = _uiState.value
        val selected = state.selectedDefense.toMutableList()
        if (selected.contains(type)) {
            selected.remove(type)
        } else {
            if (selected.size >= 2) selected.removeAt(0) // 超过 2 个则移除最早
            selected.add(type)
        }
        _uiState.value = state.copy(
            selectedDefense = selected,
            defenseBuckets = computeDefenseBuckets(state.chart, selected),
            comboScore = comboOf(selected),
        )
    }

    /** 清空防守属性选择。 */
    fun clearDefense() {
        _uiState.value = _uiState.value.copy(
            selectedDefense = emptyList(),
            defenseBuckets = emptyList(),
            comboScore = null,
        )
    }

    // ── 完整克制表标记（对齐 Flutter _toggleAttacker/_toggleDefender/_clearAllMarks） ──

    /** 切换攻击方标记（点击表头列图标；打击面计算开启时同步重算派生集） */
    fun toggleAttacker(type: String) {
        val state = _uiState.value
        val marked = state.markedAttackers.toMutableSet()
        if (!marked.add(type)) marked.remove(type)
        _uiState.value = state.copy(
            markedAttackers = marked,
            coverageDefenders = if (state.coverageMode) {
                computeCoverageDefenders(state.chart, marked)
            } else {
                state.coverageDefenders
            },
        )
    }

    /** 切换防守方标记（点击表头行图标；打击面计算开启时防守方为派生只读，本入口不生效） */
    fun toggleDefender(type: String) {
        if (_uiState.value.coverageMode) return
        val state = _uiState.value
        val marked = state.markedDefenders.toMutableSet()
        if (!marked.add(type)) marked.remove(type)
        _uiState.value = state.copy(markedDefenders = marked)
    }

    /** 切换打击面计算器（ADR-262）：开启即按当前攻击方标记算一次派生集；关闭清空派生集回手动标记 */
    fun toggleCoverageMode() {
        val state = _uiState.value
        val next = !state.coverageMode
        _uiState.value = state.copy(
            coverageMode = next,
            coverageDefenders = if (next) computeCoverageDefenders(state.chart, state.markedAttackers) else emptySet(),
        )
    }

    /** 清除所有标记（攻击方 + 防守方 + 打击面派生集） */
    fun clearAllMarks() {
        _uiState.value = _uiState.value.copy(
            markedAttackers = emptySet(),
            markedDefenders = emptySet(),
            coverageDefenders = emptySet(),
        )
    }

    /**
     * 打击面派生集（并集口径 = 单独计算叠加，ADR-262）：每个攻击方属性单独查表（单属性口径），
     * 防守属性 d 自动勾选 ⇔ 被 ≥1 个已标记攻击方克制（Relation.WEAK = ×2）。
     * 单属性克制表值域 {2, 0.5, 1}（无更高倍率），故「×2 及以上」即 WEAK；
     * 额外勾选 B 只叠加 B 单独的克制面，禁止任何多攻击属性组合的复合倍率计算
     * （无双攻合成、无 ×4/3x 组合值）；并集非交集（用户 2026-11-03 补充澄清「实际上都是单独计算的」）。
     * 攻击方标记变化即重算（取消勾选后不再被任一剩余属性克制的防守方自动取消）。
     */
    private fun computeCoverageDefenders(
        chart: Map<String, Map<String, Relation>>,
        attackers: Set<String>,
    ): Set<String> =
        if (attackers.isEmpty()) {
            emptySet()
        } else {
            allTypes.filter { def -> attackers.any { relation(chart, it, def) == Relation.WEAK } }.toSet()
        }

    /** 某攻击属性对某防守属性的关系（缺省 NORMAL）。 */
    fun relation(chart: Map<String, Map<String, Relation>>, attack: String, defend: String): Relation =
        chart[attack]?.get(defend) ?: Relation.NORMAL

    /** 某攻击属性克制的防守属性列表（Weak）。 */
    fun attackStrongAgainst(chart: Map<String, Map<String, Relation>>, attack: String): List<String> =
        allTypes.filter { relation(chart, attack, it) == Relation.WEAK }

    /** 某攻击属性被抵抗的防守属性列表（Resist）。 */
    fun attackResistedBy(chart: Map<String, Map<String, Relation>>, attack: String): List<String> =
        allTypes.filter { relation(chart, attack, it) == Relation.RESIST }

    // ── 内部 ──

    /** 解析 FFI JSON → 关系矩阵。格式 { attack: { defend: "Weak|Resist|Normal" } }。 */
    private fun parseChart(json: String): Map<String, Map<String, Relation>> {
        val root = JSONObject(json)
        val result = mutableMapOf<String, Map<String, Relation>>()
        for (attack in allTypes) {
            val inner = root.optJSONObject(attack) ?: continue
            val row = mutableMapOf<String, Relation>()
            for (defend in allTypes) {
                row[defend] = when (inner.optString(defend, "Normal")) {
                    "Weak" -> Relation.WEAK
                    "Resist" -> Relation.RESIST
                    else -> Relation.NORMAL
                }
            }
            result[attack] = row
        }
        return result
    }

    /**
     * 防守方视角：对每个攻击属性计算合成倍率并分组。
     * 倍率 = (1 + 克制次数) × (0.5^抵抗次数)（对齐 damage_core.calculateTypeModifier）。
     */
    private fun computeDefenseBuckets(
        chart: Map<String, Map<String, Relation>>,
        defenseTypes: List<String>,
    ): List<ModifierBucket> {
        if (defenseTypes.isEmpty()) return emptyList()

        val buckets = mutableMapOf<Double, MutableList<String>>()
        for (attack in allTypes) {
            var weakCount = 0
            var resistCount = 0
            for (def in defenseTypes) {
                when (relation(chart, attack, def)) {
                    Relation.WEAK -> weakCount++
                    Relation.RESIST -> resistCount++
                    Relation.NORMAL -> {}
                }
            }
            val modifier = (1.0 + weakCount) * Math.pow(0.5, resistCount.toDouble())
            buckets.getOrPut(modifier) { mutableListOf() }.add(attack)
        }
        // 倍率降序；组内保持属性原顺序
        return buckets.entries
            .sortedByDescending { it.key }
            .map { ModifierBucket(modifier = it.key, attackTypes = it.value) }
    }
}