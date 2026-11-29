package com.loyshowdown.app.di

import com.loyshowdown.app.capture.ProtocolCaptureProbe
import com.loyshowdown.core.data.capture.LocalPetBoxSource
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

/**
 * 本机精灵盒子来源绑定（ADR-295）。
 *
 * 采集器在 `:app`（VPN Service 静态持有 `FfiAndroidCapture`），功能模块只认
 * [LocalPetBoxSource] 契约——绑定放在 app 侧，依赖方向保持「app → feature」。
 */
@Module
@InstallIn(SingletonComponent::class)
internal object PetBoxSourceModule {

    @Provides
    @Singleton
    fun provideLocalPetBoxSource(): LocalPetBoxSource = object : LocalPetBoxSource {
        override fun snapshotJson(): String = ProtocolCaptureProbe.petBoxJson()

        override fun reset() = ProtocolCaptureProbe.resetPetBox()
    }
}
