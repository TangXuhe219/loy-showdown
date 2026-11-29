package com.loyshowdown.feature.account.viewmodel

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import androidx.lifecycle.ViewModel
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.repository.AuthRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject

/**
 * 彩蛋素材下载（ADR-088 §七）。
 *
 * 为什么需要 ViewModel：下载必须带 `Authorization` 头（素材已无公开地址），而 token 的
 * 取用收敛在 [AuthRepository]；屏幕（Composable）不得直接碰仓库（L1-005/L1-013）。
 *
 * 为什么仍用系统 DownloadManager 而不是自己拉字节：
 * - 复用系统下载（通知栏进度、断点、落公共「下载」目录），无需申请存储权限；
 * - `DownloadManager.Request.addRequestHeader` 可直接带 Bearer token，鉴权与系统下载器
 *   并不冲突 —— 于是不必为了鉴权而放弃系统能力。
 *
 * 已知取舍（写在明处）：系统下载发生在应用进程之外，token 若在下载期间过期，
 * 该次下载会收到 403 并失败（用户重试即可）。彩蛋素材很小，概率低。
 */
@HiltViewModel
class EasterEggViewModel @Inject constructor(
    private val authRepository: AuthRepository,
) : ViewModel() {

    /**
     * 入队一次素材下载。
     *
     * 实际实现效果：
     * - **不设目标目录**：DownloadManager 默认落公共「下载」目录并按 URL 末段命名，
     *   从而避开 API 29+ 已废弃的 setDestinationInExternalPublicDir；
     * - 未登录（无 access token）直接返回 false，不发请求；
     * - 入队抛异常（无 DownloadManager / URL 非法）返回 false，不崩溃。
     *
     * @return true = 已成功入队（后续进度由系统通知承担）
     */
    fun enqueueDownload(context: Context, slot: Int, title: String): Boolean {
        val token = authRepository.getAccessTokenValue() ?: return false
        return runCatching {
            val request = DownloadManager.Request(Uri.parse(ServerConfig.easterEggFileUrl(slot)))
                .setTitle(title)
                .addRequestHeader("Authorization", "Bearer $token")
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            (context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(request)
        }.isSuccess
    }
}
