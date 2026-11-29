plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.hilt)
    alias(libs.plugins.kotlin.kapt)
}

// :feature:team（ADR-009 §3.2：ui/screens/team/ + 组队编辑/对战队列相关 UI → 本模块）
// 依赖方向上限 app → :feature:team → :core:ui → :core:*, 禁止反向依赖：core 不得感知 feature。
android {
    namespace = "com.loyshowdown.feature.team"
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

    // Gson（TeamEditViewModel 使用 com.google.gson.JsonArray/JsonObject 序列化阵容码）
    implementation(libs.gson)

    // ZXing（LineupShareScreen 用 com.google.zxing.* 生成阵容码 QR 位图）
    implementation("com.google.zxing:core:3.5.3")
    // ML Kit OCR（中文，阶段二：扫描页二维码失败时回退到全图 OCR 文字块提取）
    implementation("com.google.mlkit:text-recognition-chinese:16.0.1")

    // Lifecycle：ViewModel/viewModelScope（TeamEditViewModel 等 @HiltViewModel 依赖）。
    // libs.versions.toml 无 androidx-lifecycle-viewmodel 别名，故 viewmodel-ktx 用 raw 字符串；
    // lifecycle-viewmodel-compose 别名已存在，一并引入（viewModelScope/StateFlow 消费）。
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.7")

    // Hilt（@HiltViewModel + @Inject constructor；repository 契约经 DI 从 app 壳注入）
    implementation(libs.hilt.android)
    kapt(libs.hilt.compiler)
    implementation(libs.hilt.navigation.compose)

    // 依赖 core 契约（:core:ui 以 api 暴露 :core:data/:core:common；此处显式声明便于直接消费）
    api(project(":core:ui"))
    implementation(project(":core:data"))
    implementation(project(":core:common"))

    debugImplementation(libs.androidx.ui.tooling)

    // JVM 单测（LineupQrDecoderTest：QR 解码策略链 + 提取候选回归）
    testImplementation(libs.junit)
}

// Hilt kapt 配置
kapt {
    correctErrorTypes = true
}
