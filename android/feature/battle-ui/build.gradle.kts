plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.hilt)
    alias(libs.plugins.kotlin.kapt)
}

// :feature:battle-ui（ADR-009 §3.2：ui/screens/battle/ 战斗记录「展示」UI → 本模块）
// 注意：本模块为战斗结果/回放的展示层，非 Rust battle-core 的战斗核心逻辑（勿混淆，ADR-009 §3.2 注释）。
// 依赖方向上限 app → :feature:battle-ui → :core:ui → :core:*, 禁止反向依赖：core 不得感知 feature。
android {
    namespace = "com.loyshowdown.feature.battleui"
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
    implementation(libs.coil.compose)

    // Coroutines
    implementation(libs.coroutines.android)

    // Gson（OnlineBattle/Challenge 等 VM 用 com.google.gson.* 解析服务端/WS 消息）
    implementation(libs.gson)

    // Retrofit（Challenge/CustomRoom 等 VM 经 retrofit2.Response 解析服务端数据，对齐 app 模块依赖）
    implementation(libs.retrofit)
    implementation(libs.retrofit.gson)
    implementation(libs.okhttp)

    // WorkManager（悬浮助手/识别子域后台任务，对齐 app 模块依赖）
    implementation("androidx.work:work-runtime-ktx:2.9.1")

    // ML Kit OCR（中文；LineupRecognitionViewModel 依赖 OcrService 契约）
    implementation("com.google.mlkit:text-recognition-chinese:16.0.1")

    // QR 码生成（阵容码分享，ZXing core；对齐 app 模块依赖）
    implementation("com.google.zxing:core:3.5.3")

    // Hilt（@HiltViewModel + @Inject constructor；service 契约经 DI 从 app 壳注入）
    implementation(libs.hilt.android)
    kapt(libs.hilt.compiler)
    implementation(libs.hilt.navigation.compose)

    // 依赖 core 契约（:core:ui 以 api 暴露 :core:data/:core:common；此处显式声明便于直接消费）
    api(project(":core:ui"))
    implementation(project(":core:data"))
    implementation(project(":core:common"))

    // JNA（uniffi.loy_showdown_ffi FFI 绑定运行时需 JNA；core:data 以 implementation 引入未暴露，
    // 本模块直接消费 uniffi 符号需自带。libs.versions.toml 无 jna 别名，对齐 core/data/build.gradle.kts 的 @aar）
    implementation("net.java.dev.jna:jna:5.14.0@aar")

    debugImplementation(libs.androidx.ui.tooling)

    // 单元测试（L2-004 纯逻辑可脱离平台单测：AiDifficultySelector 等）
    testImplementation(libs.junit)
}

// Hilt kapt 配置
kapt {
    correctErrorTypes = true
}
