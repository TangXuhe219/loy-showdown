import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.hilt)
    alias(libs.plugins.kotlin.kapt)
}



// ── release 签名配置（2026-08-31 接线，替代 Flutter 时代遗留）──
// 本地构建读 android/keystore.properties（已 gitignore，含真实密码）；
// CI 构建走环境变量 LOY_STORE_FILE / LOY_STORE_PASSWORD / LOY_KEY_ALIAS / LOY_KEY_PASSWORD
// （见 docs/ci/KEYSTORE_MANAGEMENT.md）。keystore 文件位于 android/ 根目录。
val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
// 2026-11-29：CI 无 keystore 时不能把空串交给 rootProject.file(...)（Gradle 抛 path=''）。
// 缺省指向一个不存在的哨兵文件，签名配置由下方 isFile 守卫跳过（debug 构建不受影响）。
val releaseStorePath = keystoreProps.getProperty("storeFile")
    ?: System.getenv("LOY_STORE_FILE")
    ?: "no-keystore-configured.jks"
val releaseStoreFile = rootProject.file(releaseStorePath)

android {
    namespace = "com.loyshowdown.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.loyshowdown.app"
        minSdk = 26
        targetSdk = 35
        // 2026-11-09 版本线复位：公开版本接续上一版为 1.0.27，versionCode=32。
        // 跳过 29~31：测试机装过内部 1.0.34+31，低 code 会导致「版本更低」不更新。
        // 2026-11-22（ADR-385）：1.0.28 起主界面切换为打包 Web 壳。
        // 2026-11-23：1.0.29 = 采集局回放事实接线（V-AND-032）+ 窄屏战报卡/排行指标等 Web 同步。
        // 2026-11-24：1.0.30 = 新壳（内置资源离线）+ 悬浮助手发布版硬禁用提示 + 内置数据 2.0.73（图鉴首领形态修复）。
        // 2026-11-24 复验批（+36）：天气霞光梦境/雷鸣显示修复 + 阵容批（ADR-402/403）+ 首页 IA 重排落码。
        // 2026-11-24 最终版（+37）：羁绊排行采集上传地址自动默认服务端（令牌一次粘贴即可）。
        // 2026-11-24 口径批（+38）：首页悬浮助手改开关（未开放提示）/体验版弹窗纯通知式/采集 VPN 开关与授权/意图位联动。
        // 2026-11-24 修正批（+39）：壳层视口钉死(useWideViewPort)+useMediaQuery 自愈（修顶部 tab 回归）/竖屏锁定/Switch 组件/采集权限检查。
        // 2026-11-24 采集可观测批（+40）：ARM 失败不静默（日志+startService 回退+面板显示启动结果）。
        // 2026-11-24 回放动画批（+41）：真值回放补舞台动画（用户：三端对局历史回放无动画）+ 体验版弹窗仅原生壳。
        // 2026-11-24 临时令牌批（+42）：采集上传凭据=账号验证后服务端签发 24h 临时令牌（面板自动获取，零手抄/零内置）。
        // 2026-11-24 令牌续期（+43）：开发者区每次打开换新令牌（避免隔天过期后上传恒 401）。
        // 2026-11-24 展开信息补齐批（+44）：编辑页展开态补技能名/性格/个体。
        // 2026-11-24 图标/角标批（+45）：编辑卡图标居中 + 能耗角标统一黑白圈。
        // 2026-11-24 学习面修复批（+46）：内置数据 2.0.74（筑梦等 3040 条学习面补齐）。
        // 2026-11-25 采集完整性批（+47）：排行采集上传时间戳必带秒/取分块时刻 + 单格漏点补点
        //   （11-25 期次 211/218 事故；harvest 变体装机重采用）。
        // 2026-11-28 FFI 绑定同批修复批（+48）：vc47 那版 app/libs/uniffi 绑定副本落后于
        //   .so（dex 要 checksum_method_ffiandroidcapture_key_diag_json，.so 没导出）
        //   ⇒ UniFFI 初始化 UnsatisfiedLinkError，装机点开即闪退。已用同批产物重打，
        //   并把「绑定↔.so 同批」做成构建期硬闸（tools/check_ffi_bindings_match.py）。
        //   版本号同步前移，避免「同版本号重发 updater 不可见」。
        // 2026-11-29 绑定重生成批（+49）：vc48 装真机暴露**校验值**级漂移（符号齐但
        //   `trait_power_preview` 期望值 32786≠实际 36255、且缺 `quick_damage` 函数）——
        //   即「FFI 改了但 Kotlin 绑定没重生成」。已按出货 .so 重生成绑定
        //   （278 条 checksum 值与生成器输出逐条一致）。同版本号不同内容 ⇒ 再前移一版。
        versionCode = 50
        versionName = "1.0.32"

        // 悬浮助手尚未通过测试：发布版隐藏全部相关 UI（采集/悬浮服务代码保留但不暴露入口）。
        // debug 覆盖为 true，供内部测试；probe/harvest 继承 debug。
        buildConfigField("boolean", "ENABLE_FLOATING_ASSISTANT", "false")

        // 2026-11-29（用户口径）：首发公开版**不带羁绊排行采集**。
        // 该能力只服务内部取数，后续并入「洛克监控」应用；public/release 变体：
        //  - BuildConfig 关死（服务内 early-return，扩展函数 no-op）；
        //  - 清单占位 rankHarvestEnabled=false（服务组件在 release 里 `android:enabled=false`）。
        buildConfigField("boolean", "ENABLE_RANK_HARVEST", "false")
        manifestPlaceholders["rankHarvestEnabled"] = "false"

        // 2026-11-24（用户口径：采集凭据预置，开发者自用）：羁绊排行采集上传令牌走**构建环境变量**
        // LOY_HARVEST_UPLOAD_TOKEN 注入 BuildConfig——源码/仓库零字面量（凭据约束）；
        // 未注入 = 空串 ⇒ 退回面板手填语义（effectiveToken 面板优先）。
        buildConfigField(
            "String",
            "HARVEST_UPLOAD_TOKEN",
            "\"${System.getenv("LOY_HARVEST_UPLOAD_TOKEN") ?: ""}\"",
        )

        // B3 走查框架：Compose UI Test instrumentation runner。
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        ndk {
            // 2026-09-25（v1.0.15 发版）：恢复全 ABI。原 TODO「armv7 NDK 链接静默失败」
            // 已知为假——cargo ndk 三目标（arm64-v8a / armeabi-v7a / x86_64）均构建成功，
            // 故按 jniLibs 全量打入：armv7 覆盖老用户 32 位机型（旧版 Flutter APK 曾支持
            // armeabi-v7a，缺它会导致这些机型无法覆盖安装），x86_64 保模拟器/开发验证路径。
            // 体积代价：原生库压缩后约 16MB/ABI（APK 主体为种子数据与图片资源）。
            abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64")
        }
    }

    // ── release 签名（2026-08-31）──
    // 必须声明在 buildTypes 之前：buildTypes.release 在配置期引用 signingConfigs，
    // 容器需先创建 "release" 条目。
    // 2026-08-31（编译修复）：keystore 缺失时不在此抛异常（配置期抛出会连带
    // assembleDebug 失败）；keystore 存在才填充签名，缺失时 release 打包阶段由
    // AGP 报「无签名」失败，debug 构建不受影响。
    signingConfigs {
        create("release") {
            if (releaseStoreFile.isFile) {
                storeFile = releaseStoreFile
                storePassword = keystoreProps.getProperty("storePassword") ?: System.getenv("LOY_STORE_PASSWORD")
                keyAlias = keystoreProps.getProperty("keyAlias") ?: System.getenv("LOY_KEY_ALIAS")
                keyPassword = keystoreProps.getProperty("keyPassword") ?: System.getenv("LOY_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            // 2026-08-31 接线：release 必须签名（未配置 keystore 时构建失败，不静默降级 debug）
            signingConfig = signingConfigs.getByName("release")
            isMinifyEnabled = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        debug {
            // 内部测试保留悬浮助手入口；发布版 defaultConfig 为 false（ADR-385）。
            buildConfigField("boolean", "ENABLE_FLOATING_ASSISTANT", "true")
            // 内部/开发变体保留羁绊采集（公开发布版关死，见 defaultConfig）。
            buildConfigField("boolean", "ENABLE_RANK_HARVEST", "true")
            manifestPlaceholders["rankHarvestEnabled"] = "true"
        }
        /**
         * ADR-297 探针专用构建（**非发布变体**）：debug 行为 + **release 签名**。
         *
         * 用途：把探针装到已装 release 包的测试机上做原位覆盖（签名一致 ⇒ 可 -r 安装，
         * 本地对局历史/登录态不丢）。刻意不混淆，避免 R8 拖慢迭代。
         * 不参与发布流程；探针测完连同本 buildType 一起删除。
         */
        create("probe") {
            initWith(getByName("debug"))
            signingConfig = signingConfigs.getByName("release")
            matchingFallbacks += listOf("debug")
            buildConfigField("boolean", "ENABLE_RANK_HARVEST", "true")
            manifestPlaceholders["rankHarvestEnabled"] = "true"
        }
        /**
         * 开发者模式 · 协议采集导出（**非发布变体**）：debug 行为 + **release 签名**。
         *
         * 用途：把「羁绊排行」等非对局页面的协议帧**按需导出**到
         * `Android/data/<pkg>/files/harvest/`，供 PC 侧离线解码（`tools/protocol/rank_dump.py`）。
         *
         * 为什么用 release 签名：与已装正式包同签名 ⇒ `adb install -r` 原位覆盖，
         * 用户的登录态 / 阵容 / VPN 授权全部保留（ADR-181 采集链已在真机授权过）。
         * 接收器只存在于 `src/harvest/` 源集，**release 变体不含任何导出入口**。
         */
        create("harvest") {
            initWith(getByName("debug"))
            signingConfig = signingConfigs.getByName("release")
            matchingFallbacks += listOf("debug")
            buildConfigField("boolean", "ENABLE_RANK_HARVEST", "true")
            manifestPlaceholders["rankHarvestEnabled"] = "true"
        }
    }

    lint {
        // 翻译文件中存在默认语言未定义的字符串 → 降级为 warning（不阻断 release 构建）
        disable += "ExtraTranslation"
        baseline = file("lint-baseline.xml")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        // 资源/Java 编译统一 UTF-8（Kotlin 源码规范即 UTF-8，无需额外配置）。
        encoding = "UTF-8"
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
        // ADR-007 悬浮助手跨进程 IPC：src/main/aidl 下的 IFloatingAssistantService /
        // IFloatingAssistantCallback 需开启 AIDL 生成，否则 com.loyshowdown.assistant
        // 桩类 unresolved。AGP 8.x 下 aidl 特性须显式开启。
        aidl = true
    }

    // 种子库不压缩（2026-08-31）：Rust Core 需用真实文件路径打开 SQLite，
    // PetRepository.ensureSeedDb 用 assets.openFd 取库大小判断是否需要覆盖；
    // 默认 DEFLATED 压缩会让 openFd 抛异常（size 恒 -1）→ 每次启动都重拷 2.8MB。
    // noCompress 后 openFd 可正常打开，配合本地库大小比较跳过重复拷贝。
    androidResources {
        noCompress += listOf("seed_data/seed_rust.db")
        // 排除 Windows 专用舶来品（B40，2026-11-04）：`assets.srcDir("../../assets")` 直引
        // 共享目录，会把只服务 Windows 打包的文件一并打进 APK（源码侧零引用，已 grep 确认）：
        // `third_party/onnxruntime.dll`（19.3MB，Windows ORT）+ Npcap 安装器/脚本。
        // **必须走 aapt 的 ignoreAssetsPatterns**——`packaging.resources.excludes` 对
        // `assets.srcDir` 直引目录不生效（2026-11-04 实测：写两种路径格式合并产物仍含
        // `third_party/onnxruntime.dll`）。`<dir>` 前缀 = 按目录名匹配（默认模式同语法）。
        ignoreAssetsPatterns += "<dir>third_party"
        // 种子库 WAL/SHM 与备份残渣（2026-11-10 实测）:本机工具脚本以读写模式打开
        // `assets/seed_data/seed_rust.db` 会留下 `-wal`/`-shm`,直引目录会把它们一起打进
        // APK(1.0.27+32 实检:assets 内确有 seed_rust.db-wal/-shm)。ADR-063 D2 明令不入包,
        // 而 sourceSet 的 `assets.exclude("**/*.bak")` 对 srcDir 直引不生效(见下方注释),
        // 故与 third_party 同走 aapt 过滤。
        ignoreAssetsPatterns += "*.db-wal"
        ignoreAssetsPatterns += "*.db-shm"
        ignoreAssetsPatterns += "*.db.bak_*"
    }

    sourceSets {
        getByName("main") {
            jniLibs.srcDirs("src/main/jniLibs")
            // 种子数据库 + 图片资源：直接引用项目根 assets 目录，
            // 不做副本。打包后 assets 根包含 seed_rust.db + images/ + icons/ 等。
            // 注意（ADR-063 D2）：不在此目录放置 *.db.bak_* 备份与 -wal/-shm 残留
            // （assets.srcDir 直引目录会把它们一并打进 APK；备份统一放 .dev_data/）。
            assets.srcDir("../../assets")
        }
    }

    // 排除 Flutter 工具误生成的插件注册文件（2026-08-20）：
    // 本工程为原生 Compose（无 Flutter 集成），但 Flutter 工程根（pubspec.yaml
    // + .dart_tool/）的 IDE daemon 会在构建期间向
    // src/main/java/io/flutter/plugins/ 生成 GeneratedPluginRegistrant.java，
    // 其引用的 Flutter 插件类不在原生 classpath → javac 失败。
    // 在 android 块外层用显式类型访问 sourceSets，排除 io/flutter 目录。
    // 注意：不能写在 sourceSets.getByName("main") {} 块内——Kotlin DSL 会把
    // java.exclude 误解析为 Configuration.exclude（类型 accessor 冲突）。

    // JVM 本地单测：android.util.Log 等框架方法默认抛「not mocked」，而各 VM/Service
    // 普遍在 catch 块里先记日志再落错误状态，抛出会把协程整个带崩（状态停在 loading）。
    // returnDefaultValues 让 Log 系返回 0，单测才能跑到真实断言（2026-09-20 修复
    // :app 单测运行时大面积失败的主因）。
    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

// android 块外层（明确 AndroidSourceSet.java → JavaSourceDirectorySet）：
// 排除 Flutter 工具误生成的插件注册文件，从源集层面彻底隔离。
android.sourceSets.getByName("main").java.exclude("io/flutter/**")

// 排除工具脚本自动生成的种子库备份（backfill_seed_rust_sprite_url.py 写库前生成
// seed_rust.db.bak_*，约 1.7MB×N；打进 APK 纯属浪费，2026-08-31）。
// 注意：与上面 java.exclude 同理，不能写在 sourceSets 块内（Kotlin DSL 会把
// assets 误解析为 Configuration.exclude），故在 android 块外层显式类型访问。
android.sourceSets.getByName("main").assets.exclude("**/*.bak")

// 发版口径（v1.0.18+20，2026-10-02）：assets/images（~104MB 精灵图/特性图标）与
// assets/sprites（~7MB）为本机运行时资产（.gitignore「not bundled」，未入库），
// 历史分发版（1.0.9~1.0.17）均未携带。发版构建经 -PxExcludeLocalAssets 启用本开关：
// 配置期把仓库 assets 树过滤拷贝到 build 目录并整体替换 srcDirs（AGP 对 assets 的
// sourceSet.exclude 不生效，见 mergeReleaseAssets 实证，故用物理过滤副本保证
// 分发体积与可复现性）。dev 构建不带此 property 时保持直引本机 assets 不变。
if (project.hasProperty("xExcludeLocalAssets")) {
    val releaseAssetsSrc = File(rootDir, "../assets")
    val releaseAssetsDst = File(buildDir, "assetsReleaseFiltered")
    releaseAssetsDst.deleteRecursively()
    releaseAssetsDst.mkdirs()
    copy {
        from(releaseAssetsSrc)
        into(releaseAssetsDst)
        exclude("images/**", "sprites/**", "**/*.bak")
    }
    android.sourceSets.getByName("main").assets.setSrcDirs(listOf(releaseAssetsDst))
}

// ── ADR-385：壳主界面 · Web 资源打包（2026-11-22）────────────────────────────
// 把 web-app 构建产物复制到 APK `assets/web/`，壳只从本地资源加载（不远程拉页面）。
// 公开版同时用 `-PxExcludeLocalAssets` 排除 native images/sprites（壳自带全套 Web
// 资源），控制 APK 体积；debug 不带该 property 时两套资源都在（便于 native UI 调试）。
// 允许用 -PwebShellDistDir / -PwebShellWasmDir 指向本次候选的生成目录：
// - 只改 Web UI 时可先 `vite build --outDir dist-new`（不重建 wasm），再用
//   `-PwebShellWasmDir=.../dist/wasm` 复用同 commit 的 wasm，避免复制生成物；
// - 缺省仍为 `web-app/dist`（标准发布构建）。
val webAppDistDir = (project.findProperty("webShellDistDir") as String?)?.let { file(it) }
    ?: file("../../desktop/web/packages/web-app/dist")
val webShellWasmDir = (project.findProperty("webShellWasmDir") as String?)?.let { file(it) }
val webShellAssetsDir = layout.buildDirectory.dir("webShellAssets")
val syncWebShellAssets = tasks.register<Sync>("syncWebShellAssets") {
    doFirst {
        check(File(webAppDistDir, "index.html").isFile) {
            "web-app dist 不存在或未构建：$webAppDistDir（先跑 pnpm --filter @loyshowdown/web-app build）"
        }
    }
    from(webAppDistDir) {
        into("web")
        // sw.js/version.json：壳内跳过 SW 与 Web 版本探针（随 APK 更新）
        exclude("sw.js", "version.json", "**/.mimosa/**", "**/*.map")
        // 指定了独立 wasm 源 ⇒ 不用候选 dist 里可能过期的 wasm
        if (webShellWasmDir != null) exclude("wasm/**")
    }
    if (webShellWasmDir != null) {
        from(webShellWasmDir) { into("web/wasm") }
    }
    into(webShellAssetsDir)
}
tasks.named("preBuild").configure { dependsOn(syncWebShellAssets) }
// 必须在 xExcludeLocalAssets 的 setSrcDirs 之后追加，否则会被整体替换掉。
android.sourceSets.getByName("main").assets.srcDir(webShellAssetsDir)

// 清除 Flutter 工具误生成的插件注册文件（2026-08-20）：每次构建前删除
// src/main/java/io/flutter/ 目录（双保险，配合上面的源集排除）。
tasks.register("cleanFlutterRegistrant") {
    doLast {
        delete("src/main/java/io/flutter")
    }
}
tasks.named("preBuild").configure {
    dependsOn("cleanFlutterRegistrant")
}

// ── FFI 绑定↔jniLibs 同批闸（2026-11-29，三次混批事故后的机械兜底）──────────
// 事故回顾：符号级（缺 checksum_method_ffiandroidcapture_key_diag_json → 点开闪退）、
// 校验值级（缺 quick_damage / trait_power_preview 32786≠36255 → 采集启动失败）。
// 根因都是「Kotlin 绑定来自新源码、jniLibs 的 .so 来自旧批次」。WSL 构建脚本已有闸，
// 但**主仓直接 assemble（debug/任何会话）不经过它** ⇒ 2026-11-29 02:14 又出一例。
// 故在 preBuild 上再挂一道：用 jniLibs 的 .so 重跑 uniffi-bindgen，与绑定逐条比校验值。
// 环境缺 python / uniffi-bindgen 时**跳过**（不阻塞 Docker 发版与无生成器的机器）。
fun loyCommandExists(cmd: String): Boolean = try {
    ProcessBuilder(cmd, "--version").redirectErrorStream(true).start().waitFor() == 0
} catch (_: Exception) {
    false
}
val loyPython = listOf("python", "python3").firstOrNull { loyCommandExists(it) }
val loyHasBindgen = loyCommandExists("uniffi-bindgen")
val loyRepoRoot = rootProject.projectDir.parentFile
tasks.register<Exec>("checkFfiBindingsMatch") {
    group = "verification"
    description = "UniFFI 绑定与 jniLibs 的 .so 必须同批（校验值级）"
    val soFile = file("src/main/jniLibs/arm64-v8a/libloy_showdown_ffi.so")
    onlyIf {
        val runnable = loyPython != null && loyHasBindgen && soFile.isFile
        if (!runnable) {
            logger.lifecycle(
                "⚠ 跳过 FFI 绑定同批闸（缺 python / uniffi-bindgen 或 jniLibs 无 .so）；" +
                    "发版前请在开发机上手动跑 tools/check_ffi_bindings_match.py --regen-so"
            )
        }
        runnable
    }
    workingDir = loyRepoRoot
    commandLine(
        loyPython ?: "python", "-I", "tools/check_ffi_bindings_match.py",
        "--regen-so", soFile.absolutePath, "--repo", loyRepoRoot.absolutePath
    )
}
tasks.named("preBuild").configure {
    dependsOn("checkFfiBindingsMatch")
}

dependencies {
    // M1 模块抽离（ADR-009 §三 / Track C）：app → :core:* 单向依赖。
    // :core:ui 以 api 暴露 :core:data/:core:common 契约；app 显式声明便于直接消费。
    implementation(project(":core:ui"))
    implementation(project(":core:data"))
    implementation(project(":core:common"))

    // M2 feature 拆分（ADR-009 §三 / Track F）：app → :feature:* 单向依赖。
    // app 壳负责 NavHost 接线 + 经 DI 向 feature 注入 repository 契约；feature 可独立 build。
    implementation(project(":feature:tools"))
    implementation(project(":feature:team"))
    implementation(project(":feature:battle-ui"))
    implementation(project(":feature:plugin-host"))

    // M2 feature 拆分扩展（审计报告 P3-5，2026-09-01）：social/message/account 三模块。
    // app 壳保留聚合容器（PartyHub/ShowdownHub/Leaderboard）与 Settings 等壳级配置页。
    implementation(project(":feature:social"))
    implementation(project(":feature:message"))
    implementation(project(":feature:account"))

    // 通用 AI 助手（ADR-045 AD-7 对齐批 2026-10-24 · 欠账 B2）
    implementation(project(":feature:ai-assistant"))

    // Compose
    val composeBom = platform(libs.androidx.compose.bom)
    implementation(composeBom)
    implementation(libs.androidx.ui)
    implementation(libs.androidx.ui.graphics)
    implementation(libs.androidx.ui.tooling.preview)
    implementation(libs.androidx.material3)
    implementation(libs.androidx.material3.windowsizeclass)
    implementation(libs.androidx.material.icons.extended)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.navigation.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.core.ktx)

    // Image loading
    implementation(libs.coil.compose)

    // Networking
    implementation(libs.okhttp)
    implementation(libs.okhttp.logging)
    implementation(libs.retrofit)
    implementation(libs.retrofit.gson)

    // Coroutines
    implementation(libs.coroutines.android)

    // UniFFI (Rust core) — src/main/java/uniffi 下的生成绑定依赖 JNA
    implementation("net.java.dev.jna:jna:5.14.0@aar")

    // PaddlePredictor.jar for OCR
    implementation(files("libs/PaddlePredictor.jar"))

    // WorkManager (for merchant widget)
    implementation("androidx.work:work-runtime-ktx:2.9.1")

    // EncryptedSharedPreferences (token 加密存储)
    implementation("androidx.security:security-crypto:1.1.0-alpha06")

    // DataStore (用户偏好持久化)
    implementation("androidx.datastore:datastore-preferences:1.1.1")

    // ML Kit OCR (Chinese)
    implementation("com.google.mlkit:text-recognition-chinese:16.0.1")
    // QR 码生成（阵容码分享，ZXing core）
    implementation("com.google.zxing:core:3.5.3")

    // Hilt (依赖注入)
    implementation(libs.hilt.android)
    kapt(libs.hilt.compiler)
    implementation(libs.hilt.navigation.compose)

    debugImplementation(libs.androidx.ui.tooling)

    // Test
    testImplementation(libs.junit)
    testImplementation(libs.mockk)
    testImplementation(libs.coroutines.test)
    testImplementation(libs.androidx.core.testing)
    // JVM 单测需要**真** org.json（android.jar 存根在 returnDefaultValues 下恒返回
    // null/0 ⇒ JSON 解析类用例只能 skip 或假失败）。ADR-351 P3 Batch B：
    // PanelSnapshotCodes v2 解析器契约/缺证回退（D5-③）用例依赖它。
    testImplementation("org.json:json:20240303")

    // B3 走查框架：Compose UI Test（androidTest，黑盒启动 MainActivity 真实走查）。
    // ui-test-android 为显式 Android 变体，规避 multiplatform ui-test 在 Gradle 8.12
    // 下未解析到 android variant（ComposeTestRule/onAllNodes 等 unresolved）的问题。
    androidTestImplementation(composeBom)
    androidTestImplementation(libs.androidx.ui.test.android)
    androidTestImplementation(libs.androidx.ui.test.junit4)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.junit)
    androidTestImplementation(libs.androidx.espresso.core)
    debugImplementation(libs.androidx.ui.test.manifest)
}

// Hilt kapt 配置
kapt {
    correctErrorTypes = true
}
