import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

/**
 * 「洛克观战监控」独立应用（ADR-416 · 2026-11-26）。
 *
 * 与主应用（`com.loyshowdown.app`）**完全隔离**：不同包名、不同进程、独立签名
 * （`android/loy_spectate.keystore`）。存在理由是主应用不该为「挂机采集」背上 VPN/无障碍/
 * 悬浮窗权限面，也不该让 harvest 包反复顶掉日常包（2026-11-26 实机事故：harvest 继承 debug
 * ⇒ 旧原生 UI 整体替换薄壳）。
 *
 * 形态：轻量原生 Compose 单页 + 前台服务（运维工具，不属于 ADR-385 内容页范畴）。
 * 共享代码（无障碍驱动/导航状态机/OCR/采集/上传）全部来自 `:spectate-core`，本模块零业务逻辑。
 */
android {
    namespace = "com.loyshowdown.spectate"
    compileSdk = 35

    defaultConfig {
        // **安装标识刻意不含站点/品牌字样**（用户口径 2026-11-27：与主应用切割，
        // 包名不要带我们网站）。代码 namespace 仍是 com.loyshowdown.spectate（内部实现），
        // 对外身份只认这里的 applicationId。
        applicationId = "com.atlas.monitor"
        minSdk = 26
        targetSdk = 35
        // 0.2.0（ADR-431）：并入羁绊排行采集（spectate-core/harvest）+ 定时提醒
        versionCode = 2
        versionName = "0.2.0"
    }

    // 独立签名：与主应用不可互相覆盖（这正是隔离目标）。
    // 密码来自 android/spectate-keystore.properties（已 gitignore），CI 走环境变量。
    val props = Properties().apply {
        val f = rootProject.file("spectate-keystore.properties")
        if (f.exists()) f.inputStream().use { load(it) }
    }
    signingConfigs {
        create("spectate") {
            storeFile = rootProject.file(props.getProperty("storeFile") ?: "loy_spectate.keystore")
            storePassword = props.getProperty("storePassword")
                ?: System.getenv("LOY_SPECTATE_STORE_PASSWORD")
            keyAlias = props.getProperty("keyAlias") ?: "loy_spectate"
            keyPassword = props.getProperty("keyPassword")
                ?: System.getenv("LOY_SPECTATE_KEY_PASSWORD")
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
        }
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("spectate")
        }
    }

    sourceSets {
        getByName("main") {
            // Rust Core 动态库（协议解析唯一真相源）：**引用主应用同一份 jniLibs**，不复制
            // （L2-011）。缺它会 UnsatisfiedLinkError：`ffi_start:UnsatisfiedLinkError`
            // ——2026-11-26 B 端云机首次实采实测。
            jniLibs.srcDirs("../app/src/main/jniLibs")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        encoding = "UTF-8"
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    implementation(project(":spectate-core"))
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.ui)
    implementation(libs.androidx.material3)
    implementation(libs.coroutines.android)
}
