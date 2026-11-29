package com.loyshowdown.app.di

import com.loyshowdown.app.overlay.FloatingBallService
import com.loyshowdown.app.service.FloatingBallControllerImpl
import com.loyshowdown.feature.battleui.contract.FloatingBallController
import dagger.Binds
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

/**
 * 悬浮球服务 DI 模块（P0a 预拆边界收口，2026-08-26）。
 *
 * 提供 [FloatingBallControllerImpl] 构造所需的服务类名字符串，
 * 使其不直接引用 overlay 包中的 [FloatingBallService] 类，
 * 消除 service → overlay 的反向编译依赖。
 *
 * ✅ 符合 L1-012（跨模块边界经契约收敛）
 */
@Module
@InstallIn(SingletonComponent::class)
abstract class FloatingBallModule {

    companion object {
        /**
         * 提供悬浮球服务类名（编译时常量）。
         *
         * 使用全限定类名字符串替代 `FloatingBallService::class.java.name` 的直接引用，
         * 使得 FloatingBallControllerImpl 无需 import overlay 包。
         * 当物理拆分（ADR-007 P0b）触发时，仅需修改此处字符串即可指向新包名。
         */
        @Provides
        @Singleton
        fun provideFloatingBallServiceClassName(): String =
            FloatingBallService::class.java.name
    }

    @Binds
    @Singleton
    abstract fun bindFloatingBallController(impl: FloatingBallControllerImpl): FloatingBallController
}
