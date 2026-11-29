package com.loyshowdown.core.data

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.first

private val Context.selectedTeamDataStore by preferencesDataStore(name = "selected_team")

/**
 * 当前出战阵容存储（全局单例）—— 跨页面共享「ShowdownHub 选中的出战队伍」。
 *
 * 用途：神秘人挑战弹窗（全局 Overlay）接受时需要当前出战队伍构建 TeamSpec，
 * 由 ShowdownHubViewModel.selectTeam 写入、ChallengeViewModel/MainActivity 读取。
 *
 * 持久化（2026-09-16 对齐 Flutter selectedTeamIdProvider，闭合 [TODO-选中持久化]）：
 * - [select] 写内存镜像（同步读方立即可见）；[persist] 异步落 DataStore（独立文件
 *   "selected_team"，避免与 SettingsDataStore 复用同文件导致多 DataStore 实例冲突）
 * - [restore] 启动时恢复上次选中（ShowdownHubViewModel.loadTeams 调用）；
 *   对应队伍已删除时由调用方回退首支，本类不校验存在性——对齐 Flutter 语义
 * - 持久化/读取失败不抛出（保留内存态），对齐 Flutter SharedPreferences catch 空吞
 *
 * ✅ 符合 L1-014（全局状态提升）、L1-008（配置集中管理）
 */
@Singleton
class SelectedTeamStore @Inject constructor(
    @ApplicationContext private val context: Context,
) {

    private val keySelectedTeamId = stringPreferencesKey("selected_team_id")

    /** 当前选中的队伍 ID（内存镜像，同步读方——挑战弹窗/MainActivity——立即可见）。 */
    @Volatile
    var teamId: String? = null
        private set

    /**
     * 选择队伍（内存镜像同步更新；持久化须经 [persist] 异步落盘）。
     * 传 null = 清除选择（对齐 Flutter select(null) remove key）。
     */
    fun select(id: String?) {
        teamId = id
    }

    /** 将当前内存选择持久化到 DataStore（fire-and-forget，失败保留内存态）。 */
    suspend fun persist() {
        try {
            context.selectedTeamDataStore.edit { prefs ->
                val id = teamId
                if (id == null) {
                    prefs.remove(keySelectedTeamId)
                } else {
                    prefs[keySelectedTeamId] = id
                }
            }
        } catch (_: Exception) {
            // 持久化失败保留内存态（对齐 Flutter catch 空吞；下次 select 重试）
        }
    }

    /**
     * 启动恢复（对齐 Flutter selectedTeamIdProvider.restore）：
     * 读取持久化的选中队伍 ID 写入内存镜像并返回；无持久化值时返回 null（不改动镜像）。
     */
    suspend fun restore(): String? {
        try {
            val id = context.selectedTeamDataStore.data.first()[keySelectedTeamId]
            if (id != null) {
                teamId = id
            }
        } catch (_: Exception) {
            // 读取失败按未持久化处理（首次启动 / DataStore 损坏场景）
        }
        return teamId
    }
}
