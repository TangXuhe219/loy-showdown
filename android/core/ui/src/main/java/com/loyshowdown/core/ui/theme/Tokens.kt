package com.loyshowdown.core.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.TextUnit

/**
 * 设计令牌（Design Tokens）—— Android (Compose) 消费产物。
 *
 * ⚠️ 本文件由 tools/gen_tokens.py 从 packages/design-tokens/tokens.json (v1.18) 自动生成，
 * 禁止手改；改视觉 → 先改 tokens.json → 重跑生成器（ADR-046，L1-007/L1-008）。
 * 3 色约束（60-30-10）沿用；18 系属性色仅限数据可视化/属性标识场景，UI 界面装饰禁止消费。
 */
object Tokens {

    // ── 色彩令牌（tokens.json -> colors，浅色基准）──────────────────
    object Colors {
        val Primary = Color(0xFF5E7EA2)            // 主色（莫兰迪雾蓝）：品牌基调、主按钮、选中态
        val PrimaryHover = Color(0xFF4F6B8C)       // 主色悬停（Web/Android 交互态；Flutter 侧用 5% 白色叠层实现，无独立色值）
        val PrimarySoft = Color(0x335E7EA2)        // 主色淡底：选中底/浅容器
        val Secondary = Color(0xFFA8BCD6)          // 辅助色（30%）：主色浅调，卡片描边、次级区域（Web/Android 3 色约束；Flutter 侧 ColorScheme.secondary 复用 primary）
        val Accent = Color(0xFFED6F21)             // 强调色（10%）：CTA 按钮、重要标签
        val OnPrimary = Color(0xFFFFFFFF)          // 主色上的文字/图标（浅色主题白字；暗色主题改用深底以保证对比度）
        val Background = Color(0xFFFBF8F3)         // 界面一级背景（暖白）
        val BackgroundSecondary = Color(0xFFF4EFE7) // 界面二级背景（暖灰，区块交替）
        val Surface = Color(0xFFFFFFFF)            // 卡片/容器表面
        val SurfaceSecondary = Color(0x0D000000)   // 次级表面（黑 5%）：hover 叠层
        val SurfaceSecondaryStrong = Color(0x1A000000) // 强次级表面（黑 10%）
        val NavBackground = Color(0xE0FFFFFF)      // 导航容器背景（88% 半透明底）：顶部导航/底部 Tab 栏毛玻璃底
        val TextPrimary = Color(0xE3000000)        // 一级文本（黑 89%）
        val TextSecondary = Color(0x99000000)      // 二级文本（黑 60%）
        val TextTertiary = Color(0x66000000)       // 三级文本（黑 40%）：占位/提示/禁用
        val TextFourth = Color(0x33000000)         // 四级文本（黑 20%）
        val Divider = Color(0x33000000)            // 分割线/边框（黑 20%）
        val DividerStrong = Color(0x33000000)      // 强分割线（黑 20%，与 divider 同值；Flutter 统一 20% 单档，此键保留兼容）
        val Warning = Color(0xFFED6F21)            // 状态色：警告（陶土橙，Flutter AppColors.warning / HarmonyOS alert）
        val WarningBg = Color(0x1AED6F21)          // 警告底（10%）
        val WarningBorder = Color(0x4DED6F21)      // 警告边框（30%）
        val Error = Color(0xFFE84026)              // 状态色：错误（HarmonyOS 一级警示红，Flutter AppColors.error）
        val ErrorBg = Color(0x1AE84026)            // 错误底（10%）
        val ErrorBorder = Color(0x4DE84026)        // 错误边框（30%）
        val Success = Color(0xFF64BB5C)            // 状态色：成功（HarmonyOS 确认绿，Flutter confirm）
        val Info = Color(0xFF2196F3)               // 状态色：信息/新增（对齐 battleState.info）
        val TraitActive = Color(0xFF00695C)        // 语义色：特性加成标签前景（Teal 700，Flutter AppColors.traitActive）
        val TraitActiveBg = Color(0xFFE0F2F1)      // 语义色：特性加成标签背景（Teal 50，Flutter AppColors.traitActiveBg）
        val MarkClear = Color(0xFFE84026)          // 语义色：清印记标记（参考图红，现与 error 同值；独立登记便于后续语义分化）
    }

    // ── 暗色令牌（tokens.json -> colorsDark）────────────────────────
    // 与 Colors 逐项对齐；colorsDark 缺键（挂账项）不生成暗常量，消费方沿用浅色。
    object ColorsDark {
        val Primary = Color(0xFF7E9CC0)            // 主色暗色（雾蓝提亮）
        val PrimaryHover = Color(0xFF91ACC9)       // 主色悬停暗色（Web 交互态）
        val PrimarySoft = Color(0x337E9CC0)        // 主色淡底暗色（选中底）
        val Secondary = Color(0xFFA8BCD6)          // 辅助色暗色（与浅色同值，浅调蓝灰在暗底作次级描边）
        val Accent = Color(0xFFED6F21)             // 强调色暗色（与浅色同值）
        val OnPrimary = Color(0xFF1B1917)          // 主色上的文字/图标（暗色）：主色提亮后必须用深色文字（白字仅 2.3:1）
        val Background = Color(0xFF1B1917)         // 界面一级背景暗色（暖黑）
        val BackgroundSecondary = Color(0xFF26231F) // 界面二级背景暗色（暖黑阶梯 2）
        val Surface = Color(0xFF2A2E34)            // 卡片/容器表面暗色（微抬升）
        val SurfaceSecondary = Color(0x0DFFFFFF)   // 次级表面暗色（白 5%）
        val SurfaceSecondaryStrong = Color(0x1AFFFFFF) // 强次级表面暗色（白 10%）
        val NavBackground = Color(0xE02A2E34)      // 导航容器背景暗色（surface #2A2E34 提 88% 透明度）
        val TextPrimary = Color(0xE3FFFFFF)        // 一级文本暗色（白 89%）
        val TextSecondary = Color(0x99FFFFFF)      // 二级文本暗色（白 60%）
        val TextTertiary = Color(0x66FFFFFF)       // 三级文本暗色（白 40%）
        val TextFourth = Color(0x33FFFFFF)         // 四级文本暗色（白 20%）
        val Divider = Color(0x33FFFFFF)            // 分割线暗色（白 20%）
        val DividerStrong = Color(0x33FFFFFF)      // 强分割线暗色（白 20%，同值兼容）
        val Warning = Color(0xFFED6F21)            // 状态色：警告暗色（与浅色同值）
        val WarningBg = Color(0x1AED6F21)          // 警告底暗色（10%）
        val WarningBorder = Color(0x4DED6F21)      // 警告边框暗色（30%）
        val Error = Color(0xFFE84026)              // 状态色：错误暗色（与浅色同值，Flutter 暗色 error 亦用 #E84026）
        val ErrorBg = Color(0x1AE84026)            // 错误底暗色（10%）
        val ErrorBorder = Color(0x4DE84026)        // 错误边框暗色（30%）
        val Success = Color(0xFF64BB5C)            // 状态色：成功暗色（与浅色同值）
    }

    // ── 18 系属性色（tokens.json -> colors.type，Flutter typeBrandColors）──
    // ⚠️ 仅限数据可视化/属性标识场景（头像、图表、属性标签），UI 界面装饰禁止消费。
    object Type {
        val Normal = Color(0xFF90A4B8)                    // 普通
        val Grass = Color(0xFF6BB85C)                     // 草
        val Fire = Color(0xFFDD6E50)                      // 火
        val Water = Color(0xFF5B9BD5)                     // 水
        val Light = Color(0xFF5BA8D5)                     // 光
        val Ground = Color(0xFFB0965E)                    // 地
        val Ice = Color(0xFF6FCAD8)                       // 冰
        val Dragon = Color(0xFFD05268)                    // 龙
        val Electric = Color(0xFFD0AC28)                  // 电
        val Poison = Color(0xFF9C64BC)                    // 毒
        val Bug = Color(0xFF94AC44)                       // 虫
        val Fighting = Color(0xFFD4844A)                  // 武
        val Flying = Color(0xFF64B4CC)                    // 翼
        val Cute = Color(0xFFD06898)                      // 萌
        val Ghost = Color(0xFF7C64A4)                     // 幽
        val Dark = Color(0xFFA45474)                      // 恶
        val Machine = Color(0xFF45C49C)                   // 机械
        val Phantom = Color(0xFF888BDD)                   // 幻

        /** 英文名 → 中文名映射（权威来源：种子库 types.name_zh，非 tokens.json）。 */
        val zhNames = mapOf(
            "normal" to "普通", "grass" to "草", "fire" to "火", "water" to "水",
            "light" to "光", "ground" to "地", "ice" to "冰", "dragon" to "龙",
            "electric" to "电", "poison" to "毒", "bug" to "虫", "fighting" to "武",
            "flying" to "翼", "cute" to "萌", "ghost" to "幽", "dark" to "恶",
            "machine" to "机械", "phantom" to "幻",
        )

        /** 全部属性名（英文，遍历用）。 */
        val allNames: List<String> = listOf(
            "normal", "grass", "fire", "water", "light", "ground",
            "ice", "dragon", "electric", "poison", "bug", "fighting",
            "flying", "cute", "ghost", "dark", "machine", "phantom",
        )

        /** 全部属性名（中文，与 allNames 顺序一致）。 */
        val allChineseNames: List<String> = allNames.mapNotNull { zhNames[it] }

        /** 根据属性英文名返回品牌色；未知属性返回 Normal 兜底。 */
        fun fromName(name: String): Color = when (name.lowercase()) {
            "normal" -> Normal; "grass" -> Grass; "fire" -> Fire; "water" -> Water;
            "light" -> Light; "ground" -> Ground; "ice" -> Ice; "dragon" -> Dragon;
            "electric" -> Electric; "poison" -> Poison; "bug" -> Bug; "fighting" -> Fighting;
            "flying" -> Flying; "cute" -> Cute; "ghost" -> Ghost; "dark" -> Dark;
            "machine" -> Machine; "phantom" -> Phantom;
            else -> Normal
        }
    }

    // ── 18 系属性色暗色版（tokens.json -> colorsDark.type，提亮 L+12-15%）──
    // 暗色属性标识消费方经 Tokens.TypeDark 取值（浅色侧仍走 Tokens.Type）。
    object TypeDark {
        val Normal = Color(0xFFA8BACE)                    // 普通
        val Grass = Color(0xFF84CC74)                     // 草
        val Fire = Color(0xFFEE8868)                      // 火
        val Water = Color(0xFF7AB5E5)                     // 水
        val Light = Color(0xFF7EC0E8)                     // 光
        val Ground = Color(0xFFC4AC74)                    // 地
        val Ice = Color(0xFF8DDFE8)                       // 冰
        val Dragon = Color(0xFFE46C80)                    // 龙
        val Electric = Color(0xFFE0C448)                  // 电
        val Poison = Color(0xFFB480D0)                    // 毒
        val Bug = Color(0xFFACC460)                       // 虫
        val Fighting = Color(0xFFE89C60)                  // 武
        val Flying = Color(0xFF80CCDE)                    // 翼
        val Cute = Color(0xFFE484B4)                      // 萌
        val Ghost = Color(0xFF9480BC)                     // 幽
        val Dark = Color(0xFFBC6C8C)                      // 恶
        val Machine = Color(0xFF5DD8B0)                   // 机械
        val Phantom = Color(0xFFA0A4EC)                   // 幻
    }

    // ── 间距令牌（tokens.json -> spacing，单位 dp） ──────────────────────
    object Spacing {
        val Hairline: Dp = 1.dp
        val Chip: Dp = 2.dp
        val Micro: Dp = 3.dp
        val Xs: Dp = 4.dp
        val Sm: Dp = 8.dp
        val Md: Dp = 12.dp
        val Lg: Dp = 16.dp
        val Xl: Dp = 20.dp
        val Xxl: Dp = 24.dp
        val Xxxl: Dp = 32.dp
        val Section: Dp = 48.dp
        val S6: Dp = 6.dp
        val S10: Dp = 10.dp
        val S14: Dp = 14.dp
        val S18: Dp = 18.dp
        val S28: Dp = 28.dp
        val S40: Dp = 40.dp
    }

    // ── 圆角令牌（tokens.json -> borderRadius，单位 dp） ──────────────────────
    object Radius {
        val Sm: Dp = 4.dp
        val Md: Dp = 8.dp
        val Lg: Dp = 12.dp
        val Xl: Dp = 16.dp
        val Xxl: Dp = 20.dp
        val Xxxl: Dp = 24.dp
        val Card: Dp = 28.dp
        val Ctrl: Dp = 12.dp
        val Pill: Dp = 20.dp
        val Full: Dp = 9999.dp
        val Ico: Dp = 11.dp
        val Chip: Dp = 9.dp
        val R6: Dp = 6.dp
        val R10: Dp = 10.dp
        val R14: Dp = 14.dp
        val R18: Dp = 18.dp
        val Round: Dp = 999.dp
    }

    // ── 文字令牌（tokens.json -> typography，字号单位 sp）──────────────
    object Text {
        // 权威字体回退链（tokens.json typography.fontFamily）；
        // 实际挂载见 Theme.kt HarmonyFontFamily（res/font 三个 ttf 随包分发）。
        const val FontFamily: String = "'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif"
        val H1Size: TextUnit = 30.sp
        const val H1Weight: Int = 700
        const val H1LineHeight: Float = 1.2f
        val H2Size: TextUnit = 24.sp
        const val H2Weight: Int = 700
        const val H2LineHeight: Float = 1.25f
        val H3Size: TextUnit = 20.sp
        const val H3Weight: Int = 700
        const val H3LineHeight: Float = 1.3f
        val BodySize: TextUnit = 16.sp
        const val BodyWeight: Int = 400
        const val BodyLineHeight: Float = 1.5f
        val BodySmallSize: TextUnit = 14.sp
        const val BodySmallWeight: Int = 400
        const val BodySmallLineHeight: Float = 1.43f
        val BodySecondarySize: TextUnit = 13.sp
        const val BodySecondaryWeight: Int = 400
        const val BodySecondaryLineHeight: Float = 1.5f
        val CaptionSize: TextUnit = 12.sp
        const val CaptionWeight: Int = 400
        const val CaptionLineHeight: Float = 1.33f
        val CaptionSecondarySize: TextUnit = 11.sp
        const val CaptionSecondaryWeight: Int = 400
        const val CaptionSecondaryLineHeight: Float = 1.45f
        val TinySize: TextUnit = 10.sp
        const val TinyWeight: Int = 400
        const val TinyLineHeight: Float = 1.4f
        val DisplayLargeSize: TextUnit = 56.sp
        const val DisplayLargeWeight: Int = 300
        const val DisplayLargeLineHeight: Float = 1.07f
        val DisplayMediumSize: TextUnit = 48.sp
        const val DisplayMediumWeight: Int = 300
        const val DisplayMediumLineHeight: Float = 1.1f
        val DisplaySmallSize: TextUnit = 38.sp
        const val DisplaySmallWeight: Int = 300
        const val DisplaySmallLineHeight: Float = 1.16f
        val TitleLargeSize: TextUnit = 18.sp
        const val TitleLargeWeight: Int = 500
        const val TitleLargeLineHeight: Float = 1.33f
        val TitleMediumSize: TextUnit = 16.sp
        const val TitleMediumWeight: Int = 500
        const val TitleMediumLineHeight: Float = 1.38f
        val TitleSmallSize: TextUnit = 14.sp
        const val TitleSmallWeight: Int = 500
        const val TitleSmallLineHeight: Float = 1.43f
        val TitleTabSize: TextUnit = 15.sp
        const val TitleTabWeight: Int = 500
        const val TitleTabLineHeight: Float = 1.33f
        val LabelLargeSize: TextUnit = 12.sp
        const val LabelLargeWeight: Int = 500
        const val LabelLargeLineHeight: Float = 1.33f
        val LabelMediumSize: TextUnit = 12.sp
        const val LabelMediumWeight: Int = 500
        const val LabelMediumLineHeight: Float = 1.2f
        val LabelSmallSize: TextUnit = 12.sp
        const val LabelSmallWeight: Int = 500
        const val LabelSmallLineHeight: Float = 1.2f
        // ── 字距令牌（tokens.json typography.letterSpacing，单位 sp）────
        object LetterSpacing {
            val Display: TextUnit = (-0.44).sp
            val Title: TextUnit = (-0.22).sp
            val Body: TextUnit = (-0.14).sp
            val Label: TextUnit = (-0.1).sp
            val Code: TextUnit = 4.0.sp
        }
    }

    // ── 阴影令牌（tokens.json -> shadows，解析为 offset/blur/alpha）────
    object Shadows {
        val CardOffset: Dp = 2.dp
        val CardOffsetX: Dp = 0.dp
        val CardOffsetY: Dp = 2.dp
        val CardBlur: Dp = 6.dp
        const val CardAlpha: Float = 0.06f
        val CardColor: Color = Color(0xFF000000)
        val SmOffset: Dp = 1.dp
        val SmOffsetX: Dp = 0.dp
        val SmOffsetY: Dp = 1.dp
        val SmBlur: Dp = 2.dp
        const val SmAlpha: Float = 0.05f
        val SmColor: Color = Color(0xFF000000)
        val MdOffset: Dp = 3.dp
        val MdOffsetX: Dp = 0.dp
        val MdOffsetY: Dp = 3.dp
        val MdBlur: Dp = 8.dp
        const val MdAlpha: Float = 0.06f
        val MdColor: Color = Color(0xFF000000)
        val LgOffset: Dp = 6.dp
        val LgOffsetX: Dp = 0.dp
        val LgOffsetY: Dp = 6.dp
        val LgBlur: Dp = 14.dp
        const val LgAlpha: Float = 0.08f
        val LgColor: Color = Color(0xFF000000)
        val XlOffset: Dp = 12.dp
        val XlOffsetX: Dp = 0.dp
        val XlOffsetY: Dp = 12.dp
        val XlBlur: Dp = 24.dp
        const val XlAlpha: Float = 0.09f
        val XlColor: Color = Color(0xFF000000)
        val ProductOffsetX: Dp = 3.dp
        val ProductOffsetY: Dp = 5.dp
        val ProductBlur: Dp = 30.dp
        const val ProductAlpha: Float = 0.22f
        val ProductColor: Color = Color(0xFF000000)
    }

    // ── 卡片抬升（自 shadows.card 派生的 Compose elevation 档，非 tokens.json 直接键）──
    object Card {
        /** 卡片默认抬升（dp）：浅窄阴影档。 */
        val Elevation: Dp = 2.dp
        /** 卡片按压态抬升（dp）。 */
        val ElevationPressed: Dp = 3.dp
    }

    // ── 动画令牌（tokens.json -> animation）───────────────────────────
    object Anim {
        const val DurationMicroMs = 100
        const val DurationFastMs = 150
        const val DurationNormalMs = 300
        const val DurationSlowMs = 500
        const val EasingName: String = "cubic-bezier(0.4, 0, 0.2, 1)"
        const val EasingEnter: String = "cubic-bezier(0, 0, 0.2, 1)"
        const val EasingExit: String = "cubic-bezier(0.4, 0, 1, 1)"
        const val EasingMove: String = "cubic-bezier(0.33, 0, 0.25, 1)"
        const val DurationCollapseMs = 220
        const val DurationSwitchMs = 220
        const val ScaleEnter: Float = 0.985f
        const val PressScale: Float = 0.96f
        val LiftHover: Dp = 3.dp
    }

    // ── 战斗动效令牌（tokens.json -> animation.battle，ADR-336）──────
    object Battle {
        const val FloatDurationMs = 900
        val FloatRise: Dp = 40.dp
        const val PopDurationMs = 150
        const val Overshoot: String = "cubic-bezier(0.34, 1.56, 0.64, 1)"
        const val LungeDurationMs = 260
        val LungeDistance: Dp = 18.dp
        const val ShakeDurationMs = 320
        val ShakeDistance: Dp = 6.dp
        const val FlashDurationMs = 180
        const val SwapDurationMs = 560
        val SwapDistance: Dp = 72.dp
        const val StatusCastDurationMs = 360
        val StatusCastRise: Dp = 10.dp
        const val GuardDurationMs = 300
        val GuardDistance: Dp = 10.dp
        const val ResonanceDurationMs = 620
        val ResonanceRise: Dp = 12.dp
        const val FaintDurationMs = 520
        const val FaintCollapseDurationMs = 720
        val FaintShakeDistance: Dp = 5.dp
        const val FaintEndScale: Float = 0.72f
        const val FaintEndOpacity: Float = 0.2f
        const val HpTrailDurationMs = 600
    }

    // ── 图标几何令牌（tokens.json -> icon） ──────────────────────
    object Icon {
        val Standard: Dp = 24.dp
        val SafeArea: Dp = 22.dp
        val Stroke: Dp = 1.5.dp
        val ThinStroke: Dp = 1.3.dp
        val Gap: Dp = 1.3.dp
        val OuterRadius: Dp = 3.dp
        val InnerRadius: Dp = 1.5.dp
        val SolidBadge: Dp = 8.dp
    }

    // ── 组件/布局尺寸令牌（tokens.json -> dimensions） ──────────────────────
    object Dimensions {
        val GlobalNavHeight: Dp = 56.dp
        val SubNavHeight: Dp = 48.dp
        val StickyBarHeight: Dp = 56.dp
        val SearchInputHeight: Dp = 40.dp
        val IconButtonSize: Dp = 40.dp
        val MinTouchTarget: Dp = 40.dp
        val ContentMaxWidth: Dp = 1280.dp
        val TextContentMaxWidth: Dp = 960.dp
        val DialogMaxWidth: Dp = 400.dp
        val BottomNavHeight: Dp = 84.dp
        val BottomNavMinContentHeight: Dp = 48.dp
    }

    // ── 响应式断点令牌（tokens.json -> breakpoints） ──────────────────────
    object Breakpoints {
        val Tablet: Dp = 600.dp
        val Desktop: Dp = 840.dp
        val Large: Dp = 1200.dp
    }

    // ── 章节标题令牌（tokens.json -> sectionLabel） ──────────────────────
    // 两端共用：Web PanelLabel（1.5px 顶线 + 16 上内距 + 22/600/-0.3）与 Android 消费同组。
    object SectionLabel {
        val TopBorderWidth: Dp = 1.5.dp
        val PaddingTop: Dp = 16.dp
        val FontSize: TextUnit = 22.sp
        const val FontWeight: Int = 600
        val LetterSpacing: TextUnit = (-0.3).sp
    }

    // ── 品牌主标题令牌（tokens.json -> brandTitle） ──────────────────────
    object BrandTitle {
        val FontSize: TextUnit = 36.sp
        const val FontWeight: Int = 600
        val LetterSpacing: TextUnit = (-0.5).sp
    }

    // ── 下拉筛选控件令牌（tokens.json -> controlDropdown） ────────────────
    // 两端共用：Web shared-ui Dropdown trigger 与 Android FilterDropdown 同源。
    object ControlDropdown {
        val CompactPaddingTop: Dp = 7.dp
        val CompactPaddingBottom: Dp = 7.dp
        val CompactPaddingStart: Dp = 9.dp
        val CompactPaddingEnd: Dp = 26.dp
        val CompactRadius: Dp = 12.dp
        val CompactMinWidth: Dp = 78.dp
        val BorderWidth: Dp = 1.5.dp
        val LabelGap: Dp = 4.dp
        val CompactFontSize: TextUnit = 13.sp
        val LabelFontSize: TextUnit = 12.sp
    }

    // ── 精灵网格/卡片令牌（tokens.json -> cardGrid） ──────────────────────
    object CardGrid {
        const val ColumnsCompact: Int = 4
        const val ColumnsMedium: Int = 5
        const val ColumnsExpanded: Int = 6
        const val ColumnsWide: Int = 8
        val CardRadius: Dp = 16.dp
        val ImageRadius: Dp = 10.dp
        val CardPadding: Dp = 6.dp
        val TitleGap: Dp = 3.dp
        val TitleMarginTop: Dp = 4.dp
        val IconRowGap: Dp = 2.dp
        val TypeIconSize: Dp = 14.dp
        // numberFontSize = 'clamp(8px, 2.6cqi, 9px)'（cqi 流式字号，Web 专用；Compose 侧按卡宽自行 clamp）
        // nameFontSize = 'clamp(9px, 5cqi, 14px)'（cqi 流式字号，Web 专用；Compose 侧按卡宽自行 clamp）
        // badgeFontSize = 'clamp(9px, 4cqi, 11px)'（cqi 流式字号，Web 专用；Compose 侧按卡宽自行 clamp）
    }

    // ── 多条件结果列表卡令牌（tokens.json -> listCard） ──────────────────────
    object ListCard {
        val PrimaryAvatarSize: Dp = 44.dp
        val PrimaryAvatarRadius: Dp = 11.dp
        val TypeIconSize: Dp = 14.dp
        val FormCountFontSize: TextUnit = 11.sp
        val SubCardIndent: Dp = 56.dp
        val SubCardPaddingV: Dp = 8.dp
        val SubCardPaddingH: Dp = 12.dp
        val SubCardRadius: Dp = 10.dp
        val SubCardFontSize: TextUnit = 13.sp
        val TraitIconSize: Dp = 20.dp
        val SkillIconSize: Dp = 20.dp
        val SkillIconRadius: Dp = 6.dp
        val SkillIconFontSize: TextUnit = 10.sp
    }

    // ── 图鉴工具栏按钮令牌（tokens.json -> toolbar） ──────────────────────
    object Toolbar {
        val SearchBtnPaddingV: Dp = 8.dp
        val SearchBtnPaddingH: Dp = 14.dp
        val SearchBtnRadius: Dp = 12.dp
        val SearchBtnFontSize: TextUnit = 13.sp
        val ClearBtnPaddingV: Dp = 10.dp
        val ClearBtnPaddingH: Dp = 18.dp
        val ClearBtnRadius: Dp = 12.dp
        val ClearBtnFontSize: TextUnit = 14.sp
        val SortBtnSize: Dp = 32.dp
        val SortBtnRadius: Dp = 10.dp
        val SortBtnFontSize: TextUnit = 14.sp
        val ControlGap: Dp = 6.dp
    }

    // ── 速度线五档分级色（tokens.json -> speedTier，不随主题切换）─────
    object SpeedTier {
        val High = Color(0xFFE84026)
        val MidHigh = Color(0xFFED6F21)
        val Mid = Color(0xFFFF9800)
        val MidLow = Color(0xFF64BB5C)
        // low：跟随主色（消费 Tokens.Colors.Primary 随主题，勿写死独立蓝）
    }

    // ── 战斗语义状态色（tokens.json -> battleState，固定不随主题切换）──
    // 双端 Material 系散落硬编码收敛（ADR-046 §五）；跨端分歧项（治疗/能量/麻痹/克制）
    // 挂账未收敛，见 tokens.json battleState 组说明。
    object BattleState {
        val Positive = Color(0xFF4CAF50)                        // 正向极性
        val Negative = Color(0xFFF44336)                        // 负向极性·主红
        val Danger = Color(0xFFE53935)                          // 风险警示红
        val Stun = Color(0xFFFF9800)                            // 眩晕/中段警示橙
        val Warn = Color(0xFFF57C00)                            // 中档警示深橙
        val Poison = Color(0xFF9C27B0)                          // 中毒/状态紫
        val Info = Color(0xFF2196F3)                            // 信息蓝
        val Gold = Color(0xFFFFC107)                            // 首领金
        val Freeze = Color(0xFF00BCD4)                          // 冻结青
        val Paralysis = Color(0xFFFFB300)                       // 麻痹琥珀
        val Parasite = Color(0xFFE91E63)                        // 寄生粉
        val Weak = Color(0xFF9C4A45)                            // 受克制/劣势语义
        val Resist = Color(0xFF3E7A37)                          // 抗性/优势语义
    }

    // ── 属性浅色背景 + 暗色 chip 底（tokens.json -> typeBackground）────
    // 手工移植自 Flutter typeSurfaceColors 的独立实色（非 type 色 8% 叠白推导值）。
    object TypeBackground {
        val Normal = Color(0xFFEDF1F5)
        val Grass = Color(0xFFECF6E8)
        val Fire = Color(0xFFFDEDE6)
        val Water = Color(0xFFE8F2FB)
        val Light = Color(0xFFE8F2FA)
        val Ground = Color(0xFFF4EFE0)
        val Ice = Color(0xFFE8F6FA)
        val Dragon = Color(0xFFFCE8EC)
        val Electric = Color(0xFFFCF6D8)
        val Poison = Color(0xFFF4ECF8)
        val Bug = Color(0xFFF0F6E0)
        val Fighting = Color(0xFFFCEEE0)
        val Flying = Color(0xFFE8F4FA)
        val Cute = Color(0xFFFCEEF4)
        val Ghost = Color(0xFFF0ECF8)
        val Dark = Color(0xFFF8ECF0)
        val Machine = Color(0xFFE8F8F2)
        val Phantom = Color(0xFFF0F0FC)
        val ChipDark = Color(0xFF1E293B)
    }

    // ── 排名/奖牌语义色（tokens.json -> ranking，数据可视化域）──────
    object Ranking {
        val MedalGold = Color(0xFFFFD700)
        val MedalSilver = Color(0xFFC0C0C0)
        val MedalBronze = Color(0xFFCD7F32)
        val MetallicGold = Color(0xFFD4AF37)
    }

    // ── 浮窗域语义色（tokens.json -> overlay，固定不随主题切换）────
    object Overlay {
        val Surface = Color(0xFF1F2933)
        val Accent = Color(0xFF4A90D9)
        val TextSecondary = Color(0xFF555555)
        val Danger = Color(0xFFD94A4A)
        val Grey = Color(0xFF8C8C8C)
        val Warning = Color(0xFFFFA726)
        val WarningInk = Color(0xFF5B3A00)
        val Ink = Color(0xFF222222)
        val DeepBg = Color(0xFF1A1A2E)
        val WhiteTranslucent = Color(0xCCFFFFFF)
    }

}
