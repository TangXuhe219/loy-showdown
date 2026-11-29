package com.loyshowdown.feature.battleui

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.BattleHistoryItem
import com.loyshowdown.core.data.repository.BattleHistoryMerge
import com.loyshowdown.core.data.repository.BattleHistoryRepository
import com.loyshowdown.core.data.repository.ClientBattleRecordRepository
import com.loyshowdown.core.data.repository.CloudBattleHistoryRepository
import com.loyshowdown.core.data.repository.CloudGameAccount
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 对局历史 ViewModel（ADR-293：**云端 PVP + 本机记录统一**）。
 *
 * 数据源：
 * - 本机 = [BattleHistoryRepository]（本地 AI / 左右互搏 / 选秀 / 在线对战；上传失败的助手局）；
 * - 云端 = [CloudBattleHistoryRepository]（`GET /pvp-battle-records/mine`，助手实战 PVP，
 *   三端共享；含双方完整 6 槽与随机位真实形态）；
 * - 合并规则 = [BattleHistoryMerge.merge]（**只按 battleId 精确去重**，L1-019）。
 *
 * 降级（如实、不静默）：未登录 → `loggedIn=false`（页面提示「登录后可看各端记录」）；
 * 云端请求失败 → `cloudError` 非空（页面提示 + 重试，本机记录照常展示）。
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）、L1-019（不猜）
 */
@HiltViewModel
class BattleListViewModel @Inject constructor(
    private val battleHistoryRepository: BattleHistoryRepository,
    private val cloudBattleHistoryRepository: CloudBattleHistoryRepository,
    /** ADR-296：云端全模式记录（本地 AI / 左右互搏 / 选秀 / 在线，跨端同步）。 */
    private val clientBattleRecordRepository: ClientBattleRecordRepository,
    private val authRepository: AuthRepository,
) : ViewModel() {

    data class UiState(
        val isLoading: Boolean = true,
        /** 合并后的列表（云端 PVP + 云端全模式 + 本机，时间降序）。 */
        val items: List<BattleHistoryItem> = emptyList(),
        val cloudLoading: Boolean = false,
        val cloudError: String? = null,
        val hasMoreCloud: Boolean = false,
        val loadingMore: Boolean = false,
        /** 是否已登录（false = 云端不可达，页面显示登录提示）。 */
        val loggedIn: Boolean = true,
        val error: String? = null,
        /** ADR-343：本平台账号下的游戏号（多账号筛选；<2 个时页面不显示筛选条）。 */
        val accounts: List<CloudGameAccount> = emptyList(),
        /** 当前选中的游戏号；null = 全部。 */
        val accountUin: Long? = null,
        /** 云端「未标注游戏号」的记录数（选了具体号时提示不进筛选）。 */
        val unattributed: Int = 0,
        /** 被账号筛选排除的本机旧记录数（无 `gameUin` 戳）。 */
        val localUnstamped: Int = 0,
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    /** 全量本机记录（未按账号过滤）；`localItems` = 按 [accountUin] 过滤后的可见集。 */
    private var allLocalItems: List<BattleHistoryItem> = emptyList()
    private var localItems: List<BattleHistoryItem> = emptyList()
    private var cloudItems: List<BattleHistoryItem> = emptyList()
    private var clientItems: List<BattleHistoryItem> = emptyList()
    private var nextBeforeTs: String? = null
    private var nextBeforeId: Long? = null
    private var clientBeforeTs: String? = null
    private var clientBeforeId: Long? = null
    private var hasMorePvp = false
    private var hasMoreClient = false
    /** 首次 ON_RESUME 由 init 加载覆盖（防双请求）；VM 在返回栈保留，跨 push/pop 有效。 */
    private var firstResume = true

    init {
        loadBattles()
    }

    /** ADR-343：按当前游戏号过滤本机记录（无戳旧记录只在「全部」出现，并计数提示）。 */
    private fun applyLocalAccountFilter() {
        val uin = _uiState.value.accountUin
        localItems = if (uin == null) allLocalItems else allLocalItems.filter { it.myUin == uin }
        _uiState.value = _uiState.value.copy(
            localUnstamped = if (uin == null) 0 else allLocalItems.count { it.myUin == null },
            items = BattleHistoryMerge.merge(cloudItems, localItems, clientItems),
        )
    }

    /** ADR-343：切换游戏号（null = 全部）；云端按号重拉，本机按号过滤。 */
    fun setAccountFilter(uin: Long?) {
        if (_uiState.value.accountUin == uin) return
        _uiState.value = _uiState.value.copy(accountUin = uin)
        applyLocalAccountFilter()
        loadCloudFirstPage()
    }

    /** 首屏加载：本机同步读 + 云端首页（并行；本机失败不阻断云端）。 */
    fun loadBattles() {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null)
            allLocalItems = try {
                battleHistoryRepository.loadAll().map(BattleHistoryMerge::localRecordToItem)
            } catch (e: Exception) {
                Log.e("LoyShowdown", "[BattleListVM] 本机历史加载失败: $e")
                _uiState.value = _uiState.value.copy(error = e.message)
                emptyList()
            }
            val uin = _uiState.value.accountUin
            localItems = if (uin == null) allLocalItems else allLocalItems.filter { it.myUin == uin }
            cloudItems = emptyList()
            clientItems = emptyList()
            nextBeforeTs = null
            nextBeforeId = null
            clientBeforeTs = null
            clientBeforeId = null
            hasMorePvp = false
            hasMoreClient = false
            _uiState.value = _uiState.value.copy(
                isLoading = false,
                localUnstamped = if (uin == null) 0 else allLocalItems.count { it.myUin == null },
                items = BattleHistoryMerge.merge(cloudItems, localItems, clientItems),
            )
            Log.i("LoyShowdown", "[BattleListVM] 本机历史 ${localItems.size} 条")
            loadCloudFirstPage()
        }
    }

    /** 重试云端（页面错误条 / 登录后返回）。 */
    fun retryCloud() {
        loadCloudFirstPage()
    }

    /**
     * ADR-296：页面回到前台时静默刷新（不闪骨架）。
     *
     * 场景：从详情删除云端副本后返回、打完一局后进入列表、应用回前台（其他设备同步来的记录）。
     * 首次 ON_RESUME 由 `init` 的加载覆盖，跳过以免双请求。
     */
    fun refreshOnResume() {
        if (firstResume) {
            firstResume = false
            return
        }
        viewModelScope.launch {
            allLocalItems = try {
                battleHistoryRepository.loadAll().map(BattleHistoryMerge::localRecordToItem)
            } catch (e: Exception) {
                allLocalItems
            }
            localItems = if (_uiState.value.accountUin == null) {
                allLocalItems
            } else {
                allLocalItems.filter { it.myUin == _uiState.value.accountUin }
            }
            _uiState.value = _uiState.value.copy(
                localUnstamped = if (_uiState.value.accountUin == null) {
                    0
                } else {
                    allLocalItems.count { it.myUin == null }
                },
                items = BattleHistoryMerge.merge(cloudItems, localItems, clientItems),
            )
            loadCloudFirstPage()
        }
    }

    private fun loadCloudFirstPage() {
        if (!authRepository.isLoggedIn()) {
            cloudItems = emptyList()
            clientItems = emptyList()
            hasMorePvp = false
            hasMoreClient = false
            _uiState.value = _uiState.value.copy(
                loggedIn = false,
                cloudLoading = false,
                cloudError = null,
                hasMoreCloud = false,
                items = BattleHistoryMerge.merge(cloudItems, localItems, clientItems),
            )
            return
        }
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(loggedIn = true, cloudLoading = true, cloudError = null)
            var pvpOk = true
            var clientOk = true
            // ADR-343：游戏号列表（失败不阻断记录加载；选择器退回「只有全部」）。
            try {
                val accountsPage = cloudBattleHistoryRepository.listAccounts()
                if (accountsPage != null) {
                    val sel = _uiState.value.accountUin
                    val stillExists = sel == null || accountsPage.items.any { it.myPlayerId == sel }
                    _uiState.value = _uiState.value.copy(
                        accounts = accountsPage.items,
                        unattributed = accountsPage.unattributed,
                        // 选中的号已不存在（换号/数据清理）⇒ 回落「全部」，防空列表。
                        accountUin = if (stillExists) sel else null,
                    )
                    if (!stillExists) applyLocalAccountFilter()
                }
            } catch (e: Exception) {
                Log.w("LoyShowdown", "[BattleListVM] 游戏号列表加载失败: ${e.message}")
            }
            try {
                val page = cloudBattleHistoryRepository.listMine(myPlayerId = _uiState.value.accountUin) ?: return@launch
                cloudItems = page.items.map(BattleHistoryMerge::cloudRecordToItem)
                nextBeforeTs = page.nextBeforeTs
                nextBeforeId = page.nextBeforeId
                hasMorePvp = page.hasMore && page.nextBeforeTs != null && page.nextBeforeId != null
                Log.i("LoyShowdown", "[BattleListVM] 云端 PVP ${cloudItems.size} 条（hasMore=${page.hasMore}）")
            } catch (e: Exception) {
                pvpOk = false
                cloudItems = emptyList()
                nextBeforeTs = null
                nextBeforeId = null
                hasMorePvp = false
                Log.w("LoyShowdown", "[BattleListVM] 云端 PVP 加载失败: ${e.message}")
            }
            try {
                val page = clientBattleRecordRepository.listMine() ?: return@launch
                clientItems = page.items.map(BattleHistoryMerge::cloudClientRecordToItem)
                clientBeforeTs = page.nextBeforeTs
                clientBeforeId = page.nextBeforeId
                hasMoreClient = page.hasMore && page.nextBeforeTs != null && page.nextBeforeId != null
                Log.i("LoyShowdown", "[BattleListVM] 云端全模式 ${clientItems.size} 条（hasMore=${page.hasMore}）")
            } catch (e: Exception) {
                clientOk = false
                clientItems = emptyList()
                clientBeforeTs = null
                clientBeforeId = null
                hasMoreClient = false
                Log.w("LoyShowdown", "[BattleListVM] 云端全模式加载失败: ${e.message}")
            }
            _uiState.value = _uiState.value.copy(
                cloudLoading = false,
                items = BattleHistoryMerge.merge(cloudItems, localItems, clientItems),
                hasMoreCloud = hasMorePvp || hasMoreClient,
                // 两条通道都失败才算「云端未加载」（单通道失败仍有另一通道可看）
                cloudError = if (!pvpOk && !clientOk) "云端记录未加载，仅显示本机记录" else null,
            )
        }
    }

    /** 云端下一页（PVP / 全模式两条 keyset 各自推进；失败保留已加载内容 + 错误提示）。 */
    fun loadMoreCloud() {
        val pvpTs = nextBeforeTs
        val pvpId = nextBeforeId
        val clientTs = clientBeforeTs
        val clientId = clientBeforeId
        if ((pvpTs == null || pvpId == null) && (clientTs == null || clientId == null)) return
        if (_uiState.value.loadingMore) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(loadingMore = true, cloudError = null)
            var anyOk = false
            if (pvpTs != null && pvpId != null) {
                try {
                    val page = cloudBattleHistoryRepository.listMine(
                        beforeTs = pvpTs,
                        beforeId = pvpId,
                        // ADR-343：翻页必须与首页同筛选，否则后续页混入其他游戏号。
                        myPlayerId = _uiState.value.accountUin,
                    ) ?: return@launch
                    cloudItems = cloudItems + page.items.map(BattleHistoryMerge::cloudRecordToItem)
                    nextBeforeTs = page.nextBeforeTs
                    nextBeforeId = page.nextBeforeId
                    hasMorePvp = page.hasMore && page.nextBeforeTs != null && page.nextBeforeId != null
                    anyOk = true
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[BattleListVM] 云端 PVP 下一页失败: ${e.message}")
                }
            }
            if (clientTs != null && clientId != null) {
                try {
                    val page = clientBattleRecordRepository.listMine(beforeTs = clientTs, beforeId = clientId) ?: return@launch
                    clientItems = clientItems + page.items.map(BattleHistoryMerge::cloudClientRecordToItem)
                    clientBeforeTs = page.nextBeforeTs
                    clientBeforeId = page.nextBeforeId
                    hasMoreClient = page.hasMore && page.nextBeforeTs != null && page.nextBeforeId != null
                    anyOk = true
                } catch (e: Exception) {
                    Log.w("LoyShowdown", "[BattleListVM] 云端全模式下一页失败: ${e.message}")
                }
            }
            _uiState.value = _uiState.value.copy(
                loadingMore = false,
                items = BattleHistoryMerge.merge(cloudItems, localItems, clientItems),
                hasMoreCloud = hasMorePvp || hasMoreClient,
                cloudError = if (anyOk) null else "云端记录未加载，仅显示本机记录",
            )
        }
    }

    /** 清空本机对局历史（云端记录不受影响；页面清空入口当前未开放）。 */
    fun clearHistory() {
        viewModelScope.launch {
            battleHistoryRepository.clear()
            loadBattles()
        }
    }
}
