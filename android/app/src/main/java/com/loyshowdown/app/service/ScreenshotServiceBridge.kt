package com.loyshowdown.app.service

import android.content.Intent
import android.graphics.Bitmap
import com.loyshowdown.feature.battleui.contract.ScreenshotServiceContract
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 截屏服务契约桥（ADR-007）——[ScreenshotService] 是系统创建的 Service 实例（不经 Dagger
 * 注入），契约绑定经本桥转发：持有真实 Service 实例的宿主（MainActivity 等）调用
 * [attach] 挂载后，battle-ui 即可经 [ScreenshotServiceContract] 使用截屏能力。
 *
 * delegate 为空时：startProjection 空操作、captureScreenshot 返回 null（调用方按
 * 「截屏会话未建立」兜底，不抛异常）。
 *
 * ✅ 符合 L1-012（跨模块边界经契约收敛）、L2-017（非阻塞）
 */
@Singleton
class ScreenshotServiceBridge @Inject constructor() : ScreenshotServiceContract {

    /** 真实 Service 实例（系统创建后挂载；@Volatile 保证跨线程可见）。 */
    @Volatile
    private var delegate: ScreenshotService? = null

    /** 挂载真实 Service 实例（Service onStartCommand 等时机调用）。 */
    fun attach(service: ScreenshotService) {
        delegate = service
    }

    override fun startProjection(resultCode: Int, data: Intent) {
        delegate?.startProjection(resultCode, data)
    }

    override suspend fun captureScreenshot(): Bitmap? = delegate?.captureScreenshot()
}
