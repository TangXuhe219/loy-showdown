package com.loyshowdown.app.overlay.hud

import com.loyshowdown.app.overlay.hud.HudGeometry.AnchorRect
import com.loyshowdown.app.overlay.hud.HudGeometry.Block
import com.loyshowdown.app.overlay.hud.HudGeometry.Screen
import com.loyshowdown.app.overlay.hud.HudGeometry.Side
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * [HudGeometry] 单测 —— 与 `tools/hud_anchor_check.py` **逐值对拍**（契约 §3.2 / §4.1）。
 *
 * 为什么要对拍：几何公式有两处实现（Python 机检 / Kotlin 解算），任一侧改了公式而另一侧没跟，
 * 就会出现「机检 PASS 但屏上错位」。这里用同一批输入断言同一批输出（误差 <0.2px）。
 *
 * ✅ L1-016（公式单点）、L2-004（纯 JVM，无 Android 桩）
 */
class HudGeometryTest {

    private val screen233 = Screen(width = 2670, height = 1200)
    private val k = 1200f / 1080f

    /** 2_33 标定锚点（与 regions_mobile_2_33(2670x1200).json 同值，像素化后传入）。 */
    private val anchors = mapOf(
        // left_ratio / top_ratio / width_ratio / height_ratio × 2670×1200
        "ally_hp_percent" to AnchorRect(0.1022f * 2670, 0.0730f * 1200, 0.1109f * 2670, 0.0248f * 1200),
        "enemy_pet_avatar" to AnchorRect(0.7854f * 2670, 0.0035f * 1200, 0.0406f * 2670, 0.1085f * 1200),
        "battle7_skill_1_damage" to AnchorRect(0.1650f * 2670, 0.3104f * 1200, 0.0596f * 2670, 0.0282f * 1200),
        // 2/3 号锚点必须补齐：`each` 模式遇到缺失锚点即 break（标定里技能号是连续的），
        // 缺了中间两条就永远走不到 4 号，旋转断言会假失败（2026-11-10 修）
        "battle7_skill_2_damage" to AnchorRect(0.1650f * 2670, 0.4104f * 1200, 0.0596f * 2670, 0.0282f * 1200),
        "battle7_skill_3_damage" to AnchorRect(0.1810f * 2670, 0.6104f * 1200, 0.0627f * 2670, 0.0279f * 1200),
        // 带倾斜的技能卡（标定 rotation = −20°，见 regions_mobile_2_33.json）
        "battle7_skill_4_damage" to AnchorRect(0.1974f * 2670, 0.8134f * 1200, 0.0627f * 2670, 0.0279f * 1200, -20f),
    )

    private fun lookup(id: String): AnchorRect? = anchors[id]

    private fun assertRect(expected: FloatArray, actual: HudGeometry.Rect, tol: Float = 0.2f) {
        assertEquals("left", expected[0], actual.left, tol)
        assertEquals("top", expected[1], actual.top, tol)
        assertEquals("width", expected[2], actual.width, tol)
        assertEquals("height", expected[3], actual.height, tol)
    }

    @Test
    fun `right 锚定与机检同值（ally_pills）`() {
        val block = Block(
            id = "ally_pills", anchorRegion = "ally_hp_percent", side = Side.RIGHT,
            dx = 45f, dy = -43f, width = 222, height = 66,
        )
        val rects = HudGeometry.resolve(block, screen233) { lookup(it) }
        assertEquals(1, rects.size)
        // hud_anchor_check.py: (619.0, 39.8) 246x73
        assertRect(floatArrayOf(619.0f, 39.8f, 222f * k, 66f * k), rects[0].rect)
        assertEquals(0f, rects[0].rotationDeg, 0.001f)
    }

    @Test
    fun `left 锚定与机检同值（enemy_pills）`() {
        val block = Block(
            id = "enemy_pills", anchorRegion = "enemy_pet_avatar", side = Side.LEFT,
            dx = 33f, dy = 31f, width = 222, height = 126,
        )
        val rects = HudGeometry.resolve(block, screen233) { lookup(it) }
        assertEquals(1, rects.size)
        // hud_anchor_check.py: (1813.7, 38.6) 246x140
        assertRect(floatArrayOf(1813.7f, 38.6f, 222f * k, 126f * k), rects[0].rect)
    }

    @Test
    fun `abs 模式与机检同值（advisor）`() {
        val block = Block(
            id = "advisor", anchorRegion = null, absCx = 0.4987f, absCy = 0.0278f,
            width = 470, height = 52,
        )
        val rects = HudGeometry.resolve(block, screen233) { lookup(it) }
        assertEquals(1, rects.size)
        // hud_anchor_check.py: (1070.4, 4.5) 522x58
        assertRect(floatArrayOf(1070.4f, 4.5f, 470f * k, 52f * k), rects[0].rect)
    }

    @Test
    fun `each 模式收缩 2px 后与机检同值（damage_chips）`() {
        val block = Block(
            id = "damage_chips", anchorRegion = null, eachTemplate = "battle7_skill_{n}_damage",
            width = 0, height = 0, inset = -2f,
        )
        val rects = HudGeometry.resolve(block, screen233) { lookup(it) }
        assertEquals(4, rects.size) // 1~4 号锚点在册（连续，`each` 才能走到底）
        // hud_anchor_check.py: (442, 374) 154x29
        assertRect(floatArrayOf(442.8f, 374.7f, 159.1f - 4f * k, 33.8f - 4f * k), rects[0].rect, tol = 0.6f)
    }

    @Test
    fun `倾斜技能的 chips 带出旋转角（内容按角度画，窗口取外接矩形）`() {
        val block = Block(
            id = "chips_tilt", eachTemplate = "battle7_skill_{n}_damage", width = 0, height = 0, inset = -2f,
        )
        val rects = HudGeometry.resolve(block, screen233) { lookup(it) }
        // 1 号（rotation 0）与 4 号（−20°）都在；4 号必须带出 −20°
        val tilted = rects.firstOrNull { it.rotationDeg != 0f }
        assertEquals(-20f, tilted?.rotationDeg ?: 0f, 0.001f)
    }

    @Test
    fun `竖屏不渲染`() {
        val portrait = Screen(width = 1200, height = 2670)
        val block = Block(id = "ally_pills", anchorRegion = "ally_hp_percent", side = Side.RIGHT,
            dx = 45f, dy = -43f, width = 222, height = 66)
        assertTrue(HudGeometry.resolve(block, portrait) { lookup(it) }.isEmpty())
    }

    @Test
    fun `锚点缺失不猜（返回空而非兜底坐标）`() {
        val block = Block(id = "ally_pills", anchorRegion = "not_exist", side = Side.RIGHT,
            dx = 45f, dy = -43f, width = 222, height = 66)
        assertTrue(HudGeometry.resolve(block, screen233) { lookup(it) }.isEmpty())
    }

    @Test
    fun `安全区钳制不会把块推出屏幕`() {
        val safe = Screen(width = 2670, height = 1200, safeLeft = 80, safeTop = 24, safeRight = 80, safeBottom = 40)
        // 一个明显越界的绝对位块（cx=0.99）必须被钳回安全区内
        val block = Block(id = "pool", absCx = 0.99f, absCy = 0.5f, width = 304, height = 161)
        val r = HudGeometry.resolve(block, safe) { null }.single().rect
        assertTrue(r.right <= (2670 - 80) + 0.01f)
        assertTrue(r.left >= 80f - 0.01f)
    }

    @Test
    fun `面积占比与预算口径一致`() {
        val r = HudGeometry.Rect(0f, 0f, 267f, 120f) // 267×120 / (2670×1200) = 1%
        assertEquals(1.0f, HudGeometry.areaPct(r, screen233), 0.01f)
    }

    // ── 块间距（用户 2026-11-10 判据：≥6dp）────────────────────────────────

    /** 6dp @ density 3.0（本机 2670×1200）：真 dp × 密度 = px。 */
    private val gapPx = 18f

    @Test
    fun `右上 pills 与对方印记按真实布局解算后会被拉开到 6dp 之外`() {
        // 现场几何（hud_layout_android.json）：pills dy=31 h=156，marks dy=163 h=44
        // ⇒ 原样重叠 26.7px，正是实机「速 —/威胁/对方印记」三块叠字的根因。
        val pills = HudGeometry.resolve(
            Block(
                id = "enemy_pills", anchorRegion = "enemy_pet_avatar", side = Side.LEFT,
                dx = 33f, dy = 31f, width = 260, height = 156,
            ),
            screen233,
        ) { lookup(it) }.single().rect
        val marksRaw = HudGeometry.resolve(
            Block(
                id = "enemy_marks", anchorRegion = "enemy_pet_avatar", side = Side.LEFT,
                dx = 33f, dy = 163f, width = 240, height = 44,
            ),
            screen233,
        ) { lookup(it) }.single().rect
        assertTrue("布局本身就该重叠（否则本测试失去意义）", HudGeometry.intersects(pills, marksRaw))

        val marks = HudGeometry.separate(marksRaw, listOf(pills), gapPx, screen233)
        assertTrue("间距须 ≥6dp", HudGeometry.gap(pills, marks) >= gapPx - 0.01f)
        assertEquals(pills.bottom + gapPx, marks.top, 0.01f)
        // 只下移：宽高与水平位置都不许变（否则块尺寸纪律被破坏）
        assertEquals(marksRaw.left, marks.left, 0.01f)
        assertEquals(marksRaw.width, marks.width, 0.01f)
        assertEquals(marksRaw.height, marks.height, 0.01f)
    }

    @Test
    fun `间距已达标时块不移动`() {
        val above = HudGeometry.Rect(100f, 100f, 200f, 100f)
        val below = HudGeometry.Rect(100f, 218f, 200f, 100f) // 间距恰为 18 = 6dp
        val out = HudGeometry.separate(below, listOf(above), gapPx, screen233)
        assertEquals("边界值（恰 6dp）不应触发下推", below.top, out.top, 0.001f)
    }

    @Test
    fun `水平方向分开的多块互不干扰`() {
        val a = HudGeometry.Rect(0f, 0f, 100f, 100f)
        val b = HudGeometry.Rect(500f, 0f, 100f, 100f) // 水平方向很远
        val target = HudGeometry.Rect(500f, 300f, 100f, 100f)
        val out = HudGeometry.separate(target, listOf(a, b), gapPx, screen233)
        assertEquals(target.top, out.top, 0.001f)
    }

    @Test
    fun `链式三块依次下推且两两间距达标`() {
        val a = HudGeometry.Rect(0f, 0f, 100f, 100f)
        val bRaw = HudGeometry.Rect(0f, 50f, 100f, 100f)   // 与 a 重叠
        val cRaw = HudGeometry.Rect(0f, 60f, 100f, 100f)   // 与 a、b 都重叠
        val placed = ArrayList<HudGeometry.Rect>()
        placed += a
        val b = HudGeometry.separate(bRaw, placed, gapPx, screen233).also { placed += it }
        val c = HudGeometry.separate(cRaw, placed, gapPx, screen233)
        assertTrue("a-b", HudGeometry.gap(a, b) >= gapPx - 0.01f)
        assertTrue("a-c", HudGeometry.gap(a, c) >= gapPx - 0.01f)
        assertTrue("b-c", HudGeometry.gap(b, c) >= gapPx - 0.01f)
    }

    @Test
    fun `屏底放不下时停在安全区内且不死循环`() {
        val tall = HudGeometry.Rect(100f, 900f, 200f, 200f)
        val obstacles = (0..4).map { HudGeometry.Rect(100f, 100f + it * 180f, 200f, 190f) }
        // 最后一个障碍下缘 1010 ⇒ 想推到 1028，但屏高 1200 只允许 top=1000
        val out = HudGeometry.separate(tall, obstacles, gapPx, screen233)
        assertTrue("不许越出屏幕", out.bottom <= screen233.height + 0.01f)
        assertTrue("不许被推成负坐标", out.top >= 0f)
        assertEquals("推不动时退回钳制位置", 1000f, out.top, 0.5f)
    }

    @Test
    fun `无已放置块时原样返回`() {
        val r = HudGeometry.Rect(10f, 20f, 30f, 40f)
        val out = HudGeometry.separate(r, emptyList(), gapPx, screen233)
        assertEquals(r, out)
    }
}
