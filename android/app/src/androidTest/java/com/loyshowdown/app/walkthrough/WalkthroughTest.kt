package com.loyshowdown.app.walkthrough

// ═════════════════════════════════════════════════════════════════════
//  B3 走查批量执行入口（Android 端 · androidTest）
//
//  依据：temp_references/docs/Android_Flutter_功能对齐差距矩阵.md 第五章。
//  原理：黑盒启动 MainActivity（真实 App + Hilt + Rust FFI），按 androidTest
//  assets/scripts/ 下的 json 剧本逐个执行 [WalkthroughRunner]，结果写
//  target app filesDir/walkthrough/walkthrough_android_<contractId>.json。
//
//  设计（2026-08-21 改为每剧本独立 @Test）：
//  - 每个剧本一个 @Test 方法（JUnit 为每个测试独立创建 ComposeTestRule，
//    即独立冷启动 Activity）→ 消除剧本间导航栈污染（g1 类导航失败会破坏
//    NavController 栈，导致后续剧本 navigate 超时；recreate 又会破坏
//    ComposeTestRule 与 Activity 的关联）。
//  - 代价：7 次冷启动（每次含 Hilt/数据库/种子初始化），耗时较长但可靠。
//
//  运行：./gradlew :app:connectedDebugAndroidTest（或手动 assemble + install + instrument）
//
//  设计约束（L1-012）：仅 androidTest 构建，不修改任何业务 UI 逻辑。
// ═════════════════════════════════════════════════════════════════════

import androidx.compose.ui.test.junit4.createAndroidComposeRule
// onAllNodes 是 SemanticsNodeInteractionsProvider 接口成员（非顶层扩展），无需 import。
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.loyshowdown.app.MainActivity
import org.json.JSONObject
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class WalkthroughTest {

    @get:Rule
    val rule = createAndroidComposeRule<MainActivity>()

    @Test fun showdownHub001() = runScript("showdown_hub_001")
    @Test fun showdownHub002() = runScript("showdown_hub_002")
    @Test fun teamEdit001() = runScript("team_edit_001")
    @Test fun teamEdit002() = runScript("team_edit_002")
    @Test fun teamEdit003() = runScript("team_edit_003")
    @Test fun teamEdit004() = runScript("team_edit_004")
    @Test fun teamEdit005() = runScript("team_edit_005")

    private fun runScript(name: String) {
        val contractId = name.uppercase().replace('_', '-')
        // 读取测试 APK assets（InstrumentationRegistry.instrumentation.context，
        // ApplicationProvider 返回 target context 读不到测试 assets）。
        val context = InstrumentationRegistry.getInstrumentation().context
        val scriptText = context.assets.open("scripts/$name.json").bufferedReader().use { it.readText() }
        val script = JSONObject(scriptText)

        // 等待 App 冷启动初始化完成（底部导航出现视为就绪）。
        rule.waitUntil(20000) {
            rule.onAllNodes(hasTestTag("nav_bar_bottom"), useUnmergedTree = true)
                .fetchSemanticsNodes().isNotEmpty()
        }
        // 强制回首页（Showdown Tab）：冷启动可能恢复上次测试的导航状态，
        // 从非首页开始会导致剧本 navigate 定位失败。
        try {
            rule.onNodeWithTag("nav_tab_Showdown", useUnmergedTree = true).performClick()
            Thread.sleep(500)
        } catch (e: Exception) {
            // 已在首页则忽略。
        }

        val runner = WalkthroughRunner(rule, script)
        val result = runner.run()

        // 结果写入 target app（com.loyshowdown.app）的 filesDir：测试 APK 无独立数据目录。
        val targetContext = InstrumentationRegistry.getInstrumentation().targetContext
        val outDir = File(targetContext.filesDir, "walkthrough")
        outDir.mkdirs()
        val outFile = File(outDir, "walkthrough_android_$contractId.json")
        outFile.writeText(result.toString(2))

        val steps = result.getJSONArray("steps")
        val passCount = (0 until steps.length()).count { steps.getJSONObject(it).optBoolean("pass") }
        val total = steps.length()
        val passed = result.optBoolean("passed")
        println("=== B3[$contractId] ${if (passed) "PASS" else "FAIL"} ($passCount/$total) ===")
        if (!passed) {
            for (i in 0 until total) {
                val s = steps.getJSONObject(i)
                if (!s.optBoolean("pass")) {
                    println("  ✗ ${s.optString("desc")}: ${s.optString("reason")}")
                }
            }
        }
        println("resultFile: ${outFile.absolutePath}")
    }
}
