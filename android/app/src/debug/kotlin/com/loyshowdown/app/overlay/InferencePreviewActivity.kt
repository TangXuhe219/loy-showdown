package com.loyshowdown.app.overlay

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Text
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyShowdownTheme
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.theme.loyPalette

/**
 * **仅 debug 构建**：推断页（ADR-206 D2 · B3）离线预览宿主。
 *
 * 为什么需要：悬浮窗只在真实对局（VPN 采集 + 协议会话）中出现，模拟器无法自然
 * 触发——新页面的版式/二级窗避让/窄版 2 行头像只能在真机或预览宿主上验收。
 * 本 Activity 用固定假数据渲染 [InferencePage]，按底部 sheet 的真实高度比例
 * （屏高 78%）摆放，用于截图复验；**不进入 release**（`src/debug` 源集独占）。
 *
 * 启动：
 * `adb shell am start -n com.loyshowdown.app/.overlay.InferencePreviewActivity`
 */
class InferencePreviewActivity : ComponentActivity() {

    private var speedUi by mutableStateOf(SpeedUiState())
    private var advisorMode by mutableStateOf("command")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            LoyShowdownTheme {
                val palette = loyPalette()
                var ui by remember { mutableStateOf(InferenceUiState()) }
                var variants by remember {
                    mutableStateOf(mapOf("my:极寒冲击" to previewVariants(), "en:岩崩" to previewVariants()))
                }
                // B4 验收用：页 / 梦境两态切换（截图对照「技能先手反转」）。
                var page by remember { mutableStateOf(0) }
                var dreamland by remember { mutableStateOf(false) }
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(palette.background),
                ) {
                    // 预览控制条（仅 debug 宿主；不参与正式浮窗）。
                    Row(
                        modifier = Modifier
                            .align(Alignment.TopCenter)
                            .padding(top = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        listOf("推断", "速度线·晴", "速度线·梦境", "AI军师").forEachIndexed { i, label ->
                            val targetPage = when (i) {
                                0 -> 0
                                3 -> 2
                                else -> 1
                            }
                            val targetDream = i == 2
                            val on = page == targetPage && dreamland == targetDream
                            Text(
                                text = label,
                                fontSize = 11.sp,
                                color = if (on) palette.primary else palette.textSecondary,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                                    .background(if (on) palette.primary.copy(alpha = 0.18f) else palette.backgroundSecondary)
                                    .border(1.dp, if (on) palette.primary else palette.divider, RoundedCornerShape(Tokens.Radius.Md))
                                    .clickable {
                                        page = targetPage
                                        dreamland = targetDream
                                    }
                                    .padding(horizontal = 8.dp, vertical = 3.dp),
                            )
                        }
                    }
                    // 底部 sheet：宽度 = 屏宽 − 2×8dp、高度 = 屏高 74%（与
                    // BattleOverlayWindow.SHEET_HEIGHT_RATIO 同口径）。
                    Column(
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .fillMaxWidth()
                            .fillMaxHeight(0.78f)
                            .padding(horizontal = 8.dp, vertical = 8.dp)
                            .clip(RoundedCornerShape(Tokens.Radius.Lg))
                            .background(palette.surface.copy(alpha = 0.94f)),
                    ) {
                        BattleOverlayPanel(
                            state = if (dreamland) previewState().copy(weather = "dreamland") else previewState(),
                            activeTab = page,
                            inferenceModel = previewModel(),
                            inferenceUi = ui,
                            onInferenceUi = { ui = it },
                            variants = variants,
                            onRequestVariants = { req ->
                                variants = variants + (req.skillKey to previewVariants())
                            },
                            speedModel = previewSpeedModel(dreamland),
                            speedUi = speedUi,
                            onSpeedUi = { speedUi = it },
                            advisorModel = previewAdvisorModel(),
                            advisorMode = advisorMode,
                            onAdvisorMode = { advisorMode = it },
                        )
                    }
                }
            }
        }
    }
}

// ── 假数据（仅预览；数值仅用于版式，不代表引擎口径）────────────────

private fun previewState(): OverlayState = OverlayState(
    scene = "battle_7skills",
    phase = "BATTLE",
    tier = "master_above",
    confidence = 0.9,
    protocolTurn = 3,
    protocolRoundKnown = true,
    weather = "sunny",
    ready = true,
    // ADR-414 AD-3：预览走参战态（unknown/spectate 只渲染「回合动态」，预览就看不到五区/三页了）。
    viewMode = "participate",
)

/** 假军师页模型（仅预览版式；真实值来自 session_advice + E4）。 */
private fun previewAdvisorModel(): AdvisorPageModel = AdvisorPageModel(
    myActions = listOf(
        AdvisorActionRow("name:极寒冲击", "极寒冲击（GTO 62%）", 0.62, 0.04, 80),
        AdvisorActionRow("name:冰晶护盾", "冰晶护盾（GTO 21%）", 0.58, -0.01, 64),
        AdvisorActionRow("name:换上·熔岩犬", "换上·熔岩犬（GTO 17%）", 0.51, -0.07, 52),
    ),
    enemyActions = listOf(
        AdvisorActionRow("use_skill:1", "岩崩", 0.31, null, null, false, null, null, "极寒冲击"),
        AdvisorActionRow("switch_pet:2", "换上·火尾狐", 0.47, null, null, false, null, null, "冰锥"),
        AdvisorActionRow("resonance_only", "共鸣魔法", 0.52, null, null, false, null, null, "极寒冲击"),
    ),
    enemyEstimated = false,
    briefing = AdvisorPageModel.Briefing(
        conclusion = "本回合：极寒冲击（胜率 62%，+4pp，置信高）",
        enemyTendencies = listOf(
            AdvisorPageModel.Tendency("可能：岩崩（45%，威胁高）", listOf("模型输出：敌方动作概率")),
            AdvisorPageModel.Tendency("风格：强攻型（50%，置信中）", listOf("模型输出：倾向后验")),
            AdvisorPageModel.Tendency("R2 换上 火尾狐（换人）", listOf("协议账本：R2")),
        ),
        risk = "我方白金独角兽血量偏低，注意被岩崩一击",
    ),
    mode = "command",
)

/** 假速度线模型（仅预览版式；真实值来自引擎 E8 `speed_line`）。 */
private fun previewSpeedModel(dreamland: Boolean): SpeedPageModel {
    fun row(
        i: Int, myName: String, my: Int?, enName: String, tMin: Int, tMax: Int,
        obsMin: Int? = null, obsMax: Int? = null,
    ): SpeedRow {
        val effMin = obsMin ?: tMin
        val effMax = obsMax ?: tMax
        return SpeedRow(
            myIdx = i,
            enemyIdx = i,
            myName = myName,
            enemyName = enName,
            uncertain = my != null && tMax > 0 && my >= effMin && my <= effMax,
            mySpeed = my,
            enemyTheoryMin = tMin,
            enemyTheoryMax = tMax,
            enemyObsMin = obsMin,
            enemyObsMax = obsMax,
            obsBasis = if (obsMin != null) "已收窄 $obsMin~$obsMax" else "理论 $tMin~$tMax",
        )
    }
    return SpeedPageModel(
        rows = listOf(
            row(0, "白金独角兽", 168, "石刺蜥", 96, 124, 104, 120),
            row(1, "熔岩犬", 118, "火尾狐", 120, 144),
            row(2, "冰晶鹿", 102, "水泡鱼", 88, 108, 92, 104),
            row(3, "雷光鸟", 192, "风翎鸟", 174, 190),
            row(4, "藤蔓兽", 88, "暗影狼", 136, 160),
            row(5, "幻影猫", 155, "岩甲龟", 56, 72, 60, 68),
        ),
        dreamland = dreamland,
        sortMode = "uncertain",
    )
}

private fun previewModel(): InferencePageModel {
    val myPets = listOf(
        Triple("白金独角兽", "ice", true),
        Triple("熔岩犬", "fire", false),
        Triple("冰晶鹿", "ice", false),
        Triple("雷光鸟", "electric", false),
        Triple("藤蔓兽", "grass", false),
        Triple("幻影猫", "ghost", false),
    ).mapIndexed { i, (name, type, on) ->
        InferencePet(
            slot = i,
            name = name,
            types = listOf(type),
            onField = on,
            fainted = false,
            traitName = "冰霜护体",
            natureKnown = i < 2,
            natureText = if (i == 0) "+速度 −物攻" else "+物攻 −魔攻",
            ivText = if (i == 0) "生命10 物攻8 速度10" else "物攻10 生命6 速度8",
            speedKnown = true,
            speed = 168 - i * 10,
        )
    }
    val enemyPets = listOf(
        Triple("石刺蜥", "ground", true),
        Triple("火尾狐", "fire", false),
        Triple("水泡鱼", "water", false),
        Triple("风翎鸟", "flying", false),
        Triple("暗影狼", "dark", false),
        Triple("岩甲龟", "ground", false),
    ).mapIndexed { i, (name, type, on) ->
        InferencePet(
            slot = i,
            name = name,
            types = listOf(type),
            onField = on,
            fainted = false,
            traitName = "坚硬",
            natureKnown = false,
            natureText = if (i == 0) "未知（可能 +速度）" else "未知",
            ivText = if (i == 0) "偏向 速度" else null,
            speedKnown = false,
            speed = 110,
            traitNameByForm = "坚硬",
            obsBasis = if (i == 0) "R2 先手观测" else null,
        )
    }
    val mySkills = listOf(
        cell("my:极寒冲击", "极寒冲击", "ice", "physical", 4, SkillMarker.CONFIRMED, 128, 33, 96, 168),
        cell("my:冰晶护盾", "冰晶护盾", "ice", "defense", 3, SkillMarker.CONFIRMED, null, 0, 0, 0, reduction = 0.5),
        cell("my:霜之舞", "霜之舞", "ice", "status", 2, SkillMarker.CONFIRMED, null, 0, 0, 0),
        cell("my:聚能", "聚能", "normal", "status", 0, SkillMarker.CONFIRMED, null, 0, 0, 0),
        cell("my:冰锥", "冰锥", "ice", "physical", 2, SkillMarker.EXTRA, null, 0, 0, 0),
        cell("my:寒霜之风", "寒霜之风", "ice", "physical", 3, SkillMarker.EXTRA, null, 0, 0, 0),
        cell("my:极光", "极光", "ice", "physical", 5, SkillMarker.EXTRA, null, 0, 0, 0),
    )
    val enemySkills = listOf(
        cell("en:岩崩", "岩崩", "ground", "physical", 4, SkillMarker.CONFIRMED, 96, 25, 78, 124),
        cell("en:硬化", "硬化", "ground", "defense", 2, SkillMarker.THREAT, null, 0, 0, 0, reduction = 0.35),
        cell("en:震地", "震地", "ground", "physical", 5, SkillMarker.THREAT, null, 0, 0, 0),
        cell("en:流沙", "流沙", "ground", "status", 3, SkillMarker.THREAT, null, 0, 0, 0),
        cell("en:巧变", "巧变", "normal", "status", 1, SkillMarker.RANDOM, null, 0, 0, 0),
        cell("en:落石", "落石", "rock", "physical", 2, SkillMarker.UNKNOWN, null, 0, 0, 0),
        cell("en:地裂", "地裂", "ground", "physical", 6, SkillMarker.UNKNOWN, null, 0, 0, 0),
    )
    return InferencePageModel(
        turn = 3,
        weather = WeatherKey.NONE,
        firstMoveRule = FirstMoveRule.NORMAL,
        mySide = InferencePageModel.Side(myPets),
        enemySide = InferencePageModel.Side(enemyPets),
        mySkills = mySkills,
        enemySkills = enemySkills,
        randomInfo = InferencePageModel.RandomInfo(observed = true, scopeTypes = emptyList()),
    )
}

private fun cell(
    key: String,
    name: String,
    type: String,
    category: String,
    cost: Int,
    marker: SkillMarker,
    typical: Int?,
    pct: Int,
    min: Int,
    max: Int,
    reduction: Double? = null,
): SkillCell = SkillCell(
    key = key,
    name = name,
    iconKey = name,
    type = type,
    category = category,
    energyCost = cost,
    marker = marker,
    evidence = if (marker == SkillMarker.CONFIRMED) SkillEvidence.OBSERVED else SkillEvidence.LEARNSET,
    damage = typical?.let { SkillCellDamage(typical = it, pct = pct, min = min, max = max) },
    defense = reduction?.let { SkillCellDefense(reduction = it) },
    statusEffectText = if (category == "status") "变化" else null,
)

private fun previewVariants(): SkillVariantsUi = SkillVariantsUi(
    ok = true,
    rangeSource = "belief",
    normal = ScenarioNumbersUi(damage = 128, hpPercent = 33.8, min = 96.2, max = 168.0),
    counter = ScenarioNumbersUi(damage = 172, hpPercent = 45.4, min = 130.0, max = 190.0),
    afterDefense = listOf(
        AfterDefenseUi(name = "硬化", reduction = 0.35, damage = 83, hpPercent = 21.9),
        AfterDefenseUi(name = "铁壁", reduction = 0.5, damage = 64, hpPercent = 16.9),
    ),
)
