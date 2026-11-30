package com.loyshowdown.spectate

import android.content.Intent
import android.net.VpnService
import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.loyshowdown.spectate.core.a11y.SpectateA11yService
import com.loyshowdown.spectate.core.capture.ProjectionCapture
import com.loyshowdown.spectate.core.capture.SlimCaptureService
import com.loyshowdown.spectate.core.harvest.HarvestAutoPilotScheduler
import com.loyshowdown.spectate.core.harvest.HarvestAutoPilotService
import com.loyshowdown.spectate.core.harvest.HarvestRunnerService
import com.loyshowdown.spectate.core.harvest.HarvestScheduler
import com.loyshowdown.spectate.core.net.SpectatePoolClient
import com.loyshowdown.spectate.core.net.SpectateSession
import com.loyshowdown.spectate.core.nav.SpectateNavEngine
import com.loyshowdown.spectate.core.net.SpectateServer
import com.loyshowdown.spectate.core.pool.PoolScheduler
import com.loyshowdown.spectate.core.upload.SpectateUploader
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 洛克观战监控 · 主界面（ADR-416 · 2026-11-26）。
 *
 * 三段式：
 * 1. **未登录**：平台账号登录（走 `/auth/login`，与主应用同一账号体系；管理端按账号区分设备）；
 * 2. **已登录**：我的号池列表（池名 + 条目数 + 观战中文数），一键开始/停止监控；
 * 3. **运行中**：引擎状态（当前认领的 uin / 当前步骤）+ 已完成局数 + 前置能力自检。
 *
 * 前置能力（缺一项就跑不起来，UI 显式提示而不是让脚本静默失败）：
 * - 无障碍服务（截屏/手势/节点写入）→ 一键跳系统设置；
 * - VPN 授权（采集）→ 首次 start 时由系统弹。
 *
 * ✅ L1-005（状态集中在可组合容器）、L1-019（能力缺失显式提示）
 */
class MainActivity : ComponentActivity() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var session: SpectateSession
    private lateinit var poolClient: SpectatePoolClient

    /** ADR-431：定时提醒与采集进度都靠通知；Android 13+ 需运行时授权。拒绝不阻塞采集。 */
    private val notifPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        session = SpectateSession(applicationContext)
        poolClient = SpectatePoolClient(session)
        // ADR-432：应用更新会清掉 AlarmManager 里的闹钟——每次打开 app 时按已存配置重挂
        if (HarvestAutoPilotScheduler.isEnabled(this)) {
            HarvestAutoPilotScheduler.scheduleNext(this)
        }
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
        setContent {
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    MonitorScreen()
                }
            }
        }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    /** 优先池：核心监控号池（先扫它，保证 ~2 分钟回头一次）。 */
    private val PREFERRED_POOL = "pool-test-1"

    @Composable
    private fun MonitorScreen() {
        var account by remember { mutableStateOf(session.accountName.orEmpty()) }
        var password by remember { mutableStateOf("") }
        var loggedIn by remember { mutableStateOf(session.isLoggedIn) }
        var busy by remember { mutableStateOf(false) }
        var status by remember { mutableStateOf("") }
        val pools = remember { mutableStateListOf<String>() }
        var a11yOn by remember { mutableStateOf(SpectateA11yService.isAvailable) }
        var captureOn by remember { mutableStateOf(SlimCaptureService.instance != null) }
        // API 29 及以下：无障碍 takeScreenshot 不存在，OCR 取帧只能靠投影 ⇒ 必须授权一次
        var projOn by remember { mutableStateOf(ProjectionCapture.isReady()) }
        val needProjection = android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.R

        // ADR-431：羁绊采集运行态（前台服务静态字段，1s 轮询同步）+ 定时提醒设置
        var harvestRunning by remember { mutableStateOf(HarvestRunnerService.running) }
        var harvestStatus by remember { mutableStateOf(HarvestRunnerService.status) }
        var harvestLast by remember { mutableStateOf(HarvestRunnerService.lastResult) }
        var schedOn by remember { mutableStateOf(HarvestScheduler.isEnabled(this@MainActivity)) }
        var schedHour by remember { mutableStateOf(HarvestScheduler.hour(this@MainActivity)) }
        var schedMinute by remember { mutableStateOf(HarvestScheduler.minute(this@MainActivity)) }

        // ADR-432：定时全自动（16:00 默认）
        var autoOn by remember { mutableStateOf(HarvestAutoPilotScheduler.isEnabled(this@MainActivity)) }
        var autoHour by remember { mutableStateOf(HarvestAutoPilotScheduler.hour(this@MainActivity)) }
        var autoMinute by remember { mutableStateOf(HarvestAutoPilotScheduler.minute(this@MainActivity)) }
        var autoRunning by remember { mutableStateOf(HarvestAutoPilotService.running) }
        var autoStatus by remember { mutableStateOf(HarvestAutoPilotService.status) }
        var autoLast by remember { mutableStateOf(HarvestAutoPilotService.lastResult) }
        // 无障碍/采集状态必须**轮询**：服务是异步连接的，组合期读一次会永久停在旧值
        //（2026-11-26 B 端实测：服务已连接但按钮仍显示「去开启无障碍」，点到就跳设置页）。
        androidx.compose.runtime.LaunchedEffect(Unit) {
            while (true) {
                a11yOn = SpectateA11yService.isAvailable
                captureOn = SlimCaptureService.instance != null
                projOn = ProjectionCapture.isReady()
                harvestRunning = HarvestRunnerService.running
                harvestStatus = HarvestRunnerService.status
                harvestLast = HarvestRunnerService.lastResult
                autoRunning = HarvestAutoPilotService.running
                autoStatus = HarvestAutoPilotService.status
                autoLast = HarvestAutoPilotService.lastResult
                delay(1_000)
            }
        }
        var engine by remember { mutableStateOf<SpectateNavEngine?>(null) }
        var engineState by remember { mutableStateOf("待机") }
        var rounds by remember { mutableStateOf(0) }
        var scanDesc by remember { mutableStateOf(session.scanDescending) }

        fun doLogout() {
            engine?.stop()
            engine = null
            engineState = "已停止"
            session.logout()
            loggedIn = false
            pools.clear()
            account = ""
            password = ""
            status = "已退出登录"
        }

        fun refreshPools() {
            busy = true
            scope.launch {
                val list = withContext(Dispatchers.IO) { poolClient.fetchPools() }
                pools.clear()
                list.forEach { p ->
                    val held = p.items.count { it.holderDeviceId != null }
                    pools.add("${p.name}（${p.items.size} 个 ID · ${held} 个观战中）")
                }
                status = if (list.isEmpty()) {
                    "没有可分发的号池（${poolClient.lastError ?: "请联系管理员分发"}）"
                } else {
                    "共 ${list.size} 个号池"
                }
                busy = false
            }
        }

        // ADR-431 D6：采集与观战监控共用一个 VPN 与一套手势注入，先停监控再起采集
        fun startHarvest() {
            if (!SpectateA11yService.isAvailable) {
                status = "请先开启无障碍"
                return
            }
            if (engine != null) {
                engine?.stop()
                engine = null
                engineState = "已停止（采集互斥）"
            }
            val consent = VpnService.prepare(this@MainActivity)
            if (consent != null) {
                startActivity(consent)
                status = "请先允许 VPN 授权，再点一次「启动采集」"
                return
            }
            if (SlimCaptureService.instance == null) {
                val cap = Intent(this@MainActivity, SlimCaptureService::class.java)
                    .setAction(SlimCaptureService.ACTION_START)
                    .putExtra(SlimCaptureService.EXTRA_TARGET_PACKAGE, SpectateNavEngine.GAME_PKG)
                if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
                    startForegroundService(cap)
                } else {
                    startService(cap)
                }
            }
            HarvestRunnerService.start(this@MainActivity)
            status = "采集中：请切到游戏，停在「羁绊排行 · 全服排行」页"
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("洛克观战监控", style = MaterialTheme.typography.headlineSmall)
            Text(
                "v${BuildConfig.VERSION_NAME} · 设备 ${session.deviceId.take(8)}",
                style = MaterialTheme.typography.bodySmall,
            )

            if (!loggedIn) {
                // 监控应用是独立轻量应用，不引入主应用 `:core:ui` 设计系统（隔离目标）；
                // 这里用 foundation 层自建薄输入框（非 M3 具名控件，符合 UI 基座闸口径）。
                SpectateField(
                    value = account,
                    onValueChange = { account = it },
                    label = "账号 / 邮箱",
                )
                SpectateField(
                    value = password,
                    onValueChange = { password = it },
                    label = "密码",
                    secret = true,
                )
                Button(
                    onClick = {
                        busy = true
                        scope.launch {
                            val ok = withContext(Dispatchers.IO) {
                                session.login(account.trim(), password)
                            }
                            busy = false
                            if (ok) {
                                loggedIn = true
                                status = "登录成功"
                                refreshPools()
                            } else {
                                status = "登录失败：${session.lastError ?: "未知"}"
                            }
                        }
                    },
                    enabled = !busy && account.isNotBlank() && password.isNotBlank(),
                ) { Text(if (busy) "登录中…" else "登录") }
            } else {
                Row(
                    verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        "账号：${session.accountName?.takeIf { it.isNotBlank() } ?: "（未记录名称，请重新登录）"}",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    // 多设备运维要换监控号（一台设备绑一个号）；不给切换入口就只能清数据。
                    // 用 foundation clickable 而非 M3 TextButton：本应用刻意不引设计系统（隔离目标）。
                    if (loggedIn) {
                        Text(
                            "退出登录",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier
                                .background(Color.Transparent)
                                .clickable(enabled = engine == null && !busy) { doLogout() },
                        )
                    }
                }

                // 多设备并行时一正一倒：同序会让后一台每轮都去抢同一批号（认领被拒）
                Row(
                    verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text("扫描顺序：", style = MaterialTheme.typography.bodySmall)
                    Text(
                        if (scanDesc) "倒序（大号→小号）" else "正序（小号→大号）",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.clickable(enabled = engine == null) {
                            scanDesc = !scanDesc
                            session.scanDescending = scanDesc
                        },
                    )
                }

                // 能力自检：缺什么都显式说出来（L1-019）
                Text(
                    "无障碍：${if (a11yOn) "已开启" else "未开启（必须开启才能导航）"}",
                    style = MaterialTheme.typography.bodySmall,
                )
                Text(
                    "采集：${if (captureOn) "运行中" else "未启动（点「授权采集」或开始监控时自动拉起）"}",
                    style = MaterialTheme.typography.bodySmall,
                )
                if (!a11yOn) {
                    Button(onClick = {
                        startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                    }) { Text("去开启无障碍") }
                }

                Button(
                    onClick = {
                        startActivity(
                            VpnConsentActivity.intent(applicationContext, SpectateNavEngine.GAME_PKG),
                        )
                    },
                ) { Text("授权采集（VPN）") }

                // 仅 API<30：无障碍拿不到截图，必须投影授权（否则 OCR 判据全链失明，
                // 表现为「卡在进入世界不动」——2026-11-26 B 端云机实测）
                if (needProjection) {
                    Button(
                        onClick = { startActivity(ProjectionConsentActivity.intent(applicationContext)) },
                    ) {
                        Text(if (projOn) "屏幕读取：已授权" else "授权屏幕读取（投影）")
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { refreshPools() }, enabled = !busy) { Text("刷新号池") }
                    Button(
                        onClick = {
                            engine?.stop()
                            engine = null
                            engineState = "已停止"
                        },
                        enabled = engine != null,
                    ) { Text("停止监控") }
                    Button(
                        onClick = {
                            val api = poolClient
                            val eng = SpectateNavEngine(
                                context = applicationContext,
                                scheduler = PoolScheduler(api, scanDesc, PREFERRED_POOL),
                                poolApi = api,
                                appVersion = BuildConfig.VERSION_NAME,
                                // ADR-418 批 3：结算即上传语料（/ledger-uploads 通道）+ 心跳期设备上报。
                                // token 用 provider 实时读，refresh 后无需重启引擎。
                                uploader = SpectateUploader(
                                    tokenProvider = { session.accessToken },
                                    baseUrl = SpectateServer.BASE_URL,
                                ),
                                accountIdProvider = { session.accountId },
                            )
                            engine = eng
                            eng.start()
                            engineState = "监控中"
                            // 状态轮询：把引擎 state 映射成人话（UI 只读，不参与判定）
                            scope.launch {
                                while (true) {
                                    delay(1_000)
                                    val e = engine ?: break
                                    engineState = when (val s = e.state) {
                                        is SpectateNavEngine.State.Idle -> "待机"
                                        is SpectateNavEngine.State.Waiting -> "等待：${s.reason}"
                                        is SpectateNavEngine.State.Error -> "错误：${s.reason}"
                                        is SpectateNavEngine.State.Working -> "观战 ${s.uin}（${s.step}）"
                                    }
                                    rounds = e.roundsDone
                                }
                            }
                        },
                        // 截图能力是硬前置：API<30 无投影会话时不许开跑（否则认领后会空转卡死）
                        enabled = engine == null && a11yOn && (!needProjection || projOn),
                    ) { Text(if (needProjection && !projOn) "先授权屏幕读取" else "开始监控") }
                }

                // ADR-431：羁绊排行榜采集（与主应用同一套口径，已迁入 spectate-core）
                HarvestCard(
                    loggedIn = loggedIn,
                    a11yOn = a11yOn,
                    captureOn = captureOn,
                    running = harvestRunning,
                    status = harvestStatus,
                    lastResult = harvestLast,
                    scheduled = schedOn,
                    hour = schedHour,
                    minute = schedMinute,
                    onStart = { startHarvest() },
                    onStop = { HarvestRunnerService.stop(applicationContext) },
                    onScheduleToggle = { on ->
                        if (on) {
                            HarvestScheduler.schedule(this@MainActivity, schedHour, schedMinute)
                        } else {
                            HarvestScheduler.cancel(this@MainActivity)
                        }
                        schedOn = on
                    },
                    onScheduleTime = { h, m ->
                        schedHour = h
                        schedMinute = m
                        if (schedOn) HarvestScheduler.schedule(this@MainActivity, h, m)
                    },
                )

                // ADR-432：定时全自动采集（常电常开 + 常驻大厅）
                AutoPilotCard(
                    enabled = autoOn,
                    hour = autoHour,
                    minute = autoMinute,
                    running = autoRunning,
                    status = autoStatus,
                    lastResult = autoLast,
                    onToggle = { on ->
                        if (on) {
                            HarvestAutoPilotScheduler.enable(this@MainActivity, autoHour, autoMinute)
                        } else {
                            HarvestAutoPilotScheduler.disable(this@MainActivity)
                            if (autoRunning) HarvestAutoPilotService.stop(this@MainActivity)
                        }
                        autoOn = on
                    },
                    onTime = { h, m ->
                        autoHour = h
                        autoMinute = m
                        if (autoOn) HarvestAutoPilotScheduler.enable(this@MainActivity, h, m)
                    },
                    onTestRun = { HarvestAutoPilotService.start(this@MainActivity) },
                )

                Text("状态：$engineState", style = MaterialTheme.typography.bodyMedium)
                Text("已完成：$rounds 局", style = MaterialTheme.typography.bodySmall)
                if (status.isNotEmpty()) {
                    Text(status, style = MaterialTheme.typography.bodySmall)
                }

                // 页面整体可滚动（ADR-432 加了自动采集卡）：池子列表改为普通列，避免嵌套惰性列表
                Column(modifier = Modifier.fillMaxWidth().padding(top = 8.dp)) {
                    pools.forEach { p ->
                        Text("· $p", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
    }
}

/**
 * 监控应用专用薄输入框（foundation `BasicTextField`）。
 *
 * 存在的理由：主应用 UI 基座（`LoyTextField`）在 `:core:ui`，而监控应用刻意不依赖主应用
 * （ADR-416 D1 隔离目标：独立包名/签名/进程）。此处只做「标签 + 输入区」最小实现，
 * 不引入设计令牌体系（运维工具，不是内容产品）。
 */
@Composable
private fun SpectateField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    secret: Boolean = false,
) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium)
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = TextStyle(
                color = MaterialTheme.colorScheme.onSurface,
                fontSize = MaterialTheme.typography.bodyLarge.fontSize,
            ),
            visualTransformation = if (secret) {
                PasswordVisualTransformation()
            } else {
                VisualTransformation.None
            },
            modifier = Modifier
                .fillMaxWidth()
                .background(
                    MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f),
                    RoundedCornerShape(8.dp),
                )
                .border(
                    1.dp,
                    MaterialTheme.colorScheme.outlineVariant,
                    RoundedCornerShape(8.dp),
                )
                .padding(horizontal = 12.dp, vertical = 12.dp),
        )
    }
}
