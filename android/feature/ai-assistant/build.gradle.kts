plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.hilt)
    alias(libs.plugins.kotlin.kapt)
}

// :feature:ai-assistant（ADR-045 AD-7 对齐批 2026-10-24 · 欠账 B2）：通用 AI 助手域。
// 依赖方向上限 app → :feature:ai-assistant → :core:ui → :core:*，feature 之间禁止直接依赖（ADR-009 §3.3）。
android {
    namespace = "com.loyshowdown.feature.aiassistant"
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

    buildFeatures {
        compose = true
    }
}

dependencies {
    // Compose（feature 模块独立 build 需自带 compose 依赖，不能依赖 app 传递）
    val composeBom = platform(libs.androidx.compose.bom)
    implementation(composeBom)
    implementation(libs.androidx.ui)
    implementation(libs.androidx.ui.graphics)
    implementation(libs.androidx.material3)
    implementation(libs.androidx.material3.windowsizeclass)
    implementation(libs.androidx.material.icons.extended)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.navigation.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)

    // Coroutines
    implementation(libs.coroutines.android)

    // Gson（AiAssistantRepository 契约模型经 Gson JsonObject 解析）
    implementation(libs.gson)

    // Hilt（@HiltViewModel + @Inject constructor；repository 契约经 DI 从 app 壳注入）
    implementation(libs.hilt.android)
    kapt(libs.hilt.compiler)
    implementation(libs.hilt.navigation.compose)

    // 依赖 core 契约（:core:ui 以 api 暴露 :core:data/:core:common）
    api(project(":core:ui"))
    implementation(project(":core:data"))
    implementation(project(":core:common"))

    debugImplementation(libs.androidx.ui.tooling)
}

// Hilt kapt 配置
kapt {
    correctErrorTypes = true
}
