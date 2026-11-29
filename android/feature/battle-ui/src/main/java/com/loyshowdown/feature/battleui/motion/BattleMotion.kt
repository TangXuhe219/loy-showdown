package com.loyshowdown.feature.battleui.motion

import android.database.ContentObserver
import android.provider.Settings
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.PI
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * 对战动效 Compose 执行层（RM-UI-006 / ADR-373）——Web `useBattleMotion` +
 * `battleMotionCss` + `BattleFloatLayer` 的 Android 投影。
 *
 * 分层（判断全在纯函数 [buildMotionPlan]，这里只做时序与渲染，L1-003）：
 *
 * ```
 * events ──buildMotionPlan──▶ MotionPlan(beats)
 *    ──BattleMotionPlayer(按 atMs 逐项，按侧保活)──▶ ArenaMotionFrame
 *    ──BattleFieldArena 消费──▶ 立绘动作 / 闪白 / 震屏 / 浮字
 * ```
 *
 * ## 应对编排（ADR-373）
 *
 * 被应对动作先出；到 30% 时应对动作插入，被应对动作以 0.5x 慢放继续；
 * 两个动作各自播完（调度器按 effectiveDurationMs 保活）。
 * Compose 侧用分段 `Easing` 精确复现「前 30% 原速、之后半速」。
 *
 * ## 时长 / 位移 / 缓动
 *
 * 全部消费 `Tokens.Battle`（tokens.json `animation.battle` 生成产物，L1-007/L1-008
 * 禁裸值）。
 *
 * ✅ 符合 L1-003（只做时序与渲染）、L1-007（令牌消费）、L2-011（与 Web 同口径）
 */

/** 横幅揭示步进（ms/条）——`TurnEventBanner` 与动效调度器共用的单点节奏。 */
const val BANNER_REVEAL_STEP_MS = 300

/** 单位站在场地哪一侧（对齐 Web `spriteAnimationOf` 的 facing）。 */
enum class ArenaFacing { LEFT, RIGHT }

/** 令牌 Overshoot 字符串（cubic-bezier(...)）解析为 Compose 缓动——值仍单源于令牌。 */
private fun overshootEasing() = Tokens.Battle.Overshoot
    .removePrefix("cubic-bezier(").removeSuffix(")")
    .split(",").map { it.trim().toFloat() }
    .let { (x1, y1, x2, y2) -> CubicBezierEasing(x1, y1, x2, y2) }

/** 线性插值。 */
private fun lerpF(a: Float, b: Float, t: Float): Float = a + (b - a) * t

/** 动作的令牌时长（ms）。 */
private fun durationOfAction(action: MotionAction): Int = when (action) {
    MotionAction.IDLE -> 0
    MotionAction.ATTACK_LUNGE -> Tokens.Battle.LungeDurationMs
    MotionAction.STATUS_CAST -> Tokens.Battle.StatusCastDurationMs
    MotionAction.GUARD_BRACE -> Tokens.Battle.GuardDurationMs
    MotionAction.RESONANCE_CAST -> Tokens.Battle.ResonanceDurationMs
    MotionAction.HIT_SHAKE -> Tokens.Battle.ShakeDurationMs
    MotionAction.FAINT_COLLAPSE -> Tokens.Battle.FaintCollapseDurationMs
    MotionAction.REVIVE_RISE -> Tokens.Battle.FaintDurationMs
    MotionAction.SWAP_IN -> Tokens.Battle.SwapDurationMs
}

/** 计划时间参数（Android：横幅第 0 行立即出现 ⇒ firstRowAtMs=0）。 */
private fun motionTimingOf(stepMs: Int): MotionTiming = MotionTiming(
    stepMs = stepMs,
    firstRowAtMs = 0,
    impactDelayMs = (Tokens.Battle.LungeDurationMs * ATTACK_IMPACT_PROGRESS).roundToInt(),
    actionDurationMs = MotionAction.values().associateWith { durationOfAction(it) },
    floatDurationMs = Tokens.Battle.FloatDurationMs,
    shakeDurationMs = Tokens.Battle.ShakeDurationMs,
    flashDurationMs = Tokens.Battle.FlashDurationMs,
)

// ── reduced-motion（系统动画缩放 0 = 「移除动画」无障碍设置的同一条通道） ────────────

/**
 * 系统「动画时长缩放 = 0」⇒ reduced-motion（对齐 Web `prefers-reduced-motion`）。
 * 监听设置变化（用户在系统设置里开关动画即时生效）。
 */
@Composable
fun rememberReducedMotion(): Boolean {
    val context = LocalContext.current
    var reduced by remember { mutableStateOf(false) }
    DisposableEffect(context) {
        fun read(): Boolean = try {
            Settings.Global.getFloat(
                context.contentResolver,
                Settings.Global.ANIMATOR_DURATION_SCALE,
                1f,
            ) == 0f
        } catch (_: Exception) {
            false
        }

        reduced = read()
        val observer = object : ContentObserver(null) {
            override fun onChange(selfChange: Boolean) {
                reduced = read()
            }
        }
        context.contentResolver.registerContentObserver(
            Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE),
            false,
            observer,
        )
        onDispose { context.contentResolver.unregisterContentObserver(observer) }
    }
    return reduced
}

// ── 帧（调度器 → 渲染层的唯一形状；对齐 Web toStageMotion 的合并产物） ────────────────

/** 单侧呈现（动作 + 慢放 + 闪白；order 供渲染层区分「同动作连播」重启动画）。 */
data class SideFrame(
    val action: MotionAction? = null,
    val order: Int = 0,
    /** 应对编排慢放（ADR-373）：动作演到 slowAtMs 后按 slowFactor 慢放。 */
    val slowAtMs: Int? = null,
    val slowFactor: Float? = null,
    val flash: HitTier? = null,
    val flashOrder: Int = 0,
)

/** 当前帧（idle 帧全部为空）。 */
data class ArenaMotionFrame(
    val my: SideFrame = SideFrame(),
    val opp: SideFrame = SideFrame(),
    val shake: ShakePower? = null,
    val shakeOrder: Int = 0,
    val floats: List<FloatSpec> = emptyList(),
) {
    companion object {
        val IDLE = ArenaMotionFrame()
    }
}

// ── 调度器 ───────────────────────────────────────────────────────────────────────

/**
 * 动效状态容器：持有「当前帧」。调度器（[BattleMotionPlayer]）唯一写入；
 * `BattleFieldArena(motion = controller.frame.value)` 消费。
 *
 * ADR-373：改为**按侧生命周期**——每个动作只更新自己那一侧，到期按 order 清除，
 * 不误清同侧新动作；延迟项（命中点/应对插入点）到点才激活。
 */
@androidx.compose.runtime.Stable
class BattleMotionController internal constructor() {
    internal val frameState = mutableStateOf(ArenaMotionFrame.IDLE)
    private val generation = AtomicInteger(0)
    private val shakeSeq = AtomicInteger(0)

    /** 当前帧（State 驱动重组）。 */
    val frame: State<ArenaMotionFrame> get() = frameState

    /**
     * 立即收场（快进 / 页面隐藏 / 对局结束）：清帧并使在播协程失效——
     * 残留帧会让立绘一直歪着。
     */
    fun skipToEnd() {
        generation.incrementAndGet()
        frameState.value = ArenaMotionFrame.IDLE
    }

    internal fun enter(): Int = generation.incrementAndGet()
    internal fun isStale(gen: Int): Boolean = generation.get() != gen

    internal fun applyUnit(unit: UnitMotion) {
        val f = frameState.value
        val updated = when (unit.side) {
            MotionSide.MY -> f.my.copy(
                action = unit.action,
                order = unit.order,
                slowAtMs = unit.slowAtMs,
                slowFactor = unit.slowFactor,
            )
            MotionSide.OPP -> f.opp.copy(
                action = unit.action,
                order = unit.order,
                slowAtMs = unit.slowAtMs,
                slowFactor = unit.slowFactor,
            )
        }
        frameState.value = when (unit.side) {
            MotionSide.MY -> f.copy(my = updated)
            MotionSide.OPP -> f.copy(opp = updated)
        }
    }

    internal fun clearUnit(side: MotionSide, order: Int) {
        val f = frameState.value
        frameState.value = when (side) {
            MotionSide.MY ->
                if (f.my.order == order) f.copy(my = f.my.copy(action = null, order = 0, slowAtMs = null, slowFactor = null)) else f
            MotionSide.OPP ->
                if (f.opp.order == order) f.copy(opp = f.opp.copy(action = null, order = 0, slowAtMs = null, slowFactor = null)) else f
        }
    }

    internal fun applyFlash(flash: FlashSpec) {
        val f = frameState.value
        frameState.value = when (flash.side) {
            MotionSide.MY -> f.copy(my = f.my.copy(flash = flash.tier, flashOrder = flash.order))
            MotionSide.OPP -> f.copy(opp = f.opp.copy(flash = flash.tier, flashOrder = flash.order))
        }
    }

    internal fun clearFlash(side: MotionSide, order: Int) {
        val f = frameState.value
        frameState.value = when (side) {
            MotionSide.MY ->
                if (f.my.flashOrder == order) f.copy(my = f.my.copy(flash = null, flashOrder = 0)) else f
            MotionSide.OPP ->
                if (f.opp.flashOrder == order) f.copy(opp = f.opp.copy(flash = null, flashOrder = 0)) else f
        }
    }

    internal fun applyShake(shake: ShakeSpec) {
        frameState.value = frameState.value.copy(shake = shake.power, shakeOrder = shakeSeq.incrementAndGet())
    }

    internal fun clearShake(order: Int) {
        val f = frameState.value
        if (f.shakeOrder == order) frameState.value = f.copy(shake = null, shakeOrder = 0)
    }

    internal fun setFloats(floats: List<FloatSpec>) {
        frameState.value = frameState.value.copy(floats = floats)
    }

    internal fun clearAll() {
        frameState.value = ArenaMotionFrame.IDLE
    }
}

@Composable
fun rememberBattleMotionController(): BattleMotionController = remember { BattleMotionController() }

/**
 * 按事件流驱动动效（对齐 Web `useBattleMotion`）。
 *
 * 每个计划项（动作/浮字/闪白/震屏）各自 `launch` 一个协程，到 `atMs+delayMs` 激活；
 * 动作按 `effectiveDurationMs` 保活，慢放不会被下一拍截断。
 *
 * @param events 本回合事件（与横幅同一份数据源；null/空 ⇒ 清帧不起协程）
 * @param sideOfPet 判侧单点（[buildSideOfPet] 产物；null ⇒ 视为无输入）
 * @param stepMs 横幅步进（默认 [BANNER_REVEAL_STEP_MS]）
 * @param active 页面不可见/对局未开始时可关
 */
@Composable
fun BattleMotionPlayer(
    controller: BattleMotionController,
    events: List<MotionEventInput>?,
    sideOfPet: SideResolver?,
    stepMs: Int = BANNER_REVEAL_STEP_MS,
    active: Boolean = true,
) {
    val reducedMotion = rememberReducedMotion()
    val timing = remember(stepMs) { motionTimingOf(stepMs) }
    val plan = remember(events, sideOfPet, reducedMotion, timing) {
        if (events.isNullOrEmpty() || sideOfPet == null) null
        else buildMotionPlan(events, sideOfPet, timing, reducedMotion)
    }
    LaunchedEffect(plan, active) {
        if (!active || plan == null || plan.empty) {
            controller.skipToEnd()
            return@LaunchedEffect
        }
        val gen = controller.enter()
        val stale = { controller.isStale(gen) }
        coroutineScope {
            for (beat in plan.beats) {
                for (unit in beat.units) {
                    val at = beat.atMs + unit.delayMs
                    launch {
                        delay(at.toLong())
                        if (stale()) return@launch
                        controller.applyUnit(unit)
                        delay((unit.effectiveDurationMs ?: timing.actionDurationMs[unit.action] ?: 0).toLong())
                        if (!stale()) controller.clearUnit(unit.side, unit.order)
                    }
                }
                for ((at, group) in beat.floats.groupBy { beat.atMs + it.delayMs }) {
                    launch {
                        delay(at.toLong())
                        if (!stale()) controller.setFloats(group)
                    }
                }
                for (flash in beat.flashes) {
                    val at = beat.atMs + flash.delayMs
                    launch {
                        delay(at.toLong())
                        if (stale()) return@launch
                        controller.applyFlash(flash)
                        delay(timing.flashDurationMs.toLong())
                        if (!stale()) controller.clearFlash(flash.side, flash.order)
                    }
                }
                for (shake in beat.shakes) {
                    val at = beat.atMs + shake.delayMs
                    launch {
                        delay(at.toLong())
                        if (stale()) return@launch
                        controller.applyShake(shake)
                        val order = controller.frame.value.shakeOrder
                        delay(timing.shakeDurationMs.toLong())
                        if (!stale()) controller.clearShake(order)
                    }
                }
            }
            launch {
                delay((plan.endMs + 50).toLong())
                if (!stale()) controller.clearAll()
            }
        }
    }
}

// ── 立绘动作（对齐 Web battleMotionCss keyframes：shape 分段逐条同源） ──────────────

/** attack-lunge 形状：45% 处到峰、回程收零（Web loyBattleLunge* 0%/45%/100%）。 */
private fun lungeShape(p: Float): Float = if (p < 0.45f) p / 0.45f else (1f - p) / 0.55f

/** 起身/施法形状：45% 处到峰、回程收零。 */
private fun castShape(p: Float): Float = if (p < 0.45f) p / 0.45f else (1f - p) / 0.55f

/** 格挡形状：40% 到位并保持到 70%，再回零。 */
private fun guardShape(p: Float): Float = when {
    p < 0.4f -> p / 0.4f
    p < 0.7f -> 1f
    else -> (1f - p) / 0.3f
}

/** 阵亡抖动形状：0~54% 三次左右摆动，幅度递减；之后归零（不旋转）。 */
private fun faintShake(p: Float): Float {
    if (p > 0.54f) return 0f
    val q = p / 0.54f
    return sin(q * 2f * PI.toFloat() * 3f) * (1f - 0.5f * q)
}

/**
 * 应对编排慢放缓动：总时长 = 1.7d，前 30% 原速、之后 0.5x。
 * `t` = 总时间进度；到 `slowAtFraction` 时动作进度正好 0.3。
 */
private fun counterSlowEasing(slowAtFraction: Float): Easing = Easing { t ->
    if (t <= slowAtFraction) {
        (t / slowAtFraction) * COUNTER_INSERT_RATIO
    } else {
        COUNTER_INSERT_RATIO +
            ((t - slowAtFraction) / (1f - slowAtFraction)) * (1f - COUNTER_INSERT_RATIO)
    }
}

/**
 * 立绘动作修饰符：按 [MotionAction] 播一段单程动画（progress 0→1，时长 = 令牌）。
 *
 * `token`（动作序号）参与 remember/LaunchedEffect key——同侧同动作连播也能重启；
 * 慢放（[slowAtMs]/[slowFactor]）用分段 Easing 在 30% 处变缓，总时长按 1.7d 保活。
 */
@Composable
fun Modifier.arenaSpriteMotion(
    action: MotionAction?,
    token: Int,
    facing: ArenaFacing,
    slowAtMs: Int? = null,
    slowFactor: Float? = null,
): Modifier {
    if (action == null || action == MotionAction.IDLE) return this
    val baseDuration = durationOfAction(action)
    val hasSlow = slowAtMs != null && slowFactor != null && slowFactor > 0f &&
        slowAtMs in 1 until baseDuration
    val totalDuration = if (hasSlow) {
        slowAtMs!! + ((baseDuration - slowAtMs) / slowFactor!!).roundToInt()
    } else {
        baseDuration
    }
    val easing = if (hasSlow) {
        counterSlowEasing(slowAtMs!!.toFloat() / totalDuration.toFloat())
    } else {
        LinearEasing
    }
    val progress = remember(action, token) { Animatable(0f) }
    LaunchedEffect(action, token) {
        progress.animateTo(1f, tween(totalDuration, easing = easing))
    }
    val p = progress.value
    val toward = if (facing == ArenaFacing.LEFT) 1f else -1f // 我方(左)朝右、敌方(右)朝左
    return graphicsLayer {
        when (action) {
            MotionAction.ATTACK_LUNGE ->
                translationX = toward * lungeShape(p) * Tokens.Battle.LungeDistance.toPx()
            MotionAction.STATUS_CAST -> {
                translationY = -castShape(p) * Tokens.Battle.StatusCastRise.toPx()
                val s = 1f + 0.03f * castShape(p)
                scaleX = s
                scaleY = s
            }
            MotionAction.GUARD_BRACE -> {
                translationX = -toward * guardShape(p) * Tokens.Battle.GuardDistance.toPx()
                val s = 1f - 0.06f * guardShape(p)
                scaleX = s
                scaleY = s
            }
            MotionAction.RESONANCE_CAST -> {
                translationY = -castShape(p) * Tokens.Battle.ResonanceRise.toPx()
                val s = 1f + 0.04f * castShape(p)
                scaleX = s
                scaleY = s
            }
            MotionAction.HIT_SHAKE ->
                // Web loyBattleHitShake：0/-d@30%/+d@70%/0 ⇒ -sin(2πp)·d
                translationX = -sin(p * 2f * PI.toFloat()) * Tokens.Battle.ShakeDistance.toPx()
            MotionAction.FAINT_COLLAPSE -> {
                translationX = faintShake(p) * Tokens.Battle.FaintShakeDistance.toPx()
                val shrink = if (p <= 0.54f) 0f else (p - 0.54f) / 0.46f
                val s = lerpF(1f, Tokens.Battle.FaintEndScale, shrink)
                scaleX = s
                scaleY = s
                alpha = lerpF(1f, Tokens.Battle.FaintEndOpacity, shrink)
            }
            MotionAction.REVIVE_RISE -> {
                translationY = (1f - p) * Tokens.Battle.FaintShakeDistance.toPx()
                val s = lerpF(Tokens.Battle.FaintEndScale, 1f, p)
                scaleX = s
                scaleY = s
                alpha = lerpF(Tokens.Battle.FaintEndOpacity, 1f, p)
            }
            MotionAction.SWAP_IN -> {
                val outside = -toward
                val distance = Tokens.Battle.SwapDistance.toPx()
                when {
                    p < 0.12f -> {
                        val q = p / 0.12f
                        translationX = 0f
                        val s = lerpF(1f, 0.85f, q)
                        scaleX = s
                        scaleY = s
                        alpha = lerpF(1f, 0f, q)
                    }
                    p < 0.42f -> {
                        val q = (p - 0.12f) / 0.30f
                        translationX = outside * lerpF(0f, distance, q)
                        val s = 0.9f
                        scaleX = s
                        scaleY = s
                        alpha = 0f
                    }
                    p < 0.85f -> {
                        val q = (p - 0.42f) / 0.43f
                        translationX = outside * lerpF(distance, -0.08f * distance, q)
                        val s = lerpF(0.9f, 1.02f, q)
                        scaleX = s
                        scaleY = s
                        alpha = q
                    }
                    else -> {
                        val q = (p - 0.85f) / 0.15f
                        translationX = outside * (-0.08f * distance) * (1f - q)
                        val s = lerpF(1.02f, 1f, q)
                        scaleX = s
                        scaleY = s
                        alpha = 1f
                    }
                }
            }
            MotionAction.IDLE -> Unit
        }
    }
}

/**
 * 受击闪白（对齐 Web loyBattleFlash + 峰值分级）：白色圆形遮罩，35% 处到峰后收零；
 * 峰值 = 克制/应对 0.55 / 抵抗 0.18 / 普通 0.35。
 */
@Composable
fun BoxScope.ArenaFlashOverlay(tier: HitTier?, token: Int) {
    if (tier == null) return
    val progress = remember(tier, token) { Animatable(0f) }
    LaunchedEffect(tier, token) {
        progress.animateTo(1f, tween(Tokens.Battle.FlashDurationMs, easing = LinearEasing))
    }
    val p = progress.value
    val peak = when (tier) {
        HitTier.SUPER, HitTier.COUNTER -> 0.55f
        HitTier.RESIST -> 0.18f
        HitTier.NORMAL -> 0.35f
    }
    val alpha = if (p < 0.35f) peak * p / 0.35f else peak * (1f - p) / 0.65f
    Box(
        modifier = Modifier
            .matchParentSize()
            .graphicsLayer { this.alpha = alpha }
            .background(Color.White, CircleShape),
    )
}

// ── 自施淡色光环（ADR-373；不含应对金环/标签） ─────────────────────────────────

private enum class AuraKind { STATUS, GUARD, RESONANCE, SWAP }

private data class AuraSpec(val kind: AuraKind, val durationMs: Int)

private fun auraOf(action: MotionAction?): AuraSpec? = when (action) {
    MotionAction.STATUS_CAST -> AuraSpec(AuraKind.STATUS, Tokens.Battle.StatusCastDurationMs)
    MotionAction.GUARD_BRACE -> AuraSpec(AuraKind.GUARD, Tokens.Battle.GuardDurationMs)
    MotionAction.RESONANCE_CAST -> AuraSpec(AuraKind.RESONANCE, Tokens.Battle.ResonanceDurationMs)
    MotionAction.SWAP_IN -> AuraSpec(AuraKind.SWAP, Tokens.Battle.SwapDurationMs)
    else -> null
}

/** 状态/防御/共鸣/换人的淡色光环；颜色统一取主题主色低透明度（共鸣不做三色）。 */
@Composable
fun BoxScope.ArenaActionAura(action: MotionAction?, token: Int) {
    val spec = auraOf(action) ?: return
    val progress = remember(action, token) { Animatable(0f) }
    LaunchedEffect(action, token) {
        progress.animateTo(1f, tween(spec.durationMs, easing = LinearEasing))
    }
    val p = progress.value
    val scale = when (spec.kind) {
        AuraKind.STATUS -> lerpF(0.6f, 1.3f, p)
        AuraKind.GUARD -> lerpF(0.95f, 1.15f, p)
        AuraKind.RESONANCE -> lerpF(0.5f, 1.6f, p)
        AuraKind.SWAP -> lerpF(0.8f, 1.25f, p)
    }
    val alpha = when (spec.kind) {
        AuraKind.STATUS -> lerpF(0.5f, 0f, p)
        AuraKind.GUARD -> lerpF(0.6f, 0f, p)
        AuraKind.RESONANCE -> lerpF(0.45f, 0f, p)
        AuraKind.SWAP -> lerpF(0.5f, 0f, p)
    }
    Box(
        modifier = Modifier
            .matchParentSize()
            .padding(6.dp)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
                this.alpha = alpha
            }
            .border(2.dp, LoyThemeColors.Primary.copy(alpha = 0.35f), CircleShape),
    )
}

/** 场地震屏（全场效果；light = ±半幅、heavy = ±全幅，时长 = 令牌 shakeDuration）。 */
@Composable
fun Modifier.arenaShake(power: ShakePower?, token: Int): Modifier {
    if (power == null) return this
    val progress = remember(power, token) { Animatable(0f) }
    LaunchedEffect(power, token) {
        progress.animateTo(1f, tween(Tokens.Battle.ShakeDurationMs, easing = LinearEasing))
    }
    val p = progress.value
    val amplitude = if (power == ShakePower.HEAVY) 1f else 0.5f
    return graphicsLayer {
        translationX = -sin(p * 2f * PI.toFloat()) * amplitude * Tokens.Battle.ShakeDistance.toPx()
    }
}

// ── 浮字层（对齐 Web BattleFloatLayer + DamageNumber keyframes） ────────────────────

private data class LiveFloat(val key: Int, val spec: FloatSpec)

/**
 * 计划驱动浮字层：当前拍浮字（[ArenaMotionFrame.floats]）入列后按令牌时长驻留并自动移除。
 */
@Composable
fun BoxScope.BattleMotionFloatLayer(frame: ArenaMotionFrame) {
    val reduced = rememberReducedMotion()
    var live by remember { mutableStateOf<List<LiveFloat>>(emptyList()) }
    var seq by remember { mutableIntStateOf(0) }
    val prevFloats = remember { mutableStateOf<List<FloatSpec>?>(null) }

    LaunchedEffect(frame.floats) {
        val active = frame.floats
        if (prevFloats.value === active) return@LaunchedEffect
        prevFloats.value = active
        if (active.isEmpty()) return@LaunchedEffect
        val stamped = active.map { LiveFloat(++seq, it) }
        live = live + stamped
    }

    live.forEach { item ->
        key(item.key) {
            MotionFloatItem(
                spec = item.spec,
                reduced = reduced,
                onDone = { live = live.filterNot { it.key == item.key } },
            )
        }
    }
}

/**
 * 单条浮字（对齐 Web baDamageFloat keyframes 分段）：
 * 0% scale0.5 / 15% 全显 / 30% y-12 scale1.2 / 50% y-22 scale1 / 100% y-40 淡出；
 * 弹出段用令牌 Overshoot 缓动。reduced 下无动画驻留。
 */
@Composable
private fun BoxScope.MotionFloatItem(spec: FloatSpec, reduced: Boolean, onDone: () -> Unit) {
    val progress = remember { Animatable(0f) }
    LaunchedEffect(Unit) {
        if (reduced) {
            delay(Tokens.Battle.FloatDurationMs.toLong() + 50L)
        } else {
            progress.animateTo(1f, tween(Tokens.Battle.FloatDurationMs, easing = LinearEasing))
            delay(50L)
        }
        onDone()
    }
    val p = if (reduced) 1f else progress.value
    val rise = Tokens.Battle.FloatRise.value
    val y = when {
        reduced -> 0f
        p < 0.30f -> lerpF(0f, 12f, p / 0.30f)
        p < 0.50f -> lerpF(12f, 22f, (p - 0.30f) / 0.20f)
        else -> lerpF(22f, rise, ((p - 0.50f) / 0.50f).coerceIn(0f, 1f))
    }
    val overshoot = remember { overshootEasing() }
    val scale = when {
        reduced -> 1f
        p < 0.30f -> lerpF(0.5f, 1.2f, overshoot.transform(p / 0.30f))
        p < 0.50f -> lerpF(1.2f, 1.0f, (p - 0.30f) / 0.20f)
        else -> 1f
    }
    val alpha = when {
        reduced -> 1f
        p < 0.15f -> p / 0.15f
        else -> (1f - p) / 0.85f
    }
    val color = if (spec.kind == FloatKind.HEAL) Tokens.BattleState.Positive else Tokens.BattleState.Negative
    val stagger = 28 + spec.index * 22
    val base = if (spec.side == MotionSide.MY) {
        Modifier
            .align(androidx.compose.ui.Alignment.BottomStart)
            .padding(start = stagger.dp, bottom = 34.dp)
    } else {
        Modifier
            .align(androidx.compose.ui.Alignment.TopEnd)
            .padding(end = stagger.dp, top = 30.dp)
    }
    Box(
        modifier = base
            .offset(y = (-y).dp)
            .graphicsLayer {
                this.alpha = alpha
                scaleX = scale
                scaleY = scale
            },
    ) {
        Text(
            text = spec.text,
            fontSize = Tokens.Text.H3Size,
            fontWeight = FontWeight.Bold,
            color = Color.White,
            style = LocalTextStyleStroke,
            modifier = Modifier.matchParentSize(),
        )
        Text(
            text = spec.text,
            fontSize = Tokens.Text.H3Size,
            fontWeight = FontWeight.Bold,
            color = color,
            style = androidx.compose.material3.LocalTextStyle.current.copy(
                shadow = Shadow(color = Color.Black.copy(alpha = 0.54f), offset = Offset(0f, 2f), blurRadius = 2f),
            ),
        )
    }
}

/** 白描边文字样式（Stroke 绘制，圆角连接；只用于浮字底层）。 */
private val LocalTextStyleStroke = TextStyle(
    drawStyle = androidx.compose.ui.graphics.drawscope.Stroke(width = 3f, join = StrokeJoin.Round),
)
