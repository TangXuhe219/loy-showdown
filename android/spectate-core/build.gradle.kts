plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.android)
}

/**
 * 观战监控共享库（ADR-416 D2 · 2026-11-26）。
 *
 * 承接从 `:app` **平移**（不是复制，L2-011）的监控必需组件：
 * - 无障碍截屏/手势服务（含 `canRetrieveWindowContent`）
 * - 导航状态机（SpectateCollectService + 控制面 Receiver）
 * - 文本注入输入法（设备内直写兜底；主通道是节点 ACTION_SET_TEXT）
 * - 轻量 VPN 协议采集服务（只搬运，解析全在 Rust FFI）
 * - 悬浮球极简版（抗 MIUI 冻结）
 * - 观测语料上传客户端（`:app` 与 `:spectate` 共用同一个）
 *
 * 依赖方向：`:spectate` → `:spectate-core`；`:app` 后续也依赖它（阶段三删 harvest 后）。
 * 本库不依赖 `:app` 任何代码（否则隔离失效）。
 */
android {
    namespace = "com.loyshowdown.spectate.core"
    compileSdk = 35

    defaultConfig {
        minSdk = 26
        consumerProguardFiles("consumer-rules.pro")
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        encoding = "UTF-8"
    }
    kotlinOptions { jvmTarget = "17" }

    sourceSets {
        getByName("main") {
            // UniFFI 生成绑定：**直接引用 :core:data 里的那一份**（单一真相源）。
            // 2026-11-28 事故：原实现引用 app/libs/uniffi/ 的**副本**（tools/restore_core_artifacts.ps1
            // 从产物包还原，不入 git）。当「从源码重编 .so」与「旧产物包留下的绑定副本」混用时，
            // dex 引用的 checksum 方法与 .so 不同批 ⇒ UniFFI 初始化 UnsatisfiedLinkError，
            // 装机点开即闪退（1.0.30 vc47）。副本已删除；构建期由
            // tools/check_ffi_bindings_match.py 硬闸兜底。
            // 与 :app 不同时进同一个 APK（monitor 应用不依赖 :app），故无重复类冲突。
            kotlin.srcDirs("../core/data/src/main/java/com/loyshowdown/core/data/uniffi")
        }
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.coroutines.android)
    // ML Kit 中文 OCR（观战导航判据：好友列表 / 闪耀大赛 / 弹窗文本）
    implementation("com.google.mlkit:text-recognition-chinese:16.0.1")
    // 上传通道（POST /ledger-uploads）
    implementation(libs.okhttp)
    // 监控号会话：双令牌存 EncryptedSharedPreferences（明文不落盘）
    implementation("androidx.security:security-crypto:1.1.0-alpha06")
    // UniFFI 绑定运行期依赖 JNA（.so 由消费方 jniLibs 打包）
    implementation("net.java.dev.jna:jna:5.14.0@aar")
    // 羁绊采集定时提醒（ADR-431 D5：WorkManager 每日提醒 + 一键开始）
    implementation("androidx.work:work-runtime-ktx:2.9.1")

    // 单测（号池调度语义，L2-004 核心逻辑可脱离设备/网络单测）
    testImplementation(libs.junit)
}
