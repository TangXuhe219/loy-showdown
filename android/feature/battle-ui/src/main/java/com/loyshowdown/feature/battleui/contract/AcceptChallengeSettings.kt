package com.loyshowdown.feature.battleui.contract

import android.content.Context
import kotlinx.coroutines.flow.Flow

/**
 * 挑战接受开关存储契约（ADR-007：实现保留在 app 壳，battle-ui 仅依赖契约）。
 *
 * 包装 app 壳 [com.loyshowdown.app.data.SettingsDataStore] 的静态方法，
 * 使 battle-ui 不依赖具体 DataStore 实现。
 */
interface AcceptChallengeSettings {

    /** 接受神秘人挑战开关流。 */
    fun acceptChallengeFlow(context: Context): Flow<Boolean>

    /** 设置接受神秘人挑战开关。 */
    fun setAcceptChallenge(context: Context, enabled: Boolean)
}
