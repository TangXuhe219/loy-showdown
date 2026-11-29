package com.loyshowdown.core.data

import androidx.lifecycle.ViewModel
import com.loyshowdown.core.data.model.PetForm
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.StateFlow

/**
 * 临时阵容 ViewModel（桥接 [TempLineupStore] 到 Compose 页面）。
 *
 * 设计说明：临时阵容是跨页面共享状态（列表页加入、详情页 FAB、队伍编辑页预填），
 * 数据源为 @Singleton 的 [TempLineupStore]（持久化 + 恢复）。本 VM 仅做薄封装：
 * - [lineup]：透传 Store 的 StateFlow，页面 collectAsState 响应式刷新
 * - add/removeById/clear：透传 Store 写操作（内部已做恢复竞态保护）
 *
 * 列表页与详情页各自 `hiltViewModel()` 得到的实例不同，但都指向同一个
 * Store 单例，故状态跨页面一致（对齐 Flutter tempLineupProvider 全局单例语义）。
 *
 * ✅ 符合 L1-003（逻辑在 Store，VM 仅透传）、L2-007（ViewModel + StateFlow）
 */
@HiltViewModel
class TempLineupViewModel @Inject constructor(
    private val store: TempLineupStore,
) : ViewModel() {

    /** 临时阵容（恢复完成前为空列表；容量上限见 [TempLineupStore.MAX_TEMP_LINEUP_SIZE]）。 */
    val lineup: StateFlow<List<PetForm>> = store.lineup

    /** 加入临时阵容（委托 Store，返回细分结果：Added/Duplicate/Full）。 */
    suspend fun add(pet: PetForm): TempLineupStore.AddResult = store.add(pet)

    /** 从临时阵容移除（按形态 id）。 */
    suspend fun removeById(petId: String) = store.removeById(petId)

    /** 清空临时阵容（管理面板「清空」/ 去编辑草稿消费后调用）。 */
    suspend fun clear() = store.clear()
}
