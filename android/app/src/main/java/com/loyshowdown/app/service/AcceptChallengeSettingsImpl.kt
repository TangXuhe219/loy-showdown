package com.loyshowdown.app.service

import android.content.Context
import com.loyshowdown.core.data.SettingsDataStore
import com.loyshowdown.feature.battleui.contract.AcceptChallengeSettings
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch

/**
 * 挑战接受开关契约实现（ADR-007）——包装 app 壳 [SettingsDataStore] 静态方法，
 * 使 battle-ui 不依赖具体 DataStore 实现。
 *
 * 写入说明：DataStore 的 edit 为 suspend，契约为非挂起函数，故 [setAcceptChallenge]
 * 采用 fire-and-forget 后台写（与既有调用语义一致，失败不阻断 UI）。
 *
 * ✅ 符合 L1-012（跨模块边界经契约收敛）、L2-017（非阻塞）
 */
@Singleton
class AcceptChallengeSettingsImpl @Inject constructor() : AcceptChallengeSettings {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun acceptChallengeFlow(context: Context): Flow<Boolean> =
        SettingsDataStore.acceptChallengeFlow(context)

    /** 写 DataStore（后台协程 fire-and-forget；契约为非挂起）。 */
    override fun setAcceptChallenge(context: Context, enabled: Boolean) {
        scope.launch { SettingsDataStore.setAcceptChallenge(context, enabled) }
    }
}
