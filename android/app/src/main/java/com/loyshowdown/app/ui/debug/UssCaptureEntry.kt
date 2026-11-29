package com.loyshowdown.app.ui.debug

// ═════════════════════════════════════════════════════════════════════
//  USS 页面内采集入口（debug-only 工具）
//
//  背景：DebugUiSnapshotOverlay 悬浮 FAB 在部分设备/Compose 版本下
//  不渲染（2026-08-20 排查确认），故提供页面内方案 —— AppBar 图标按钮
//  + AlertDialog 采集面板，确保入口始终可见。
//
//  使用：在 Screen 的 TopAppBar actions 中加：
//      actions = { UssCaptureAction(screenName = "settings", navController = navController) }
//  - BuildConfig.DEBUG 门控（release 被 minify 剔除）
//  - screenName：快照名（建议与 Flutter 端页面名一致，比较器按名配对）
//  - navController：传入时显示「自动采集全部路由」按钮（遍历 AUTO_ROUTES）
//
//  实际实现效果（v1）：
//  - 按钮：相机图标，点击弹出 AlertDialog
//  - 面板：快照名输入（预填 screenName）→「采集当前页」→「自动采集全部路由」
//  - 采集复用 UiSnapshotCapture（语义树 → USS JSON → filesDir/ui_snapshots/）
//  - 自动采集：遍历 AUTO_ROUTES，逐路由导航 → delay(1200ms) 等渲染 → 采集
//
//  合规声明：✅ L1-012（debug 工具独立于业务 UI）、L2-014（debug-only）
// ═════════════════════════════════════════════════════════════════════

import android.content.Context
import android.util.Log
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Screenshot
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsOwner
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.ViewCompat
import androidx.navigation.NavHostController
import com.loyshowdown.app.BuildConfig
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.loyshowdown.core.ui.theme.Tokens

private const val TAG = "UssEntry"

/**
 * AppBar actions 中的 USS 采集按钮（debug 模式显示）。
 *
 * @param screenName 快照名（建议与 Flutter 端页面名一致）
 * @param navController 传入时面板额外提供「自动采集全部路由」
 */
@Composable
internal fun UssCaptureAction(
    screenName: String,
    navController: NavHostController? = null,
    modifier: Modifier = Modifier,
) {
    // release 构建 BuildConfig.DEBUG=false 为编译期常量，此分支被 minify 剔除。
    if (!BuildConfig.DEBUG) return

    var dialogVisible by remember { mutableStateOf(false) }

    // 状态栏高度（dp）：坐标基准对齐用（见 UiSnapshotCapture.capture 的
    // statusBarHeightDp 说明）。必须在主窗口 composable（UssCaptureAction）中
    // 取值——AlertDialog 是独立 window，在其内部取 insets 会得到 0。
    // 说明（2026-08-20 实测修正）：WindowInsets.statusBars.getBottom 在
    // 部分环境返回 0，改用 ViewCompat 的 rootWindowInsets.systemWindowInsetTop
    // 更可靠（edge-to-edge 下直接反映系统状态栏高度 px）。
    val density = LocalDensity.current.density
    val statusBarHeightDp = (ViewCompat.getRootWindowInsets(LocalView.current)?.systemWindowInsetTop ?: 0) / density

    IconButton(onClick = { dialogVisible = true }, modifier = modifier) {
        Icon(
            Icons.Outlined.Screenshot,
            contentDescription = "UI 快照（USS）",
        )
    }

    if (dialogVisible) {
        UssCaptureDialog(
            screenName = screenName,
            navController = navController,
            semanticsOwner = mainWindowSemanticsOwner(),
            statusBarHeightDp = statusBarHeightDp,
            onDismiss = { dialogVisible = false },
        )
    }
}

/**
 * 获取「主窗口」的语义树 owner。
 *
 * 必须在主 composable 树（如 TopAppBar actions）中调用——AlertDialog 是独立
 * window，在其 composable 内取 LocalView 会拿到 Dialog 窗口的语义树（只含
 * Dialog 内容，采集不到页面）。此处随按钮所在 composable 求值，即主窗口。
 */
@Composable
private fun mainWindowSemanticsOwner(): SemanticsOwner? {
    val view = LocalView.current
    return remember(view) {
        try {
            view.javaClass.getMethod("getSemanticsOwner").invoke(view) as? SemanticsOwner
        } catch (_: Exception) {
            null
        }
    }
}

/**
 * USS 采集面板（AlertDialog 形式，避免悬浮覆盖层在某些环境不渲染的问题）。
 */
@Composable
private fun UssCaptureDialog(
    screenName: String,
    navController: NavHostController?,
    semanticsOwner: SemanticsOwner?,
    statusBarHeightDp: Float,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val density = LocalDensity.current.density

    var name by remember { mutableStateOf(screenName) }
    var result by remember { mutableStateOf<String?>(null) }

    // 防止输入框自动聚焦弹出键盘：Dialog 打开时把焦点抢到 Dialog 容器本身，
    // 避免键盘导致 Dialog 位置漂移（2026-08-20 实测键盘弹出会顶起 Dialog）。
    val dialogFocusRequester = remember { FocusRequester() }
    LaunchedEffect(Unit) { dialogFocusRequester.requestFocus() }

    AlertDialog(
        modifier = Modifier.focusRequester(dialogFocusRequester),
        onDismissRequest = onDismiss,
        title = { Text("UI 快照（USS）", fontWeight = FontWeight.SemiBold) },
        text = {
            Column {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text("快照名") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))

                // 采集当前页。
                Button(
                    onClick = {
                        result = "采集中…"
                        result = try {
                            val path = UiSnapshotCapture.capture(
                                semanticsOwner = semanticsOwner,
                                density = density,
                                screenName = name.trim().ifEmpty { screenName },
                                context = context,
                                statusBarHeightDp = statusBarHeightDp,
                            )
                            "已保存: $path"
                        } catch (e: Exception) {
                            Log.e(TAG, "采集失败", e)
                            "失败: ${e.message}"
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("采集当前页") }

                // 自动采集全部路由（debug 工具，遍历无参路由逐个采集）。
                if (navController != null) {
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    OutlinedButton(
                        onClick = {
                            val owner = semanticsOwner
                            if (owner == null) {
                                result = "语义树不可用"
                                return@OutlinedButton
                            }
                            // 自动采集协程必须用「独立 scope」，不能用 rememberCoroutineScope：
                            // 导航会销毁当前页面（如 showdown → tools 时 ShowdownHubScreen 从
                            // NavHost 移除），UssCaptureAction/Dialog composable 随之销毁，其
                            // scope 被取消导致自动采集中断（2026-08-20 实测卡在 tools 不动）。
                            // 独立 scope 不绑定组合生命周期，导航切换后协程继续跑完全部路由。
                            // 注意：debug-only 工具，scope 不显式 cancel（采集完成后自然结束）。
                            val autoScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
                            autoScope.launch {
                                result = "自动采集开始（共 ${AUTO_ROUTES.size} 路由）…"
                                val lines = mutableListOf<String>()
                                for (route in AUTO_ROUTES) {
                                    navController.navigate(route) {
                                        popUpTo(navController.graph.startDestinationId) {
                                            saveState = true
                                        }
                                        launchSingleTop = true
                                        restoreState = true
                                    }
                                    // 等待路由渲染稳定（真实延时，协程可挂起）。
                                    delay(1200)
                                    try {
                                        val path = UiSnapshotCapture.capture(
                                            semanticsOwner = owner,
                                            density = density,
                                            screenName = route.replace("/", "_"),
                                            context = context,
                                            statusBarHeightDp = statusBarHeightDp,
                                        )
                                        lines.add("✓ $route")
                                    } catch (e: Exception) {
                                        Log.e(TAG, "自动采集失败: $route", e)
                                        lines.add("✗ $route: ${e.message}")
                                    }
                                }
                                lines.add("自动采集完成")
                                result = lines.joinToString("\n")
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("自动采集全部路由") }
                }

                if (result != null) {
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    Text(
                        result!!,
                        fontSize = Tokens.Text.CaptionSize,
                        maxLines = 12,
                        overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                    )
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text("关闭") }
        },
    )
}
