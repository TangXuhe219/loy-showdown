plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.hilt)
    alias(libs.plugins.kotlin.kapt)
}

// :feature:tools（ADR-009 §3.2：ui/screens/tools/ 可开源部分 → 本模块）
// 命名对齐 ADR-029：查询 Tab 已升级为「工具」Tab，故用 :feature:tools 而非 :feature:query。
// 依赖方向上限 app → :feature:tools → :core:ui → :core:*, 禁止反向依赖：core 不得感知 feature。
android {
    namespace = "com.loyshowdown.feature.tools"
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

    // Gson（Analytics/DataHub/PetDataDetail/DexComment/PetVersionAdjustments 等 VM 用 com.google.gson.*）
    implementation(libs.gson)

    // Retrofit（上述 VM 经 retrofit2.Response 解析服务端数据，对齐 app 模块依赖）
    implementation(libs.retrofit)
    implementation(libs.retrofit.gson)

    // ZXing（B4-4 分享导出 2b：TraitRatingShareScreen 生成特性评级分享图 QR 位图，
    // 对齐 feature/team 的 LineupShareScreen 先例）
    implementation("com.google.zxing:core:3.5.3")

    // Hilt（@HiltViewModel + @Inject constructor；repository 契约经 DI 从 app 壳注入）
    implementation(libs.hilt.android)
    kapt(libs.hilt.compiler)
    implementation(libs.hilt.navigation.compose)

    // 依赖 core 契约（:core:ui 以 api 暴露 :core:data/:core:common；此处显式声明便于直接消费）
    api(project(":core:ui"))
    implementation(project(":core:data"))
    implementation(project(":core:common"))

    debugImplementation(libs.androidx.ui.tooling)
}

// Hilt kapt 配置
kapt {
    correctErrorTypes = true
}
