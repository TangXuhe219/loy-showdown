package com.loyshowdown.spectate.core.harvest

/**
 * 羁绊排行采集的点击坐标（ADR-431）。
 *
 * 口径与主应用实测标定一致（2026-11-20/21，小米 14 · 2670×1200 横屏）：
 * - 选择器每页 12 格 = 6 列 × 2 行；
 * - 每轮点位置 1..6（位置 0 是面板加载时已采过的族系，跳过）；
 * - 点第二行会让下次打开窗口上滚一行，所以位置 6 触发滚动、循环推进；
 * - 到底后补点 7..11（同一窗口第二行剩余格，永远轮不到上滚覆盖）。
 *
 * **只认标定分辨率**：其他分辨率由 [HarvestProfiles.forScreen] 返回 null，调用方必须
 * 显式拒绝并给出原因，禁止按比例缩放猜坐标（L1-019）。
 */
data class HarvestCoords(
    val selectorIcon: Pair<Int, Int>,
    val cellXs: List<Int>,
    val cellYs: List<Int>,
    val ok: Pair<Int, Int>,
    val tabAll: Pair<Int, Int>,
) {
    init {
        require(cellXs.size == 6) { "cellXs 必须是 6 列" }
        require(cellYs.size == 2) { "cellYs 必须是 2 行" }
    }

    /** 位置 → 屏幕坐标（pos 0..11；col = pos % 6，row = pos / 6）。 */
    fun pointOf(pos: Int): Pair<Int, Int> {
        require(pos in 0..11) { "pos 必须在 0..11: $pos" }
        return cellXs[pos % 6] to cellYs[pos / 6]
    }
}

object HarvestProfiles {
    const val CALIBRATED_WIDTH = 2670
    const val CALIBRATED_HEIGHT = 1200

    /** 小米 14（23127PN0CC）· 2670×1200 横屏 · 2026-11-20/21 实测标定。 */
    val XIAOMI_14 = HarvestCoords(
        selectorIcon = 718 to 218,
        cellXs = listOf(815, 1020, 1225, 1430, 1635, 1840),
        cellYs = listOf(400, 690),
        ok = 1530 to 1040,
        tabAll = 2000 to 196,
    )

    /**
     * Redmi K20 Pro（raphael）· 2340×1080 横屏 · 2026-11-30 实测标定。
     *
     * 标定方式：真机截图像素聚类量 12 格中心，再「点第 2 格 + 确定」验证面板切到
     * 白金独角兽（见 ADR-431 批 3 记录）。
     */
    val REDMI_K20_PRO = HarvestCoords(
        selectorIcon = 617 to 199,
        cellXs = listOf(712, 896, 1080, 1264, 1448, 1632),
        cellYs = listOf(346, 587),
        ok = 1374 to 945,
        tabAll = 1747 to 172,
    )

    /** 已标定档案的说明（错误提示用，避免把某一台机型写死进文案）。 */
    const val SUPPORTED_SCREENS = "2670×1200（小米 14）/ 2340×1080（Redmi K20 Pro）"

    /** 只认已标定分辨率；不匹配返回 null（调用方显式拒绝，禁止静默缩放）。 */
    fun forScreen(width: Int, height: Int): HarvestCoords? = when {
        width == CALIBRATED_WIDTH && height == CALIBRATED_HEIGHT -> XIAOMI_14
        width == 2340 && height == 1080 -> REDMI_K20_PRO
        else -> null
    }
}
