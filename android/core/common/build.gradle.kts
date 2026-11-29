plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.android)
}

android {
    namespace = "com.loyshowdown.core.common"
    compileSdk = 35

    defaultConfig {
        minSdk = 26
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        encoding = "UTF-8"
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    // M1 落地（2026-08-25）：纯逻辑工具（utils/）+ 预留 DI 基础契约扩展点（ADR-009 §3.2）。
    // 依赖方向：:core:ui / :core:data → :core:common（单向，无环）。
}
