package com.loyshowdown.app.ui.debug

import com.loyshowdown.core.ui.theme.Tokens

// ═════════════════════════════════════════════════════════════════════
//  UI 快照采集器（USS，Android 端 · debug-only 工具）
//
//  依据：temp_references/docs/Android_Flutter_UI对比格式规范.md（§5.2/§7）
//  输出：符合 packages/design-tokens/ui-spec.schema.json 的 USS JSON
//
//  当前实现效果（v2）：
//  - 入口：DebugUiSnapshotOverlay 悬浮按钮（右下角）→ 内联命名面板 →
//    确认后采集「当前屏幕」写入 <filesDir>/ui_snapshots/{name}.uss.json
//  - 采集算法：遍历 Compose 语义树（SemanticsOwner.unmergedRootSemanticsNode，
//    Compose 1.6+ 公开 API）：
//    * 几何：boundsInRoot（px）÷ density → dp；相对视口比例同步记录
//    * 角色：SemanticsProperties.Role 映射 + 属性探测（EditableText →
//      text_field、ScrollAxisRange → list、ProgressBarRangeInfo →
//      progress、Text → text、ContentDescription → icon）
//    * 状态：Disabled/Selected/Focused/ToggledState 直接映射
//    * 文本：SemanticsProperties.Text / EditableText
//  - v2 变更（2026-08-20）：合并树（rootSemanticsNode）会把可点击容器内
//    子节点合并为单节点（卡片退化为单 text），改用未合并树
//    （unmergedRootSemanticsNode）保留完整子节点结构，粒度与 Flutter 端对齐；
//    内部 container 节点按规范 §4.4 降级为 P2
//  - 限制（[TODO-visual]）：语义树不携带视觉属性（颜色/字体/边框/圆角），
//    背景等视觉字段 v1 置 null（null = 未采集，不参与差异判定，见规范 §4.3）；
//    完整视觉采集需反射内部 LayoutNode/Modifier（脆弱，后续评估）
//  - 接入：main 源集 + BuildConfig.DEBUG 门控（release 被 minify 剔除），
//    与 Flutter 端 kDebugMode 门控对齐
//
//  设计约束（L1-012）：仅 debug 构建生效，不修改任何业务 UI 逻辑。
// ═════════════════════════════════════════════════════════════════════

import android.content.Context
import android.util.Log
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Screenshot
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsConfiguration
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsOwner
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.ViewCompat
import com.loyshowdown.app.BuildConfig
import androidx.navigation.NavHostController
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.OffsetDateTime
import kotlin.math.roundToInt

private const val TAG = "UiSnapshot"
private const val OVERLAY_TAG = "ui_snapshot_overlay"

/// 自动采集遍历的路由清单（debug 工具专用，集中管理避免散落硬编码）。
/// 仅含无参路由；带参路由（详情页等）需真实数据，标记 [TODO-data] 后续补充。
/// internal：UssCaptureEntry.kt（页面内按钮方案）也复用此清单。
internal val AUTO_ROUTES = listOf(
    "showdown", "tools", "party", "profile",
    "battle", "pets", "teams", "damage", "settings", // B25 · ADR-238: advisor 死路由已删
    "speed_ranking", "transmission", "type_chart", "data_hub",
    "skills", "terms", "pet_builds", "plaza_lineup",
    "article_zone", "message_center",
    "leaderboard", "about",
    // ── 设置二级页（B5 2026-10-28 拆页批）：一级分组对应的六张二级页 ──
    "settings_account", "settings_appearance", "settings_battle",
    "settings_assistant", "settings_privacy", "settings_developer",
    // ── 批次 6c 扩充（2026-08-21）：消息/账户/编辑/杂项类无参路由 ──
    "chat_settings", "message_settings", "reply_mention", "official_messages",
    "anti_harassment", "proposal_submit", "my_proposals",
    "article_editor", "conversations", "contacts", "new_followers",
    "likes_received", "lineup_scan", "pet_version_adjustments",
    "debug_battle",
    "floating_battle_test", "pet_compare_select", "edit_profile",
    "battle_list", "feedback", "announcements",
    "support_author", "splash",
    // ── 批次 6e 扩充（2026-08-21）：带参详情页（固定真实参数，screenName 经 / → _）──
    "pets/f1bf332da2ec2cc3",        // PetDetail（迪莫 formUid）
    "skill/7000090",                // SkillDetail（背袭 skillId）
    "pet_data/f1bf332da2ec2cc3",    // PetDataDetail（迪莫 formUid）
    "article_detail/1",             // ArticleDetail（无数据 → error 兜底态）
    "plaza_lineup/team_mock_1",     // PlazaLineupDetail（无分享数据 → error 兜底态）
)

// ─────────────────────────────────────────────────────────────────────────
// 1. 悬浮入口（DebugUiSnapshotOverlay）
// ─────────────────────────────────────────────────────────────────────────

/**
 * 采集器悬浮入口：叠加在当前界面右下角，提供「命名 → 采集」面板。
 *
 * 实现说明：
 * - 整个覆盖层（按钮+面板）外层加 testTag = OVERLAY_TAG 语义标记，
 *   采集遍历时按此标记整体跳过，避免把自身采进快照。
 * - 快照名预填当前导航路由（如 pets → pets、pets/{petId} → pets_petId），
 *   用户可编辑（与 Flutter 端快照名约定一致，比较器按名配对）。
 * - 面板/结果内联展示（不依赖 Dialog），与 Flutter 端实现对称。
 */
@Composable
internal fun DebugUiSnapshotOverlay(
    screenName: String,
    navController: NavHostController? = null,
) {
    val context = LocalContext.current
    // 语义树获取方式（Compose 1.7）：无 LocalSemanticsOwner CompositionLocal，
    // 需经 AndroidComposeView.getSemanticsOwner() 公开方法获取。但编译期直接
    // 引用 AndroidComposeView 类型会导致 kapt（Hilt）读取 lint-api.jar 崩溃
    // （未声明的类型变量 T），故改用反射调用（debug-only，运行时开销可忽略）。
    val view = LocalView.current
    // 注意：remember 的 calculation lambda 非 composable，不能在其中读取
    // LocalView.current（@Composable getter），须在 composable 体内先取值。
    val semanticsOwner = remember(view) {
        try {
            view.javaClass.getMethod("getSemanticsOwner").invoke(view) as? SemanticsOwner
        } catch (_: Exception) {
            null
        }
    }
    val density = LocalDensity.current.density
    // 状态栏高度（dp）：坐标基准对齐用（见 UiSnapshotCapture.capture 的
    // statusBarHeightDp 说明）。overlay 位于主窗口内，insets 有效。
    // 说明（2026-08-20 实测修正）：WindowInsets.statusBars.getBottom 在
    // 部分环境返回 0，改用 ViewCompat 的 rootWindowInsets.systemWindowInsetTop
    // 更可靠（edge-to-edge 下直接反映系统状态栏高度 px）。
    val statusBarHeightDp = (ViewCompat.getRootWindowInsets(view)?.systemWindowInsetTop ?: 0) / density
    val scope = rememberCoroutineScope()
    var panelVisible by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf(screenName) }
    var result by remember { mutableStateOf<String?>(null) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            // 说明：Compose 1.7 无 Modifier.testTag() 扩展函数（已移除），
            // 需在 semantics{} 块内给 SemanticsPropertyReceiver.testTag 赋值。
            .semantics { testTag = OVERLAY_TAG },
    ) {
        FloatingActionButton(
            onClick = {
                panelVisible = !panelVisible
                if (panelVisible) {
                    name = screenName
                    result = null
                }
            },
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(Tokens.Spacing.Lg),
        ) {
            Icon(Icons.Outlined.Screenshot, contentDescription = "采集 UI 快照")
        }

        if (panelVisible) {
            Card(
                    elevation = CardDefaults.cardElevation(defaultElevation = Tokens.Card.Elevation),
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(Tokens.Spacing.Lg)
                    .width(264.dp),
            ) {
                Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                    Text("UI 快照（USS）", fontWeight = FontWeight.SemiBold, fontSize = Tokens.Text.TitleSmallSize)
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    OutlinedTextField(
                        value = name,
                        onValueChange = { name = it },
                        label = { Text("快照名") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                        Button(
                            onClick = {
                                val n = name.trim().ifEmpty { screenName }
                                result = "采集中…"
                                result = try {
                                    val path = UiSnapshotCapture.capture(
                                        semanticsOwner = semanticsOwner,
                                        density = density,
                                        screenName = n,
                                        context = context,
                                        statusBarHeightDp = statusBarHeightDp,
                                    )
                                    "已保存: $path"
                                } catch (e: Exception) {
                                    Log.e(TAG, "采集失败", e)
                                    "失败: ${e.message}"
                                }
                            },
                            modifier = Modifier.weight(1f),
                        ) { Text("采集") }
                        OutlinedButton(onClick = { panelVisible = false }) { Text("关闭") }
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
                    // 自动采集全部（debug 工具，遍历无参路由逐个采集）。
                    if (navController != null) {
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                        OutlinedButton(
                            onClick = {
                                val owner = semanticsOwner
                                if (owner == null) {
                                    result = "语义树不可用"
                                    return@OutlinedButton
                                }
                                scope.launch {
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
                                        // 带参详情页（含 "/"）为异步加载页（ViewModel 查询种子库），
                                        // 等待加长至 3.5s 保证核心数据就绪后再 dump，避免空态快照。
                                        delay(if (route.contains("/")) 3500 else 1200)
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
                }
            }
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────
// 2. 采集器（UiSnapshotCapture）
// ─────────────────────────────────────────────────────────────────────────

/**
 * 核心采集逻辑：把当前 Compose 语义树转换为 USS JSON 并落盘。
 */
internal object UiSnapshotCapture {

    /**
     * 采集当前屏幕并保存到 <filesDir>/ui_snapshots/{screenName}.uss.json。
     *
     * @param statusBarHeightDp 状态栏高度（dp）。Flutter 端批量采集在无状态栏的
     *   mock 视口（0,0 起）进行，Android 语义树 boundsInRoot 从窗口原点（含状态栏）
     *   计算，导致两端 y 坐标系统性偏移 ~45dp（2026-08-20 实测）。传入状态栏高度
     *   后所有节点坐标统一减去该偏移，使坐标系基准与 Flutter 对齐。
     * @return 保存的文件绝对路径
     * @throws IllegalStateException 语义树不可用等异常由调用方统一捕获展示
     */
    fun capture(
        semanticsOwner: SemanticsOwner?,
        density: Float,
        screenName: String,
        context: Context,
        statusBarHeightDp: Float = 0f,
    ): String {
        val owner = semanticsOwner ?: throw IllegalStateException("语义树不可用")
        // 使用「未合并语义树」（unmergedRootSemanticsNode，Compose 1.6+）：
        // 合并树（rootSemanticsNode）会把可点击容器（Card/clickable 等）内的
        // 子节点（Text/Image/Chip）合并为单个节点，导致与 Flutter RenderObject
        // 树（子节点独立）粒度失配（2026-08-20 实测 pets/skills/query 卡片退化为
        // 单 text）。未合并树保留完整子节点结构，粒度与 Flutter 端对齐；
        // 产生的内部 container 节点按规范 §4.4 降级为 P2（非真实差异）。
        val root = owner.unmergedRootSemanticsNode
        // 视口：语义树根节点尺寸即窗口物理像素尺寸。高度同步减去状态栏偏移：
        // Flutter 端 mock 视口（0,0 起）不含状态栏，保持 relative.y 比例基准一致。
        val viewportPx = Size(root.boundsInRoot.width, root.boundsInRoot.height)
        val contentHeightPx = (viewportPx.height - statusBarHeightDp * density).coerceAtLeast(0f)
        val viewportDp = Size(viewportPx.width / density, contentHeightPx / density)

        // 遍历根节点子树，得到顶层节点列表（根节点本身为容器，不产出）。
        val topNodes = mutableListOf<JSONObject>()
        root.children.forEach {
            topNodes.addAll(visit(it, density, viewportDp, statusBarHeightDp))
        }

        // 合成单一根节点：顶层恰为一个 page 节点则直接用，否则包一层 page。
        val rootJson = if (topNodes.size == 1 && topNodes[0].getString("role") == "page") {
            topNodes[0]
        } else {
            JSONObject().apply {
                put("id", 0)
                put("locator", JSONObject().apply {
                    put("key", JSONObject.NULL)
                    put("path", "")
                    put("nativePath", JSONObject.NULL)
                })
                put("role", "page")
                put("type", JSONObject().apply {
                    put("canonical", "page")
                    put("native", "synthesized")
                })
                put("geometry", geometryOf(Rect(Offset.Zero, viewportDp), viewportDp))
                put("layout", JSONObject().apply {
                    put("direction", "column")
                    put("align", "start")
                    put("crossAlign", "stretch")
                    put("gap", JSONObject.NULL)
                    put("childrenCount", topNodes.size)
                })
                put("visual", JSONObject.NULL)
                put("text", JSONObject.NULL)
                put("state", defaultState())
                put("content", JSONObject.NULL)
                put("children", JSONArray(topNodes))
            }
        }
        rootJson.getJSONObject("locator").put("path", "root[0]")
        assignPaths(topNodes, "root[0]")
        assignIdsBfs(rootJson)

        val uss = JSONObject().apply {
            put("\$schema", "https://schemas.loyshowdown.dev/ui-spec.schema.json")
            put("schemaVersion", "1.0.0")
            put("meta", JSONObject().apply {
                put("platform", "android")
                put("appVersion", BuildConfig.VERSION_NAME)
                put("screen", screenName)
                put("granularity", "page")
                put("component", JSONObject.NULL)
                put("viewport", JSONObject().apply {
                    put("width", viewportPx.width.roundToInt())
                    put("height", contentHeightPx.roundToInt())
                    put("density", density.toDouble())
                    // 当前主题仅浅色（LoyShowdownTheme 忽略 darkTheme，见 Theme.kt）。
                    put("mode", "light")
                    // 诊断：坐标基准对齐实际使用的状态栏偏移（dp）。
                    put("statusBarHeightDp", statusBarHeightDp.toDouble())
                })
                put("capturedAt", OffsetDateTime.now().toString())
                put("captureSource", "runtime")
                put("sourceFiles", JSONArray())
            })
            put("tokensRef", "packages/design-tokens/tokens.json")
            put("root", rootJson)
        }

        val dir = File(context.filesDir, "ui_snapshots").apply { mkdirs() }
        val file = File(dir, "$screenName.uss.json")
        file.writeText(uss.toString(2))
        Log.d(TAG, "已保存: ${file.absolutePath}")
        return file.absolutePath
    }

    // ── 树遍历与节点构建 ──────────────────────────────────────────────

    /**
     * 访问一个语义节点，返回其产出的 USS 节点列表。
     *
     * 返回 List 而非单节点的原因：语义树中的透明节点（无角色/零尺寸）会
     * 「透传」子节点，一次可能产出多个节点（与 Flutter 端 _visit 对称）。
     */
    private fun visit(
        node: SemanticsNode,
        density: Float,
        viewportDp: Size,
        statusBarHeightDp: Float = 0f,
    ): List<JSONObject> {
        // 跳过采集器自身的覆盖层（testTag 标记）。
        if (node.config.getOrNull(SemanticsProperties.TestTag) == OVERLAY_TAG) {
            return emptyList()
        }

        var role = roleOf(node.config)
        val rectPx = node.boundsInRoot
        // 坐标基准对齐（2026-08-20）：语义树 boundsInRoot 从窗口原点（含状态栏）
        // 计算，Flutter 端从视口原点（0,0，无状态栏）计算。统一减去状态栏高度，
        // 消除两端 y 坐标系统性偏移（~45dp）。
        val rect = Rect(
            Offset(
                rectPx.left / density,
                (rectPx.top - statusBarHeightDp * density).coerceAtLeast(0f) / density,
            ),
            Size(rectPx.width / density, rectPx.height / density),
        )

        // 几何过滤：零尺寸节点不产出（子节点仍递归）。
        if (rect.width <= 0f || rect.height <= 0f) {
            val out = mutableListOf<JSONObject>()
            node.children.forEach { out.addAll(visit(it, density, viewportDp, statusBarHeightDp)) }
            return out
        }

        // role 修正（2026-08-20，未合并树粒度对齐）：
        // Role.Button 的「可点击容器」（clickable 卡片）在未合并树中带多个可见
        // 子节点（image/text/chip），Flutter 端对应 card；真按钮（Button/
        // TextButton/IconButton）通常为叶子或单文本。此处把多子节点的 button
        // 映射为 card，消除两端「button vs card」角色不对称噪音。
        if (role == "button" && node.children.count { child -> child.boundsInRoot.width > 0f && child.boundsInRoot.height > 0f } >= 2) {
            role = "card"
        }
        // role 修正（2026-08-20，未合并树 FilterChip 映射）：
        // roleOf 用「自身 config 有 Text」判断 chip，在合并树下有效；未合并树
        // 中 FilterChip 的 label 文本是子节点（父节点 config 无 Text），会误判为
        // checkbox。此处补查「可见子节点带文本」→ 仍映射 chip（与 Flutter 端
        // FilterChip → chip 对齐，见报告 §4 pet_list/skill_list）。
        if (role == "checkbox" && node.children.any { child ->
                child.boundsInRoot.width > 0f &&
                    child.config.getOrNull(SemanticsProperties.Text) != null
            }) {
            role = "chip"
        }

        val json = buildNode(node, role, rect, viewportDp)
        val children = mutableListOf<JSONObject>()
        node.children.forEach { children.addAll(visit(it, density, viewportDp, statusBarHeightDp)) }
        json.getJSONObject("layout").put("childrenCount", children.size)
        json.put("children", JSONArray(children))
        return listOf(json)
    }

    /** 构建单个 USS 节点（不含 path/children，由调用方补齐）。 */
    private fun buildNode(
        node: SemanticsNode,
        role: String,
        rect: Rect,
        viewportDp: Size,
    ): JSONObject {
        val config = node.config
        return JSONObject().apply {
            put("id", 0) // 占位，assignIdsBfs 按 BFS 顺序重编号
            put("locator", JSONObject().apply {
                // 语义 testTag 作为稳定标识（与 Flutter ValueKey 对齐）。
                val tag = config.getOrNull(SemanticsProperties.TestTag)
                    ?.takeIf { it.isNotBlank() }
                put("key", tag ?: JSONObject.NULL)
                put("path", "") // 占位，assignPaths 赋值
                put("nativePath", JSONObject.NULL) // [TODO-visual] 反射取 Composable 类型名
            })
            put("role", role)
            put("type", JSONObject().apply {
                put("canonical", role)
                put("native", JSONObject.NULL)
            })
            put("geometry", geometryOf(rect, viewportDp))
            put("layout", JSONObject().apply {
                put("direction", "none") // 语义树无布局方向信息，比较器忽略该属性
                put("childrenCount", 0)
            })
            // [TODO-visual] 语义树不携带颜色/字体/边框，v1 置 null（未采集，不参与差异）。
            put("visual", JSONObject.NULL)
            put("text", textOf(config) ?: JSONObject.NULL)
            put("state", stateOf(config))
            put("content", contentOf(config) ?: JSONObject.NULL)
            put("children", JSONArray())
        }
    }

    // ── 分类与属性提取 ─────────────────────────────────────────────────

    /** 语义配置 → USS role（跨平台语义角色，见规范 §3.4.1）。 */
    private fun roleOf(config: SemanticsConfiguration): String {
        when (config.getOrNull(SemanticsProperties.Role)) {
            Role.Button -> return "button"
            Role.Checkbox -> {
                // 映射优化（2026-08-20，对齐报告 00_全量对比汇总.md §4 pet_list/skill_list）：
                // Compose FilterChip（属性/分类筛选标签）语义 role 是 Checkbox 且携带
                // label 文本；真实 Checkbox（注册同意等）通常无文本（文本在兄弟节点）。
                // 两端对比时 Flutter 端 FilterChip → chip，此处按「带文本的 checkbox」
                // 启发式映射为 chip，消除 pets/skills 页大块「仅 Android 有 checkbox」
                // 的粒度噪音。
                return if (config.getOrNull(SemanticsProperties.Text) != null) {
                    "chip"
                } else {
                    "checkbox"
                }
            }
            Role.Switch -> return "switch"
            Role.RadioButton -> return "radio"
            Role.Tab -> return "tab_item" // NavigationBarItem / TabRow 均映射 Tab
            Role.Image -> return "image"
            Role.DropdownList -> return "dropdown"
            else -> Unit
        }
        // 属性探测（优先级从强到弱）。
        if (config.getOrNull(SemanticsProperties.EditableText) != null) return "text_field"
        if (config.getOrNull(SemanticsProperties.HorizontalScrollAxisRange) != null ||
            config.getOrNull(SemanticsProperties.VerticalScrollAxisRange) != null
        ) return "list"
        if (config.getOrNull(SemanticsProperties.ProgressBarRangeInfo) != null) return "progress"
        if (config.getOrNull(SemanticsProperties.Text) != null) return "text"
        if (config.getOrNull(SemanticsProperties.ContentDescription) != null) return "icon"
        if (config.contains(SemanticsActions.OnClick)) return "button"
        return "container"
    }

    /** 文本内容（Text / EditableText，样式 v1 未采集）。 */
    private fun textOf(config: SemanticsConfiguration): JSONObject? {
        // 说明：Compose 1.7 Text 键值为 List<AnnotatedString>（多段文本），
        // 合并时用换行连接（与合并语义树的父节点文本收集规则一致）。
        val text = config.getOrNull(SemanticsProperties.Text)
            ?.joinToString("\n") { it.text }
            ?: config.getOrNull(SemanticsProperties.EditableText)?.text
        if (text.isNullOrBlank()) return null
        return JSONObject().apply {
            put("content", text)
            put("style", JSONObject.NULL) // [TODO-visual] 语义树无排版样式
        }
    }

    /** 非文本内容：contentDescription 作为图标逻辑名（与 Flutter content 对齐）。 */
    private fun contentOf(config: SemanticsConfiguration): JSONObject? {
        val cd = config.getOrNull(SemanticsProperties.ContentDescription)
        if (cd.isNullOrEmpty()) return null
        return JSONObject().apply {
            put("type", "icon")
            put("source", cd.joinToString(" "))
            put("size", JSONObject.NULL)
        }
    }

    /** 交互状态：Disabled/Selected/Focused/ToggleableState 直接映射。 */
    private fun stateOf(config: SemanticsConfiguration): JSONObject {
        // Disabled 键值类型为 Unit（经 disabled() 写入），用非空判断。
        val disabled = config.getOrNull(SemanticsProperties.Disabled) != null
        val selected = config.getOrNull(SemanticsProperties.Selected) == true
        val focused = config.getOrNull(SemanticsProperties.Focused) == true
        val checked = when (config.getOrNull(SemanticsProperties.ToggleableState)) {
            ToggleableState.On -> true
            ToggleableState.Off -> false
            else -> null
        }
        return JSONObject().apply {
            put("enabled", !disabled)
            put("visible", true)
            put("selected", selected)
            put("focused", focused)
            put("pressed", false) // 语义树无按压态，恒 false（与 Flutter 端 v1 一致）
            put("hovered", false)
            put("checked", checked ?: JSONObject.NULL)
            put("expanded", true)
            put("loading", false)
        }
    }

    /** 几何：dp 坐标 + 相对视口比例（px ÷ density → dp）。 */
    private fun geometryOf(rect: Rect, viewportDp: Size): JSONObject {
        return JSONObject().apply {
            put("rect", JSONObject().apply {
                put("x", r1(rect.left))
                put("y", r1(rect.top))
                put("w", r1(rect.width))
                put("h", r1(rect.height))
            })
            put("relative", JSONObject().apply {
                put("x", r4(rect.left / viewportDp.width))
                put("y", r4(rect.top / viewportDp.height))
                put("w", r4(rect.width / viewportDp.width))
                put("h", r4(rect.height / viewportDp.height))
            })
            put("margin", zeros())
            put("padding", zeros())
            put("flex", JSONObject.NULL)
        }
    }

    private fun defaultState(): JSONObject = JSONObject().apply {
        put("enabled", true)
        put("visible", true)
        put("selected", false)
        put("focused", false)
        put("pressed", false)
        put("hovered", false)
        put("checked", JSONObject.NULL)
        put("expanded", true)
        put("loading", false)
    }

    private fun zeros(): JSONObject = JSONObject().apply {
        put("top", 0)
        put("right", 0)
        put("bottom", 0)
        put("left", 0)
    }

    // ── 路径与编号 ────────────────────────────────────────────────────

    /** 为顶层节点分配规范化结构路径：`父路径/role[子索引]`（与 Flutter 端对齐）。 */
    private fun assignPaths(nodes: List<JSONObject>, parentPath: String) {
        var index = 0
        for (n in nodes) {
            val role = n.getString("role")
            val locator = n.getJSONObject("locator")
            val path = "$parentPath/$role[${index++}]"
            locator.put("path", path)
            val children = n.optJSONArray("children") ?: continue
            val childList = mutableListOf<JSONObject>()
            for (i in 0 until children.length()) childList.add(children.getJSONObject(i))
            assignPaths(childList, path)
        }
    }

    /** BFS 重编号：id 严格按层级顺序递增（规范要求 BFS 顺序）。 */
    private fun assignIdsBfs(root: JSONObject) {
        var id = 0
        val queue = ArrayDeque<JSONObject>()
        queue.add(root)
        while (queue.isNotEmpty()) {
            val n = queue.removeFirst()
            n.put("id", id++)
            val children = n.optJSONArray("children") ?: continue
            for (i in 0 until children.length()) {
                queue.add(children.getJSONObject(i))
            }
        }
    }

    // ── 值规范化 ─────────────────────────────────────────────────────

    private fun r1(v: Float): Float = Math.round(v * 10f) / 10f
    private fun r4(v: Float): Float = Math.round(v * 10000f) / 10000f
}
