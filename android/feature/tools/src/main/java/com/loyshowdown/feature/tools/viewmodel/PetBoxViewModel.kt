package com.loyshowdown.feature.tools.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.gson.JsonObject
import com.loyshowdown.core.data.capture.LocalPetBoxSource
import com.loyshowdown.core.data.model.PetBoxPet
import com.loyshowdown.core.data.model.PetBoxSnapshot
import com.loyshowdown.core.data.repository.PetBoxRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 精灵盒子页面状态与数据编排（ADR-295）。
 *
 * 来源优先级：本机实时（`LocalPetBoxSource` → VPN 采集累积器）→ 云端中转（`PetBoxRepository`）。
 * 两者都是**同一份 `PetBoxSnapshot v1`**，页面只渲染，不做口径推导。
 *
 * 2026-11-07（ADR-301）：快照模型（`PetBoxPet` / `PetBoxSnapshot` 等）下沉
 * `core/data/model/PetBoxModels.kt`——「从盒子选择」需要 feature/team 消费同一份模型。
 *
 * ✅ 符合 L1-003（UI/VM 不含业务判定）、L1-013（IO 收敛 Repository/本地来源）、L2-017（suspend + IO）
 */
@HiltViewModel
class PetBoxViewModel @Inject constructor(
    private val localSource: LocalPetBoxSource,
    private val repository: PetBoxRepository,
) : ViewModel() {

    private val _state = MutableStateFlow(PetBoxUiState())
    val state: StateFlow<PetBoxUiState> = _state

    /** 上次成功上传的 content_hash（会话级水位；ADR-295 §二·十四 自动同步）。 */
    private var lastUploadedHash: String? = null

    /** 快照原文的内容指纹（sha-256 前 16 hex；与服务端 content_hash 同义、精度足够判变化）。 */
    private val PetBoxSnapshot.rawJsonHash: String?
        get() = runCatching {
            val digest = java.security.MessageDigest.getInstance("SHA-256")
                .digest(rawJson.toByteArray(Charsets.UTF_8))
            digest.take(8).joinToString("") { "%02x".format(it) }
        }.getOrNull()

    init {
        refresh()
    }

    fun setSearch(value: String) {
        _state.update { it.copy(search = value) }
    }

    fun refresh() {
        viewModelScope.launch { load() }
    }

    private suspend fun load() {
        _state.update { it.copy(loading = true, notice = null) }
        val liveJson = withContext(Dispatchers.IO) { localSource.snapshotJson() }
        val live = PetBoxSnapshot.parse(liveJson)
        if (live != null && live.pets.isNotEmpty()) {
            _state.update {
                it.copy(loading = false, source = "live", snapshot = live, notice = null)
            }
            maybeAutoUpload(live)
            return
        }
        // 本机没有 ⇒ 尝试云端中转（未登录/网络失败都只降级为「无云端」，单列提示）
        val cloud = runCatching { repository.accounts() }
        val accounts = cloud.getOrElse { emptyList() }
        if (accounts.isNotEmpty()) {
            val uid = accounts.first().stringOrNull("game_uid")
            if (!uid.isNullOrBlank()) {
                val fetched = runCatching { repository.snapshot(uid) }
                val pair = fetched.getOrNull()
                val parsed = pair?.first?.let { PetBoxSnapshot.parse(it) }
                if (parsed != null) {
                    _state.update {
                        it.copy(
                            loading = false,
                            source = "cloud",
                            snapshot = parsed,
                            notice = if (pair.second) "云端有一份更新的采集，但内容不完整，已保留上一份完整快照。" else null,
                        )
                    }
                    return
                }
            }
        }
        val note = when {
            liveJson.isBlank() -> "采集未运行：请先在悬浮助手里开启协议采集，然后在游戏中打开一次背包或精灵盒子。"
            else -> "本次采集还没读到精灵记录，可在游戏中翻一页精灵盒子后重试。"
        }
        _state.update { it.copy(loading = false, source = null, snapshot = null, notice = note) }
    }

    /**
     * 云端自动同步（ADR-295 §二·十四；对齐阵容/配置自动同步机制）：
     * complete ∧ hash 变化 ⇒ 静默上传（partial 是翻页中间态不自动传；服务端按
     * content_hash 幂等，失败只写 notice、下次 load 重试）。手动按钮保留为强制手段。
     */
    private fun maybeAutoUpload(snapshot: PetBoxSnapshot) {
        val uid = snapshot.gameUid ?: return
        if (snapshot.status != "complete") return
        val hash = snapshot.rawJsonHash
        if (hash == null || hash == lastUploadedHash) return
        viewModelScope.launch {
            val result = runCatching { repository.upload(snapshot.rawJson) }
            result.fold(
                onSuccess = { lastUploadedHash = hash },
                onFailure = { error ->
                    _state.update {
                        it.copy(notice = "云端自动同步失败（下次采集重试）：${error.message ?: "未知错误"}")
                    }
                },
            )
        }
    }

    /** 上传当前快照到我的账号（云端中转；登录态由 Repository 校验）。 */
    fun upload() {
        val snapshot = _state.value.snapshot
        if (snapshot == null || snapshot.rawJson.isBlank()) {
            _state.update { it.copy(notice = "没有可上传的快照。") }
            return
        }
        if (snapshot.gameUid.isNullOrBlank()) {
            _state.update { it.copy(notice = "未识别到游戏账号（uid），这份快照不能上传；请在游戏中重新打开一次精灵盒子。") }
            return
        }
        viewModelScope.launch {
            val result = runCatching { repository.upload(snapshot.rawJson) }
            result.fold(
                onSuccess = {
                    snapshot.rawJsonHash?.let { lastUploadedHash = it }
                    _state.update { it.copy(notice = "已上传到你的账号（只有你自己可见）。") }
                },
                onFailure = { error ->
                    _state.update { it.copy(notice = "上传失败：${error.message ?: "未知错误"}") }
                },
            )
        }
    }
}

/** 页面状态。 */
data class PetBoxUiState(
    val loading: Boolean = true,
    val source: String? = null,
    val snapshot: PetBoxSnapshot? = null,
    val search: String = "",
    val notice: String? = null,
) {
    fun matches(pet: PetBoxPet): Boolean {
        val keyword = search.trim().lowercase()
        if (keyword.isEmpty()) return true
        return listOfNotNull(pet.name, pet.nickname, pet.formName)
            .any { it.lowercase().contains(keyword) }
    }
}

/** Gson 取值助手（盒子模型下沉 core/data 后，本文件仅云端账号列表解析一处使用）。 */
private fun JsonObject.stringOrNull(key: String): String? = try {
    get(key)?.takeIf { !it.isJsonNull }?.asString
} catch (_: Throwable) {
    null
}
