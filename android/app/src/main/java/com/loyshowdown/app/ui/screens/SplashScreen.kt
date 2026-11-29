package com.loyshowdown.app.ui.screens

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.painter.BitmapPainter
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.app.R
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import kotlinx.coroutines.delay

/** 启动页图标边长（对齐 Flutter 120vp）。 */
private val SPLASH_ICON_SIZE = 120.dp

/**
 * 启动/闪屏页（每日首次启动展示，对齐 Flutter splash_page.dart）。
 *
 * 展示应用品牌标识，1.5 秒后结束（用户确认时长，对齐 splash_provider 1500ms；
 * 2026-09-16 前为固定 2s，本批对齐参考端）。全屏布局，无 TopAppBar。
 *
 * 可见性控制（P1-2 修复「路由不可达」）：
 * - 生产路径 = 壳层 [com.loyshowdown.app.viewmodel.ShellViewModel] 每日判定 +
 *   全屏 overlay（对齐 Flutter `home = splashVisible ? SplashPage : MainShell`
 *   的条件渲染语义，非路由 push），此时传 autoNavigate=false 由外部控制隐藏；
 * - `"splash"` 路由保留为调试/兜底入口（自动计时后导航主页）。
 *
 * @param onNavigateToMain 展示结束后跳转主页面的回调（autoNavigate=false 时不调用）
 * @param autoNavigate true = 页内 1.5s 计时后自动回调；false = 由外部（壳层 overlay）控制隐藏
 *
 * 视觉对齐（2026-08-23 初版；2026-09-16 换真实 launcher 图标）：
 * - 全屏背景 surface（浅色模式纯白）
 * - 居中应用图标 120×120（真实 launcher 图标 mipmap/ic_launcher，对齐 Flutter
 *   assets/icons/app_logo.png——其来源即 Android launcher icon）
 * - 图标下方 24vp 间距，应用名「Loy Showdown · 洛奕对战平台」（Title_M 24sp Bold 主文本色）
 * - 应用名下方 8vp 间距，slogan「做最专业的第三方洛克王国PVP工具」（Body_M 14sp Regular 三级文本色）
 *
 * ✅ 符合 L1-003（UI 零业务逻辑）
 * ✅ 符合 L1-007（令牌化 UI）
 * ✅ 符合 L2-005~008（Compose 编码规范）
 */
@Composable
internal fun SplashScreen(
    onNavigateToMain: () -> Unit,
    autoNavigate: Boolean = true,
) {
    // 1.5 秒后结束（仅自动模式；壳层 overlay 模式由 ShellViewModel 计时控制）。
    LaunchedEffect(Unit) {
        if (autoNavigate) {
            delay(1500L)
            onNavigateToMain()
        }
    }

    // 应用图标 120×120 vp（对齐 Flutter 120vp）
    //
    // ⚠️ 这里**不能**用 `painterResource(R.mipmap.ic_launcher)`：在 API ≥ 26 上该资源解析到
    // `mipmap-anydpi-v26/ic_launcher.xml`（自适应图标本质是 XML），而 `painterResource`
    // 只接受 VectorDrawable 与光栅图，会抛
    // `IllegalArgumentException: Only VectorDrawables and rasterized asset types are supported`。
    // 崩溃发生在写入「今日已展示」标记之前，导致**每日首次启动反复崩溃、新装进不去应用**。
    //
    // 修法：走平台 Drawable（自适应图标与各密度 PNG 都能正确取到），画进 Bitmap 交给
    // BitmapPainter。Bitmap 的创建与绘制收敛在 `remember` 内（L1-009：渲染入口不得创建大对象），
    // 并随图标边长（密度变化）重建。
    val context = LocalContext.current
    val iconSidePx = with(LocalDensity.current) { SPLASH_ICON_SIZE.roundToPx() }
    val iconPainter = remember(context, iconSidePx) {
        context.getDrawable(R.mipmap.ic_launcher)?.let { drawable ->
            val bitmap = Bitmap.createBitmap(iconSidePx, iconSidePx, Bitmap.Config.ARGB_8888)
            drawable.setBounds(0, 0, iconSidePx, iconSidePx)
            drawable.draw(Canvas(bitmap))
            BitmapPainter(bitmap.asImageBitmap())
        }
    }

    // USS 统一标识（§4.7）：对齐 Flutter splash_page 的 scaffold_splash。
    Surface(
        modifier = Modifier
            .fillMaxSize()
            .semantics { testTag = "scaffold_splash" },
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Xl),
        ) {
            // 图标：getDrawable 兜底返回 null 时整块省略（不崩、不影响文案与计时）
            iconPainter?.let { painter ->
                Image(
                    painter = painter,
                    contentDescription = stringResource(R.string.splash_app_name),
                    modifier = Modifier.size(SPLASH_ICON_SIZE),
                )
            }

            Spacer(Modifier.height(Tokens.Spacing.Xxl))

            // ── 应用名（Title_M 24sp Bold，主文本色） ──
            Text(
                text = stringResource(R.string.splash_title),
                style = MaterialTheme.typography.headlineMedium,
                fontSize = Tokens.Text.H2Size,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
                color = LoyThemeColors.TextPrimary,
            )

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 标语（Body_M 14sp Regular，三级文本色） ──
            Text(
                text = stringResource(R.string.splash_slogan),
                style = MaterialTheme.typography.bodyMedium,
                fontSize = Tokens.Text.BodySmallSize,
                fontWeight = FontWeight.Normal,
                textAlign = TextAlign.Center,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}
