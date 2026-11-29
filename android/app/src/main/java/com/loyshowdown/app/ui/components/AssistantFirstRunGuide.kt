package com.loyshowdown.app.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.app.R
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 首次使用 · 聚光灯引导（2026-10-28 用户反馈「缺乏真正的引导」）。
 *
 * 实际实现效果：
 * - 半透明遮罩盖住整页，只在 [target]（入口卡在窗口内的矩形）处挖一个洞；
 * - 洞下方（空间不足时上方）浮一张说明卡：标题 + 正文 + 进度 + 主/次按钮；
 * - 点遮罩空白处 = 「稍后再说」（不写持久标记，下次启动还会出现）。
 *
 * 为什么用洞 + 浮卡而不是纯弹窗：用户必须能看见被指的那张卡，才建立
 * 「点这里 → 打开准备清单」的因果关系（这正是此前缺的一环）。
 *
 * ✅ L1-003（纯渲染，无业务状态）/ L1-007（颜色间距取令牌）
 */
@Composable
fun AssistantFirstRunSpotlight(
    target: Rect?,
    /** 引导层原点在窗口中的位置（target 为窗口坐标，需换算到引导层本地坐标）。 */
    origin: Offset,
    title: String,
    body: String,
    primaryText: String,
    secondaryText: String,
    progressText: String?,
    hintText: String,
    onPrimary: () -> Unit,
    onSecondary: () -> Unit,
) {
    val density = LocalDensity.current
    // boundsInWindow → 引导层本地坐标（引导层可能被 Scaffold 的系统栏内边距下移）。
    val localTarget = target?.let {
        Rect(it.left - origin.x, it.top - origin.y, it.right - origin.x, it.bottom - origin.y)
    }
    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .semantics { testTag = "assistant_first_run_guide" },
    ) {
        val screenHeightPx = with(density) { maxHeight.toPx() }
        /** 屏高 dp（padding 钳制上界；与 screenHeightPx 同源）。 */
        val screenHeightDp = maxHeight
        // 目标下方放不下浮卡（约 260dp）就改放上方。
        val calloutSpacePx = with(density) { 300.dp.toPx() }
        val placeBelow = localTarget == null || localTarget.bottom + calloutSpacePx <= screenHeightPx
        // @Composable 取色必须在组合期完成，DrawScope 内不能读 LoyThemeColors。
        val ringColor = LoyThemeColors.Primary.copy(alpha = 0.9f)

        // 遮罩 + 挖洞：Clear 只在离屏层内生效，洞外遮罩保留、洞内透出真实页面。
        // 命中判定按洞的矩形分流：点洞 = 等价于点被指的那张卡（主按钮动作），点遮罩空白 = 稍后再说。
        Canvas(
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
                .pointerInput(localTarget) {
                    detectTapGestures { offset ->
                        val insideHole = localTarget != null &&
                            offset.x >= localTarget.left &&
                            offset.x <= localTarget.right &&
                            offset.y >= localTarget.top &&
                            offset.y <= localTarget.bottom
                        if (insideHole) onPrimary() else onSecondary()
                    }
                },
        ) {
            drawRect(Color.Black.copy(alpha = 0.62f))
            if (localTarget != null) {
                val inflate = 6.dp.toPx()
                val topLeft = Offset(localTarget.left - inflate, localTarget.top - inflate)
                val holeSize = Size(localTarget.width + inflate * 2, localTarget.height + inflate * 2)
                val corner = CornerRadius(Tokens.Radius.Xl.toPx())
                drawRoundRect(
                    color = Color.Transparent,
                    topLeft = topLeft,
                    size = holeSize,
                    cornerRadius = corner,
                    blendMode = BlendMode.Clear,
                )
                drawRoundRect(
                    color = ringColor,
                    topLeft = topLeft,
                    size = holeSize,
                    cornerRadius = corner,
                    style = Stroke(width = 1.5.dp.toPx()),
                )
            }
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = Tokens.Spacing.Xl)
                .padding(
                    // 2026-11-11 崩溃修复（线上 native_crash「Padding must be non-negative」，
                    // 1.0.27 build 29 实机栈指向本 composable：AssistantFirstRunSpotlight）：
                    // 两式都在「把浮卡推离目标」，但 localTarget 是**引导层本地坐标**，
                    // 而 screenHeightPx 取的是 BoxWithConstraints 的 maxHeight；目标落在可视区外
                    // （或 origin 偏移与本层不一致）时 `screenHeightPx - localTarget.top` 为负
                    // ⇒ padding 收到负 dp ⇒ Compose 抛 IllegalArgumentException，直接崩进程。
                    // 钳制到 [0, 屏高]：语义不变（仍按目标位置推开），异常输入不再致命。
                    top = if (placeBelow && localTarget != null) {
                        (with(density) { localTarget.bottom.toDp() }).coerceIn(0.dp, screenHeightDp) + Tokens.Spacing.Lg
                    } else {
                        Tokens.Spacing.Xl
                    },
                    bottom = if (!placeBelow && localTarget != null) {
                        (with(density) { (screenHeightPx - localTarget.top).toDp() })
                            .coerceIn(0.dp, screenHeightDp) + Tokens.Spacing.Lg
                    } else {
                        Tokens.Spacing.Xl
                    },
                ),
            verticalArrangement = if (placeBelow) Arrangement.Top else Arrangement.Bottom,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            if (localTarget != null) {
                // 洞外的小提示胶囊：明确「这就是要点的地方」。
                Text(
                    text = hintText,
                    fontSize = Tokens.Text.CaptionSize,
                    fontWeight = FontWeight.SemiBold,
                    color = Color.White,
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
            }
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .shadow(12.dp, RoundedCornerShape(Tokens.Radius.Xl))
                    .clip(RoundedCornerShape(Tokens.Radius.Xl))
                    .background(MaterialTheme.colorScheme.surface)
                    .padding(Tokens.Spacing.Xl),
                horizontalAlignment = Alignment.Start,
            ) {
                if (progressText != null) {
                    Text(
                        text = progressText,
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        fontWeight = FontWeight.Bold,
                        color = LoyThemeColors.Primary,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                }
                Text(
                    text = title,
                    fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                    lineHeight = 22.sp,
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = body,
                    fontSize = Tokens.Text.BodySecondarySize,
                    color = LoyThemeColors.TextSecondary,
                    lineHeight = 20.sp,
                )
                Spacer(Modifier.height(Tokens.Spacing.Lg))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TextButton(onClick = onSecondary, modifier = Modifier.weight(1f)) {
                        Text(
                            text = secondaryText,
                            fontSize = Tokens.Text.BodySecondarySize,
                            color = LoyThemeColors.TextSecondary,
                        )
                    }
                    Button(
                        onClick = onPrimary,
                        modifier = Modifier.weight(1f),
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                    ) {
                        Text(text = primaryText, fontSize = Tokens.Text.BodySecondarySize)
                    }
                }
            }
        }
    }
}

/** 首次引导的三步文案（下一步骤在浮卡里用同一套字符串，避免文案漂移）。 */
@Composable
fun assistantOnboardingStepText(step: Int): Triple<String, String, String> = when (step) {
    0 -> Triple(
        stringResource(R.string.assistant_onboarding_step1_title),
        stringResource(R.string.assistant_onboarding_step1_body),
        stringResource(R.string.assistant_onboarding_step1_primary),
    )
    1 -> Triple(
        stringResource(R.string.assistant_onboarding_step2_title),
        stringResource(R.string.assistant_onboarding_step2_body),
        stringResource(R.string.assistant_onboarding_step2_primary),
    )
    else -> Triple(
        stringResource(R.string.assistant_onboarding_step3_title),
        stringResource(R.string.assistant_onboarding_step3_body),
        stringResource(R.string.assistant_onboarding_step3_primary),
    )
}
