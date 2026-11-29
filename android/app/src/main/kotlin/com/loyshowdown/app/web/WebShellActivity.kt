package com.loyshowdown.app.web

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.compose.ui.graphics.toArgb
import com.loyshowdown.app.BuildConfig
import com.loyshowdown.app.R
import com.loyshowdown.app.service.LanguageManager
import com.loyshowdown.core.ui.theme.Tokens
import java.util.Locale

/**
 * P0 共享 UI 薄壳（ADR-385）。
 *
 * 职责只有四件事：
 * 1. 用系统 WebView 承载 `web-app`（默认远程加载已部署站点，保证与 Web/Windows 同源同版本）；
 * 2. 注入 Host Bridge v1（[HostBridgeV1]），并记录能力探针结果；
 * 3. 处理外壳级交互：返回键、外部链接、文件选择、安全区/键盘 inset、错误重试；
 * 4. 可量化的启动/首屏日志（`WebShell` tag），供 P0 判据留证。
 *
 * **不做**：悬浮窗、采集、权限、引擎会话——这些永久原生（ADR-385 D2），
 * 主 App 的对应服务不受本 Activity 影响。
 *
 * 加载策略：P0 走远程 `https://loyshowdown.com/app`，原因是 web-app 的 API 为绝对路径 `/api`、
 * wasm 走 `public/wasm`、Service Worker 已注册——远程加载零改造即可验证整条链路。
 * 正式包是否改内置资源（离线/商店审核）在 P1 定，届时只需把 targetUrl 换成
 * `WebViewAssetLoader` 的 https 虚拟源并注入 API base。
 */
class WebShellActivity : ComponentActivity() {

    private lateinit var webView: WebView
    private lateinit var progressBar: ProgressBar
    private lateinit var errorView: LinearLayout
    private lateinit var rootView: FrameLayout

    /** 宿主桥（首页原生行与 JS 桥共用同一实例/同一实现，2026-11-27）。 */
    private lateinit var hostBridge: HostBridgeV1

    /** 首页「悬浮助手」原生行（仅首页可见；离线可用）。 */
    private lateinit var assistantBar: AssistantHomeBar

    /** 壳内打包资源（`assets/web/` 目录）。远程预览/调试 URL 不走它。 */
    private val bundledAssets by lazy { BundledAssetLoader(assets) }

    /** 无 EXTRA_URL / EXTRA_PATH ⇒ 主界面 = 打包资源；带 extra ⇒ 远程预览/试点。 */
    private val bundledMode: Boolean
        get() = intent?.getStringExtra(EXTRA_URL).isNullOrEmpty() &&
            intent?.getStringExtra(EXTRA_PATH).isNullOrEmpty()

    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null

    /** 由 insets 回调维护；桥在 JavaBridge 线程读取，故 @Volatile。 */
    @Volatile
    private var safeArea = HostSafeArea()

    /** 系统深浅色（宿主视角）；桥与壳 chrome 都消费它。 */
    @Volatile
    private var isSystemDark = false

    private var loadStartedAt = 0L
    private var createdElapsed = 0L

    private val fileChooser = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        fileChooserCallback?.onReceiveValue(uri?.let { arrayOf(it) })
        fileChooserCallback = null
    }

    // 非 MainActivity 的页面同样跟随应用语言（与 AssistantVpnToggleActivity 一致）。
    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(LanguageManager.wrapContext(newBase))
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        createdElapsed = SystemClock.elapsedRealtime()
        val appVersion = runCatching {
            packageManager.getPackageInfo(packageName, 0).versionName
        }.getOrNull() ?: "unknown"

        // Android 15（targetSdk 35）强制 edge-to-edge；显式关闭 decorFits 并由 insets 统一加 padding，
        // 保证 26~35 行为一致，也避免网页内容钻到状态栏/导航栏下面。
        WindowCompat.setDecorFitsSystemWindows(window, false)

        val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
        isSystemDark = night
        // 壳底色取设计令牌（生成物 Tokens.kt），避免首帧白闪与状态栏图标对比度错位。
        val shellBackground = shellBackgroundFor(night)
        window.setBackgroundDrawable(ColorDrawable(shellBackground))

        val root = FrameLayout(this).apply { setBackgroundColor(shellBackground) }
        rootView = root
        webView = buildWebView(appVersion, shellBackground)
        progressBar = buildProgressBar()
        errorView = buildErrorView()
        // 首页原生助手卡（2026-11-27 用户拍板 B）：与 WebView 上下排布（不覆盖内容），
        // 仅首页可见；离线可用，不随打包/远程 web 版本漂移。
        // 2026-11-27 二次反馈「顶部通栏太突兀」⇒ 卡片化（AssistantHomeBar 内部圆角/描边），
        // 这里补卡片外边距与页面内容对齐；无资格时整卡由 refresh 置 GONE。
        assistantBar = AssistantHomeBar(this, hostBridge, night).apply {
            visibility = View.GONE
            onPermissions = { showAssistantPermissions() }
        }
        val content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        content.addView(
            assistantBar,
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                val d = resources.displayMetrics.density
                setMargins((16 * d + 0.5f).toInt(), (10 * d + 0.5f).toInt(), (16 * d + 0.5f).toInt(), (4 * d + 0.5f).toInt())
            },
        )
        content.addView(
            webView,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f),
        )
        root.addView(
            content,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )
        root.addView(progressBar)
        root.addView(errorView)
        setContentView(root)

        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            // 桥只暴露"系统栏"安全区；键盘高度属于瞬态，不写进契约。
            safeArea = HostSafeArea(bars.top, bars.right, bars.bottom, bars.left)
            insets
        }

        applySystemBarIcons(isSystemDark)

        // 外壳返回键：先在网页内回退，回到底再退出 Activity。
        onBackPressedDispatcher.addCallback(this) {
            if (webView.canGoBack()) webView.goBack() else finish()
        }

        loadStartUrl()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun buildWebView(appVersion: String, backgroundColor: Int): WebView = WebView(this).apply {
        layoutParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        )
        setBackgroundColor(backgroundColor)
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)

        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_DEFAULT
            defaultTextEncodingName = "UTF-8"
            // 安全：页面不需要直接读本地/内容 URI；文件选择由 WebChromeClient 走系统选择器。
            allowFileAccess = false
            allowContentAccess = false
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            // 壳内保持 app 手感，禁用捏合缩放（移动适配问题不允许靠缩放掩盖）。
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            // 2026-11-24 视口钉死（用户实机报「tab 跑到顶部」）：WebView 默认
            // useWideViewPort=false 会忽略页面 viewport meta，首帧按 980px 宽布局 ⇒
            // matchMedia(min-width:840) 命中，桌面顶栏被渲染到手机上（随后重排成 400px 时
            // 媒体查询 change 事件可能已错过，状态卡死）。显式开启后严格按
            // `<meta viewport width=device-width>` 布局（400 CSS px ⇒ 底部 tab）。
            useWideViewPort = true
            loadWithOverviewMode = true
            // 便于 Web 侧识别壳（桥不可用时也有兜底信号）。
            userAgentString = "${this.userAgentString} LoyShell/$appVersion"
        }

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)

        hostBridge = HostBridgeV1(
            context = applicationContext,
            appVersion = appVersion,
            safeArea = { safeArea },
            colorScheme = { if (isSystemDark) "dark" else "light" },
            apiBase = if (bundledMode) API_BASE else null,
            bundledAssets = bundledMode,
            // 2026-11-25：语义收窄为**平台能力存在性**（不再是「当前账号能否用」）。
            // Android 有原生悬浮球链路（ADR-385 §6.8 永久原生边界）⇒ 恒 true；
            // 账号门禁改由 `assistantStatus.capabilityAllowed` 决定（CapabilityGate fail-closed，
            // 服务端 entitlement + 7 天离线缓存）。此前硬编码 false 把整条原生链路从
            // 发布版切断，内部账号也用不了（用户 2026-11-25 报障）。
            assistantEnabled = true,
            resolveAsync = { callbackId, envelope ->
                post {
                    evaluateJavascript(
                        "window.__LOY_HOST_RESOLVE__&&window.__LOY_HOST_RESOLVE__(" +
                            jsString(callbackId) + "," + jsString(envelope) + ")",
                        null,
                    )
                }
            },
        )
        addJavascriptInterface(hostBridge, HOST_OBJECT)

        // ADR-406 根治批 · token 轮换互踩修复：原生刷新后把新 token 推回 WebView。
        // 服务端 refresh_token 轮换（用一次作废旧值）——原生刷新拿走新 token 后，web 手上的
        // 旧 token 立刻失效、下次刷新被拒 ⇒ clearSession ⇒ 原生会话/门禁被连带清空
        //（实机 2026-11-25 03:47:26 精确复现）。推送后两边持同一份，互不作废。
        // 反向（web 刷新 → 推回原生）走 HostBridgeV1.authSync 的 token-only 模式。
        runCatching {
            dagger.hilt.android.EntryPointAccessors
                .fromApplication(applicationContext, com.loyshowdown.app.ActivityEntryPoint::class.java)
                .authRepository()
                .onTokensRefreshed = { access, refresh ->
                val accessJs = jsString(access)
                val refreshJs = if (refresh.isNullOrBlank()) "null" else jsString(refresh)
                post {
                    if (::webView.isInitialized) {
                        webView.evaluateJavascript(
                            "window.__LOY_HOST_AUTH_TOKENS__&&window.__LOY_HOST_AUTH_TOKENS__" +
                                "($accessJs,$refreshJs);",
                            null,
                        )
                    }
                }
            }
        }

        webViewClient = object : WebViewClient() {
            /** 打包资源：`https://appassets.androidplatform.net/app/…` → APK `assets/web/…`。 */
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? = bundledAssets.load(request.url)

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest,
            ): Boolean = handleUrl(request.url)

            /** SPA（history.pushState）不会重载页面，但会走这里 ⇒ 用它切换原生行可见性。 */
            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                updateAssistantBar(url)
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                progressBar.visibility = View.VISIBLE
                Log.i(TAG, "onPageStarted url=$url")
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                progressBar.visibility = View.GONE
                updateAssistantBar(url)
                val elapsed = if (loadStartedAt > 0) {
                    SystemClock.elapsedRealtime() - loadStartedAt
                } else {
                    -1
                }
                val sinceCreate = if (createdElapsed > 0) {
                    SystemClock.elapsedRealtime() - createdElapsed
                } else {
                    -1
                }
                Log.i(TAG, "onPageFinished url=$url elapsedMs=$elapsed sinceCreateMs=$sinceCreate")
                view?.evaluateJavascript(PROBE_JS) { result ->
                    Log.i(TAG, "hostProbe=$result")
                }
                view?.evaluateJavascript(PAINT_PROBE_JS) { result ->
                    Log.i(TAG, "paintProbe=$result")
                }
                // onPageFinished 时 paint entries 往往还没写入；1.2s 后再取一次拿 FCP。
                view?.postDelayed({
                    view.evaluateJavascript(PAINT_PROBE_JS) { result ->
                        Log.i(TAG, "paintProbeLate=$result")
                    }
                }, 1_200)
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?,
            ) {
                if (request?.isForMainFrame != true) return
                val desc = error?.description?.toString().orEmpty()
                Log.w(TAG, "onReceivedError code=${error?.errorCode} desc=$desc url=${request.url}")
                showError()
            }
        }

        webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                progressBar.progress = newProgress
                if (newProgress >= 100) progressBar.visibility = View.GONE
            }

            override fun onShowFileChooser(
                webView: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?,
            ): Boolean {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = callback
                return try {
                    fileChooser.launch("*/*")
                    true
                } catch (e: Exception) {
                    Log.w(TAG, "文件选择器拉起失败", e)
                    fileChooserCallback = null
                    false
                }
            }

            override fun onPermissionRequest(request: PermissionRequest?) {
                // P0 不允许网页直接拿相机/麦克风；需要时走 Host Bridge 的 scanImage（P1）。
                request?.deny()
            }

            override fun onConsoleMessage(message: ConsoleMessage?): Boolean {
                if (message != null) {
                    Log.d(
                        CONSOLE_TAG,
                        "${message.message()} @${message.sourceId()}:${message.lineNumber()}",
                    )
                }
                return true
            }
        }
    }

    private fun buildProgressBar(): ProgressBar =
        ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = false
            max = 100
            visibility = View.GONE
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(3),
                Gravity.TOP,
            )
        }

    private fun buildErrorView(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER
        visibility = View.GONE
        setPadding(dp(24), dp(24), dp(24), dp(24))
        addView(
            TextView(this@WebShellActivity).apply {
                text = getString(R.string.web_shell_error_title)
                textSize = 16f
                gravity = Gravity.CENTER
            },
        )
        addView(
            Button(this@WebShellActivity).apply {
                text = getString(R.string.web_shell_error_retry)
                setOnClickListener {
                    errorView.visibility = View.GONE
                    loadStartUrl()
                }
            },
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { topMargin = dp(12) },
        )
    }

    private fun showError() {
        progressBar.visibility = View.GONE
        errorView.visibility = View.VISIBLE
        webView.visibility = View.INVISIBLE
    }

    private fun reloadVisible() {
        errorView.visibility = View.GONE
        webView.visibility = View.VISIBLE
    }

    private fun loadStartUrl() {
        reloadVisible()
        loadStartedAt = SystemClock.elapsedRealtime()
        webView.loadUrl(targetUrl())
    }

    /**
     * 只允许站内导航留在 WebView；其它 http/https 交系统浏览器，深链映射到 Web 路由。
     * 这条规则同时是桥的安全边界：外部页面永远不会与 `__LOY_HOST__` 同处一个 document。
     */
    private fun handleUrl(uri: Uri): Boolean {
        val scheme = uri.scheme?.lowercase(Locale.ROOT).orEmpty()
        if (scheme == "http" || scheme == "https") {
            // 本站 + 壳内打包 origin 都留在 WebView；其余交系统浏览器（桥的 origin 边界）。
            if (isSiteHost(uri.host) || uri.host == BundledAssetLoader.HOST) return false
            openExternal(uri)
            return true
        }
        if (scheme == "loyshowdown") {
            // 壳主界面：深链直接映射到 Web 路由（不再进旧 native UI）。
            val base = if (bundledMode) BundledAssetLoader.BASE_URL else "$SITE_BASE/"
            webView.loadUrl(base.trimEnd('/') + webPathFor(uri))
            return true
        }
        openExternal(uri)
        return true
    }

    /** 站内深链 → Web 路由（article/builds 已覆盖；未知落首页）。 */
    private fun webPathFor(uri: Uri): String {
        val segments = uri.pathSegments
        return when {
            segments.size >= 2 && segments[0] == "article" ->
                "/articles/${Uri.encode(segments[1])}"
            segments.size >= 2 && segments[0] == "builds" ->
                "/builds/${Uri.encode(segments[1])}"
            else -> "/"
        }
    }

    private fun isSiteHost(host: String?): Boolean {
        if (host.isNullOrBlank()) return false
        val normalized = host.lowercase(Locale.ROOT)
        return normalized == SITE_HOST || normalized.endsWith(".$SITE_HOST")
    }

    private fun openExternal(uri: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) {
            Log.w(TAG, "无应用可打开：$uri")
        }
    }

    /** 首页（`/app` 或 `/app/`）才显示原生助手行；其它路由隐藏，WebView 占满。 */
    private fun isHomeUrl(url: String?): Boolean {
        val path = url?.let { runCatching { Uri.parse(it).path }.getOrNull() } ?: return false
        val rel = path.removePrefix("/app")
        return rel.isEmpty() || rel == "/"
    }

    private fun updateAssistantBar(url: String?) {
        if (!::assistantBar.isInitialized) return
        if (isHomeUrl(url)) {
            // 可见性由 refresh 决定（无内测资格 ⇒ GONE，不占首屏）；此处不再无条件 VISIBLE。
            assistantBar.refresh()
        } else {
            assistantBar.visibility = View.GONE
        }
    }

    /**
     * 原生权限清单（离线可用，不依赖 web 权限页）：
     * 悬浮窗 / 无障碍直接跳系统设置；VPN 授权由开启时的系统对话框处理（无独立页面）。
     */
    private fun showAssistantPermissions() {
        val perms = runCatching {
            hostBridge.assistantStatusJson().optJSONObject("permissions")
        }.getOrNull()
        val overlay = perms?.optBoolean("overlay", false) ?: false
        val accessibility = perms?.optBoolean("accessibility", false) ?: false
        val vpn = perms?.optBoolean("vpnConsent", false) ?: false
        val mark = { ok: Boolean -> if (ok) "  ✓" else "" }
        val labels = arrayOf(
            getString(R.string.assistant_home_perm_overlay) + mark(overlay),
            getString(R.string.assistant_home_perm_accessibility) + mark(accessibility),
            getString(R.string.assistant_home_perm_vpn) + mark(vpn),
        )
        android.app.AlertDialog.Builder(this)
            .setTitle(R.string.assistant_home_perm_title)
            .setItems(labels) { _, which ->
                when (which) {
                    0 -> runCatching {
                        startActivity(
                            Intent(
                                android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                                Uri.parse("package:$packageName"),
                            ),
                        )
                    }
                    1 -> runCatching {
                        startActivity(Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS))
                    }
                    else -> if (vpn) {
                        // 已授权：说明为什么这里没有开关（授权弹窗只在开启流程出现）。
                        android.widget.Toast.makeText(
                            this,
                            R.string.assistant_home_perm_vpn_hint,
                            android.widget.Toast.LENGTH_SHORT,
                        ).show()
                    } else {
                        // 2026-11-27 实机首验：未授权时以前只弹说明 ⇒ 首次使用者无法授权
                        // （开关链路也无人发起 prepare）。改：点此项直接走显式授权活动，
                        // 授权成功后该 Activity 自起采集服务（VpnConsentStore 口径）。
                        runCatching {
                            startActivity(
                                Intent().setClassName(
                                    packageName,
                                    "com.loyshowdown.app.capture.HarvestVpnConsentActivity",
                                ),
                            )
                        }
                    }
                }
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    override fun onResume() {
        super.onResume()
        if (::webView.isInitialized) webView.onResume()
        // 从系统设置返回后状态可能已变（权限/开关）⇒ 原生助手行回读一次。
        if (::assistantBar.isInitialized) {
            assistantBar.refresh()
        }
        // 2026-11-28 真机：覆盖安装后 MIUI 重置「悬浮窗」授权 ⇒ 旧意图位仍=开但服务起不来
        // （卡片显示「已开启 · 服务未运行」），用户不手动关开一次就以为功能坏了。
        // 回前台时按意图位幂等重试一次（10s 节流；权限仍缺时启动会失败但状态文案如实）。
        maybeRecoverAssistant()
    }

    /** 意图=开但服务未运行 ⇒ 幂等重试启动（见 [onResume] 注释）。 */
    private fun maybeRecoverAssistant() {
        val now = System.currentTimeMillis()
        if (now - lastAssistantRecoverAt < 10_000L) return
        val status = runCatching { hostBridge.assistantStatusJson() }.getOrNull() ?: return
        if (!status.optBoolean("capabilityAllowed", false)) return
        if (!status.optBoolean("powerIntent", false)) return
        if (status.optBoolean("running", false)) return
        lastAssistantRecoverAt = now
        android.util.Log.i(
            "LoyFloating",
            "助手自愈：意图=开但服务未运行 ⇒ 幂等重试启动（权限不足会失败并如实显示）",
        )
        runCatching { hostBridge.setAssistantEnabledNative(true) }
        if (::assistantBar.isInitialized) {
            assistantBar.postDelayed({ assistantBar.refresh() }, 1_500)
        }
    }

    /** 自愈节流时间戳（10s）。 */
    private var lastAssistantRecoverAt = 0L

    private fun targetUrl(): String {
        // 预览/调试用：支持本站 https 绝对 URL（如 https://loyshowdown.com/web/preview/）。
        val explicit = intent?.getStringExtra(EXTRA_URL)?.trim().orEmpty()
        if (explicit.isNotEmpty() && isTrustedUrl(explicit)) return explicit
        // 打包资源 + 站内路由（深链/公开入口）。
        val bundledPath = intent?.getStringExtra(EXTRA_BUNDLED_PATH)?.trim().orEmpty()
        if (bundledPath.startsWith("/") && !bundledPath.contains("..")) {
            return BundledAssetLoader.BASE_URL.trimEnd('/') + bundledPath
        }
        val raw = intent?.getStringExtra(EXTRA_PATH)?.trim().orEmpty()
        // 带 EXTRA_PATH = 远程试点页；无 extra = 主界面加载 APK 内打包资源。
        if (raw.startsWith("/") && !raw.contains("..")) return SITE_BASE + raw
        return BundledAssetLoader.BASE_URL
    }

    /** 只接受本站 https 绝对 URL：避免外部页面进入壳后拿到 `__LOY_HOST__`。 */
    private fun isTrustedUrl(value: String): Boolean = try {
        val uri = Uri.parse(value)
        uri.scheme == "https" && isSiteHost(uri.host)
    } catch (_: Exception) {
        false
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun shellBackgroundFor(dark: Boolean): Int =
        if (dark) Tokens.ColorsDark.Background.toArgb() else Tokens.Colors.Background.toArgb()

    private fun applySystemBarIcons(dark: Boolean) {
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    /**
     * 系统深浅色变化（Activity 声明了 configChanges=uiMode，不会重建）。
     *
     * 两件事：
     * 1. 壳 chrome（窗口/根布局/WebView 底色/状态栏图标）跟随；
     * 2. 把宿主视角的 colorScheme 推给页面 —— WebView 的 `prefers-color-scheme`
     *    受宿主主题影响可能恒为 light，页面 theme=system 时必须消费宿主值。
     */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val dark = (newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
        if (dark == isSystemDark) return
        isSystemDark = dark

        val background = shellBackgroundFor(dark)
        window.setBackgroundDrawable(ColorDrawable(background))
        if (::rootView.isInitialized) rootView.setBackgroundColor(background)
        if (::webView.isInitialized) {
            webView.setBackgroundColor(background)
            val scheme = if (dark) "dark" else "light"
            webView.evaluateJavascript(
                "window.__LOY_HOST_COLOR_SCHEME__='$scheme';" +
                    "window.dispatchEvent(new CustomEvent('loy:color-scheme'," +
                    "{detail:'$scheme'}));",
                null,
            )
        }
        applySystemBarIcons(dark)
        Log.i(TAG, "onConfigurationChanged colorScheme=${schemeOrLight(dark)}")
    }

    private fun schemeOrLight(dark: Boolean): String = if (dark) "dark" else "light"

    override fun onPause() {
        if (::webView.isInitialized) webView.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        fileChooserCallback?.onReceiveValue(null)
        fileChooserCallback = null
        if (::webView.isInitialized) {
            (webView.parent as? ViewGroup)?.removeView(webView)
            webView.removeJavascriptInterface(HOST_OBJECT)
            webView.stopLoading()
            webView.clearHistory()
            webView.destroy()
        }
        super.onDestroy()
    }

    companion object {
        private const val TAG = "WebShell"
        private const val CONSOLE_TAG = "WebShellConsole"
        private const val SITE_BASE = "https://loyshowdown.com/app"
        private const val SITE_HOST = "loyshowdown.com"
        /** 打包资源模式下 Web 的 API 绝对基址（含 /api）。 */
        private const val API_BASE = "https://loyshowdown.com/api"
        private const val HOST_OBJECT = "__LOY_HOST__"

        /** 站内路由（以 "/" 开头）；默认打开 Web 首页。 */
        const val EXTRA_PATH = "com.loyshowdown.app.extra.WEB_SHELL_PATH"

        /** 本站 https 绝对 URL（预览/调试；优先级高于 EXTRA_PATH）。 */
        const val EXTRA_URL = "com.loyshowdown.app.extra.WEB_SHELL_URL"

        /** 打包资源 + 站内路由（深链/公开入口；优先级次于 EXTRA_URL）。 */
        const val EXTRA_BUNDLED_PATH = "com.loyshowdown.app.extra.WEB_SHELL_BUNDLED_PATH"

        private const val PROBE_JS =
            "(function(){try{var h=window.__LOY_HOST__;if(!h)return 'NO_HOST';" +
                "var c=JSON.parse(h.capabilities());" +
                "return h.invoke('getHostInfo','{}')+'|'+c.methods.join(',');" +
                "}catch(e){return 'ERR:'+(e&&e.message||e);}})()"

        /**
         * 首屏度量探针：paint entries 的 startTime 相对 navigationStart（time origin），
         * 比 onPageFinished 更接近「用户看到内容」的时点。SPA 的 FCP 只代表壳渲染成功，
         * 数据到齐后的有效首屏仍需业务 marker（P1 后续）。
         */
        private const val PAINT_PROBE_JS =
            "(function(){try{var p=performance.getEntriesByType('paint')||[];" +
                "var paints=p.map(function(e){return e.name+':'+Math.round(e.startTime)});" +
                "var n=(performance.getEntriesByType('navigation')||[])[0];" +
                "return JSON.stringify({paint:paints," +
                "domContentLoaded:n?Math.round(n.domContentLoadedEventEnd):0," +
                "load:n?Math.round(n.loadEventEnd):0});" +
                "}catch(e){return 'ERR:'+(e&&e.message||e);}})()"

        fun createIntent(context: Context, path: String): Intent =
            Intent(context, WebShellActivity::class.java).putExtra(EXTRA_PATH, path)

        /** 本站 https 绝对 URL（预览/调试）。 */
        fun createUrlIntent(context: Context, url: String): Intent =
            Intent(context, WebShellActivity::class.java).putExtra(EXTRA_URL, url)

        /** 打包资源 + 站内路由（发布版深链/公开入口）。 */
        fun createBundledIntent(context: Context, path: String): Intent =
            Intent(context, WebShellActivity::class.java).putExtra(EXTRA_BUNDLED_PATH, path)
    }
}

/** JS 字符串字面量转义（用于 evaluateJavascript 回传异步结果）。 */
private fun jsString(value: String): String {
    val escaped = value
        .replace("\\", "\\\\")
        .replace("'", "\\'")
        .replace("\n", "\\n")
        .replace("\r", "\\r")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    return "'$escaped'"
}
