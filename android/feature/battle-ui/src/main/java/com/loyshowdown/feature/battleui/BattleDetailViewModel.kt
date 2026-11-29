package com.loyshowdown.feature.battleui

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.repository.BattleHistoryRepository
import com.loyshowdown.core.data.repository.ClientBattleRecordRepository
import com.loyshowdown.core.data.repository.ClientBattleRecordRow
import com.loyshowdown.core.data.repository.CloudBattleHistoryRepository
import com.loyshowdown.core.data.repository.CloudBattleRecord
import com.loyshowdown.core.data.repository.TruthReplayFacts
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 对局详情 ViewModel（ADR-293 / ADR-296：本机优先，云端回退）。
 *
 * 查找顺序（**精确 key，不猜**）：
 * 1. 本机 [BattleHistoryRepository.loadById]（统一列表里带 `localId` 的项走这条，含逐回合回放）；
 * 2. 本机 `gb_<battleId>`（桌面助手落库 id 形如 `gb_<battleId>`，深链可命中）；
 * 3. 云端 PVP 单条 [CloudBattleHistoryRepository.getByBattleId]（无逐回合，页面如实说明）；
 * 4. 云端全模式单条 [ClientBattleRecordRepository.getByRecordUid]（ADR-296；可删除云端副本）。
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）、L1-019（不伪造记录）
 */
@HiltViewModel
class BattleDetailViewModel @Inject constructor(
    private val battleHistoryRepository: BattleHistoryRepository,
    private val cloudBattleHistoryRepository: CloudBattleHistoryRepository,
    private val clientBattleRecordRepository: ClientBattleRecordRepository,
) : ViewModel() {

    data class UiState(
        val isLoading: Boolean = true,
        val record: BattleHistoryRepository.BattleRecord? = null,
        /** 本机无记录时的云端 PVP 单条。 */
        val cloudRecord: CloudBattleRecord? = null,
        /**
         * ADR-333：本局真值回放事实（云端 PVP 局才有；null = 无回放数据 / 加载中）。
         * UI 据此显式显示「该局无回放数据」而不是留白。
         */
        val replayFacts: TruthReplayFacts? = null,
        val replayFactsLoading: Boolean = false,
        /** ADR-296：本机无记录时的云端全模式单条（可删除云端副本）。 */
        val clientRecord: ClientBattleRecordRow? = null,
        /** 删除云端全模式记录成功（页面据此返回列表）。 */
        val deleted: Boolean = false,
        /** ADR-296 Q4：本机记录对应的云端副本已删除（本机记录保留，不返回列表）。 */
        val cloudCopyDeleted: Boolean = false,
        val deleting: Boolean = false,
        val deleteError: String? = null,
        val error: String? = null,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 加载指定对局（key = 本机 id / 游戏 battleId / 全模式 recordUid）。 */
    fun loadBattle(battleId: String) {
        viewModelScope.launch {
            _uiState.value = UiState(isLoading = true)
            try {
                val local = battleHistoryRepository.loadById(battleId)
                    ?: battleHistoryRepository.loadById("gb_$battleId")
                if (local != null) {
                    // ADR-296 Q4 闭环：本机记录若已同步，云端有副本（recordUid == 本机 id）
                    // ⇒ 本机详情也提供「删除云端副本」（失败不影响详情展示）
                    val cloudCopy = try {
                        clientBattleRecordRepository.getByRecordUid(local.id)
                    } catch (e: Exception) {
                        Log.w("LoyShowdown", "[BattleDetailVM] 云端副本查询失败 id=${local.id}: ${e.message}")
                        null
                    }
                    _uiState.value = UiState(isLoading = false, record = local, clientRecord = cloudCopy)
                    Log.i("LoyShowdown", "[BattleDetailVM] 本机记录命中 id=$battleId（云端副本=${cloudCopy != null}）")
                    return@launch
                }
                val cloud = try {
                    cloudBattleHistoryRepository.getByBattleId(battleId)
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[BattleDetailVM] 云端 PVP 加载失败 id=$battleId: ${e.message}")
                    null
                }
                if (cloud != null) {
                    _uiState.value = UiState(isLoading = false, cloudRecord = cloud)
                    Log.i("LoyShowdown", "[BattleDetailVM] 云端 PVP 记录命中 id=$battleId")
                    // ADR-333：云端局补拉真值回放事实（失败/404 都只是「无回放数据」，不影响详情）。
                    loadReplayFacts(battleId)
                    return@launch
                }
                // ADR-296：全模式记录通道（其他设备同步来的本地模式局）
                val client = try {
                    clientBattleRecordRepository.getByRecordUid(battleId)
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[BattleDetailVM] 云端全模式加载失败 uid=$battleId: ${e.message}")
                    null
                }
                _uiState.value = UiState(isLoading = false, clientRecord = client)
                Log.i("LoyShowdown", "[BattleDetailVM] 加载完成 id=$battleId, client=${client != null}")
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[BattleDetailVM] 加载失败 id=$battleId: $e")
                _uiState.value = UiState(isLoading = false, error = e.message)
            }
        }
    }

    /** ADR-296：删除当前云端全模式记录（仅云端副本；本机原盘记录不动）。 */
    fun deleteCloudRecord() {
        val record = _uiState.value.clientRecord ?: return
        if (_uiState.value.deleting) return
        val hasLocal = _uiState.value.record != null
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(deleting = true, deleteError = null)
            try {
                clientBattleRecordRepository.delete(record.recordUid)
                _uiState.value = if (hasLocal) {
                    // 本机记录仍在：只清云端副本入口，不离开详情页
                    _uiState.value.copy(
                        deleting = false,
                        clientRecord = null,
                        cloudCopyDeleted = true,
                    )
                } else {
                    _uiState.value.copy(deleting = false, deleted = true)
                }
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[BattleDetailVM] 删除云端记录失败 uid=${record.recordUid}: ${e.message}")
                _uiState.value = _uiState.value.copy(deleting = false, deleteError = "删除失败，请稍后重试")
            }
        }
    }

    /**
     * ADR-333：拉本局真值回放事实（不阻塞详情展示）。
     *
     * 失败 / 404 一律落 `replayFacts = null`：UI 显示「该局无回放数据」（正常空态），
     * 不弹错、不重试（回放是旁路，且服务端 404 就是「没有」的权威答案）。
     */
    private fun loadReplayFacts(battleId: String) {
        _uiState.value = _uiState.value.copy(replayFactsLoading = true)
        viewModelScope.launch {
            val facts = try {
                cloudBattleHistoryRepository.getReplayFacts(battleId)
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[BattleDetailVM] 回放事实加载失败 id=$battleId: ${e.message}")
                null
            }
            _uiState.value = _uiState.value.copy(
                replayFacts = facts?.takeIf { it.turns.isNotEmpty() },
                replayFactsLoading = false,
            )
            Log.i(
                "LoyShowdown",
                "[BattleDetailVM] 回放事实 id=$battleId turns=${facts?.turns?.size ?: 0} " +
                    "dropped=${facts?.dropped ?: 0}",
            )
        }
    }
}
