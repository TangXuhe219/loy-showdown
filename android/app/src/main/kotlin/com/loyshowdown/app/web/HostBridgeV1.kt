package com.loyshowdown.app.web

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.JavascriptInterface
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject

/**
 * Host Bridge v1 · Android 实现（ADR-385）。
 *
 * 契约真源：`desktop/web/packages/host-contract/src/index.ts`。
 * 本类只暴露 3 个 JS 入口（capabilities / invoke / invokeAsync），新增能力只加方法名，
 * 不新增注入对象。**方法白名单是安全边界**：禁止把任意反射/invoke 暴露给页面。
 *
 * 线程模型：`@JavascriptInterface` 由 WebView 的 JavaBridge 线程调用；
 * Toast / 剪贴板 / startActivity 等 UI 操作一律 post 到主线程。
 *
 * P0 只实现 6 个同步方法；`invokeAsync` 对未实现能力返回 `unsupported`（不静默丢弃）。
 *
 * ✅ 符合 L1-012（边界收口）/ L1-019（禁止静默）
 */
class HostBridgeV1(
    private val context: Context,
    private val appVersion: String,
    private val safeArea: () -> HostSafeArea,
    private val colorScheme: () -> String,
    private val apiBase: String?,
    private val bundledAssets: Boolean,
    private val assistantEnabled: Boolean,
    private val resolveAsync: (callbackId: String, envelopeJson: String) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun capabilities(): String = JSONObject().apply {
        put("schema", SCHEMA)
        put("platform", PLATFORM)
        put("appVersion", appVersion)
        put("methods", JSONArray(METHODS))
    }.toString()

    @JavascriptInterface
    fun invoke(method: String, paramsJson: String): String {
        val params = parseParams(paramsJson)
            ?: return err("bad_request", "params 不是合法 JSON 对象")
        return when (method) {
            "getHostInfo" -> ok(
                JSONObject().apply {
                    put("schema", SCHEMA)
                    put("platform", PLATFORM)
                    put("appVersion", appVersion)
                    put("bridgeVersion", BRIDGE_VERSION)
                    // v1 加法：WebView 的 prefers-color-scheme 可能恒为 light（宿主主题影响），
                    // 页面在 theme=system 时优先消费本字段。
                    put("colorScheme", colorScheme())
                    // v1 加法：壳从本地资源加载时，页面相对 /api 会落到虚拟 origin，
                    // 必须由宿主给出绝对基址；打包资源时跳过 Web 版本探针/SW。
                    if (!apiBase.isNullOrBlank()) put("apiBase", apiBase)
                    put("bundledAssets", bundledAssets)
                    // v1 加法：Android 壳暂未开放悬浮助手，Web UI 隐藏客户端助手入口/引流。
                    put("assistantEnabled", assistantEnabled)
                    // v1 加法（2026-11-27 用户拍板 B）：Android 壳在首页顶部渲染**原生**
                    // 悬浮助手开关/权限入口（离线可用，不依赖远程 web 版本）；
                    // 页面据此隐藏自己的助手行，避免重复（L1-019：能力缺失才降级到网页行）。
                    put("assistantRowNative", true)
                },
            )
            "getSafeArea" -> ok(
                JSONObject().apply {
                    val area = safeArea()
                    put("top", area.top)
                    put("right", area.right)
                    put("bottom", area.bottom)
                    put("left", area.left)
                },
            )
            "harvestStatus" -> ok(harvestStatusJson())
            "harvestSetEnabled" -> {
                val on = params.optBoolean("enabled", false)
                // 2026-11-24（对齐旧原生联动）：写/清「用户启停意图」位——VPN 服务
                // START_STICKY 重启守卫按意图决定是否复活（开启的复活，关掉的不复活）。
                com.loyshowdown.app.data.AssistantPowerStore.setEnabled(context, on)
                com.loyshowdown.feature.account.harvest.RankHarvestControl.setEnabled(context, on)
                if (on) {
                    // 2026-11-24 可观测性：1.5s 后校验采集服务是否真的起来，把结果写回
                    // dev_options.rank_start_result（About 面板显示）——防「开关开了但球没出来」无声失败。
                    main.postDelayed({
                        val running = com.loyshowdown.app.harvest.RankHarvestService.instance != null
                        val msg = if (running) "采集服务已启动（游戏内应出现采集球）" else
                            "采集服务未启动：请检查悬浮窗权限与无障碍，并重试（日志 LoyRankHarvest/RankHarvestCtl）"
                        context.applicationContext
                            .getSharedPreferences("dev_options", Context.MODE_PRIVATE)
                            .edit().putString("rank_start_result", msg).apply()
                    }, 1500)
                } else {
                    context.applicationContext
                        .getSharedPreferences("dev_options", Context.MODE_PRIVATE)
                        .edit().remove("rank_start_result").apply()
                }
                ok(harvestStatusJson())
            }
            "harvestSetUploadConfig" -> {
                com.loyshowdown.feature.account.harvest.RankHarvestControl.setUploadConfig(
                    context,
                    url = if (params.has("url")) params.optString("url") else null,
                    token = if (params.has("token")) params.optString("token") else null,
                    autoUpload = if (params.has("autoUpload")) params.optBoolean("autoUpload") else null,
                )
                ok(harvestStatusJson())
            }
            "harvestUploadLatest" -> ok(
                JSONObject().apply {
                    put(
                        "result",
                        com.loyshowdown.feature.account.harvest.RankHarvestControl
                            .uploadLatest(context),
                    )
                },
            )
            // 2026-11-24：采集 VPN 独立开关/授权（发布版悬浮助手 UI 硬禁用后，采集链需要
            // 自己的授权入口与状态面；授权走 HarvestVpnConsentActivity 显式用户流程）
            "harvestVpnSetEnabled" -> {
                val on = params.optBoolean("enabled", false)
                if (on) {
                    com.loyshowdown.app.data.AssistantPowerStore.setEnabled(context, true)
                    if (com.loyshowdown.app.data.VpnConsentStore.isGranted(context)) {
                        startHarvestVpnCapture()
                    } else {
                        launchHarvestVpnConsent()
                    }
                } else {
                    // 对齐旧原生联动（2026-11-24）：关 VPN = 意图位清空 + 采集球一并停止
                    //（球没有 VPN 即无法抓帧，留着只会「请先开启采集」空转）。
                    com.loyshowdown.app.data.AssistantPowerStore.setEnabled(context, false)
                    runCatching {
                        context.startService(
                            Intent().apply {
                                component = ComponentName(context.packageName, "com.loyshowdown.app.harvest.RankHarvestService")
                                action = "com.loyshowdown.app.harvest.DISARM"
                            },
                        )
                    }
                    runCatching {
                        context.stopService(
                            Intent().apply {
                                component = ComponentName(context.packageName, "com.loyshowdown.app.harvest.RankHarvestService")
                            },
                        )
                    }
                    runCatching {
                        context.startService(
                            Intent().apply {
                                component = ComponentName(context.packageName, CAPTURE_SERVICE_CLASS)
                                action = CAPTURE_ACTION_STOP
                            },
                        )
                    }
                }
                ok(harvestStatusJson())
            }
            "harvestVpnConsent" -> {
                launchHarvestVpnConsent()
                ok(harvestStatusJson())
            }
            // 2026-11-24：采集链权限检查（对齐旧原生 preflight：悬浮窗 / 无障碍 / VPN）
            "harvestPermissions" -> ok(
                JSONObject().apply {
                    put("overlay", android.provider.Settings.canDrawOverlays(context))
                    put("accessibility", isAccessibilityServiceEnabled())
                    put("vpnConsent", com.loyshowdown.app.data.VpnConsentStore.isGranted(context))
                },
            )
            "harvestOpenPermissionSettings" -> {
                val target = params.optString("target", "")
                main.post {
                    runCatching {
                        val intent = when (target) {
                            "overlay" -> Intent(
                                android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                                Uri.parse("package:${context.packageName}"),
                            )
                            else -> Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS)
                        }
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        context.startActivity(intent)
                    }
                }
                ok(JSONObject().put("result", "started"))
            }
            // ── 2026-11-25（ADR-385 §6.8 永久原生边界补口）：悬浮助手原生球启停 ──
            //
            // 为什么要有这两个方法：悬浮助手是**永久原生边界**（悬浮窗/无障碍/VPN 链路），
            // Web 壳只是开关入口（ADR-385 §6.8「禁止以统一为由 WebView 化」）。
            // 此前壳层把 `assistantEnabled` 硬编码 false，等于把整条原生链路从发布版切断
            // （用户 2026-11-25 报「内部账号也完全不可用」）。现改为：能力恒在，
            // **谁能用由账号门禁决定**——门禁 = `CapabilityGate`（服务端 entitlement +
            // 7 天离线缓存，fail-closed），与 `FloatingBallController.start` 内置闸同源。
            "assistantStatus" -> ok(assistantStatusJson())
            "assistantSetEnabled" -> {
                val on = params.optBoolean("enabled", false)
                val (accepted, message) = setAssistantEnabledNative(on)
                if (!accepted) err("denied", message ?: "denied")
                else ok(JSONObject().put("running", on))
            }
            // ── 2026-11-25（ADR-406 根治批）：WebView 登录态回写原生 ──
            //
            // 为什么必须有：ADR-385 薄壳后登录在 WebView 里发生，原生 AuthRepository
            // 不知情 ⇒ sessionFlow 恒 null ⇒ BetaEntitlementManager.observeSession
            // 从不触发 refresh() ⇒ CapabilityGate 永远 fail-closed（实机：admin 账号
            // 也被判「无内测资格」）。本方法把 web 登录态写回原生，让既有
            // observeSession → refresh() → CapabilityGate 链路自然生效（不绕闸）。
            "authSync" -> {
                val signedOut = params.optBoolean("signedOut", false)
                if (signedOut) {
                    authRepository().logout()
                    ok(JSONObject().put("synced", true).put("signedOut", true))
                } else {
                    val repo = authRepository()
                    val access = params.optString("accessToken").takeIf { it.isNotEmpty() }
                    val refresh = params.optString("refreshToken").takeIf { it.isNotEmpty() }
                    val sessionJson = params.optString("session").takeIf { it.isNotEmpty() }
                    // 两种模式（ADR-406 token 轮换互踩修复）：
                    // ① 带 session ⇒ 全量写入（登录/恢复会话）；
                    // ② 只有 token ⇒ 只更新 token 不动会话快照（web 拦截器刷新后回写，
                    //    否则原生下次刷新拿旧 refresh_token 被拒 ⇒ 清会话连带清门禁）。
                    val okSync = if (sessionJson != null) {
                        repo.acceptExternalSession(access, refresh, sessionJson)
                    } else {
                        repo.updateExternalTokens(access, refresh)
                    }
                    if (okSync) {
                        ok(JSONObject().put("synced", true))
                    } else {
                        err("bad_request", "会话回写被拒（token/session 缺失或毒快照）")
                    }
                }
            }
            "boxPushGet" -> ok(boxPushJson())
            "boxPushSet" -> {
                val current = com.loyshowdown.app.service.BoxPushSettings.load(context)
                val next = com.loyshowdown.app.service.BoxPushSettings.Config(
                    enabled = params.optBoolean("enabled", current.enabled),
                    baseUrl = params.optString("baseUrl", current.baseUrl),
                    // token 为空 = 保持已存 token（页面不回显明文，避免泄露到 DOM）
                    token = params.optString("token", "").ifBlank { current.token },
                )
                com.loyshowdown.app.service.BoxPushSettings.save(context, next)
                ok(boxPushJson())
            }
            "boxPushPairStart" -> {
                val baseUrl = params.optString("baseUrl", "").trim()
                if (baseUrl.isBlank()) {
                    err("bad_request", "缺少盒子地址")
                } else {
                    runCatching { boxPushPairStart(baseUrl) }
                        .fold(
                            onSuccess = { token -> ok(JSONObject().put("pairingToken", token)) },
                            onFailure = { error -> err("failed", error.message ?: "请求配对失败") },
                        )
                }
            }
            "boxPushPairConfirm" -> {
                val baseUrl = params.optString("baseUrl", "").trim()
                val pairingToken = params.optString("pairingToken", "").trim()
                val confirmCode = params.optString("confirmCode", "").trim()
                if (baseUrl.isBlank() || pairingToken.isBlank() || confirmCode.length != 6) {
                    err("bad_request", "地址 / pairingToken / 6 位确认码不完整")
                } else {
                    runCatching { boxPushPairConfirm(baseUrl, pairingToken, confirmCode) }
                        .fold(
                            onSuccess = { key ->
                                com.loyshowdown.app.service.BoxPushSettings.save(
                                    context,
                                    com.loyshowdown.app.service.BoxPushSettings.Config(
                                        enabled = true,
                                        baseUrl = baseUrl,
                                        token = key,
                                    ),
                                )
                                ok(boxPushJson())
                            },
                            onFailure = { error -> err("failed", error.message ?: "配对失败") },
                        )
                }
            }
            "openExternal" -> openExternal(params)
            "copyText" -> copyText(params)
            "shareText" -> shareText(params)
            "toast" -> toast(params)
            else -> err("unsupported", "未实现的宿主方法：$method")
        }
    }

    @JavascriptInterface
    fun invokeAsync(method: String, paramsJson: String, callbackId: String) {
        // P0 尚无异步能力（相机/文件选择/安全存储随 P1 启用）。
        // 必须回调，否则页面侧要等满超时才降级。
        val envelope = err("unsupported", "异步方法尚未实现：$method")
        main.post { resolveAsync(callbackId, envelope) }
    }

    // ── 第二屏（盒子）推送配置（ADR-426 D3.5）──────────────────────────────

    /**
     * 推送配置面。**不回 token 明文**：页面只需知道「配没配」，明文留在原生
     * SharedPreferences（避免进入 DOM / 被 XSS 读走）。
     */
    private fun boxPushJson(): JSONObject {
        val cfg = com.loyshowdown.app.service.BoxPushSettings.load(context)
        return JSONObject().apply {
            put("enabled", cfg.enabled)
            put("baseUrl", cfg.baseUrl)
            put("hasToken", cfg.token.isNotBlank())
        }
    }

    /** 极简 POST（LAN 直连盒子，3s 超时）；非 2xx 抛错由调用方转成显式错误。 */
    private fun boxPushHttp(url: String, body: String): String {
        val conn = java.net.URL(url).openConnection() as java.net.HttpURLConnection
        conn.requestMethod = "POST"
        conn.connectTimeout = 3000
        conn.readTimeout = 3000
        conn.setRequestProperty("Content-Type", "application/json")
        conn.doOutput = true
        conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        val code = conn.responseCode
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
        conn.disconnect()
        if (code !in 200..299) throw IllegalStateException("HTTP " + code + " " + text.take(120))
        return text
    }

    private fun boxPushPairStart(baseUrl: String): String {
        val url = com.loyshowdown.app.service.BoxPushSettings.normalize(baseUrl) + "/v1/pairing/request"
        val text = boxPushHttp(url, "{}")
        val token = JSONObject(text).optString("pairing_token")
        check(token.isNotBlank()) { "盒子响应缺少 pairing_token" }
        return token
    }

    private fun boxPushPairConfirm(baseUrl: String, pairingToken: String, confirmCode: String): String {
        val url = com.loyshowdown.app.service.BoxPushSettings.normalize(baseUrl) + "/v1/pairing/exchange"
        val payload = JSONObject()
            .put("pairing_token", pairingToken)
            .put("confirm_code", confirmCode)
            .put("client_platform", "android")
            .toString()
        val text = boxPushHttp(url, payload)
        val key = JSONObject(text).optString("access_key")
        check(key.isNotBlank()) { "盒子响应缺少 access_key" }
        return key
    }

    /** 羁绊排行采集状态（web About 页渲染用；token 只回布尔，不回明文）。 */
    private fun harvestStatusJson(): JSONObject {
        val st = com.loyshowdown.feature.account.harvest.RankHarvestControl.status(context)
        return JSONObject().apply {
            put("enabled", st.enabled)
            put("uploadUrl", st.uploadUrl)
            put("uploadTokenConfigured", st.uploadTokenConfigured)
            put("autoUpload", st.autoUpload)
            put("lastUploadResult", st.lastUploadResult)
            put("configReady", st.configReady)
            // 2026-11-24：VPN 采集状态面（独立开关 + 授权状态；运行与否看服务实例）
            // 2026-11-25：补系统侧真值（`vpnSystemUp`）——实例没了但接口还在时，
            // 采集页也要能如实显示「VPN 仍连接」，与首页 assistantStatus 同口径。
            put("vpnRunning", com.loyshowdown.app.capture.ProtocolCaptureVpnService.instance != null)
            put(
                "vpnSystemUp",
                com.loyshowdown.app.capture.ProtocolCaptureProbe.ownVpnUp(context),
            )
            put("vpnConsentGranted", com.loyshowdown.app.data.VpnConsentStore.isGranted(context))
            // 2026-11-24：采集服务启动结果（1.5s 存活校验写回；空=未尝试/已关闭）
            put(
                "startResult",
                context.getSharedPreferences("dev_options", Context.MODE_PRIVATE)
                    .getString("rank_start_result", "") ?: "",
            )
        }
    }

    /**
     * 悬浮助手状态（2026-11-25）：账号资格 + 运行态 + 启停意图。
     *
     * 门禁口径：`capabilityAllowed` 取 `CapabilityGate.isAllowed()`（服务端 entitlement +
     * 7 天离线缓存，**fail-closed**：未确认 = false）——与 `FloatingBallController.start`
     * 内置闸同源，页面据此决定开关可交互性，但不得替代原生闸（改包可绕过 UI 绕不过服务端）。
     */
    /**
     * 原生侧启停悬浮助手（2026-11-27 · 用户拍板 B：首页原生卡与桥共用**同一实现**）。
     *
     * 返回 `(是否受理, 失败原因)`；真正 start/stop 仍 post 到主线程。
     * 门禁口径与页面/`FloatingBallController.start` 同源（CapabilityGate fail-closed）。
     */
    fun setAssistantEnabledNative(on: Boolean): Pair<Boolean, String?> {
        val controller = floatingBallController()
        if (on) {
            if (!com.loyshowdown.app.data.CapabilityGate.isAllowed()) {
                return false to context.getString(
                    com.loyshowdown.app.R.string.assistant_notification_beta_body,
                )
            }
            com.loyshowdown.app.data.AssistantPowerStore.setEnabled(context, true)
            main.post {
                // 先起协议采集，再起悬浮球（2026-11-25 实机「有球没 VPN」的修法）。
                //
                // 2026-11-27 实机首验（模拟器·首次使用）：vpnConsent=false 时直接
                // ProtocolCaptureProbe.start ⇒ establish() 返回 null ⇒ 采集失败且**无人发起
                // 授权**（本链路与权限清单里都只有提示文案）⇒ 首次使用者死锁在
                // 「悬浮球已开，协议采集未启动」。修：未授权先走显式授权活动（同一 Activity
                // 授权成功后自起采集服务），已授权才直接 start（VpnConsentStore 口径：
                // 授权必须走显式用户流程，禁止后台静默调 prepare）。
                if (com.loyshowdown.app.data.VpnConsentStore.isGranted(context)) {
                    runCatching { com.loyshowdown.app.capture.ProtocolCaptureProbe.start(context) }
                } else {
                    launchHarvestVpnConsent()
                }
                runCatching { controller.start(context) }
            }
            return true to null
        }
        // 关 = 意图位清空 + 悬浮球停止 + 协议采集一并收敛（防球没了 VPN 还在）。
        com.loyshowdown.app.data.AssistantPowerStore.setEnabled(context, false)
        main.post {
            runCatching { controller.stop(context) }
            runCatching { controller.stopProtocolCapture(context) }
        }
        return true to null
    }

    fun assistantStatusJson(): JSONObject = JSONObject().apply {
        put("capabilityAllowed", com.loyshowdown.app.data.CapabilityGate.isAllowed())
        put("running", floatingBallController().isRunning(context))
        put("powerIntent", com.loyshowdown.app.data.AssistantPowerStore.isEnabled(context))
        // 2026-11-25 实机「有球没 VPN」：状态面必须带上采集侧，否则页面分不清
        // 「球开了但没抓帧」与「全好了」。vpnRunning = 采集服务实例在跑；
        // vpnConsent = 用户已授权 VPN（establish() 曾成功且未撤销）。
        //
        // 2026-11-25 二次报障「球关了但状态栏 VPN 钥匙还在」⇒ 运行中判据改为**并集**：
        // 实例还在 **或** 系统侧仍有本应用的 VPN 网络（系统真值，见 ownVpnUp）。
        // 只看实例会把「服务销毁了、接口被别人/内核持有」显示成已关闭（L1-019 禁止假在线）。
        val instanceAlive = com.loyshowdown.app.capture.ProtocolCaptureVpnService.instance != null
        val systemUp = com.loyshowdown.app.capture.ProtocolCaptureProbe.ownVpnUp(context)
        put("vpnInstanceAlive", instanceAlive)
        put("vpnSystemUp", systemUp)
        put("vpnRunning", instanceAlive || systemUp)
        // 关闭后审计（2s/6s/12s 三拍）最近一轮结论：页面与反馈截图可直接取证。
        put("vpnAudit", com.loyshowdown.app.capture.ProtocolCaptureProbe.lastVpnAudit)
        put("vpnConsent", com.loyshowdown.app.data.VpnConsentStore.isGranted(context))
        // 权限三件套（悬浮窗/无障碍/VPN）——卡片据此提示缺哪项并给去开启入口
        //（对齐旧原生 FloatingAssistantCard 的 gate.ready 语义）。
        put(
            "permissions",
            JSONObject().apply {
                put(
                    "overlay",
                    android.provider.Settings.canDrawOverlays(context),
                )
                put("accessibility", floatingBallController().isAccessibilityCaptureAvailable())
                put("vpnConsent", com.loyshowdown.app.data.VpnConsentStore.isGranted(context))
            },
        )
    }

    /**
     * 悬浮球服务控制器（Hilt `SingletonComponent` EntryPoint）。
     *
     * 取用纪律同 [com.loyshowdown.app.di.FloatingBallEntryPoint]：必须
     * `EntryPointAccessors.fromApplication`（误用 fromActivity 会 ClassCastException）。
     */
    private fun floatingBallController(): com.loyshowdown.feature.battleui.contract.FloatingBallController =
        dagger.hilt.android.EntryPointAccessors
            .fromApplication(context, com.loyshowdown.app.di.FloatingBallEntryPoint::class.java)
            .controller()

    /**
     * 原生鉴权仓库（WebView 登录态回写落点，ADR-406）。
     *
     * 取用纪律同上：`EntryPointAccessors.fromApplication` + [com.loyshowdown.app.ActivityEntryPoint]。
     */
    private fun authRepository(): com.loyshowdown.core.data.repository.AuthRepository =
        dagger.hilt.android.EntryPointAccessors
            .fromApplication(context, com.loyshowdown.app.ActivityEntryPoint::class.java)
            .authRepository()

    /** 起采集 VPN（目标游戏包；与 RankHarvestControl.start 同口径，供独立 VPN 开关使用）。 */
    private fun startHarvestVpnCapture() {
        val intent = Intent().apply {
            component = ComponentName(context.packageName, CAPTURE_SERVICE_CLASS)
            action = CAPTURE_ACTION_START
            putExtra(CAPTURE_EXTRA_TARGET, CAPTURE_TARGET_GAME)
        }
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }
    }

    /** 拉起采集 VPN 授权活动（透明对话框；VpnConsentStore 口径：授权必须走显式用户流程）。 */
    private fun launchHarvestVpnConsent() {
        main.post {
            runCatching {
                context.startActivity(
                    Intent().apply {
                        component = ComponentName(
                            context.packageName,
                            "com.loyshowdown.app.capture.HarvestVpnConsentActivity",
                        )
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    },
                )
            }
        }
    }

    /** 无障碍采集服务是否已在系统设置里开启（不依赖实例存活，供权限检查行显示）。 */
    private fun isAccessibilityServiceEnabled(): Boolean {
        val expected = ComponentName(
            context.packageName,
            "com.loyshowdown.app.overlay.AccessibilityCaptureService",
        )
        val enabled = android.provider.Settings.Secure.getString(
            context.contentResolver,
            android.provider.Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
        ) ?: return false
        return enabled.split(':').any { ComponentName.unflattenFromString(it) == expected }
    }

    private fun openExternal(params: JSONObject): String {
        val url = params.optString("url", "")
        if (url.isEmpty() || url.length > MAX_URL) return err("bad_request", "url 为空或过长")
        val uri = Uri.parse(url)
        val scheme = uri.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return err("bad_request", "仅允许 http/https")
        if (uri.host.isNullOrBlank()) return err("bad_request", "url 缺少 host")
        main.post {
            try {
                context.startActivity(
                    Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            } catch (e: Exception) {
                Log.w(TAG, "openExternal 失败：$url", e)
            }
        }
        return ok(JSONObject().put("opened", true))
    }

    private fun copyText(params: JSONObject): String {
        val text = params.optString("text", "")
        if (text.isEmpty() || text.length > MAX_TEXT) return err("bad_request", "text 为空或过长")
        main.post {
            val manager = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            manager.setPrimaryClip(ClipData.newPlainText("Loy Showdown", text))
        }
        return ok(JSONObject().put("copied", true))
    }

    private fun shareText(params: JSONObject): String {
        val text = params.optString("text", "")
        if (text.isEmpty() || text.length > MAX_TEXT) return err("bad_request", "text 为空或过长")
        val title = params.optString("title", "").takeIf { it.isNotBlank() }
        main.post {
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, text)
                if (title != null) putExtra(Intent.EXTRA_TITLE, title)
            }
            val chooser = Intent.createChooser(send, title ?: "分享")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try {
                context.startActivity(chooser)
            } catch (e: Exception) {
                Log.w(TAG, "shareText 失败", e)
            }
        }
        // 只表示「系统分享面板已拉起」，不代表用户完成分享（契约语义见 README）。
        return ok(JSONObject().put("shared", true))
    }

    private fun toast(params: JSONObject): String {
        val text = params.optString("text", "")
        if (text.isEmpty() || text.length > MAX_TEXT) return err("bad_request", "text 为空或过长")
        main.post { Toast.makeText(context, text, Toast.LENGTH_SHORT).show() }
        return ok(JSONObject().put("shown", true))
    }

    private fun parseParams(raw: String): JSONObject? {
        if (raw.isBlank()) return JSONObject()
        return try {
            JSONObject(raw)
        } catch (_: Exception) {
            null
        }
    }

    private fun ok(data: JSONObject): String =
        JSONObject().put("ok", true).put("data", data).toString()

    private fun err(code: String, message: String): String = JSONObject().put("ok", false).put(
        "error",
        JSONObject().put("code", code).put("message", message),
    ).toString()

    companion object {
        const val SCHEMA = "loy_host/v1"
        const val PLATFORM = "android"
        const val BRIDGE_VERSION = 1
        private const val TAG = "HostBridgeV1"
        private const val MAX_TEXT = 100_000
        private const val MAX_URL = 2_048
        private val METHODS = listOf(
            // ADR-385 §6.8：采集控制面从原生 About 页收敛到 Host Bridge（web 页调用）
            "harvestStatus",
            "harvestSetEnabled",
            "harvestSetUploadConfig",
            "harvestUploadLatest",
            // 2026-11-24：采集 VPN 独立开关 / 授权（发布版悬浮助手 UI 禁用后的补链）
            "harvestVpnSetEnabled",
            "harvestVpnConsent",
            // 2026-11-24：采集链权限检查（悬浮窗 / 无障碍 / VPN 授权状态与设置入口）
            "harvestPermissions",
            "harvestOpenPermissionSettings",
            // 2026-11-25（ADR-385 §6.8 永久原生边界补口）：悬浮助手原生球启停
            //（账号门禁 = CapabilityGate fail-closed；能力恒在，资格决定能否用）。
            "assistantStatus",
            "assistantSetEnabled",
            // 2026-11-25（ADR-406 根治批）：WebView 登录态回写原生 AuthRepository
            //（sessionFlow 触发 BetaEntitlementManager.refresh ⇒ CapabilityGate 生效）。
            "authSync",
            // 2026-11-29（ADR-426 D3.5/D3.6）：第二屏（盒子）推送配置 + 配对。
            // 推送执行在原生采集服务（BoxPush），这里只暴露配置面与配对（token 不落 Web）。
            "boxPushGet",
            "boxPushSet",
            "boxPushPairStart",
            "boxPushPairConfirm",
            "getHostInfo",
            "openExternal",
            "copyText",
            "shareText",
            "toast",
            "getSafeArea",
        )
        private const val CAPTURE_SERVICE_CLASS = "com.loyshowdown.app.capture.ProtocolCaptureVpnService"
        private const val CAPTURE_ACTION_START = "com.loyshowdown.app.capture.START"
        private const val CAPTURE_ACTION_STOP = "com.loyshowdown.app.capture.STOP"
        private const val CAPTURE_EXTRA_TARGET = "target_package"
        private const val CAPTURE_TARGET_GAME = "com.tencent.nrc"
    }
}

/** 系统栏安全区（px）。由 Activity 在 insets 回调里维护，桥只读。 */
data class HostSafeArea(
    val top: Int = 0,
    val right: Int = 0,
    val bottom: Int = 0,
    val left: Int = 0,
)
