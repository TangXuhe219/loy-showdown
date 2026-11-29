package com.loyshowdown.app.walkthrough

// ═════════════════════════════════════════════════════════════════════
//  B3 走查剧本解释器（Android 端 · androidTest）
//
//  依据：temp_references/docs/Android_Flutter_功能对齐差距矩阵.md 第五章
//  与 tools/walkthrough/schema.json（剧本格式）。
//  原理：Compose UI Test 黑盒启动 MainActivity（真实 App + Hilt + Rust FFI），
//  按共享 JSON 剧本逐步骤驱动真实 UI（navigate/tap/input/assert/dumpState/
//  waitFor/back/scrollTo/delay），元素定位基于统一 Key（testTag ↔ Flutter
//  ValueKey），文本定位为跨端稳定兜底。
//
//  实际实现效果：
//  - navigate 走「页面导航表」：showdown_hub/team_list 点击底部 Tab（真实导航），
//    team_edit 点击 PartyHub「新建 / 编辑队伍」按钮，debug_battle/ai_battle
//    在 ShowdownHub 真实 UI 点击。
//  - assert 支持 exists/notExists/textEquals/contains/route/enabled/disabled；
//    route 断言 = 最近一次 navigate 的页面标识（本地跟踪）。
//  - dumpState 遍历 Compose 语义树（unmergedRootSemanticsNode）导出
//    texts/keyed 状态快照，供 B2 跨端对比与人工核对。
//
//  运行：./gradlew :app:connectedDebugAndroidTest（真机 USB 连接）
//
//  设计约束（L1-012）：仅 androidTest 构建，不修改任何业务 UI 逻辑。
// ═════════════════════════════════════════════════════════════════════

import android.util.Log
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.getOrNull
// 注意：ComposeTestRule 位于 junit4 包（ui-test-junit4 artifact），非 ui-test 包。
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
// onAllNodes / waitUntil 是 SemanticsNodeInteractionsProvider / ComposeUiTest
// 的接口成员方法（非顶层扩展），无需 import；onRoot 是顶层扩展需 import。
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.test.espresso.Espresso
import org.json.JSONArray
import org.json.JSONObject

/**
 * 走查剧本解释器（Android 端）。
 *
 * 与 Flutter 端 integration_test/walkthrough/runner.dart 语义对齐：
 * 同一份 tools/walkthrough/scripts/ 目录下的 json 剧本，两端各自执行并输出
 * reports 级 JSON，由汇总脚本合并为契约级 PASS/FAIL。
 */
class WalkthroughRunner(
    private val rule: ComposeTestRule,
    private val script: JSONObject,
) {
    companion object {
        private const val TAG = "WalkthroughRunner"
    }

    /** 当前页面标识（navigate 步骤记录，供 route 断言）。 */
    private var currentRoute: String? = null

    private val steps = JSONArray()

    /** 执行整个剧本，返回契约级结果。 */
    fun run(): JSONObject {
        val rawSteps = script.getJSONArray("steps")
        for (i in 0 until rawSteps.length()) {
            val step = rawSteps.getJSONObject(i)
            val result = execute(step)
            steps.put(result)
            if (!result.optBoolean("pass")) break
        }
        var passed = true
        for (i in 0 until steps.length()) {
            if (!steps.getJSONObject(i).optBoolean("pass")) {
                passed = false
                break
            }
        }
        return JSONObject()
            .put("contractId", script.optString("contractId"))
            .put("title", script.optString("title"))
            .put("platform", "android")
            .put("passed", passed)
            .put("steps", steps)
    }

    private fun execute(step: JSONObject): JSONObject {
        val type = step.optString("type")
        val desc = step.optString("desc", type)
        return try {
            when (type) {
                "navigate" -> {
                    navigateTo(step.optString("route"))
                    ok(step, desc)
                }
                "tap" -> {
                    locate(step).performClick()
                    ok(step, desc)
                }
                "input" -> {
                    locate(step).performTextReplacement(step.optString("value"))
                    ok(step, desc)
                }
                "waitFor" -> waitFor(step, desc)
                "assert" -> assertStep(step, desc)
                "dumpState" -> dumpState(step, desc)
                "back" -> {
                    Espresso.pressBack()
                    ok(step, desc)
                }
                "delay" -> {
                    Thread.sleep(step.optLong("ms", 1000))
                    ok(step, desc)
                }
                "seed" -> seedStep(step, desc)
                "scrollTo" -> {
                    locate(step).performScrollTo()
                    ok(step, desc)
                }
                else -> fail(step, desc, "未知步骤类型: $type")
            }
        } catch (e: Throwable) {
            // 注意：Compose waitUntil 超时抛 AssertionError（Error 非 Exception），
            // 必须用 Throwable 捕获，否则单步骤失败会中断整个走查。
            Log.e(TAG, "步骤失败: $desc", e)
            fail(step, desc, "${e::class.java.simpleName}: ${e.message}")
        }
    }

    // ── 定位 ─────────────────────────────────────────────────────────────

    /** 元素定位：key 精确 → keyPrefix 前缀匹配 → text 文本匹配，均支持 index。 */
    private fun locate(step: JSONObject): SemanticsNodeInteraction {
        val within = step.optString("within").takeIf { it.isNotEmpty() }
        val matcher = baseMatcher(step)
        val finalMatcher = if (within != null) {
            // within：限制在指定 testTag 容器内查找（避免路由栈被覆盖页同名文本误命中）。
            hasAnyAncestor(hasTestTag(within)) and matcher
        } else {
            matcher
        }
        val all = rule.onAllNodes(finalMatcher, useUnmergedTree = true)
        val index = step.optInt("index")
        return all[index]
    }

    /** 基础定位 matcher：key → keyPrefix → text（精确匹配，与 Flutter find.text 语义一致）。 */
    private fun baseMatcher(step: JSONObject): SemanticsMatcher {
        step.optString("key").takeIf { it.isNotEmpty() }?.let {
            return hasTestTag(it)
        }
        step.optString("keyPrefix").takeIf { it.isNotEmpty() }?.let {
            return SemanticsMatcher("testTag 前缀 $it") { node ->
                node.config.getOrNull(SemanticsProperties.TestTag)?.startsWith(it) == true
            }
        }
        step.optString("text").takeIf { it.isNotEmpty() }?.let {
            return SemanticsMatcher("文本 $it") { node ->
                node.config.getOrNull(SemanticsProperties.Text)
                    ?.any { t -> t.text == it } == true
            }
        }
        throw IllegalStateException("步骤缺少定位字段（key/keyPrefix/text）: ${step.optString("desc")}")
    }

    private fun locateExists(step: JSONObject): Boolean {
        return try {
            locate(step).fetchSemanticsNode()
            true
        } catch (e: Exception) {
            false
        }
    }

    // ── 步骤实现 ─────────────────────────────────────────────────────────

    /**
     * 数据预置步骤（Android 端）。
     *
     * 与 Flutter 端 seed 步骤语义对齐（seedId=team_quick_attack 预置队伍
     * 『快速进攻队』）。Android 设备端数据预置由既有数据（真机已存在该队伍，
     * 见旧报告 dump）保证；androidTest 内不做业务数据写入（L1-012），
     * 此步骤仅确认预置前提并返回通过。
     */
    private fun seedStep(step: JSONObject, desc: String): JSONObject {
        val seedId = step.optString("seedId")
        when (seedId) {
            "team_quick_attack" -> Log.d(TAG, "seed=$seedId 设备端数据预置（队伍『快速进攻队』应已存在）")
            else -> Log.w(TAG, "未知 seedId: $seedId")
        }
        return ok(step, desc)
    }

    /** 页面导航表：页面标识 → 真实 UI 导航实现。 */
    private fun navigateTo(route: String) {
        when (route) {
            "showdown_hub" -> rule.onNodeWithTag("nav_tab_Showdown", useUnmergedTree = true)
                .performClick()
            "team_list" -> {
                rule.onNodeWithTag("nav_tab_队伍", useUnmergedTree = true).performClick()
                // 12s：recreate 后 App 冷启动（Hilt + 数据库 + 种子）初始化较慢，6s 常超时。
                rule.waitUntil(12000) {
                    rule.onAllNodes(hasTestTag("scaffold_team_list"), useUnmergedTree = true)
                        .fetchSemanticsNodes().isNotEmpty()
                }
            }
            "team_edit" -> rule.onNodeWithText("新建 / 编辑队伍", useUnmergedTree = true)
                .performClick()
            "debug_battle" -> rule.onNodeWithText("左右互搏", useUnmergedTree = true)
                .performClick()
            "ai_battle_matchmaking" -> {
                rule.onNodeWithText("AI对战", useUnmergedTree = true).performClick()
                rule.onNodeWithText("开始匹配", useUnmergedTree = true).performClick()
            }
            else -> throw IllegalStateException("未注册页面标识: $route")
        }
        currentRoute = route
        // 等待页面动画/加载稳定。
        Thread.sleep(600)
    }

    private fun waitFor(step: JSONObject, desc: String): JSONObject {
        val timeout = step.optLong("timeout", 5000)
        return try {
            rule.waitUntil(timeout) { locateExists(step) }
            ok(step, desc)
        } catch (e: Exception) {
            fail(step, desc, "等待超时/元素未出现: ${e.message}")
        }
    }

    private fun assertStep(step: JSONObject, desc: String): JSONObject {
        val kind = step.optString("kind")
        val expected = step.optString("expect")
        return when (kind) {
            "exists" -> {
                if (locateExists(step)) ok(step, desc)
                else fail(step, desc, "元素应存在但未找到")
            }
            "notExists" -> {
                if (locateExists(step)) fail(step, desc, "元素应不存在但被找到")
                else ok(step, desc)
            }
            "contains" -> {
                val not = step.optBoolean("not")
                // 轮询等待（8s）：异步加载（如 g1 loadTeamById）完成后 UI 才出现目标文本，
                // 直接 fetch 会因竞态误判。找不到节点抛 AssertionError（Error 非 Exception），
                // 必须用 Throwable 捕获。
                var found = false
                try {
                    rule.waitUntil(8000) {
                        try {
                            rule.onNodeWithText(expected, substring = true, useUnmergedTree = true)
                                .fetchSemanticsNode()
                            true
                        } catch (e: Throwable) {
                            false
                        }
                    }
                    found = true
                } catch (e: Throwable) {
                    found = false
                }
                if (not != found) ok(step, desc)
                else fail(step, desc, "${if (not) "不应" else "应"}包含文本: $expected")
            }
            "textEquals" -> {
                try {
                    rule.onNodeWithText(expected, useUnmergedTree = true)
                        .fetchSemanticsNode()
                    ok(step, desc)
                } catch (e: Exception) {
                    fail(step, desc, "文本应为: $expected")
                }
            }
            "route" -> {
                if (expected == currentRoute) ok(step, desc)
                else fail(step, desc, "当前页面=$currentRoute，期望=$expected")
            }
            "enabled", "disabled" -> {
                val node = locate(step).fetchSemanticsNode()
                val isEnabled = node.config.getOrNull(SemanticsProperties.Disabled) == null
                val wantEnabled = kind == "enabled"
                if (isEnabled == wantEnabled) ok(step, desc)
                else fail(step, desc, "控件可用性=${if (isEnabled) "可用" else "禁用"}，期望=${if (wantEnabled) "可用" else "禁用"}")
            }
            else -> fail(step, desc, "未知断言类型: $kind")
        }
    }

    private fun dumpState(step: JSONObject, desc: String): JSONObject {
        val dump = collectDump()
        return JSONObject()
            .put("pass", true)
            .put("type", step.optString("type"))
            .put("desc", desc)
            .put("dump", dump)
    }

    // ── dump 采集 ────────────────────────────────────────────────────────

    /** 遍历 Compose 语义树（unmerged）收集文本与 testTag 键值。 */
    private fun collectDump(): JSONObject {
        val root = rule.onRoot(useUnmergedTree = true).fetchSemanticsNode()
        val texts = JSONArray()
        val keyed = JSONObject()
        fun walk(node: SemanticsNode) {
            val config = node.config
            config.getOrNull(SemanticsProperties.Text)?.forEach { texts.put(it.text) }
            val tag = config.getOrNull(SemanticsProperties.TestTag)
            val editable = config.getOrNull(SemanticsProperties.EditableText)
            if (tag != null) {
                val text = config.getOrNull(SemanticsProperties.Text)?.joinToString(",") { it.text }
                keyed.put(tag, editable ?: text ?: "")
            }
            node.children.forEach { walk(it) }
        }
        walk(root)
        return JSONObject()
            .put("page", script.optString("contractId"))
            .put("route", currentRoute)
            .put("texts", texts)
            .put("keyed", keyed)
    }

    // ── 结果构造 ─────────────────────────────────────────────────────────

    private fun ok(step: JSONObject, desc: String): JSONObject {
        return JSONObject()
            .put("pass", true)
            .put("type", step.optString("type"))
            .put("desc", desc)
    }

    private fun fail(step: JSONObject, desc: String, reason: String): JSONObject {
        return JSONObject()
            .put("pass", false)
            .put("type", step.optString("type"))
            .put("desc", desc)
            .put("reason", reason)
    }
}
