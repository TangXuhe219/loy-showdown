package com.loyshowdown.feature.tools.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.gson.JsonObject
import com.loyshowdown.core.data.api.VersionAdjustmentApi
import com.loyshowdown.core.data.model.getAsJsonArrayOrNull
import com.loyshowdown.core.data.model.getStringOrEmpty
import com.loyshowdown.core.data.model.getStringOrNull
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 版本调整 ViewModel —— 版本调整公告条目查看（ADR-056 新数据链）。
 *
 * 数据源：GET /api/patch-notes/entries（公开端点，已发布公告的 visible 条目扁平列表）。
 * 每项字段（服务端 db::PatchEntryRow）：`entry_type/pet_name/form_name/skill_name/trait_name/
 * field/old_value/new_value/content/direction` 等；呈现层两条规则（技能条目按学习面分散、
 * 精灵级汇总 + 形态备注）由消费方（时间线页 / 详情页区块）实现，与 Web 同口径。
 *
 * 进程级缓存：时间线页与精灵详情页区块共用一次网络结果（页面切换零开销）。
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）、L1-016（呈现规则单点实现于工具层）
 */
@HiltViewModel
class PetVersionAdjustmentsViewModel @Inject constructor(
    private val versionAdjustmentApi: VersionAdjustmentApi,
) : ViewModel() {

    /** 单条调整条目（对齐服务端 PatchEntryRow 的呈现子集）。 */
    data class PatchEntryItem(
        val id: String,
        val noteId: String,
        val version: String,
        val effectiveDate: String,
        /** stat / trait / skill / learnset / bloodline / mechanism（bloodline=血脉技能替换，ADR-201；渲染走通用 content 分支）。 */
        val entryType: String,
        val petName: String,
        /** 公告未指明形态时为空串。 */
        val formName: String,
        val skillName: String,
        val traitName: String,
        /** stat 条目字段键（hp/attack/magic_attack/defense/magic_defense/speed）。 */
        val field: String,
        val oldValue: String,
        val newValue: String,
        /** 展示用单条文本。 */
        val content: String,
        /** buff / nerf / mixed / new / neutral。 */
        val direction: String,
        /** 归属赛季 id（null = 批次未归属，ADR-056 §十二/§十三）。 */
        val seasonId: Long?,
        val seasonName: String?,
        /** 批次标题（公告标题）。 */
        val noteTitle: String,
        /** 公告原文外链（空 = 无）。 */
        val sourceUrl: String,
    )

    data class UiState(
        val isLoading: Boolean = true,
        val entries: List<PatchEntryItem> = emptyList(),
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    init { loadEntries() }

    /** 加载公告条目（进程级缓存命中则直接回填，仍静默刷新）。 */
    fun loadEntries() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            cache?.let {
                _uiState.value = UiState(isLoading = false, entries = it)
            }
            try {
                val response = versionAdjustmentApi.getPatchEntries()
                if (!response.isSuccessful) {
                    // 缓存命中时静默失败（保留旧数据）。
                    if (cache != null) {
                        _uiState.value = _uiState.value.copy(isLoading = false)
                        return@launch
                    }
                    throw Exception(parseServerMessage(response.errorBody()?.string())
                        ?: "加载失败（HTTP ${response.code()}）")
                }
                val body = response.body() ?: throw Exception("空响应体")
                val entries = body.mapNotNull {
                    if (it.isJsonObject) parseEntry(it.asJsonObject) else null
                }
                cache = entries
                _uiState.value = UiState(isLoading = false, entries = entries)
                Log.i("LoyShowdown", "[VersionAdjustmentVM] 公告条目加载完成: count=${entries.size}")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[VersionAdjustmentVM] 公告条目加载失败: $e")
                if (cache != null) {
                    _uiState.value = _uiState.value.copy(isLoading = false)
                } else {
                    _uiState.value = _uiState.value.copy(isLoading = false, error = e.message)
                }
            }
        }
    }

    /** 解析单条公告条目（服务端 PatchEntryRow）。 */
    private fun parseEntry(json: JsonObject): PatchEntryItem = PatchEntryItem(
        id = json.getStringOrEmpty("id"),
        noteId = json.getStringOrEmpty("note_id"),
        version = json.getStringOrEmpty("version"),
        effectiveDate = json.getStringOrEmpty("effective_date"),
        entryType = json.getStringOrEmpty("entry_type"),
        petName = json.getStringOrEmpty("pet_name"),
        formName = json.getStringOrNull("form_name") ?: "",
        skillName = json.getStringOrNull("skill_name") ?: "",
        traitName = json.getStringOrNull("trait_name") ?: "",
        field = json.getStringOrNull("field") ?: "",
        oldValue = json.getStringOrNull("old_value") ?: "",
        newValue = json.getStringOrNull("new_value") ?: "",
        content = json.getStringOrEmpty("content"),
        direction = json.getStringOrEmpty("direction").ifEmpty { "neutral" },
        seasonId = if (json.has("season_id") && !json.get("season_id").isJsonNull) json.get("season_id").asLong else null,
        seasonName = json.getStringOrNull("season_name"),
        noteTitle = json.getStringOrEmpty("note_title"),
        sourceUrl = json.getStringOrNull("source_url") ?: "",
    )

    /** 从服务端错误响应体提取 message 字段。 */
    private fun parseServerMessage(body: String?): String? =
        body?.let {
            runCatching {
                com.google.gson.JsonParser.parseString(it).asJsonObject
                    .get("message")?.asString
            }.getOrNull()
        }

    companion object {
        /** 进程级缓存（时间线页 / 详情页区块共用，服务端数据低频变更）。 */
        @Volatile
        private var cache: List<PatchEntryItem>? = null

        /** 测试隔离用（:app 单测跨模块调用，public + VisibleForTesting；单测 @Before 清缓存防串态）。 */
        @androidx.annotation.VisibleForTesting
        fun resetCacheForTest() {
            cache = null
        }
    }
}
