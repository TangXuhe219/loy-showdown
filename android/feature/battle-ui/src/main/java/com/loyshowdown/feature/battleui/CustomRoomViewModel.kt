package com.loyshowdown.feature.battleui

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.loyshowdown.core.data.api.OnlineMatchApi
import com.loyshowdown.core.data.model.Team
import com.loyshowdown.core.data.model.online.OnlineTeamSpecBuilder
import com.loyshowdown.core.data.repository.AuthRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * 自建房间 ViewModel（C2）—— 房间四态状态机 + 2s 轮询。
 *
 * 对齐 Flutter `custom_room_provider.dart`（CustomRoomActive/CustomRoomStarting/
 * CustomRoomError/CustomRoomIdle 四态）：
 * - 房主：POST /rooms/custom 创建（返回 6 位房间码）→ Active(isHost=true) → 2s 轮询
 *   （对手加入更新 opponent_name）→ 点「开始对战」POST /rooms/{id}/start → Starting；
 * - 客端：POST /rooms/join-by-code 加入 → Active(isHost=false) → 2s 轮询
 *   （房主 start 后收 status=starting）→ Starting；
 * - 任一态进入 Starting → ShowdownHub 导航在线对战（matchType=pvp_room）；
 * - 离开/销毁 DELETE /rooms/{id}/leave（房主销毁、客端回等待）。
 *
 * ✅ 符合 L1-003（UI 解耦）、L1-005（状态收敛 VM）、L2-017（suspend 非阻塞）
 */
@HiltViewModel
class CustomRoomViewModel @Inject constructor(
    private val onlineMatchApi: OnlineMatchApi,
    private val teamSpecBuilder: OnlineTeamSpecBuilder,
    private val authRepository: AuthRepository,
) : ViewModel() {

    /** 房间会话状态（Idle / 加载中 / Active / Starting / Error）。 */
    data class UiState(
        val isLoading: Boolean = false,
        val error: String? = null,
        /** 房间是否有效（false = Idle 或已离开）。 */
        val roomActive: Boolean = false,
        val isHost: Boolean = false,
        val roomId: String = "",
        val playerId: String = "",
        /** 6 位房间码（仅房主可见，供分享）。 */
        val roomCode: String = "",
        /** 对手昵称（未加入 = null）。 */
        val opponentName: String? = null,
        /** 对手是否已加入（房主开始按钮 enabled 判定）。 */
        val opponentJoined: Boolean = false,
        /** 是否已开始对战（True → 上层导航在线对战）。 */
        val starting: Boolean = false,
        /** 对战格式（'singles66' / 'draft3v3'；2026-10-15 房间同征召流程——
         *  draft3v3 在 starting 后进征召页而非直接对局）。 */
        val format: String = "singles66",
    )

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    private var pollJob: Job? = null

    /** 创建自建房间（房主；format = 'singles66' / 'draft3v3'，2026-10-15 房间同征召流程）。 */
    fun createRoom(team: Team, format: String = "singles66") {
        if (_uiState.value.isLoading) return
        _uiState.value = UiState(isLoading = true, format = format)
        viewModelScope.launch {
            try {
                val (playerName, clientPlayerId) = playerIdentity()
                val teamSpec = teamSpecBuilder.build(team)
                val body = JSONObject().apply {
                    put("player_name", playerName)
                    put("team", teamSpec)
                    put("format", format)
                    if (clientPlayerId.isNotBlank()) put("client_player_id", clientPlayerId)
                }
                val token = authRepository.getAccessTokenValue() ?: throw IllegalStateException("未登录")
                val resp = onlineMatchApi.createCustomRoom(body.toString(), "Bearer $token")
                if (!resp.isSuccessful) {
                    _uiState.value = UiState(error = "创建失败（HTTP ${resp.code()}）")
                    return@launch
                }
                val json = resp.body()?.let { JSONObject(it) } ?: run {
                    _uiState.value = UiState(error = "创建失败：空响应")
                    return@launch
                }
                val roomId = json.optString("room_id")
                val playerId = json.optString("player_id")
                if (roomId.isBlank() || playerId.isBlank()) {
                    _uiState.value = UiState(error = "创建失败：缺少房间信息")
                    return@launch
                }
                _uiState.value = UiState(
                    roomActive = true,
                    isHost = true,
                    roomId = roomId,
                    playerId = playerId,
                    roomCode = json.optString("room_code"),
                )
                startPolling(roomId, playerId)
            } catch (e: Exception) {
                Log.w(TAG, "创建房间失败: ${e.message}")
                _uiState.value = UiState(error = "网络错误，请重试")
            }
        }
    }

    /** 按 6 位房间码加入（客端）。 */
    fun joinByCode(roomCode: String, team: Team) {
        if (_uiState.value.isLoading) return
        val code = roomCode.trim()
        if (!code.matches(Regex("\\d{6}"))) {
            _uiState.value = UiState(error = "请输入 6 位房间码")
            return
        }
        _uiState.value = UiState(isLoading = true)
        viewModelScope.launch {
            try {
                val (playerName, clientPlayerId) = playerIdentity()
                val teamSpec = teamSpecBuilder.build(team)
                val body = JSONObject().apply {
                    put("room_code", code)
                    put("player_name", playerName)
                    put("team", teamSpec)
                    if (clientPlayerId.isNotBlank()) put("client_player_id", clientPlayerId)
                }
                val token = authRepository.getAccessTokenValue() ?: throw IllegalStateException("未登录")
                val resp = onlineMatchApi.joinRoomByCode(body.toString(), "Bearer $token")
                if (resp.code() == 404) {
                    _uiState.value = UiState(error = "房间不存在或已关闭")
                    return@launch
                }
                if (!resp.isSuccessful) {
                    _uiState.value = UiState(error = "加入失败（HTTP ${resp.code()}）")
                    return@launch
                }
                val json = resp.body()?.let { JSONObject(it) } ?: run {
                    _uiState.value = UiState(error = "加入失败：空响应")
                    return@launch
                }
                val roomId = json.optString("room_id")
                val playerId = json.optString("player_id")
                if (roomId.isBlank() || playerId.isBlank()) {
                    _uiState.value = UiState(error = "加入失败：缺少房间信息")
                    return@launch
                }
                _uiState.value = UiState(
                    roomActive = true,
                    isHost = false,
                    roomId = roomId,
                    playerId = playerId,
                )
                startPolling(roomId, playerId)
            } catch (e: Exception) {
                Log.w(TAG, "加入房间失败: ${e.message}")
                _uiState.value = UiState(error = "网络错误，请重试")
            }
        }
    }

    /** 房主开始对战。 */
    fun startBattle() {
        val cur = _uiState.value
        if (!cur.roomActive || !cur.isHost) return
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue() ?: return@launch
                val body = JSONObject().apply { put("player_id", cur.playerId) }
                val resp = onlineMatchApi.startRoom(cur.roomId, body.toString(), "Bearer $token")
                if (!resp.isSuccessful) {
                    _uiState.value = cur.copy(error = "开始失败（HTTP ${resp.code()}）")
                    return@launch
                }
                // 服务端返回 status=starting → 立即进入对战（房主侧不等轮询）。
                _uiState.value = cur.copy(starting = true)
                stopPolling()
            } catch (e: Exception) {
                Log.w(TAG, "开始对战失败: ${e.message}")
                _uiState.value = cur.copy(error = "网络错误，请重试")
            }
        }
    }

    /** 离开/销毁房间（房主离开销毁整房，客端回等待）。 */
    fun leave() {
        val cur = _uiState.value
        stopPolling()
        if (cur.roomActive && cur.roomId.isNotBlank()) {
            viewModelScope.launch {
                runCatching {
                    val token = authRepository.getAccessTokenValue() ?: return@launch
                    val body = JSONObject().apply { put("player_id", cur.playerId) }
                    onlineMatchApi.leaveRoom(cur.roomId, body.toString(), "Bearer $token")
                }
                _uiState.value = UiState()
            }
        } else {
            _uiState.value = UiState()
        }
    }

    /**
     * 停止本地轮询并复位（不发网络请求）—— 房间开始对战移交对战会话时调用，
     * 房间由服务端保留（不可 DELETE，否则破坏对战中房间）。
     */
    fun stop() {
        stopPolling()
        _uiState.value = UiState()
    }

    /** 清除错误（重试/关闭提示后）。 */
    fun dismissError() {
        _uiState.value = UiState()
    }

    /** 2s 状态轮询（每次刷新在线活跃时间，供房主 start 判定在线）。 */
    private fun startPolling(roomId: String, playerId: String) {
        pollJob?.cancel()
        pollJob = viewModelScope.launch {
            while (isActive && _uiState.value.roomActive && !_uiState.value.starting) {
                try {
                    val token = authRepository.getAccessTokenValue() ?: break
                    val resp = onlineMatchApi.roomStatus(roomId, playerId, "Bearer $token")
                    val json = resp.body()?.let { runCatching { JSONObject(it) }.getOrNull() }
                    if (json != null) {
                        when (json.optString("status")) {
                            "starting", "in_battle" -> {
                                _uiState.value = _uiState.value.copy(starting = true)
                                stopPolling()
                                return@launch
                            }
                            "not_found" -> {
                                _uiState.value = _uiState.value.copy(
                                    roomActive = false,
                                    error = "房间已过期或已关闭",
                                )
                                stopPolling()
                                return@launch
                            }
                            else -> {
                                // waiting / ready / ended：更新对手信息。
                                val opp = json.optString("opponent_name").ifBlank { null }
                                _uiState.value = _uiState.value.copy(
                                    opponentName = opp,
                                    opponentJoined = !opp.isNullOrBlank(),
                                    roomCode = json.optString("room_code").ifBlank { _uiState.value.roomCode },
                                    format = json.optString("format").ifBlank { _uiState.value.format },
                                )
                            }
                        }
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "轮询失败: ${e.message}")
                    // 单次轮询失败不中断（网络抖动），连续失败由房间超时机制兜底。
                }
                delay(POLL_INTERVAL_MS)
            }
        }
    }

    private fun stopPolling() {
        pollJob?.cancel()
        pollJob = null
    }

    /** 玩家身份（昵称 + client_player_id）。 */
    private fun playerIdentity(): Pair<String, String> {
        val session = authRepository.localSession()
        val playerName = session?.player?.nickname?.takeIf { it.isNotBlank() }
            ?: session?.account?.username ?: "玩家"
        val clientPlayerId = session?.player?.id?.takeIf { it.isNotBlank() } ?: session?.account?.id ?: ""
        return playerName to clientPlayerId
    }

    companion object {
        private const val TAG = "CustomRoomVM"
        private const val POLL_INTERVAL_MS = 2_000L
    }
}
