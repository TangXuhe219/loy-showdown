package com.loyshowdown.core.data

import android.app.Application
import android.content.Context
import android.util.Log
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.repository.PetRepository
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray

/**
 * 临时阵容全局 Store（对齐 Flutter temp_lineup_provider.TempLineupNotifier）。
 *
 * 功能定位（用户确认 2026-07-26，Flutter 端基准）：
 * - 临时阵容 = 一组「待加入队伍的精灵形态清单」，配置（性格/IV/血脉/技能）
 *   不在此编辑，统一交给 TeamEditPage 完成。
 * - 持久化策略：SharedPreferences（跨会话保留，存 formUid 列表，JSON 数组保序）。
 * - 去重规则：按家族 familyId 去重；familyId 为空时回退 pokedexNo 兜底。
 * - 容量上限：6（与正式队伍一致，对齐 Flutter kMaxTempLineupSize）。
 * - 去编辑行为：预填到 TeamEdit 并清空临时阵容（草稿消费语义，见
 *   [com.loyshowdown.feature.team.viewmodel.TeamEditViewModel.fillSlotsFromTempLineup]）。
 *
 * 架构说明：@Singleton 跨页面共享（列表页/详情页/队伍编辑页经
 * [com.loyshowdown.core.data.TempLineupViewModel] 观察与写入），
 * 替代原 PetListViewModel 的 VM 内存态（原实现不持久化、详情页无法感知）。
 *
 * 竞态处理（对齐 Flutter _restoreFuture）：构造时启动异步恢复，所有写操作
 * （add/removeById/clear）await [restoreJob]，保证恢复完成后再修改，
 * 避免恢复覆盖用户操作。contains/isFull 为同步读，恢复完成前返回空阵容状态。
 *
 * 双保险（项目关键逻辑兜底约定）：恢复失败不阻断功能（state 保持空，用户可重新添加）；
 * 持久化失败不回滚 state（内存态仍可用，下次重启可能丢失本次变更）。
 *
 * 注：PetForm.id 即 formUid（种子库 form_uid），恢复时经
 * [PetRepository.getPetById] 按 formUid 精确重建，缺失项跳过。
 *
 * ✅ 符合 L1-013（前端不直接触库，恢复经 PetRepository）、L2-015~018
 */
@Singleton
class TempLineupStore @Inject constructor(
    private val application: Application,
    private val petRepository: PetRepository,
) {

    companion object {
        private const val TAG = "TempLineupStore"

        /** 临时阵容容量上限（对齐 Flutter kMaxTempLineupSize = 6）。 */
        const val MAX_TEMP_LINEUP_SIZE = 6

        /** SharedPreferences 文件名（与 Flutter 默认实例隔离，避免键冲突）。 */
        private const val PREFS_NAME = "temp_lineup_store"

        /** formUid 列表 key（key 名对齐 Flutter _kTempLineupFormUidsKey）。 */
        private const val KEY_FORM_UIDS = "temp_lineup.formUids"
    }

    /** 加入临时阵容的结果（对齐 Flutter TempLineupNotifier.add 布尔语义，细分失败原因）。 */
    enum class AddResult {
        /** 加入成功。 */
        Added,

        /** 家族内已有同精灵（对齐 Flutter contains 去重语义）。 */
        Duplicate,

        /** 已满（≥ 6 只）。 */
        Full,
    }

    private val _lineup = MutableStateFlow<List<PetForm>>(emptyList())

    /** 当前临时阵容（有序，索引即槽位；恢复完成前为空列表）。 */
    val lineup: StateFlow<List<PetForm>> = _lineup.asStateFlow()

    /** Store 生命周期作用域（App 级，独立于页面 ViewModel）。 */
    private val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** 恢复任务（所有写操作 await 它，对齐 Flutter _restoreFuture 竞态保护）。 */
    private val restoreJob: Job = storeScope.launch { restore() }

    /**
     * 添加精灵到临时阵容（对齐 Flutter TempLineupNotifier.add）。
     *
     * 检查顺序对齐 Flutter：先容量（已满），后去重（家族重复）。
     * 调用方（详情页 FAB）应在非 Added 时改走「打开管理弹窗」路径。
     */
    suspend fun add(pet: PetForm): AddResult {
        restoreJob.join()
        val current = _lineup.value
        // 容量检查（对齐 Flutter：先满后重，UI 层已满时应直接打开管理弹窗）。
        if (current.size >= MAX_TEMP_LINEUP_SIZE) {
            Log.i(TAG, "[add] #BIZ_EXCEPTION 已满: ${current.size}/$MAX_TEMP_LINEUP_SIZE, pet=${pet.petName}")
            return AddResult.Full
        }
        // 去重检查（familyId 去重，空 familyId 回退 pokedexNo）。
        if (current.any { sameFamily(it, pet) }) {
            Log.i(TAG, "[add] #BIZ_EXCEPTION 重复: pet=${pet.petName} familyId=${pet.familyId}")
            return AddResult.Duplicate
        }
        _lineup.value = current + pet
        persist()
        Log.i(TAG, "[add] #MAIN_SUCCESS 已加入: ${pet.petName} (${_lineup.value.size}/$MAX_TEMP_LINEUP_SIZE)")
        return AddResult.Added
    }

    /** 从临时阵容移除（按形态 id；不存在时静默忽略）。 */
    suspend fun removeById(petId: String) {
        restoreJob.join()
        val next = _lineup.value.filterNot { it.id == petId }
        if (next.size == _lineup.value.size) return
        _lineup.value = next
        persist()
        Log.i(TAG, "[removeById] #ROLLBACK 已移除: $petId, size=${_lineup.value.size}")
    }

    /** 清空临时阵容（用于：①管理面板「清空」按钮；②去编辑草稿消费后）。 */
    suspend fun clear() {
        restoreJob.join()
        if (_lineup.value.isEmpty()) return
        val count = _lineup.value.size
        _lineup.value = emptyList()
        persist()
        Log.i(TAG, "[clear] #ROLLBACK 已清空: $count builds")
    }

    /** 当前精灵是否已在临时阵容（familyId 去重，空 familyId 按 pokedexNo 兜底；对齐 Flutter contains）。 */
    fun contains(pet: PetForm): Boolean = _lineup.value.any { sameFamily(it, pet) }

    /** 临时阵容是否已满（≥ [MAX_TEMP_LINEUP_SIZE]，对齐 Flutter isFull）。 */
    val isFull: Boolean get() = _lineup.value.size >= MAX_TEMP_LINEUP_SIZE

    /** 家族去重：优先 familyId 跨形态共享，空则按 pokedexNo 兜底（对齐 Flutter contains）。 */
    private fun sameFamily(a: PetForm, b: PetForm): Boolean =
        if (a.familyId.isNotEmpty() && b.familyId.isNotEmpty()) {
            a.familyId == b.familyId
        } else {
            a.pokedexNo == b.pokedexNo
        }

    // ──────────────────────────────────────────
    // 持久化与恢复
    // ──────────────────────────────────────────

    /**
     * 异步恢复：读 formUid 列表 → 等图鉴就绪（PetRepository 初始化）→ 按 formUid 重建。
     *
     * 兜底（对齐 Flutter）：formUid 匹配不到（图鉴更新/形态删除）则跳过该项并重写
     * 持久化剔除缺失项，不中断；整体失败保持空阵容，用户可重新添加。
     */
    private suspend fun restore() {
        try {
            val raw = withContext(Dispatchers.IO) {
                application.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .getString(KEY_FORM_UIDS, null)
            }
            if (raw.isNullOrBlank()) {
                Log.i(TAG, "[restore] #MAIN_SUCCESS 无历史数据，跳过")
                return
            }
            val formUids = JSONArray(raw).let { arr ->
                buildList { for (i in 0 until arr.length()) add(arr.getString(i)) }
            }

            // 等图鉴就绪（对齐 Flutter 等 petListProvider.future）。
            petRepository.initialize()
            val pets = petRepository.getAllPets()

            val restored = formUids.mapNotNull { uid ->
                pets.firstOrNull { it.id == uid }
            }
            _lineup.value = restored
            if (restored.size < formUids.size) {
                // 缺失项剔除后重写持久化（对齐 Flutter 缺失跳过语义）。
                val missing = formUids.size - restored.size
                Log.w(TAG, "[restore] #BIZ_EXCEPTION 部分 formUid 未找到已跳过: missing=$missing")
                persist()
            }
            Log.i(TAG, "[restore] #MAIN_SUCCESS 恢复完成: ${restored.size} builds")
        } catch (e: Exception) {
            // 恢复失败不阻断功能（state 保持空），用户可重新添加。
            Log.e(TAG, "[restore] #SYS_ERROR 恢复失败（保持空阵容）: $e")
        }
    }

    /** 持久化当前阵容到 SharedPreferences（formUid 有序列表，JSON 数组保序）。 */
    private fun persist() {
        try {
            val formUids = _lineup.value.map { it.id }
            application.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_FORM_UIDS, JSONArray(formUids).toString())
                .apply()
        } catch (e: Exception) {
            // 持久化失败不回滚 state（内存态仍可用，下次重启可能丢失本次变更）。
            Log.e(TAG, "[persist] #SYS_ERROR 持久化失败: $e")
        }
    }
}
