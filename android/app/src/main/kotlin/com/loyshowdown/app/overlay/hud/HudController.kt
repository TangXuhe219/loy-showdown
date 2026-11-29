package com.loyshowdown.app.overlay.hud

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import android.view.WindowManager
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.ui.Alignment
import androidx.compose.ui.unit.dp
import com.loyshowdown.app.overlay.OverlayState
import com.loyshowdown.app.overlay.PanelSnapshotCodes
import com.loyshowdown.app.overlay.computedFacesAllowed
import com.loyshowdown.app.overlay.SpeedPageModel
import com.loyshowdown.app.service.RegionConfigLoader
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.battleui.AdviceUi
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * HUD 控制器 —— 把「状态 + 标定锚点 + 布局数据」算成窗口落位并驱动 [OverlayWindowManager]。
 *
 * 数据流（单向、无回写）：
 * ```
 * OverlayState / SpeedPageModel / AdviceUi（装配层已算好）
 *   → buildLines()（纯展示映射，不计算伤害/速度/胜率；每行携带布局数据的固定字号/行高）
 *   → HudGeometry.resolve()（唯一几何公式）
 *   → OverlayWindowManager.upsert()（每块一窗，读块穿透、折叠头可点）
 * ```
 *
 * v2（2026-11-10，用户严令逐一对齐同行）：字号/行高/配色全部来自
 * `hud_layout_android.json` v2 的固定设计值（同行 DEX 字面量，见
 * `temp_references/teardown_20261110_maimanfen/analysis/peer_overlay_spec.md`），
 * **本类不做任何比例推算**；池右缘贴敌方血条右缘（`RIGHT_EDGE`）；
 * 印记展开高 = 32+min(4,N)×48（随条目数，同行动态窗口口径）。
 *
 * ✅ L1-003（不算业务）、L1-005（状态从容器来）、L1-018（速度/伤害取引擎产出）、
 *    L1-019（`?`/`—` 显式、无回合字段就不造回合数）
 */
class HudController(context: Context) {

    private companion object {
        const val TAG = "LoyHud"
        const val PREFS = "hud_debug"
        const val KEY_ENABLED = "hud_preview_enabled"

        /** 外部开关标记文件名（adb push 可写；见 [enabled]）。 */
        const val FLAG_FILE = "hud_preview_on"

        /** 自检标记文件名（不连协议、不开对局画六块；数据来自 [HudSelfTest]）。 */
        const val FLAG_SELFTEST = "hud_selftest_on"
        const val ASSET_LAYOUT = "config/hud_layout_android.json"

        const val SCENE_BATTLE = "battle"
        const val SCENE_BATTLE7 = "battle_7skills"

        /** 字号兜底（布局数据缺键时用；正常路径全部命中 v2 fonts 表）。 */
        const val FALLBACK_FONT = 20f
    }

    private val appContext = context.applicationContext
    private val windowManager = appContext.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private val regions = RegionConfigLoader(appContext)
    private val windows = OverlayWindowManager(context)
    private val prefs: SharedPreferences = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** 布局数据（读一次；热更走 assets override，改动后重启服务生效）。 */
    private val layout: HudLayoutSpec? by lazy {
        runCatching {
            appContext.assets.open(ASSET_LAYOUT).bufferedReader().use { it.readText() }
                .let(HudLayoutSpec::parse)
        }.onFailure { Log.w(TAG, "布局加载失败: ${it.message}") }.getOrNull()
    }

    // ── 最近一次输入（折叠头点击后要能就地重绘，不依赖外部再回灌）──
    private var lastState: OverlayState? = null
    private var lastSpeed: SpeedPageModel? = null
    private var lastAdvice: AdviceUi? = null

    /** 上一次「推算面开关」状态（仅日志去重；ADR-414 AD-3 HUD 同口径）。 */
    private var lastComputedAllowed: Boolean? = null

    /** 折叠态（块 id → 是否展开）。跨局重置（见 [render] 的 epoch 判断）。 */
    private val expanded = mutableMapOf<String, Boolean>()
    private var expandedEpoch: Long = Long.MIN_VALUE

    /** 技能池选中行（-1 = 未选）。 */
    private var selectedPoolIndex: Int = -1

    /** 技能池选中回调（长按触发：抬完整面板看伤害推断）。 */
    var onPoolSelect: ((Int) -> Unit)? = null

    /** 技能页在场探测（纪律：技能按钮白色=被选中=在技能位）。 */
    private val skillProbe = HudSkillPanelProbe()

    /** 最近一次 [screenSpec] 取到的系统栏底部内缩（px；页脚内收用，不参与 clamp）。 */
    private var bottomInsetPx: Float = 0f

    /** 诊断日志节流。 */
    private var diagTurn: Int = Int.MIN_VALUE
    private var lastSkipReason: String? = null

    // ── R11：Compose onSizeChanged 实测尺寸（**类成员**——回调在组合帧后才触发，
    //    写局部变量会随作用域销毁，实测永远丢失，marks 锚定/副窗避让只能拿估算）──
    /** pills 窗真实渲染高（px，onHeightPx 回传）——**按侧独立**（R11c：共用成员会让
     *  enemy 4 行实测高污染 ally marks 锚定，差 70px）。0 = 尚未量到（首拍估算兜底）。 */
    private var pillsRealHeightAllyPx = 0f
    private var pillsRealHeightEnemyPx = 0f
    /** marks 块真实渲染宽（px，onWidthPx 回传）——技能副窗避让的实测左缘依据。 */
    private var marksRealWidthPx = 0f
    /** marks 窗上一拍矩形（类成员，R12——pool_detail 先于 marks 渲染，局部变量必 null）。
     *  gravity END 窗的 left = 期望右缘 x；实际左缘 = left − marksRealWidthPx。 */
    private var marksRectLast: HudGeometry.Rect? = null
    /** 本拍 pills 窗顶与估算高（marks 锚定的首拍兜底；R11b）——按侧独立。 */
    private var pillsTopAllyPx = 0f
    private var pillsTopEnemyPx = 0f
    private var pillsEstHeightAllyPx = 0f
    private var pillsEstHeightEnemyPx = 0f
    private var diagBlocks: Int = -1
    private var selfTestActive: Boolean = false
    private var diagSepTurn: Int = Int.MIN_VALUE
    private var diagChipsTurn: Int = Int.MIN_VALUE

    val enabled: Boolean
        get() = prefs.getBoolean(KEY_ENABLED, false) || flagFileExists(FLAG_FILE)

    val selfTestRequested: Boolean
        get() = flagFileExists(FLAG_SELFTEST)

    private fun flagFileExists(name: String): Boolean = runCatching {
        if (java.io.File(appContext.filesDir, name).exists()) return true
        val ext = appContext.getExternalFilesDir(null) ?: return false
        java.io.File(ext, name).exists()
    }.getOrDefault(false)

    fun setHudEnabled(value: Boolean) {
        prefs.edit().putBoolean(KEY_ENABLED, value).apply()
        if (!value) windows.removeAll()
        Log.i(TAG, "HUD 预览 enabled=$value")
    }

    fun hide() {
        windows.removeAll()
        expanded.clear()
    }

    fun renderSelfTest() {
        if (!enabled) {
            skip("disabled(selftest)")
            return
        }
        render(HudSelfTest.state(), null, selfTest = true)
    }

    fun setAdvice(advice: AdviceUi?) {
        lastAdvice = advice
        render(lastState, lastSpeed)
    }

    fun render(state: OverlayState?, speed: SpeedPageModel?, selfTest: Boolean = false) {
        lastState = state
        lastSpeed = speed
        selfTestActive = selfTest
        if (!enabled) {
            if (windows.shownIds().isNotEmpty()) windows.removeAll()
            skip("disabled")
            return
        }
        if (!selfTest && selfTestRequested) {
            skip("selftest_active")
            return
        }
        val spec = layout ?: run {
            skip("layout_null")
            return
        }
        val screen = screenSpec() ?: run {
            skip("not_landscape")
            return
        }
        if (state == null) {
            skip("state_null")
            return
        }

        // 终局即撤（契约 §8「终局」四判据）
        val settle = com.loyshowdown.app.capture.ProtocolSessionPhase.state.value.phase ==
            com.loyshowdown.app.capture.ProtocolSessionState.SETTLE
        val offBattle = !state.scene.contains("battle", ignoreCase = true)
        if (state.finished || settle || offBattle || state.phase.equals("ENDED", ignoreCase = true)) {
            if (windows.shownIds().isNotEmpty()) windows.removeAll()
            skip(
                "terminal finished=${state.finished} settle=$settle offBattle=$offBattle " +
                    "phase=${state.phase} scene='${state.scene}'",
            )
            return
        }
        skip(null)

        // ── ADR-414 AD-3（R-03 判据 3 同款 · 与面板同口径）：观战态 / 判定未落定 **停一切推算面** ──
        // 推算面 = 伤害 chips、威胁、速度线、军师行、配置推断行、技能池候选（敌方技能区）。
        // 非推算内容（HP/能量/名/印记）照旧渲染——HUD 不能因为观战就整块消失（那是降级能力）。
        // 视觉模式（`viewModeStabilized=false`，协议采集未运行）不受影响（判定为 true）。
        val computedAllowed = computedFacesAllowed(state.viewMode, state.viewModeStabilized)
        if (computedAllowed != lastComputedAllowed) {
            lastComputedAllowed = computedAllowed
            Log.i(
                TAG,
                "[HUD#GATE] 推算面 ${if (computedAllowed) "开" else "关"} " +
                    "viewMode=${state.viewMode.ifBlank { "-" }} " +
                    "stabilized=${state.viewModeStabilized}",
            )
        }

        if (state.protocolEpoch != expandedEpoch) {
            expanded.clear()
            expandedEpoch = state.protocolEpoch
        }

        val scene = if (state.scene.contains("7")) SCENE_BATTLE7 else SCENE_BATTLE
        val anchors = regions.loadCalibrationRegions(screen.width, screen.height).orEmpty()

        if (state.turn != diagTurn) {
            diagTurn = state.turn
            val my = activeBySlot(state.my, state.protocolActiveMy)
            val en = activeBySlot(state.enemy, state.protocolActiveEnemy)
            Log.i(
                TAG,
                "render turn=${state.turn} scene=$scene actMy=${state.protocolActiveMy} " +
                    "actEn=${state.protocolActiveEnemy} my=${state.my.size} enemy=${state.enemy.size} " +
                    "myPet=${my?.name}(hp%=${my?.hpPercent},spd=${my?.speed}) " +
                    "enPet=${en?.name}(hp%=${en?.hpPercent}) " +
                    "speedRows=${speed?.rows?.size ?: 0} advice=" +
                    (lastAdvice?.myRecommendation?.bestAction ?: "null") +
                    " threat=${state.threatRows.size}",
            )
        }
        val wanted = HashSet<String>()

        val placed = ArrayList<HudGeometry.Rect>(8)
        val shifts = ArrayList<String>(2)
        // 本拍池/pills/marks 窗口矩形（实测尺寸在类成员，见 R11 注释）
        var poolRect: HudGeometry.Rect? = null
        var poolRows: List<HudLine> = emptyList()

        for (specBlock in spec.forScene(scene)) {
            val id = specBlock.block.id
            val ui = uiSpecOf(specBlock, screen)
            when (id) {
                "ally_pills", "enemy_pills" -> {
                    val isAlly = id == "ally_pills"
                    val lines = if (isAlly) {
                        allyLines(state, if (computedAllowed) speed else null, specBlock, screen, computedAllowed)
                    } else {
                        enemyLines(state, specBlock, screen, computedAllowed)
                    }
                    if (lines.isEmpty()) {
                        windows.remove(id)
                        continue
                    }
                    // R6c/R8：width==0 = 窗口自适应内容（WRAP_CONTENT；我方 START 左缘=生命格右缘+8、
                    // 敌方 END 右缘=头像区右缘）——直接用解算位（无 separate/clamp）。
                    var rect = if (specBlock.block.width == 0) {
                        HudGeometry.resolve(specBlock.block, screen) { rid -> anchorOf(rid, screen, anchors) }
                            .firstOrNull()?.rect
                    } else {
                        placeBlock(specBlock.block, screen, anchors, placed, shifts)
                    }
                    // R10b：wrap 窗 height=-2 ⇒ bottom 无意义（top-2），marks 若锚它会压到
                    // pills 顶上盖掉 HP 行（R10 首验实锤）。改记**估算锚**：行高 44、行距 3
                    // 设计px × 行数——只作 marks 锚定用（R11b 已移至 pillsEstHeightPx 成员），
                    // 窗口本身高仍自适应（永不裁内容）。
                    // （原 R10b 估算块已由上方 pillsTopPx/pillsEstHeightPx 记录取代）
                    // R9（用户红线）：除技能池外，敌方一切条的**右缘 = 池左缘 − 12px**，向左排。
                    // 池先处理（JSON 顺序）⇒ poolRect 已解算；池缺席时回退头像区右缘锚。
                    if (isAlly.not() && rect != null) {
                        poolRect?.let { pr ->
                            rect = rect!!.copy(left = pr.left - 12f * screen.scale)
                        }
                    }
                    if (rect == null) {
                        windows.remove(id)   // 锚点缺失：不猜（L1-019）
                    } else {
                        wanted += id
                        if (specBlock.block.width != 0) placed += rect
                        // R10：**拆回独立窗**（R8 合并组被用户否决——展开印记时整组跟着从右弹动）；
                        // pills/marks 各自成窗，只共享对齐基线与统一间距（间距=pills 行距，R11）。
                        // R11c：实测高回传写**按侧类成员**（回调异步触发；ally/enemy 共用成员
                        // 会互相污染——enemy 4 行实测高被 ally marks 拿去锚定差 70px）。
                        if (isAlly) {
                            pillsTopAllyPx = rect.top
                            pillsEstHeightAllyPx =
                                (lines.size * (specBlock.rowHeights["value"] ?: 44f) + (lines.size - 1) * 3f) * screen.scale
                        } else {
                            pillsTopEnemyPx = rect.top
                            pillsEstHeightEnemyPx =
                                (lines.size * (specBlock.rowHeights["value"] ?: 44f) + (lines.size - 1) * 3f) * screen.scale
                        }
                        windows.upsert(id, rect, touchable = true) {
                            HudPillBlock(
                                lines = lines,
                                ui = ui,
                                wrapWidth = true,
                                alignEnd = isAlly.not(),
                                onHeightPx = { h ->
                                    if (isAlly) pillsRealHeightAllyPx = h else pillsRealHeightEnemyPx = h
                                },
                            )
                        }
                    }
                }

                "advisor" -> {
                    // ADR-414 AD-3：军师行是**推算面**（建议/胜率）⇒ 观战/未落定期不渲染。
                    if (!computedAllowed) {
                        windows.remove(id)
                        continue
                    }
                    // B8（ADR-351 P3）：军师行改读快照 `advisorLine`（`建议 X · 胜率 Y%`
                    // Rust 单点成文；本地拼串副本已删）。null = 无建议/快照缺席 ⇒ 块不渲染。
                    val line = if (selfTestActive) {
                        HudLine(
                            HudSelfTest.ADVISOR_LINE_TAG,
                            fontPx = ui.fontsPx["value"] ?: 24f,
                            rowHeightPx = ui.rowsPx["value"] ?: 48f,
                        )
                    } else {
                        PanelSnapshotCodes.advisorLine(state.panelSnapshotJson)?.let {
                            HudLine(
                                it,
                                fontPx = ui.fontsPx["value"] ?: 24f,
                                rowHeightPx = ui.rowsPx["value"] ?: 48f,
                            )
                        }
                    }
                    if (line == null) {
                        windows.remove(id)
                        continue
                    }
                    val rect = placeBlock(specBlock.block, screen, anchors, placed, shifts) ?: continue
                    wanted += id
                    // R8-3：军师窗也走 alpha=1.0（touch=true；内容本身无点击目标）
                    windows.upsert(id, rect, touchable = true) {
                        HudPillBlock(lines = listOf(line), ui = ui)
                    }
                }

                "ally_marks", "enemy_marks" -> {
                    val isAlly = id == "ally_marks"
                    // B12（ADR-351 P3）：印记行改读快照 `buffBuckets`（displayStyle 分桶已下沉
                    // Rust 单点；本地 statusEffects/statBuffs 合并副本停用于 HUD marks）。
                    val markSide = if (isAlly) "my" else "enemy"
                    val markSlot = if (isAlly) state.protocolActiveMy else state.protocolActiveEnemy
                    val allRows = markLines(state.panelSnapshotJson, markSide, markSlot, specBlock, screen)
                    val header = if (isAlly) "我方 Buff / 印记" else "对方 Buff / 印记"
                    val isOpen = expanded[id] == true
                    // R10：同行 C0712f 固定 4 行口径——展开只画前 4 行，溢出计入「N+」
                    val rows = allRows.take(4)
                    val headerH = specBlock.rowHeights["header"] ?: 44f
                    val rowH = specBlock.rowHeights["row"] ?: 56f
                    var rect = if (specBlock.block.width == 0) {
                        HudGeometry.resolve(specBlock.block, screen) { rid -> anchorOf(rid, screen, anchors) }
                            .firstOrNull()?.rect
                    } else {
                        placeBlock(specBlock.block, screen, anchors, placed, shifts)
                    }
                    // R10 独立窗锚定：右/左缘与 pills 同基线（敌方=红线、我方=生命格右缘+8），
                    // **top = pills 窗底 + 6dp**（pills 先处理，pillsBottom 已记录）——固定间距成组，
                    // 但窗口彼此独立（展开/收起只动自己，无整组弹动）。
                    if (rect != null) {
                        if (isAlly.not()) {
                            poolRect?.let { pr -> rect = rect!!.copy(left = pr.left - 12f * screen.scale) }
                        }
                        // R11d：组间距 = pills 行距（用户判据「所有片的纵向间距保持一致」）——
                        // top = 本侧 pills 顶 + (本侧实测高,首拍用本侧估算) + **3dp×density**
                        // （与 pills 内 spacedBy(3.dp) 同一换算口径——此前 ×k 与 ×density 两套
                        // 混用，gap 9px vs 1px 不齐的根因）。marks bg 从窗顶起画，视觉缝即此值。
                        val density = appContext.resources.displayMetrics.density
                        val pillsTopPx = if (isAlly) pillsTopAllyPx else pillsTopEnemyPx
                        val pillsRealH = if (isAlly) pillsRealHeightAllyPx else pillsRealHeightEnemyPx
                        val pillsEstH = if (isAlly) pillsEstHeightAllyPx else pillsEstHeightEnemyPx
                        val pillsBottomPx = pillsTopPx +
                            (if (pillsRealH > 0f) pillsRealH else pillsEstH)
                        // R13：marks 窗高**确定性**——收起 = headerH、展开 = headerH+min(4,N)×rowH。
                        // 不用 WRAP 高（异步 onSizeChanged 不可靠：收起后实测高不更新，
                        // 副窗「贴印记底」就永远落在旧展开底上——R11~R12 反复修不好的根因）。
                        // Compose 内容全部固定行高，正好填满确定性窗口。
                        val designH = if (isOpen) {
                            headerH + min(4, allRows.size.coerceAtLeast(1)) * rowH
                        } else {
                            headerH
                        }
                        // R15：marks 窗高必须**逐项对上 Compose 实际渲染**：
                        //   Column.padding(2.dp) 上下 = 4dp × density（不是 × scale！）
                        //   + 头行 headerH × scale + N 行 × rowH × scale
                        // 旧代码用 (designH + 4f) × scale 把 padding 也按 scale 算，窗比内容
                        // 高 ~58px ⇒ 副窗贴在虚高的窗底上，视觉中间空一大截（用户实锤）。
                        val contentH = designH * screen.scale + 4.dp.value * density
                        rect = rect!!.copy(
                            top = pillsBottomPx + 3.dp.value * density,
                            height = contentH,
                        )
                    }
                    if (rect == null) {
                        windows.remove(id)
                        continue
                    }
                    wanted += id
                    // R13：marksRectLast = 类成员（上一拍持久）——pool_detail 先于 marks 渲染，
                    // 局部变量必为 null（这就是副窗不避让的根因）。高度现在确定性可知。
                    marksRectLast = rect
                    windows.upsert(id, rect, touchable = true) {
                        HudMarksBlock(
                            headerTitle = header,
                            count = allRows.size,
                            overflow = (allRows.size - rows.size).coerceAtLeast(0),
                            known = markSlot != null,
                            expanded = isOpen,
                            rows = rows,
                            onToggle = {
                                expanded[id] = !isOpen
                                render(lastState, lastSpeed)
                            },
                            ui = ui,
                            fontsPx = ui.fontsPx,
                            rowHeightPx = (specBlock.rowHeights["row"] ?: 48f) * screen.scale,
                            headerPx = (specBlock.rowHeights["header"] ?: 32f) * screen.scale,
                            wrap = true,
                            alignEnd = isAlly.not(),
                            // R11：真实渲染宽回传 → 副窗避让用**当拍实测** marks 左缘
                            // （旧实现读上一拍旧值，展开当拍副窗盖住印记——用户图3）
                            onWidthPx = { wd ->
                                if (kotlin.math.abs(marksRealWidthPx - wd) > 1f) {
                                    marksRealWidthPx = wd
                                }
                            },
                        )
                    }
                }

                "enemy_pool" -> {
                    // ADR-414 AD-3：敌方技能池 = 候选/推测面 + 伤害区间（推算面）⇒ 观战/未落定不渲染。
                    // 非推算的敌方 HP/印记在 pills/marks 块里照旧显示。
                    if (!computedAllowed) {
                        windows.remove(id)
                        continue
                    }
                    val pet = activePet(state, ally = false)
                    // B3②（ADR-351 P3）：pct→绝对值换算改读快照 `damageHpMaxLines`（敌方打我方
                    // = 绝对数值，R3-6 用户口径不变；defenderHpMax 已由服务侧转递装配点，
                    // 本地 damageText 折算副本已删）。行按技能名对位；换人后首拍可能滞后
                    // 一拍对不上（extras 1Hz 转递）⇒ 该行无区间，不造数（L1-019）。
                    val dmgLines = PanelSnapshotCodes.damageHpMaxLines(state.panelSnapshotJson)
                    val rows = poolLines(pet, specBlock, screen, dmgLines)
                    if (rows.isEmpty()) {
                        windows.remove(id)
                        continue
                    }
                    val isOpen = expanded[id] != false
                    val geoBlock = if (isOpen) specBlock.block else specBlock.collapsedBlock ?: specBlock.block
                    val rect = placeBlock(geoBlock, screen, anchors, placed, shifts) ?: continue
                    wanted += id
                    poolRect = rect
                    poolRows = rows
                    windows.upsert(id, rect, specBlock.block.touch) {
                        HudPoolBlock(
                            title = "敌方技能池",
                            count = rows.size,
                            expanded = isOpen,
                            rows = rows,
                            footer = "",   // R3-4：页脚移除（用户 2026-11-10）
                            onToggle = {
                                expanded[id] = !isOpen
                                render(lastState, lastSpeed)
                            },
                            selectedIndex = selectedPoolIndex,
                            bottomInsetPx = bottomInsetPx + minGapPx(),
                            ui = ui,
                            fontsPx = ui.fontsPx,
                            rowHeightPx = (specBlock.rowHeights["row"] ?: 64f) * screen.scale,
                            headerPx = (specBlock.rowHeights["header"] ?: 52f) * screen.scale,
                            onSelect = { idx ->
                                selectedPoolIndex = if (selectedPoolIndex == idx) -1 else idx
                                render(lastState, lastSpeed)
                            },
                            onOpenDetail = { idx ->
                                selectedPoolIndex = idx
                                render(lastState, lastSpeed)
                                onPoolSelect?.invoke(idx)
                            },
                        )
                    }
                }

                "pool_detail" -> {
                    // 技能详情副框（R13 用户判据最终版）：
                    // **右缘贴红线**（= 池左缘 − 12px，与敌方组右缘同基线）；
                    // **top = 印记窗口底 + 间距**——印记窗口高确定性（R13），收起/展开实时切换，
                    //   副窗永远贴印记当前底。与池垂直重叠没关系——池在红线右侧，副窗在左侧。
                    // 主卡收起 ⇒ 副卡一并隐藏（R7 联动）。
                    val poolOpen = expanded["enemy_pool"] != false
                    val pr = poolRect
                    val line = poolRows.getOrNull(selectedPoolIndex)
                    if (!poolOpen || pr == null || line == null || line.detail.isEmpty()) continue
                    val dw = specBlock.block.width * screen.scale
                    val dh = specBlock.block.height * screen.scale
                    // 红线 x = 池左缘 − 12px（与敌方组右缘一致）
                    val redLine = pr.left - 12f * screen.scale
                    // 印记窗口底（确定性：marksRectLast.top + height，R13 设定值）
                    val marksBottom = marksRectLast?.let { mr -> mr.top + mr.height }
                        ?: (pr.top + 61f * screen.scale)
                    // R15：与组内其它片同一间距口径（3dp × density）
                    val detailTop = marksBottom + 3.dp.value * appContext.resources.displayMetrics.density
                    val raw = HudGeometry.Rect(redLine - dw, detailTop, dw, dh)
                    // R15：**跳过 separate()**——垂直位置已由「印记确定性底 + 3dp」算出，
                    // 水平在红线左侧（红线 = 池左缘 − 12×scale，本就与池隔开）。
                    // separate 会因「右缘距池左缘 10.6px < 其 15.75px 安全间距」误判冲突，
                    // 把副窗整体下推 70px（日志实锤：rawTop 431 → finalTop 502）。
                    val rect = raw
                    Log.i(
                        TAG,
                        "detail: marksLast.top=${marksRectLast?.top} h=${marksRectLast?.height}" +
                            " bottom=$marksBottom top=${rect.top} left=${rect.left} right=${rect.right}",
                    )
                    placed += rect
                    wanted += id
                    windows.upsert(id, rect, touchable = true) {
                        HudPoolDetailBox(
                            lines = line.detail,
                            fontPx = ui.fontsPx["value"] ?: 21f,
                            rangeMin = line.detailRangeMin,
                            rangeMax = line.detailRangeMax,
                        )
                    }
                }

                "damage_chips", "damage_chips_b7" -> {
                    // 逐技能 chips：盖在游戏伤害数字上；伤害区间落在引擎当前出战位这具身体上
                    val my = state.my.getOrNull(state.myCurrentIdx)
                    val protoGate = skillPanelVisible(state)
                    val probed = skillProbe.visible
                    val gate = probed ?: protoGate
                    skillProbe.maybeProbe(
                        now = android.os.SystemClock.uptimeMillis(),
                        roiRatio = anchors["replace_button"]?.let {
                            floatArrayOf(
                                it.leftRatio.toFloat(), it.topRatio.toFloat(),
                                it.widthRatio.toFloat(), it.heightRatio.toFloat(),
                            )
                        },
                    ) { render(lastState, lastSpeed) }
                    if (state.turn != diagChipsTurn) {
                        diagChipsTurn = state.turn
                        Log.i(
                            TAG,
                            "chips gate=$gate pendingSwitch=${state.pendingSwitch != null} " +
                                "legal=${state.legalActions.size} skills=${my?.skills?.size ?: 0} " +
                                "withRange=${my?.skills?.count { (it.hpPercentMax ?: 0.0) > 0 } ?: 0}",
                        )
                    }
                    // ADR-414 AD-3：伤害 chips 是推算面 ⇒ 观战/未落定期不出（判定先于技能面板闸）。
                    val places = if (computedAllowed && gate && my != null) {
                        HudGeometry.resolve(
                            specBlock.block.copy(
                                eachTemplate = sceneTemplate(specBlock.block.eachTemplate, scene),
                            ),
                            screen,
                        ) { rid -> anchorOf(rid, screen, anchors) }
                    } else {
                        emptyList()
                    }
                    val chipFont = (specBlock.fonts["value"] ?: 24f) * screen.scale
                    for ((i, pl) in places.withIndex()) {
                        val skill = my?.skills?.getOrNull(i) ?: continue
                        val max = skill.hpPercentMax ?: continue
                        // 纪律：无伤害/变化技不出 chip（判据用引擎 damage，不靠威力猜）
                        if (max <= 0 || skill.damage <= 0) continue
                        val minVal = skill.hpPercentMin ?: max
                        val same = minVal.roundToInt() == max.roundToInt()
                        val text = if (same) "${max.roundToInt()}%" else "${minVal.roundToInt()}~${max.roundToInt()}%?"
                        val chipId = "chip_$i"
                        wanted += chipId
                        // 内容高=锚矩形（未旋转）；窗口已是旋转外接（v2.1 防裁切）
                        val contentH = if (pl.contentHeight > 0f) pl.contentHeight else pl.rect.height
                        // R10 根治「贴片半透明三遍没改」：NOT_TOUCHABLE 窗被系统强制钳 alpha≤0.8，
                        // 实心色被稀释——去 flag 走 alpha=1.0（同行接管触摸口径；贴片只盖
                        // 技能卡伤害数字小条，登记为可点击接管区）
                        windows.upsert(chipId, pl.rect, touchable = true) {
                            HudChipBlock(
                                text = text,
                                rotationDeg = pl.rotationDeg,
                                heightPx = contentH,
                                fontPx = chipFont,
                                rangeMin = if (same) null else minVal.toFloat(),
                                rangeMax = if (same) null else max.toFloat(),
                            )
                        }
                    }
                }

                else -> Unit   // 其余块留后续批次；不渲染 ≠ 丢弃（配置仍在）
            }
        }

        windows.shownIds().filter { it !in wanted }.forEach(windows::remove)

        if (wanted.size != diagBlocks) {
            diagBlocks = wanted.size
            Log.i(TAG, "blocks=${wanted.size} ids=${wanted.sorted()}")
        }
        if (shifts.isNotEmpty() && state.turn != diagSepTurn) {
            diagSepTurn = state.turn
            Log.i(TAG, "separate turn=${state.turn} dyPx=${shifts.joinToString(",")} gap=${minGapPx().roundToInt()}px")
        }
    }

    fun raiseBallAbove(view: android.view.View?) {
        if (view == null) return
        runCatching { windows.raiseAbove(view) }
    }

    fun rects(): Map<String, HudGeometry.Rect> = windows.rects()

    private fun skip(reason: String?) {
        if (reason == lastSkipReason) return
        lastSkipReason = reason
        if (reason != null) Log.i(TAG, "skip: $reason")
    }

    private fun skillPanelVisible(state: OverlayState): Boolean {
        if (state.pendingSwitch != null) return false
        val acts = state.legalActions
        if (acts.isEmpty()) return false
        return acts.any { !it.label.startsWith("换上") }
    }

    private fun sceneTemplate(template: String?, scene: String): String? = when {
        template == null -> null
        scene == SCENE_BATTLE7 && !template.startsWith("battle7_") -> "battle7_$template"
        else -> template
    }

    private fun anchorOf(
        rid: String,
        screen: HudGeometry.Screen,
        anchors: Map<String, com.loyshowdown.feature.battleui.contract.RegionConfigLoaderContract.CalibRegion>,
    ): HudGeometry.AnchorRect? = anchors[rid]?.let {
        HudGeometry.AnchorRect(
            left = (it.leftRatio * screen.width).toFloat(),
            top = (it.topRatio * screen.height).toFloat(),
            width = (it.widthRatio * screen.width).toFloat(),
            height = (it.heightRatio * screen.height).toFloat(),
            rotationDeg = it.rotation.toFloat(),
        )
    }

    // ── 几何 ────────────────────────────────────────────────────────────────

    private fun placeBlock(
        block: HudGeometry.Block,
        screen: HudGeometry.Screen,
        anchors: Map<String, com.loyshowdown.feature.battleui.contract.RegionConfigLoaderContract.CalibRegion>,
        placed: MutableList<HudGeometry.Rect>,
        shifts: MutableList<String>,
    ): HudGeometry.Rect? {
        val raw = HudGeometry
            .resolve(block, screen) { rid -> anchorOf(rid, screen, anchors) }
            .firstOrNull()
            ?.rect ?: return null
        val rect = HudGeometry.separate(raw, placed, minGapPx(), screen)
        val dy = rect.top - raw.top
        if (dy > 0.5f) shifts += "${block.id}+${dy.roundToInt()}"
        placed += rect
        return rect
    }

    private fun minGapPx(): Float =
        Tokens.Spacing.S6.value * appContext.resources.displayMetrics.density

    /** 块级视觉规格（固定设计值 × 屏幕缩放；v2：无任何比例推算）。 */
    private fun uiSpecOf(spec: HudBlockSpec, screen: HudGeometry.Screen): HudUiSpec = HudUiSpec(
        fontsPx = spec.fonts.mapValues { (_, v) -> v * screen.scale },
        rowsPx = spec.rowHeights.mapValues { (_, v) -> v * screen.scale },
        palette = spec.palette,
    )

    // ── 展示映射（不含任何计算，全部取现成字段；每行带布局数据的固定字号/行高）──

    private fun activePet(state: OverlayState, ally: Boolean): com.loyshowdown.app.overlay.OverlayPet? {
        // 槽号 1 基 → 下标换算单点见 [activeBySlot]（旧实现直接当 0 基下标，读错一格）。
        val slot = if (ally) state.protocolActiveMy else state.protocolActiveEnemy
        val list = if (ally) state.my else state.enemy
        return activeBySlot(list, slot)
    }

    private fun lineFontPx(spec: HudBlockSpec, key: String): Float =
        (spec.fonts[key] ?: FALLBACK_FONT)

    /**
     * 我方 pills 行：HP（观测）+ 速度（推算面）。
     *
     * @param speed 速度线模型（仅在允许推算面时传入；`null` = 观战/未落定，速度行不渲染）
     * @param computedAllowed ADR-414 AD-3：false ⇒ 只留 HP 观测行（速度属推算面）
     */
    private fun allyLines(
        state: OverlayState,
        speed: SpeedPageModel?,
        spec: HudBlockSpec,
        screen: HudGeometry.Screen,
        computedAllowed: Boolean,
    ): List<HudLine> {
        val pet = activeBySlot(state.my, state.protocolActiveMy)
        val mySpeed = pet?.speed?.takeIf { it in 1..999 }
            ?: speed?.rows?.firstOrNull()?.mySpeed?.takeIf { it in 1..999 }
        val f = lineFontPx(spec, "value") * screen.scale
        val h = (spec.rowHeights["value"] ?: 44f) * screen.scale
        // B5（ADR-351 P3）：HP 全行（含冻结前缀）改读快照 `hpLine`（Rust 单点拼串）；
        // 快照缺席 ⇒ `—`（D5-③），本地 hpText/frozenLayers 副本已删。
        val hp = PanelSnapshotCodes.hpLine(
            state.panelSnapshotJson, "my", state.protocolActiveMy ?: -1,
        ) ?: "—"
        val hpLine = HudLine(hp, fontPx = f, rowHeightPx = h)
        if (!computedAllowed) return listOf(hpLine)
        return listOf(
            hpLine,
            if (mySpeed != null && mySpeed > 0) HudLine("速 $mySpeed", fontPx = f, rowHeightPx = h)
            else HudLine("速 —", HudTone.MUTED, fontPx = f, rowHeightPx = h),
        )
    }

    /**
     * 敌方 pills 行：HP（观测）+ 速度区间（推算）+ 配置推断行（推算）。
     *
     * @param computedAllowed ADR-414 AD-3：false ⇒ 只留 HP 观测行（速度区间/性格个体推断都不渲染）
     */
    private fun enemyLines(
        state: OverlayState,
        spec: HudBlockSpec,
        screen: HudGeometry.Screen,
        computedAllowed: Boolean,
    ): List<HudLine> {
        val fMain = lineFontPx(spec, "value") * screen.scale
        val hMain = (spec.rowHeights["value"] ?: 44f) * screen.scale
        val lines = ArrayList<HudLine>(4)
        // 敌方 HP = 百分比呈现（R2-3 用户口径；B5 · ADR-351 P3 改读快照 `hpLine`，
        // 含冻结前缀 `4层冻结/15%/100%`；快照缺席 ⇒ `—`，D5-③）。
        lines += HudLine(
            PanelSnapshotCodes.hpLine(
                state.panelSnapshotJson, "enemy", state.protocolActiveEnemy ?: -1,
            ) ?: "—",
            fontPx = fMain,
            rowHeightPx = hMain,
        )

        // ADR-414 AD-3：观战 / 判定未落定 ⇒ 只留 HP 观测行（速度区间 + 配置推断都是推算面）。
        if (!computedAllowed) return lines

        // B2（ADR-351 P3）：敌方速度区间全行改读快照 `speedLine`（Rust 单点成文）。
        // 三条用户可见微变 = 权威端 TS 口径（ADR-351 分歧登记表 B2，有意变更）：
        // ① obs 区间**不带** `?`（旧 Android 恒带）；② 等值判定按**取整后**相等（旧按原值）；
        // ③ 行匹配按**出战名 + 唯一行兜底**（旧按下标 + 首行）。
        // 快照缺席 ⇒ `速 —` 灰显（D5-③）；本地 speedLine 折算副本已删。
        val speedView = PanelSnapshotCodes.speedLine(state.panelSnapshotJson)
        lines += if (speedView != null && speedView.hasEvidence) {
            HudLine(speedView.text, HudTone.UNCERTAIN, fontPx = fMain, rowHeightPx = hMain)
        } else {
            HudLine(
                speedView?.text ?: "速 —",
                HudTone.MUTED,
                fontPx = fMain,
                rowHeightPx = hMain,
            )
        }

        // B4（ADR-351 双源仲裁批 · 2026-11-17 拍板「广场优先、反解收窄后接管」）：
        // 配置推断行改读快照 `configRow`——双源仲裁（广场 / 反解 / 矛盾不出错值）与
        // 性格表翻译（名 → id → ±stat key）都在 Rust `panel_truth::arbitrate_config` +
        // `panel_display::config_row` 单点，本地实现与性格表查询已删（L1-003/L1-016）。
        // 行恒在（R5 固定槽位制）：[性格+][性格−]|[个体×3] 五槽常驻；快照缺席/损坏
        // ⇒ 全 `?`（D5-③ 不崩、不回落本地推导）。IV 值域 = 原始档 {0,7,8,9,10}
        // （ADR-327；装配侧已映射，HUD 只渲染）。
        val cfgRow = PanelSnapshotCodes.configRow(state.panelSnapshotJson)
        val ivSlots = buildList {
            cfgRow?.ivSlots?.take(3)?.forEach { slot ->
                add(slot?.let { STAT_KEY_ICON[it.stat] to it.value } ?: (null to null))
            }
            repeat(3 - size) { add(null to null) }
        }
        lines += HudLine(
            "",
            HudTone.UNCERTAIN,
            natureUp = cfgRow?.natureUp?.let { STAT_KEY_ICON[it] },
            natureDown = cfgRow?.natureDown?.let { STAT_KEY_ICON[it] },
            natureKnown = cfgRow?.natureUp != null && cfgRow?.natureDown != null,
            ivSlots = ivSlots,
            fontPx = fMain,
            subFontPx = lineFontPx(spec, "secondary") * screen.scale,
            rowHeightPx = hMain,
        )
        return lines
    }

    /** 引擎 stat key → 图标序号（快照 configRow 的 nature±/ivSlots stat 键口径 =
     *  FFI 表驼峰键，2026-11-11 实锤：写成下划线 `magic_attack` ⇒ 固执的减维静默丢失）。
     *  B4 双源仲裁批：中文名表（STAT_ICON）与 ivs 序表（IV_ICON_ORDER）随本地渲染
     *  实现一并删除——行内容（含 stat 键）全部来自快照。 */
    private val STAT_KEY_ICON = mapOf(
        "hp" to 1, "attack" to 2, "defense" to 3, "magicAttack" to 4, "magicDefense" to 5, "speed" to 6,
    )

    // B8（ADR-351 P3）：本地军师行拼串（advisorLine）已删——`建议 X · 胜率 Y%` 由 Rust
    // `panel_display::advisor_line_text` 单点产出，HUD 经 [PanelSnapshotCodes.advisorLine] 消费。

    /**
     * 敌方技能池行（对齐同行 C0714h 双行行）：
     * 第一行 = 名 + `候选/推测` 右；第二行 = `★ N`（琥珀）+ 伤害右。
     *
     * R3-6（用户口径，一切保持直觉）：**敌方打我方 = 绝对数值**（游戏里我方生命就是数值）。
     * B3②（ADR-351 P3）：换算语义 = 权威端 TS `damageRangeByHpMax`（未收窄区间带 `?`、
     * 恒 `a~b` 形态、defender 未知退百分比带 `%`）——与旧本地 damageText 的差异
     * （等值单值无 `~`/无 `?` 后缀）随权威端口径，属有意变更。
     */
    private fun poolLines(
        pet: com.loyshowdown.app.overlay.OverlayPet?,
        spec: HudBlockSpec,
        screen: HudGeometry.Screen,
        dmgLines: List<PanelSnapshotCodes.DamageLineView>,
    ): List<HudLine> {
        if (pet == null) return emptyList()
        val fName = lineFontPx(spec, "name") * screen.scale
        val fTag = lineFontPx(spec, "tag") * screen.scale
        val fEnergy = lineFontPx(spec, "energy") * screen.scale
        val h = (spec.rowHeights["row"] ?: 64f) * screen.scale
        val out = ArrayList<HudLine>(8)
        var filteredPlaceholders = 0

        fun dmgOf(name: String): String? =
            dmgLines.firstOrNull { it.name == name }?.text
        for (s in pet.skills) {
            val name = s.name.takeIf { it.isNotBlank() } ?: continue
            // ADR-345 批（2026-11-14）：占位/研发代号不上屏（水1/S3…/撞击这类空槽默认动作）。
            // B7（ADR-351 P3）：快照 displaySkills 只覆盖**协议携带面**，本池渲染的是
            // **引擎推断面**（候选/推测行）——占位判定暂以 SkillNameGuards 薄壳承担，
            // 待 FFI 导出 is_placeholder_skill_name 后并单表（DBT 登记见该文件头）。
            if (com.loyshowdown.app.overlay.SkillNameGuards.isPlaceholder(name)) {
                filteredPlaceholders += 1
                continue
            }
            val energy = if (s.energyCost > 0) "★ ${s.energyCost}" else "★ ?"
            val range = pctRangeText(s.hpPercentMin, s.hpPercentMax)
            val observed = s.isObserved
            val dmg = dmgOf(name)
            out += HudLine(
                text = name,
                tone = if (observed && range.isNotEmpty()) HudTone.NORMAL else HudTone.UNCERTAIN,
                tag = if (observed) null else "候选",
                sub = energy,
                trailing = dmg,
                detail = poolDetailLines(s, dmg),
                detailRangeMin = rangeBarValue(s.hpPercentMin, s.hpPercentMax),
                detailRangeMax = rangeBarValue(s.hpPercentMax, s.hpPercentMax),
                fontPx = fName,
                subFontPx = fEnergy,
                tagFontPx = fTag,
                rowHeightPx = h,
            )
        }
        if (filteredPlaceholders > 0) {
            Log.i(TAG, "[HUD#技能池] 过滤占位/代号名 $filteredPlaceholders 条（SkillNameGuards 单源）")
        }
        // 愿力冲击行（ADR-313 精灵级投影；同行「额外星陨」的现成对应物）
        pet.wishStrike?.let { w ->
            if (w.index >= 0) {
                val energy = if (w.energyCost > 0) "★ ${w.energyCost}" else "★ ?"
                val dmg = dmgOf(w.name)
                out += HudLine(
                    text = w.name,
                    tone = HudTone.UNCERTAIN,
                    tag = if (!w.available) "已排除" else "推测",
                    sub = energy,
                    trailing = dmg,
                    detail = wishStrikeDetailLines(w, dmg),
                    detailRangeMin = rangeBarValue(w.hpPercentMin, w.hpPercentMax),
                    detailRangeMax = rangeBarValue(w.hpPercentMax, w.hpPercentMax),
                    fontPx = fName,
                    subFontPx = fEnergy,
                    tagFontPx = fTag,
                    rowHeightPx = h,
                )
            }
        }
        return out
    }

    /** 百分比区间文本（引擎值直出，等值不带 `~`；无值空串）。 */
    private fun pctRangeText(min: Double?, max: Double?): String {
        if (min == null || max == null || max <= 0) return ""
        return if (min.roundToInt() == max.roundToInt()) " ${max.roundToInt()}%"
        else " ${min.roundToInt()}~${max.roundToInt()}%"
    }

    /** 区间条数据：真区间（0 < min < max）才返回值，否则 null（单值/无值不出条）。 */
    private fun rangeBarValue(v: Double?, max: Double?): Float? {
        val m = max ?: return null
        if (m <= 0) return null
        val x = v ?: return null
        return x.toFloat().takeIf { it > 0f && it < m.toFloat() + 0.5f }
    }

    private fun wishStrikeDetailLines(
        w: com.loyshowdown.app.overlay.OverlayWishStrike,
        dmg: String?,
    ): List<String> {
        val out = ArrayList<String>(4)
        out += "伤害 ${dmg ?: "—"}（未应对）"
        pctRangeText(w.hpPercentMin, w.hpPercentMax).takeIf { it.isNotBlank() }
            ?.let { out += "占我 HP ${it.trim()}（未应对）" }
        val counter = pctRangeText(w.counterHpPercentMin, w.counterHpPercentMax)
        if (counter.isNotBlank()) out += "应对后 ${counter.trim()}（对手用状态技时）"
        val source = when (w.elementSource) {
            "protocol_blood" -> "协议血脉"
            "config_blood" -> "配置血脉"
            "counter_projection" -> "投影"
            "observed_cast" -> "实战"
            else -> "—"
        }
        out += "来源 $source"
        return out
    }

    private fun poolDetailLines(
        s: com.loyshowdown.app.overlay.OverlaySkill,
        dmg: String?,
    ): List<String> {
        val pct = pctRangeText(s.hpPercentMin, s.hpPercentMax).trim()
        val attrs = ArrayList<String>(2)
        attrs += "属性 ${s.type.takeIf { it.isNotBlank() } ?: "—"}"
        if (s.category.isNotBlank()) attrs += s.category
        val nums = ArrayList<String>(2)
        if (s.power > 0) nums += "威力 ${s.power}"
        if (s.energyCost > 0) nums += "耗能 ${s.energyCost}"
        val source = when {
            s.isCommon -> "通用"
            s.isObserved -> "实战"
            else -> "候选"
        }
        val out = ArrayList<String>(4)
        out += "伤害 ${dmg ?: "—"}"
        if (pct.isNotEmpty()) out += "占我 HP $pct"
        out += attrs.joinToString(" · ")
        out += (nums + "来源 $source").joinToString(" · ")
        return out
    }

    /**
     * 印记行（对齐同行 C0712f 双行行）：名 f16 + 「N 层」f13（回合字段引擎欠账，不造数）。
     *
     * B12（ADR-351 P3）：行源 = 快照 `buffBuckets`（Rust displayStyle 分桶单点；可见性
     * 过滤 hidden/空名/displayable 同在 Rust）。顺序：先状态效果后属性等级（与旧
     * `statusEffects → statBuffs` 渲染顺序一致）。快照缺席/出战未判定 ⇒ 空表。
     */
    private fun markLines(
        snapshotJson: String,
        side: String,
        activeSlot: Int?,
        spec: HudBlockSpec,
        screen: HudGeometry.Screen,
    ): List<HudLine> {
        if (activeSlot == null) return emptyList()
        val buckets = PanelSnapshotCodes.buffBuckets(snapshotJson, side, activeSlot)
            ?: return emptyList()
        val fName = lineFontPx(spec, "name") * screen.scale
        val fSub = lineFontPx(spec, "sub") * screen.scale
        val h = (spec.rowHeights["row"] ?: 48f) * screen.scale
        val out = ArrayList<HudLine>()
        fun addRows(rows: List<PanelSnapshotCodes.BuffRowView>) {
            for (r in rows) {
                if (r.label.isBlank()) continue
                out += HudLine(
                    text = r.label,
                    sub = if (r.stacks > 1) "${r.stacks} 层" else null,
                    fontPx = fName,
                    subFontPx = fSub,
                    rowHeightPx = h,
                )
            }
        }
        addRows(buckets.statusEffects)
        addRows(buckets.statLevels)
        return out
    }

    // B2（ADR-351 P3）：本地速度区间折算（speedLine）已删——`速 a~b?` 全行由 Rust
    // `panel_display::enemy_speed_line` 单点产出，HUD 经 [PanelSnapshotCodes.speedLine] 消费。
    // B5（ADR-351 P3）：本地 HP 拼串（hpText/enemyHpText/frozenLayers）已删——
    // 冻结层数 + HP 全行由 Rust `panel_display::my_hp_line/enemy_hp_line` 单点产出，
    // HUD 经 [PanelSnapshotCodes.hpLine] 消费；快照缺席 ⇒ `—`（D5-③）。

    /** 屏幕规格（横屏 + 安全区）；竖屏返回 null（契约 §3.3：竖屏不渲染）。 */
    private fun screenSpec(): HudGeometry.Screen? {
        val dm = appContext.resources.displayMetrics
        // 竖屏判定必须在 min/max 归一**之前**（2026-11-10 实机事故：旧代码先取 max/min 再比
        // `w < h`，恒为 false ⇒ 竖屏判空是死代码，HUD 画到了用户竖屏 App（QQ 聊天）上面）
        if (dm.widthPixels < dm.heightPixels) return null
        val w = maxOf(dm.widthPixels, dm.heightPixels)
        val h = minOf(dm.widthPixels, dm.heightPixels)
        var sl = 0
        var sr = 0
        var sb = 0
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) {
            runCatching {
                val wi = windowManager.currentWindowMetrics.windowInsets
                val cut = wi.displayCutout
                if (cut != null) {
                    sl = maxOf(cut.safeInsetLeft, 0)
                    sr = maxOf(cut.safeInsetRight, 0)
                }
                sb = wi.getInsetsIgnoringVisibility(android.view.WindowInsets.Type.systemBars()).bottom
            }
        }
        bottomInsetPx = sb.toFloat()
        return HudGeometry.Screen(w, h, sl, 0, sr, 0)
    }
}
