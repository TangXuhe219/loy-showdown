package com.loyshowdown.feature.battleui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.ui.components.PetSpriteImage
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import androidx.compose.ui.graphics.graphicsLayer
import com.loyshowdown.feature.battleui.motion.ArenaActionAura
import com.loyshowdown.feature.battleui.motion.ArenaFacing
import com.loyshowdown.feature.battleui.motion.ArenaFlashOverlay
import com.loyshowdown.feature.battleui.motion.ArenaMotionFrame
import com.loyshowdown.feature.battleui.motion.BattleMotionFloatLayer
import com.loyshowdown.feature.battleui.motion.MotionAction
import com.loyshowdown.feature.battleui.motion.arenaShake
import com.loyshowdown.feature.battleui.motion.arenaSpriteMotion

/**
 * 沉浸式对战页共享件（ADR-053 AD-5 / B4-Android；对齐 Web `BattleStage.tsx` 最新基准）。
 *
 * 三件套：[StageSideBar]（双方信息栏）+ [BattleFieldArena]（场地）+ 配套小件
 * （回合徽章 / 天气 chip / 队伍 6 点 / HP 叠字条）。布局骨架由消费方组装：
 * 竖屏 = 敌栏 → 场地 → 我栏 → 行动面板；横屏 = 顶栏双栏对称 → 场地整幅 → 面板（AD-5）。
 * 数值对齐 Web：信息栏 46dp 头像 / HP 条 16dp / 队伍点 11dp；场地渐变 tint(error,8)→surface→tint(primary,8)。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007（令牌消费）、L2-011（AI/在线共用）、ADR-053
 */

/** 对战信息栏中性精灵数据（AI BattlePetUi / Online OnlinePetUi 共同映射目标 —— ADR-053 AD-5）。 */
data class StageSidePetUi(
    val key: String,
    val name: String,
    val types: List<String>,
    val hp: Int,
    val maxHp: Int,
    val energy: Int,
    val fainted: Boolean,
    val statusEffects: List<Pair<String, Int>> = emptyList(),
    val statBuffs: List<StageStatBuffUi> = emptyList(),
)

/** 增减益中性数据（label/stacks/kind 三元；display 展示文本由页面侧拼接）。 */
data class StageStatBuffUi(
    val label: String,
    val stacks: Int,
    val kind: String,
)

private data class WeatherMeta(val label: String, val emoji: String, val color: Color)

private fun weatherMeta(key: String?): WeatherMeta? = when (key) {
    "snow" -> WeatherMeta("下雪", "❄", Color(0xFF4FC3F7))
    "sandstorm" -> WeatherMeta("沙暴", "🜨", Color(0xFFA1887F))
    "rain" -> WeatherMeta("下雨", "☔", Color(0xFF42A5F5))
    "sunny" -> WeatherMeta("大晴天", "☀", Color(0xFFFFB300))
    "thunder" -> WeatherMeta("雷鸣", "⚡", Color(0xFF7E57C2)) // @theme-fixed: 雷鸣天气语义色（战斗域固定视觉语言，ADR-274 §9.25）
    "dreamland" -> WeatherMeta("霞光梦境", "🌙", Color(0xFFF06292)) // @theme-fixed: 霞光梦境天气语义色（战斗域固定视觉语言，ADR-274 §9.25）
    else -> null
}

@Composable
private fun statusColor(statusType: String): Color = when (statusType) {
    "poison" -> Color(0xFF9C27B0)
    "burn" -> Color(0xFFF44336)
    "freeze" -> Color(0xFF00BCD4)
    "parasite" -> Color(0xFFE91E63)
    "stun" -> Color(0xFFFF9800)
    "paralysis" -> Color(0xFFFFB300)
    else -> LoyThemeColors.TextSecondary
}

private fun hpBarColor(ratio: Float): Color = when {
    ratio > 0.5f -> Color(0xFF4CAF50)
    ratio > 0.2f -> Color(0xFFFF9800)
    else -> Color(0xFFE53935)
}

/**
 * 双方信息栏（AD-5）：46dp 头像（点击开详情）+ 阵营色名字 + 属性≤2 + 濒死标 + 特性 chip（仅我方）
 * + HP 条 16dp（我方精确 h/m，敌方百分比——防泄露口径不变）+ 队伍 6 点（点击开总览）
 * + 能量 ★ + 异常/增减益 chips + 共鸣 CD 提示。
 */
@Composable
fun StageSideBar(
    pet: StageSidePetUi?,
    sidePets: List<StageSidePetUi>,
    currentIndex: Int,
    isEnemy: Boolean,
    teamLabel: String,
    resonanceCooldown: Int,
    onPick: () -> Unit,
    onTeamStatus: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val themeColor = if (isEnemy) LoyThemeColors.Error else LoyThemeColors.Primary
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(themeColor.copy(alpha = 0.06f))
            .border(1.dp, themeColor.copy(alpha = 0.20f), RoundedCornerShape(10.dp))
            .padding(Tokens.Spacing.Sm),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // 头像 46dp（立绘缩略；点击开中央详情）
        Box(
            modifier = Modifier
                .size(46.dp)
                .clip(CircleShape)
                .background(themeColor.copy(alpha = 0.12f))
                .clickable(onClick = onPick),
            contentAlignment = Alignment.Center,
        ) {
            if (pet != null) {
                PetSpriteImage(
                    pinyin = PetAssetMap.getPinyin(pet.name),
                    petName = pet.name,
                    size = 42.dp,
                )
            } else {
                Text(
                    text = "?",
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                    color = themeColor,
                )
            }
        }

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Chip),
        ) {
            // 名字（阵营色）+ 濒死标
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                Text(
                    text = teamLabel,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                    color = themeColor,
                    maxLines = 1,
                    overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (pet?.fainted == true) {
                    Text("已倒下", fontSize = 11.sp, color = LoyThemeColors.Error)
                }
            }
            // 属性 ≤2（TypeIcon 14 + 中文）
            if (pet != null) {
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    pet.types.take(2).forEach { t ->
                        TypeIcon(type = t, zhName = Tokens.Type.zhNames[t.lowercase()] ?: t, size = 14.dp)
                    }
                }
            }
            // HP 条 16dp（叠字：我方 h/m，敌方百分比）
            if (pet != null) {
                val ratio = if (pet.maxHp > 0) pet.hp.toFloat() / pet.maxHp else 0f
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(16.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(LoyThemeColors.Divider),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxHeight()
                            .fillMaxWidth(ratio.coerceIn(0f, 1f))
                            .clip(RoundedCornerShape(8.dp))
                            .background(hpBarColor(ratio)),
                    )
                    Text(
                        text = if (isEnemy) "${(ratio * 100).toInt()}%" else "${pet.hp}/${pet.maxHp}",
                        fontSize = 11.sp,
                        fontWeight = FontWeight.ExtraBold,
                        color = Color.White,
                        modifier = Modifier.align(Alignment.Center),
                    )
                }
            }
            // 队伍 6 点（点击开总览）：存活/阵亡/未知三态 + 当前出战主色环
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                modifier = Modifier.clickable(onClick = onTeamStatus),
            ) {
                repeat(6) { i ->
                    val p = sidePets.getOrNull(i)
                    val died = p != null && p.fainted
                    val known = p != null
                    val isCurrent = i == currentIndex && died.not()
                    Box(
                        modifier = Modifier
                            .size(11.dp)
                            .then(
                                if (isCurrent) {
                                    Modifier.border(2.dp, themeColor, CircleShape)
                                } else {
                                    Modifier
                                },
                            )
                            .background(
                                when {
                                    died -> Color(0xFFD32F2F)
                                    known -> LoyThemeColors.Surface
                                    else -> Color.Transparent
                                },
                                CircleShape,
                            )
                            .border(
                                1.5.dp,
                                when {
                                    died -> Color(0xFFD32F2F)
                                    known -> LoyThemeColors.TextTertiary
                                    else -> LoyThemeColors.TextTertiary.copy(alpha = 0.4f)
                                },
                                CircleShape,
                            ),
                    )
                }
                // 能量 ★（对齐 Web：金星 + 白字）
                if (pet != null) {
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(
                        text = "★${pet.energy}",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.ExtraBold,
                        color = Color(0xFFFFD700),
                    )
                }
            }
            // 异常/增减益 chips + 共鸣 CD
            if (pet != null) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    pet.statusEffects.take(3).forEach { se ->
                        val c = statusColor(se.first)
                        MiniChip(
                            text = se.first + if (se.second > 1) " ×${se.second}" else "",
                            color = c,
                        )
                    }
                    pet.statBuffs.take(3).forEach { b ->
                        val c = when (b.kind) {
                            "buff" -> Color(0xFF4CAF50)
                            "debuff" -> Color(0xFFF44336)
                            else -> LoyThemeColors.TextTertiary
                        }
                        MiniChip(
                            text = b.label + if (b.stacks > 1) " ×${b.stacks}" else "",
                            color = c,
                        )
                    }
                    if (resonanceCooldown > 0) {
                        Text(
                            text = "共鸣冷却 $resonanceCooldown",
                            fontSize = 10.sp,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                }
            }
        }
    }
}

/**
 * 场地（AD-5）：垂直渐变 + 椭圆网格 + 回合徽章 + 天气 chip + 双方立绘（濒死灰度）+ 浮层插槽。
 *
 * [motion] = 动效帧（RM-UI-006，来自 `BattleMotionPlayer` 的 controller；null = 静态形态，
 * 与既有消费方兼容）：立绘动作 / 受击闪白 / 场地震屏 / 伤害浮字全部由帧驱动，
 * 本组件只渲染不判断（L1-003）。
 */
@Composable
fun BattleFieldArena(
    myPet: StageSidePetUi?,
    enemyPet: StageSidePetUi?,
    turn: Int,
    weather: String?,
    weatherTurns: Int,
    landscape: Boolean,
    onPickMy: () -> Unit,
    onPickEnemy: () -> Unit,
    modifier: Modifier = Modifier,
    motion: ArenaMotionFrame? = null,
    overlayContent: (@Composable androidx.compose.foundation.layout.BoxScope.() -> Unit)? = null,
) {
    // 正在演 faint-collapse 时不预置阵亡终态（否则从「已缩小/已淡出」开始 = 双重缩小）；
    // 动作结束后 motion.action 清空 ⇒ 终态 scale/opacity 接管，无回弹。
    val myFainting = motion?.my?.action == MotionAction.FAINT_COLLAPSE
    val enemyFainting = motion?.opp?.action == MotionAction.FAINT_COLLAPSE
    Box(
        modifier = modifier
            .fillMaxWidth()
            .then(if (landscape) Modifier.height(320.dp) else Modifier.height(240.dp))
            .then(Modifier.arenaShake(motion?.shake, motion?.shakeOrder ?: 0))
            .clip(RoundedCornerShape(14.dp))
            .background(
                Brush.verticalGradient(
                    0f to LoyThemeColors.Error.copy(alpha = 0.08f),
                    0.5f to LoyThemeColors.Surface,
                    1f to LoyThemeColors.Primary.copy(alpha = 0.08f),
                ),
            )
            .border(1.dp, LoyThemeColors.Divider, RoundedCornerShape(14.dp)),
    ) {
        // 椭圆网格 ×2（对齐 Web：L10/R10 T20/B20 与 L22/R22 T32/B32，50% 圆角描边）
        val gridColor = LoyThemeColors.Divider
        Canvas(Modifier.fillMaxSize()) {
            val stroke = 1.dp.toPx()
            fun ellipse(insetX: Float, insetY: Float, alpha: Float) {
                drawOval(
                    color = gridColor.copy(alpha = alpha),
                    topLeft = Offset(size.width * insetX, size.height * insetY),
                    size = Size(size.width * (1 - 2 * insetX), size.height * (1 - 2 * insetY)),
                    style = androidx.compose.ui.graphics.drawscope.Stroke(width = stroke),
                )
            }
            ellipse(0.10f, 0.20f, 0.7f)
            ellipse(0.22f, 0.32f, 0.5f)
        }

        // 回合徽章（左上，黑 54% 药丸白字）
        Text(
            text = "回合 $turn",
            fontSize = 10.sp,
            fontWeight = FontWeight.Bold,
            color = Color.White,
            modifier = Modifier
                .align(Alignment.TopStart)
                .padding(8.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(Color.Black.copy(alpha = 0.54f))
                .padding(horizontal = 8.dp, vertical = 3.dp),
        )

        // 天气 chip（右上；None 不渲染）
        val wm = weatherMeta(weather)
        if (wm != null) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(8.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(wm.color.copy(alpha = 0.15f))
                    .border(1.dp, wm.color.copy(alpha = 0.40f), RoundedCornerShape(12.dp))
                    .padding(horizontal = 8.dp, vertical = 4.dp),
            ) {
                Text("${wm.emoji} ${wm.label}（$weatherTurns）", fontSize = 10.sp, fontWeight = FontWeight.Bold, color = wm.color)
            }
        }

        // 敌方立绘（右上；濒死降透明；点击开详情；受击动作/闪白由 motion 帧驱动）
        if (enemyPet != null) {
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(top = 24.dp, end = 16.dp)
                    .size(if (landscape) 132.dp else 120.dp)
                    .arenaSpriteMotion(
                        motion?.opp?.action,
                        motion?.opp?.order ?: 0,
                        ArenaFacing.RIGHT,
                        motion?.opp?.slowAtMs,
                        motion?.opp?.slowFactor,
                    )
                    .clickable(onClick = onPickEnemy),
                contentAlignment = Alignment.Center,
            ) {
                PetSpriteImage(
                    pinyin = PetAssetMap.getPinyin(enemyPet.name),
                    petName = enemyPet.name,
                    size = if (landscape) 132.dp else 120.dp,
                    modifier = Modifier.then(
                        if (enemyPet.fainted && !enemyFainting) {
                            // 阵亡静止态与 faint-collapse 终态对齐（缩小+淡出），避免动画结束回弹。
                            Modifier
                                .alpha(Tokens.Battle.FaintEndOpacity)
                                .graphicsLayer {
                                    scaleX = Tokens.Battle.FaintEndScale
                                    scaleY = Tokens.Battle.FaintEndScale
                                }
                        } else Modifier,
                    ),
                )
                ArenaActionAura(motion?.opp?.action, motion?.opp?.order ?: 0)
                ArenaFlashOverlay(tier = motion?.opp?.flash, token = motion?.opp?.flashOrder ?: 0)
            }
        }

        // 我方立绘（左下；点击开详情；受击动作/闪白由 motion 帧驱动）
        if (myPet != null) {
            Box(
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .padding(16.dp)
                    .size(if (landscape) 176.dp else 140.dp)
                    .arenaSpriteMotion(
                        motion?.my?.action,
                        motion?.my?.order ?: 0,
                        ArenaFacing.LEFT,
                        motion?.my?.slowAtMs,
                        motion?.my?.slowFactor,
                    )
                    .clickable(onClick = onPickMy),
                contentAlignment = Alignment.Center,
            ) {
                PetSpriteImage(
                    pinyin = PetAssetMap.getPinyin(myPet.name),
                    petName = myPet.name,
                    size = if (landscape) 176.dp else 140.dp,
                    modifier = Modifier.then(
                        if (myPet.fainted && !myFainting) {
                            Modifier
                                .alpha(Tokens.Battle.FaintEndOpacity)
                                .graphicsLayer {
                                    scaleX = Tokens.Battle.FaintEndScale
                                    scaleY = Tokens.Battle.FaintEndScale
                                }
                        } else Modifier,
                    ),
                )
                ArenaActionAura(motion?.my?.action, motion?.my?.order ?: 0)
                ArenaFlashOverlay(tier = motion?.my?.flash, token = motion?.my?.flashOrder ?: 0)
            }
        }

        // 计划驱动浮字层（RM-UI-006：与横幅同刻的伤害/治疗读数，reduced 下驻留保留）
        if (motion != null) {
            BattleMotionFloatLayer(frame = motion)
        }

        // 浮层插槽（伤害飘字 / 事件横幅，页面注入）
        overlayContent?.invoke(this)
    }
}

/** 小圆角 chip（异常/增减益；10px fw600 tint 底/边）。 */
@Composable
private fun MiniChip(text: String, color: Color) {
    Text(
        text = text,
        fontSize = 10.sp,
        fontWeight = FontWeight.SemiBold,
        color = color,
        modifier = Modifier
            .clip(RoundedCornerShape(4.dp))
            .background(color.copy(alpha = 0.12f))
            .border(1.dp, color.copy(alpha = 0.40f), RoundedCornerShape(4.dp))
            .padding(horizontal = 6.dp, vertical = 1.dp),
    )
}
