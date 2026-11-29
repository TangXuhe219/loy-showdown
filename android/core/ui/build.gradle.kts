plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "com.loyshowdown.core.ui"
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
    // Compose（共享组件 + 主题层消费 tokens；:core:ui 为 Android 侧 shared-ui，对应 Web shared-ui）
    val composeBom = platform(libs.androidx.compose.bom)
    implementation(composeBom)
    implementation(libs.androidx.ui)
    implementation(libs.androidx.ui.graphics)
    implementation(libs.androidx.ui.tooling.preview)
    implementation(libs.androidx.material3)
    implementation(libs.androidx.material3.windowsizeclass)
    implementation(libs.androidx.material.icons.extended)
    implementation(libs.coil.compose)
    // ImageExportUtils：FileProvider 系统分享（androidx.core.content.FileProvider）。
    implementation(libs.androidx.core.ktx)
    // ArticleContentRenderer 解析文章 JSON 块结构（Gson JsonParser）。
    // 注：core:data 的 implementation gson 不向本模块传递，需显式声明。
    implementation(libs.gson)

    // 组件公开签名暴露数据模型 / 工具类型 → api（ADR-009 §3.3：:core:* 对 feature 暴露契约用 api）
    api(project(":core:data"))
    api(project(":core:common"))

    debugImplementation(libs.androidx.ui.tooling)

    // A11：ThemeRegistry 纯逻辑单测（无 Android 依赖，JVM 直跑）
    testImplementation(libs.junit)
}
