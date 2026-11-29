plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.hilt)
    alias(libs.plugins.kotlin.kapt)
}

android {
    namespace = "com.loyshowdown.core.data"
    compileSdk = 35

    defaultConfig {
        minSdk = 26
        // P1-14 实测：BattleTeamSpecBuilder / BattleHistoryRepository 设备级往返测试
        //（真实种子库 + 真实 SharedPreferences 落库→重读→字段比对，10.4 反向链路）。
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        encoding = "UTF-8"
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    // ServerConfig.BASE_URL 依赖 DEBUG 标志（debug → 本机 Rust 服务端 LAN IP）。
    // 库模块消费自身 BuildConfig 判定构建类型，与 app 的 debug/release 变体对齐。
    buildFeatures {
        buildConfig = true
    }
}

dependencies {
    // 数据契约：Retrofit 注解 + Gson 序列化（@SerializedName / JsonObject）
    implementation(libs.retrofit)
    implementation(libs.gson)

    // 网络：OkHttp 客户端（AuthRepository 等经 OkHttpClient 构造注入）
    implementation(libs.okhttp)

    // 协程：仓库内 withContext(Dispatchers.IO) / StateFlow 数据流
    implementation(libs.coroutines.android)

    // Lifecycle：TempLineupViewModel（@HiltViewModel : ViewModel）下沉至本模块（ADR-009 Track F）。
    // libs.versions.toml 无 androidx-lifecycle-viewmodel 别名，故 viewmodel-ktx 用 raw 字符串；
    // lifecycle-viewmodel-compose 别名已存在，一并引入（viewModelScope / StateFlow 消费）。
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.7")

    // EncryptedSharedPreferences（token 加密存储，AuthRepository）
    implementation("androidx.security:security-crypto:1.1.0-alpha06")

    // DataStore（用户偏好持久化，SettingsDataStore 下沉本模块，2026-09-01 P3-5）
    implementation("androidx.datastore:datastore-preferences:1.1.1")

    // Hilt DI：仓库 @Inject 构造 + @ApplicationContext Context 注入
    implementation(libs.hilt.android)
    kapt(libs.hilt.compiler)

    // UniFFI (Rust core) 生成绑定（uniffi/ 包随本模块分发）依赖 JNA；
    // .so 由 :app 的 jniLibs 打包，运行期经 LoyShowdownApp.loadLibrary 加载。
    implementation("net.java.dev.jna:jna:5.14.0@aar")

    // 依赖方向：:core:data → :core:common（单向）。:core:data 不含任何 UI / 平台 IO。
    implementation(project(":core:common"))

    // 单元测试（模型/编解码纯逻辑，L2-004 核心逻辑可独立单测）
    testImplementation(libs.junit)
    // Retrofit 接口契约回归闸（RetrofitApiContractTest）：@Body 通配符型参数的
    // 校验发生在 Retrofit 方法解析期，需要与 app 层同款 Gson converter 才能建实例。
    testImplementation(libs.retrofit.gson)

    // 设备级测试（P1-14：TeamSpec 快照构建 + 对局记录落库→重读往返实测）
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.junit)
    androidTestImplementation(libs.junit)
    androidTestImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.8.1")
}

kapt {
    correctErrorTypes = true
}
