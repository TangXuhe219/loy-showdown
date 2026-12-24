package com.loyshowdown.app.overlay

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.TextButton
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.app.R
import com.loyshowdown.app.capture.BannerEvidenceRing
import com.loyshowdown.app.capture.ProtocolCaptureHints
import com.loyshowdown.app.capture.ProtocolCaptureProbe
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.core.ui.components.PetHeadImage
import com.loyshowdown.core.ui.theme.LoyPalette
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.theme.loyPalette
import kotlinx.coroutines.launch

/**
 * 战斗浮窗面板（Compose，2026-08-23 架构一致性重做 + 2026-08-28 纯展示化）。
 *
 * 实际实现效果（2026-08-28 移除手动操作，改为**纯展示**）：
 * - **单窗口 + 内部 5 tab**（2026-10-22 对齐 Windows 五分区，ADR-144 / ADR-181 P1）：
 *   ①血能 ②我方技能 ③敌方技能 ④AI军师 ⑤回合动态；
 *   tab 条本身即折叠/展开交互——点一个 tab 展开、点同名 tab 收起（[activeTab] = -1 全部收起），
 *   收起时窗口只留顶部标题条 + 5 个 tab（高度 ≈ [BattleOverlayWindow] 收起态）。
 * - 配色取自 [loyPalette]（跟随系统深浅色，2026-08-28 启用），替代旧硬编码色值；
 * - 顶部标题条（[palette.surfaceSecondary]，高度略高于标题）为拖拽带：点击收起/展开由
 *   [BattleOverlayWindow] OnTouchListener 接管，拖拽移动同样经该条带；
 * - **纯展示（无任何交互按钮）**：浮窗只读呈现——双方 HP/生命格 + 速度线（①）、
 *   我方技能与可能伤害（②）、敌方技能/可能配置（③）、AI 军师（④）、协议回合/名单 + 动作日志（⑤）。
 * - 自动记录（[autoMode]）：**参战态**标题条追加「记录状态」（识别中 / 记录中 / 已结束）；
 *   观战态与判定未落定不显示（ADR-414 AD-3 三砍①：无任何角标/pill）。
 * - 引擎未就绪（[OverlayState.ready] == false）：展开任一 tab 均显示「引擎未就绪」+
 *   [OverlayState.startError]，**不渲染**任何精灵名/技能/数值（D5 / 实施规范 §6.2）。
 * - **观战态（ADR-414 AD-3 二轮修订，2026-11-26）**：头行纯文字「观战模式 · 不进行推算」+
 *   只留「回合动态」一段；血能与场面 / 技能区 / 军师 / 推断 / 速度线**全部不渲染**且不留
 *   说明行、不加任何角标 / pill、无面板内模式仲裁入口。判定未落定（unknown）期只渲染模式无关
 *   的「回合动态」，不出现任何模式声明类提示文案（模式由 [BattleViewModeMachine] 判定）。
 *
 * @param state 实时对局快照（含引擎扩展字段；`viewMode` 由窗口层写入**稳定化后**的模式）
 * @param aiRecommendation AI MCTS 推荐动作（null = 无推荐）
 * @param onAction 保留槽位（纯展示模式下不再触发；仅 [BattleOverlayWindow] 兼容传参）
 * @param isEngineActive 引擎是否活跃（true = 展示引擎绝对值 HP/能量；false = 仅展示识别 HP%）
 * @param autoMode 自动记录模式（实施规范 v1 §5.4）
 * @param activeTab 当前激活 tab（-1 = 全部收起，仅显示 tab 条；0-4 = 对应 tab 内容，由 [BattleOverlayWindow] 驱动）
 * @param title 窗口标题（标题条展示；与 [BattleOverlayWindow.windowTitle] 同步）
 * @param onTabSelected tab 点击回调（点展开、点同名收起 → 由 [BattleOverlayWindow] 更新窗口尺寸）
 *
 * ✅ 符合 L1-003（UI 仅渲染，零业务逻辑/零用户操作）、L1-007/008（令牌配色）
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun BattleOverlayPanel(
    state: OverlayState,
    aiRecommendation: FloatingBattleEngineManager.AiRecommendation? = null,
    aiAdvice: com.loyshowdown.feature.battleui.AdviceUi? = null,
    isEngineActive: Boolean = false,
    autoMode: Boolean = false,
    activeTab: Int = -1,
    title: String = "",
    onAction: ((String) -> Unit)? = null,
    onTabSelected: ((Int) -> Unit)? = null,
    /** A3：头部独立折叠入口（等价点当前区条；窗口层据此收缩高度）。 */
    onCollapse: (() -> Unit)? = null,
    /** 进入/退出行内编辑时切换窗口可聚焦（IME 需要；编辑结束恢复 FLAG_NOT_FOCUSABLE）。 */
    onEditFocusChanged: ((Boolean) -> Unit)? = null,
    // ── 推断页（ADR-206 D2 · B3）：模型/交互态/三场景由窗口层持有 ──
    // ── 速度线页（ADR-206 D3 · B4）──
    speedModel: SpeedPageModel? = null,
    speedUi: SpeedUiState = SpeedUiState(),
    onSpeedUi: ((SpeedUiState) -> Unit)? = null,
    // ── AI 军师页（ADR-206 D4 · B5）──
    advisorModel: AdvisorPageModel? = null,
    advisorMode: String = "command",
    onAdvisorMode: ((String) -> Unit)? = null,
    /**
     * 面板形态（2026-11-03 P1.3/P1.4；设置页「面板形态」可切）：
     * - `"a"`（默认）= Windows A 五区单序列：我方技能 → 敌方技能·配置推断 → AI 军师 →
     *   回合动态 → 血能与场面。**没有「验证」二级层**——旧实现把四个旧面板套在新 sheet 里，
     *   用户看到的就是「点了验证又冒出一层旧 UI」。
     * - `"b"` = ADR-206 三页（推断 / 速度线 / AI 军师），保留为资产与实机对照。
     *
     * 形态是**整个面板**的属性，只在设置里切；面板内部不再做形态混合。
     */
    panelForm: String = "a",
    inferenceModel: InferencePageModel? = null,
    inferenceUi: InferenceUiState = InferenceUiState(),
    onInferenceUi: ((InferenceUiState) -> Unit)? = null,
    variants: Map<String, SkillVariantsUi> = emptyMap(),
    onRequestVariants: ((InferenceRequestSlot) -> Unit)? = null,
    // ── ADR-266 D3：宠位聚焦（纯视图态；null = 跟随场上）──
    /**
     * 我方/敌方钉选槽位（0 基）。语义对齐 Windows `pinnedEnemySlot`：
     * 点队伍行 = 钉选该只只看它的技能面；再点同只 = 回到跟随场上；阵亡自动回落。
     *
     * **不写引擎、不写协议真值**——出战位真值仍由协议 `activeSlot` 单源。
     */
    focusMySlot: Int? = null,
    focusEnemySlot: Int? = null,
    onFocusPet: ((side: String, slot: Int) -> Unit)? = null,
    // ── ADR-266 D2：面板头动作（形态 / 反馈）──
    /** 形态切换（a↔b）：由窗口层写 `SettingsDataStore`，真相源不变。 */
    onTogglePanelForm: (() -> Unit)? = null,
    /** 反馈：上报诊断摘要 + 复制到剪贴板（由服务层实现）。 */
    onReportIssue: (() -> Unit)? = null,
    // ── 2026-12-24 反馈引导批（对齐 Windows 参照实现；浮窗禁 Dialog → 全内联）──
    /** 首启引导条（HeaderBar 下一次性提示；窗口层读一次性标记传入，关闭时写标记）。 */
    showFeedbackHint: Boolean = false,
    onFeedbackHintDismiss: (() -> Unit)? = null,
    /**
     * 局末「补充描述」卡片可见态：协议结算且本局点过「反馈」时由服务层置位；置位期间
     * 卡片**接管面板内容区**（替代技能/军师等区），提交或跳过后服务层走统一收场漏斗。
     */
    showFeedbackPrompt: Boolean = false,
    /** 局末补充提交（tags + note；两者皆空 = 跳过）——上传与收场由服务层实现。 */
    onFeedbackNoteSubmit: ((tags: List<String>, note: String) -> Unit)? = null,
) {
    val palette = loyPalette()
    val effectiveTitle = title.ifBlank { stringResource(R.string.overlay_title_default) }
    // ── ADR-414 AD-3（二轮修订，2026-11-26）：**观战态三砍 + 判定未落定不声明** ──
    // 模式取自窗口层稳定化状态机（[BattleViewModeMachine]，本局粘滞 + 单向升格）：
    // - participate：既有功能页全展开（五区 / 三页）；
    // - spectate：纯文字头行「观战模式 · 不进行推算」+ **只留「回合动态」**——
    //   血能与场面 / 技能区 / 军师 / 推断 / 速度线全部不渲染，且**不留说明行**
    //   （三砍②，推翻 ADR-221 D1「原位留一行」）；不加任何角标 / pill（三砍①）；
    // - unknown：判定未落定，只渲染模式无关的「回合动态」，**不显示任何模式声明**
    //   （AD-3 第 3 条），落定后由上层一次性切换（未落定即静默，不渲染任何提示文案）。
    // - 视觉模式（`viewModeStabilized=false`，协议采集未运行）：收口整体不生效 ⇒ 全量面板
    //   （R-03 判据 4 防倒置；判定见 [battleDisplayMode]）。
    val displayMode = battleDisplayMode(state.viewMode, state.viewModeStabilized)
    val spectate = displayMode.spectate
    /** 只有**确认观战**才收口为单区「回合动态」；参战与判定未落定（unknown）都展开功能页
     *  （2026-11-28 用户修订：协议真值只作字段级权威，unknown 不作全局门禁）。 */
    val turnsOnly = displayMode.turnsOnly
    // 形态（2026-11-03 P1.3）：A = 五区单序列（默认，对齐 Windows 发版档），B = ADR-206 三页。
    // 面板内部**不再有第二层「验证」**——旧实现把四个旧面板嵌进新 sheet，用户看到的就是
    // 「点验证又冒出一层旧 UI」。形态只在设置里切（[com.loyshowdown.app.overlay.BattleOverlayWindow]）。
    val isFormA = panelForm != "b"
    /** 当前区下标（-1 = 收起）。spectate / unknown 只有「回合动态」一格（AD-414 三砍）。 */
    val sectionLabels: List<String> = when {
        turnsOnly -> listOf(stringResource(R.string.overlay_spectate_turns))
        isFormA -> formASections()
        else -> tabLabels()
    }
    /** A 形态的区号（0..4）；turnsOnly 的区号恒为 0（只有「回合动态」一格）。 */
    val sectionIndex = if (turnsOnly) 0 else activeTab

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(
                // ADR-181 P1（用户口径 2026-10-22）：半透明面板，避免实心遮挡游戏画面；
                // 86% 不透明度在保证文字可读的同时仍能看到下方战况。
                color = palette.surface.copy(alpha = 0.86f),
                shape = RoundedCornerShape(Tokens.Radius.Lg),
            ),
    ) {
        // ── 顶部标题条：拖拽带（窗口 OnTouchListener 接管），点击收起/展开 ──
        HeaderBar(
            state = state,
            title = effectiveTitle,
            palette = palette,
            // ADR-414 AD-3 三砍①（2026-11-26 二轮返工）：观战态与判定未落定**无任何角标/pill**
            // ——协议来源徽标、记录状态、数据降级全部不渲染；头行只剩纯文字模式行 + 回合动态。
            // 参战态（participate）保持原有三枚徽标不变。
            autoMode = autoMode,
            statusChrome = !turnsOnly,
            panelForm = panelForm,
            onTogglePanelForm = onTogglePanelForm,
            onReportIssue = onReportIssue,
            onCollapse = onCollapse ?: onTabSelected?.let { cb -> { cb(-1) } },
        )

        // ── 内容区（ADR-206 D8：tab 条移到底部——固定底栏不随内容滚动，也永远
        //    不会被二级窗压住；折叠态由窗口收缩高度，内容区权重自动归零） ──
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            // 2026-12-24 反馈引导批：首启引导条（HeaderBar 正下方一次性提示）。
            if (showFeedbackHint) {
                OverlayFeedbackHintBanner(palette = palette, onDismiss = { onFeedbackHintDismiss?.invoke() })
            }
            // 2026-12-24 反馈引导批：局末「补充描述」卡片接管内容区（替代技能/军师等区）。
            if (showFeedbackPrompt) {
                OverlayFeedbackPromptCard(
                    palette = palette,
                    onEditFocusChanged = onEditFocusChanged,
                    onSubmit = { tags, note -> onFeedbackNoteSubmit?.invoke(tags, note) },
                    onSkip = { onFeedbackNoteSubmit?.invoke(emptyList(), "") },
                )
            } else if (activeTab >= 0) {
                // 回合动态**不依赖引擎**：协议回合数据到了就渲染（ADR-187 G24）——
                // 引擎未就绪时仍能看到回合动态，是排查「引擎没起」与「解析没到」的关键区分。
                val turnlogSection = turnsOnly || (isFormA && sectionIndex == SECTION_TURNS)
                if (!state.ready && !turnlogSection) {
                    // D5 / 实施规范 §6.2：引擎未就绪（未启动 / 开局失败）时统一显示原因，
                    // 不渲染任何裸 OCR 精灵名/技能——避免用未经引擎验证的识别结果误导用户。
                    NotReadyPanel(state = state, palette = palette)
                } else {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    ) {
                        // ADR-414 AD-3：观战态头行 = **纯文字**（三砍①：不做角标 / 状态 pill）。
                        // 只在判定落定为 spectate 后出现；unknown 期不声明任何模式。
                        if (spectate) {
                            Text(
                                text = stringResource(R.string.overlay_spectate_header),
                                fontSize = Tokens.Text.BodySecondarySize,
                                fontWeight = FontWeight.Bold,
                                color = palette.textSecondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        // ADR-414 AD-3 三砍（2026-11-26 用户拍板 · R-03 返工）：观战态 / 判定未落定
                        // **只剩头行 + 回合动态**——「采集健康」「数据缺口」两条文本横幅与 PVE
                        // 野怪卡都**不渲染**（空回合也不附解释文案）；参战态行为不变。
                        if (!turnsOnly) {
                            // 采集健康横幅：任何区都可见（旧实现只在设置页拼 lines，
                            // 用户在回合动态里只看到「没数据」却不知道是 VPN 断了）。
                            CaptureHealthBanner(state = state, palette = palette)
                            // 数据缺口（P2.3b）：与「采集健康」分开——采集正常但字段无证据时，
                            // 这条是唯一能解释「为什么显示未知」的地方。
                            PanelGapBanner(state = state, palette = palette)
                            // PVE 野怪卡（ADR-288 §八 / B44）：有野怪才出现，PVP 局不占版面。
                            // ADR-414 AD-3：野怪卡非「回合动态」，观战/未落定期同不渲染。
                            WildCardSection(state = state, palette = palette)
                        }
                        if (turnsOnly) {
                            // ── ADR-414 AD-3 三砍：只留「回合动态」（复用既有组件）──
                            // 推断 / 速度线 / 技能区 / 军师 / 血能与场面全部不渲染，
                            // 且**不留说明行**（推翻 ADR-221 D1「原位留一行」，不追加任何说明文案）。
                            TurnLogPanel(
                                state = state,
                                palette = palette,
                                onEditFocusChanged = onEditFocusChanged,
                            )
                        } else if (isFormA) {
                            // ── A 形态：五区单序列（顺序对齐 Windows 发版档 SECTION_ORDER）──
                            when (sectionIndex) {
                                SECTION_MY_SKILLS -> MyDamagePanel(
                                    state = state,
                                    palette = palette,
                                    isEngineActive = isEngineActive,
                                    focusSlot = focusMySlot,
                                    onFocus = { slot -> onFocusPet?.invoke("my", slot) },
                                )
                                SECTION_ENEMY_SKILLS -> EnemyConfigPanel(
                                    state = state,
                                    palette = palette,
                                    focusSlot = focusEnemySlot,
                                    onFocus = { slot -> onFocusPet?.invoke("enemy", slot) },
                                )
                                SECTION_ADVICE -> AdviceSection(
                                    state = state,
                                    palette = palette,
                                    advisorModel = advisorModel,
                                    advisorMode = advisorMode,
                                    onAdvisorMode = onAdvisorMode,
                                    aiAdvice = aiAdvice,
                                )
                                SECTION_TURNS -> TurnLogPanel(
                                    state = state,
                                    palette = palette,
                                    onEditFocusChanged = onEditFocusChanged,
                                )
                                else -> FieldSection(
                                    state = state,
                                    palette = palette,
                                    speedModel = speedModel,
                                    speedUi = speedUi,
                                    onSpeedUi = onSpeedUi,
                                    inferenceModel = inferenceModel,
                                )
                            }
                        } else {
                            // ── B 形态：ADR-206 三页（推断 / 速度线 / AI 军师）──
                            when (activeTab) {
                                0 -> {
                                    val model = inferenceModel
                                    if (model == null) {
                                        // 模型由装配层异步产出（去抖 350ms）：这里只显示占位，
                                        // 不复用 NotReadyPanel（那会把「装配中」误报成「引擎未就绪」）。
                                        Text(
                                            text = if (state.ready) stringResource(R.string.overlay_inference_assembling)
                                                else stringResource(R.string.overlay_engine_not_ready),
                                            fontSize = 11.sp,
                                            color = palette.textTertiary,
                                            modifier = Modifier.padding(vertical = Tokens.Spacing.Md),
                                        )
                                    } else {
                                        InferencePage(
                                            model = model,
                                            ui = inferenceUi,
                                            onUi = { onInferenceUi?.invoke(it) },
                                            variants = variants,
                                            onRequestVariants = { req -> onRequestVariants?.invoke(req) },
                                            // 2026-11-14：愿力冲击行 + 受击威胁条补齐（B 页旧实现两项都没有，
                                            // 相对 A 面板是功能回退；数据同在 OverlayState，不另算）。
                                            myWishStrike = state.my.getOrNull(state.myCurrentIdx)?.wishStrike,
                                            enemyWishStrike = state.enemy.getOrNull(state.enemyCurrentIdx)?.wishStrike,
                                            onThreatClick = { name ->
                                                // 与桌面 B 同义：切敌方攻向 → 按名定位技能格 → 触发三场景。
                                                // 定位不到（威胁技不在 7 格内）就不切，保持「显示但不假装能点」。
                                                val cell = model.enemySkills.firstOrNull { it.name == name }
                                                if (cell != null) {
                                                    val onFieldSlot = model.enemySide.pets
                                                        .indexOfFirst { it.onField }
                                                        .takeIf { it >= 0 }
                                                        ?: inferenceUi.enemySlot
                                                    onInferenceUi?.invoke(
                                                        inferenceUi.copy(
                                                            direction = InferenceDirection.ENEMY_ATTACK,
                                                            enemySlot = onFieldSlot,
                                                            selectedKey = cell.key,
                                                            scopePicker = false,
                                                            popoverDrag = null,
                                                        ),
                                                    )
                                                    if (variants[cell.key] == null && cell.category != "status") {
                                                        onRequestVariants?.invoke(
                                                            InferenceRequestSlot(
                                                                attackerSide = 1,
                                                                skillKey = cell.key,
                                                                skillName = cell.name,
                                                                category = cell.category,
                                                                energyCost = cell.energyCost,
                                                            ),
                                                        )
                                                    }
                                                }
                                            },
                                        )
                                    }
                                }
                                1 -> {
                                    val sm = speedModel
                                    if (sm == null) {
                                        Text(
                                            text = stringResource(R.string.overlay_speed_assembling),
                                            fontSize = 11.sp,
                                            color = palette.textTertiary,
                                            modifier = Modifier.padding(vertical = Tokens.Spacing.Md),
                                        )
                                    } else {
                                        SpeedLinePage(
                                            model = sm,
                                            ui = speedUi,
                                            onUi = { onSpeedUi?.invoke(it) },
                                            myNature = state.my.map { it.natureName.takeIf { n -> n.isNotBlank() } },
                                            enemyNature = state.enemy.map { it.natureName.takeIf { n -> n.isNotBlank() } },
                                            myTrait = state.my.map { it.traitName.takeIf { n -> n.isNotBlank() } },
                                            enemyTrait = state.enemy.map { it.traitName.takeIf { n -> n.isNotBlank() } },
                                            // 个体文案复用推断页模型（引擎快照不透逐维 IV；带我方才可得）。
                                            myIv = inferenceModel?.mySide?.pets?.map { it.ivText } ?: emptyList(),
                                        )
                                    }
                                }
                                else -> AdviceSection(
                                    state = state,
                                    palette = palette,
                                    advisorModel = advisorModel,
                                    advisorMode = advisorMode,
                                    onAdvisorMode = onAdvisorMode,
                                    aiAdvice = aiAdvice,
                                )
                            }
                        }
                    }
                }
            }
        }

        // ── 底部区条（固定）：点击展开、点同名收起 ──
        HorizontalDivider(color = palette.divider, thickness = 1.dp)
        if (turnsOnly) {
            // ADR-414 AD-3 三砍：观战态 / 判定未落定只留「回合动态」**一格**。
            // 「展开 / 收起」沿用既有区条交互（点已选 = 收起），不新增任何状态角标。
            SectionBar(
                labels = sectionLabels,
                active = if (activeTab >= 0) 0 else -1,
                palette = palette,
                onSelect = { target -> onTabSelected?.invoke(target) },
            )
        } else if (isFormA) {
            SectionBar(
                labels = sectionLabels,
                active = activeTab,
                palette = palette,
                onSelect = { target -> onTabSelected?.invoke(target) },
            )
        } else {
            TabBar(activeTab = activeTab, palette = palette, onTabSelected = onTabSelected)
        }
    }
}

// ── 标题条/收起态尺寸（与 BattleOverlayWindow 的收起测量同步，禁止单边修改）────
private val BannerPadH = 12.dp
private val BannerPadV = 6.dp
/**
 * 标题条高度（2026-11-04 ADR-266 D4）：36dp → **44dp**。
 *
 * 36dp 低于 Material 建议的 44/48dp 触控下限，实机「拖不动/拖一半」多发生在此带；
 * 本常量与 `BattleOverlayWindow.HEADER_HEIGHT_DP` **必须同值**（收起态高度 = 本值 + 区条高度）。
 */
private val BannerHeight = 44.dp

/**
 * 五个 tab 标签（2026-10-22 对齐 Windows 五分区，ADR-144 / ADR-181 P1）：
 * ①血能 ②我方技能 ③敌方技能 ④AI军师 ⑤回合动态。
 */
/**
 * 三页 IA（ADR-206 D1/D8）：推断 / 速度线 / AI军师。
 *
 * 旧五区（血能/我方技能/敌方技能/回合动态）改由页头「验证」进入（子页切换），
 * 不再占 tab 位—— 用户定稿底栏只有三段 + 收起。
 *
 * ADR-269：改为 @Composable 取资源（值随语言切换），顺序与索引语义不变。
 */
@Composable
private fun tabLabels(): List<String> = listOf(
    stringResource(R.string.overlay_tab_inference),
    stringResource(R.string.overlay_tab_speed),
    stringResource(R.string.overlay_section_advisor),
)

/**
 * A 形态五区（2026-11-03 P1.3）：**顺序与 Windows 发版档 `SECTION_ORDER` 同名同序**
 * （mySkills → enemySkills → advice → turnlog → field）。
 *
 * 为什么用「区」而不是「页」：Windows 的 A 版是单页纵向全览 + 吸顶区头；手机高度放不下
 * 五区全展开，所以保留底部区条（一次看一区），但**语义与顺序完全一致**，且**没有第二层**。
 */
@Composable
private fun formASections(): List<String> = listOf(
    stringResource(R.string.overlay_section_my_skills),
    stringResource(R.string.overlay_section_enemy_skills),
    stringResource(R.string.overlay_section_advisor),
    stringResource(R.string.overlay_section_turns),
    stringResource(R.string.overlay_section_field),
)
private const val SECTION_MY_SKILLS = 0
private const val SECTION_ENEMY_SKILLS = 1
private const val SECTION_ADVICE = 2
private const val SECTION_TURNS = 3
private const val SECTION_FIELD = 4

/**
 * ADR-221 D3 / ADR-225 S-P2d（2026-10-30 · 欠账 B18）：**按身份模式选侧别词汇**。
 *
 * 观战局（`spectate`）禁止出现「我方/敌方」——上传者未参战，本局没有「我」这一侧；
 * 强行保留会让用户以为自己是参战方（反馈 42 的观感根因之一）。改用「左/右」：
 * 协议视角的左右稳定（`my`/`enemy` 分组不因观战而变，只是语义从「我的/对面的」
 * 退化为「左侧/右侧」）。
 *
 * `participate` / `unknown` / 空串：保持既有措辞。`unknown` 二义期**不主动改词**——
 * 改词本身就是一种判定宣告，二义期宣告任一方向都会误导（ADR-221 D2 同理）。
 */
internal data class SideLabels(
    /** 完整称呼（「我方」/「左方」）。 */
    val my: String,
    val enemy: String,
    /** 单字（「我」/「左」，用于「存活 我方3 vs 敌方5」这类紧凑位）。 */
    val myShort: String,
    val enemyShort: String,
)

/**
 * ADR-269：随语言解析的侧别词（UI 唯一入口；禁止在 composable 里硬编码侧别文案）。
 */
@Composable
private fun localizedSideLabels(viewMode: String): SideLabels =
    if (normalizeStableViewMode(viewMode) == VIEW_MODE_SPECTATE) {
        SideLabels(
            stringResource(R.string.overlay_side_left),
            stringResource(R.string.overlay_side_right),
            stringResource(R.string.overlay_side_left_short),
            stringResource(R.string.overlay_side_right_short),
        )
    } else {
        SideLabels(
            stringResource(R.string.overlay_side_my),
            stringResource(R.string.overlay_side_enemy),
            stringResource(R.string.overlay_side_my_short),
            stringResource(R.string.overlay_side_enemy_short),
        )
    }

// ── 顶部标题条 + tab 条 ──────────────────────────────────────

/**
 * 顶部标题条：回合/天气/结果 + 状态徽标 + 动作钮（ADR-266 D2）；整条为拖拽带。
 *
 * @param statusChrome 是否渲染**状态徽标组**（协议来源 / 自动记录 / 数据降级）。
 *   ADR-414 AD-3 三砍①：观战态与判定未落定（`turnsOnly`）传 `false` ⇒ 标题条只剩
 *   回合文案 + 动作钮，不出现任何 pill/角标（观战面板「别无 chrome」）。
 */
@Composable
private fun HeaderBar(
    state: OverlayState,
    title: String,
    palette: LoyPalette,
    autoMode: Boolean,
    statusChrome: Boolean,
    panelForm: String,
    onTogglePanelForm: (() -> Unit)?,
    onReportIssue: (() -> Unit)?,
    onCollapse: (() -> Unit)? = null,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(BannerHeight)
            // surfaceSecondary 本身是「黑 5% 叠加」的**半透明叠层色**，不能再 copy(alpha)
            // （会把 RGB=黑 提成高不透明度 → 纯黑标题条，2026-10-22 实机黑面板根因）。
            // 整面板半透明由根容器 surface.copy(alpha=0.86) 提供。
            .background(palette.surfaceSecondary)
            .padding(horizontal = BannerPadH, vertical = BannerPadV),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val sideLabels = localizedSideLabels(state.viewMode)
        val finishedText = when {
            state.finished && state.winner == 0 -> stringResource(R.string.overlay_win_side, sideLabels.my)
            state.finished && state.winner == 1 -> stringResource(R.string.overlay_win_side, sideLabels.enemy)
            state.finished -> stringResource(R.string.overlay_ended_suffix)
            else -> ""
        }
        // ADR-181 P1 / ADR-094：协议回合号（**收束计数**）优先于识别/引擎回合。
        // 回合 0 是合法显示值（第 1 回合进行中、尚未收束）——旧实现用 `> 0` 判存在，
        // 把回合 0 吃掉后回落到引擎回合（实机「0 回合不呈现」的直接原因）。
        val turnLabel = if (state.protocolRoundKnown) state.protocolTurn else state.turn
        Text(
            text = stringResource(
                R.string.overlay_header_title,
                title,
                turnLabel.toString(),
                weatherLabel(state.weather),
                finishedText,
            ),
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Bold,
            color = palette.textPrimary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        // 协议真值徽标（ADR-181）：回合/名单来自 VpnService 协议链时显示，一眼可辨来源。
        // ADR-414 AD-3 三砍①（2026-11-26）：观战态 / 判定未落定**不渲染**（含本徽标）。
        if (statusChrome && (state.protocolRoundKnown || state.protocolMyLineup.isNotBlank())) {
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Full))
                    .background(palette.primary.copy(alpha = 0.12f))
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Hairline),
            ) {
                Text(
                    text = stringResource(R.string.overlay_badge_protocol),
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.primary,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
        // 自动记录状态指示（实施规范 v1 §5.4）：识别中 / 记录中 / 已结束
        // ADR-414 AD-3 三砍①：观战态 / 判定未落定不渲染（「语料记录中」类 pill 一律不要）。
        if (statusChrome && autoMode) {
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            val (statusText, statusColor) = when (state.phase) {
                "BATTLE", "RESULT" -> stringResource(R.string.overlay_state_recording) to palette.success
                "ENDED" -> stringResource(R.string.overlay_state_ended) to palette.textTertiary
                else -> stringResource(R.string.overlay_state_recognizing) to palette.warning
            }
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Full))
                    .background(statusColor.copy(alpha = 0.12f))
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Hairline),
            ) {
                Text(
                    text = statusText,
                    style = MaterialTheme.typography.labelSmall,
                    color = statusColor,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
        // 数据降级角标（P0-1 · 2026-09-04）：引擎与实况错位，停预推/军师——诚实呈现。
        // 优先级高于记录状态点（降级是更需要用户感知的状态）。
        // ADR-414 AD-3 三砍①（2026-11-26）：观战态 / 判定未落定**不渲染**（与来源徽标同属
        // 状态 pill，用户口径是「头行纯文字 + 回合动态，别无 chrome」）；此时采集/降级原因
        // 仍由内容区的「采集健康」「数据缺口」文本横幅如实呈现（非 pill，不违反三砍）。
        if (statusChrome && state.degraded) {
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Full))
                    .background(palette.warning.copy(alpha = 0.15f))
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Hairline),
            ) {
                Text(
                    text = stringResource(R.string.overlay_badge_degraded),
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.warning,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
        // ── 动作钮（ADR-266 D2）──
        // ADR-414 AD-3 三砍③（2026-11-26）：**面板内不再有模式仲裁 / 人工锁定入口**——
        // 模式判定改由 [BattleViewModeMachine] 稳定自动识别（正证粘滞 + 单向升格）。
        // 诊断侧人工修正（若后续接入）仍走 `ProtocolCaptureProbe.setViewModeOverride` 单源，
        // 不回到面板标题条（否则等于恢复被推翻的 ADR-268 面板仲裁 UI）。
        if (onTogglePanelForm != null) {
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            HeaderActionChip(
                text = if (panelForm == "b") "B" else "A",
                palette = palette,
                accent = true,
                description = stringResource(R.string.overlay_form_desc, panelForm.uppercase()),
                onClick = onTogglePanelForm,
            )
        }
        if (onReportIssue != null) {
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            HeaderActionChip(
                text = stringResource(R.string.overlay_feedback),
                palette = palette,
                accent = false,
                description = stringResource(R.string.overlay_feedback_desc),
                onClick = onReportIssue,
            )
        }
        // A3：独立折叠入口（点击当前区条同义；窗口层收缩高度，不改变当前区选择）。
        if (onCollapse != null) {
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            HeaderActionChip(
                text = stringResource(R.string.overlay_header_collapse),
                palette = palette,
                accent = false,
                description = stringResource(R.string.overlay_header_collapse_desc),
                onClick = onCollapse,
            )
        }
    }
}

/**
 * 标题条动作钮（ADR-266 D2）：22dp 高的紧凑胶囊，最小宽度 34dp。
 *
 * 为什么不复用 Material `TextButton`：默认内边距（12dp×2 + 字号）在 44dp 标题条里
 * 会吃掉 1/3 宽度，实测挤掉回合文案；本组件的尺寸/圆角全部走令牌。
 */
@Composable
private fun HeaderActionChip(
    text: String,
    palette: LoyPalette,
    accent: Boolean,
    description: String,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .height(26.dp)
            .widthIn(min = 34.dp)
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(
                if (accent) palette.primary.copy(alpha = 0.18f)
                else palette.backgroundSecondary.copy(alpha = 0.85f),
            )
            .clickable(onClickLabel = description, onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Sm),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.Bold,
            color = if (accent) palette.primary else palette.textSecondary,
            maxLines = 1,
        )
    }
}

/**
 * A 形态区条（2026-11-03 P1.3）：与 [TabBar] 同交互（点已选 = 收起），
 * 只是标签由 [FormASections] 给。
 *
 * 为什么保留区条而不是纵向全览：手机浮窗高度有限（ADR-259 ≤52% 屏高），
 * 五区全展开会让每区被压到只剩标题；一次看一区 + 顺序与 Windows A 一致，
 * 是「体验一致、实现按平台能力取更合理做法」的已登记差异（CORR-GOV-004）。
 */
@Composable
private fun SectionBar(
    labels: List<String>,
    active: Int,
    palette: LoyPalette,
    onSelect: ((Int) -> Unit)?,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Hairline),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Hairline),
    ) {
        for (i in labels.indices) {
            val selected = active == i
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(
                        if (selected) palette.primary.copy(alpha = 0.25f)
                        else palette.backgroundSecondary.copy(alpha = 0.78f),
                    )
                    .border(1.dp, if (selected) palette.primary else palette.divider, RoundedCornerShape(Tokens.Radius.Md))
                    .clickable { onSelect?.invoke(if (selected) -1 else i) }
                    .padding(vertical = Tokens.Spacing.Xs),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = labels[i],
                    textAlign = TextAlign.Center,
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
                    color = if (selected) palette.primary else palette.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** 5-tab 条：点一个 tab 展开、点同名 tab 收起（tab 条即折叠/展开交互，无独立收起按钮）。 */
@Composable
private fun TabBar(
    activeTab: Int,
    palette: LoyPalette,
    onTabSelected: ((Int) -> Unit)?,
) {
    // ADR-269：文案随语言（资源解析只在本 composable 内做一次，循环内不重复调用）。
    val labels = tabLabels()
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Hairline),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        for (i in labels.indices) {
            val selected = activeTab == i
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(
                        if (selected) palette.primary.copy(alpha = 0.25f)
                        else palette.backgroundSecondary.copy(alpha = 0.78f),
                    )
                    .border(1.dp, if (selected) palette.primary else palette.divider, RoundedCornerShape(Tokens.Radius.Md))
                    .clickable { onTabSelected?.invoke(if (selected) -1 else i) }
                    .padding(vertical = Tokens.Spacing.Xs),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = labels[i],
                    textAlign = TextAlign.Center,
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
                    color = if (selected) palette.primary else palette.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

// ── 各 tab 内容 ─────────────────────────────────────────────

/**
 * 引擎未就绪态（D5 / 实施规范 §6.2，2026-09-10）。
 *
 * 触发条件：[OverlayState.ready] == false（引擎未启动或开局失败）。
 * 实际实现效果：仅显示「引擎未就绪」标题 + [OverlayState.startError] 原因文案，
 * **不渲染任何精灵名 / 技能 / 数值**——引擎是唯一数据源，禁止用未经引擎验证的裸 OCR
 * 识别结果充当占位（会误导用户）。
 */
@Composable
private fun NotReadyPanel(
    state: OverlayState,
    palette: LoyPalette,
) {
    // L4.5（去 demo）：旧实现把引擎的**原始异常串**当正文直接怼给用户（
    // 「UnsatisfiedLinkError」「no session」这类），既看不懂也不告诉该做什么。
    // 现在：标题 + 可执行指引固定展示；技术详情折叠（诊断仍可达，但不占主视野）。
    var showDetail by remember { mutableStateOf(false) }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(Tokens.Spacing.Md),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        Text(
            text = stringResource(R.string.overlay_engine_not_ready),
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Bold,
            color = palette.warning,
        )
        Text(
            text = stringResource(R.string.overlay_engine_not_ready_hint),
            style = MaterialTheme.typography.bodySmall,
            color = palette.textSecondary,
        )
        state.startError?.takeIf { it.isNotBlank() }?.let { err ->
            TextButton(
                onClick = { showDetail = !showDetail },
                contentPadding = PaddingValues(horizontal = 0.dp, vertical = 0.dp),
            ) {
                Text(
                    text = stringResource(
                        if (showDetail) R.string.overlay_engine_not_ready_detail_hide
                        else R.string.overlay_engine_not_ready_detail,
                    ),
                    fontSize = Tokens.Text.TinySize,
                    color = palette.textTertiary,
                )
            }
            if (showDetail) {
                Text(
                    text = err,
                    fontSize = Tokens.Text.TinySize,
                    color = palette.textTertiary,
                )
            }
        }
    }
}

/**
 * A 形态「AI 军师」区（2026-11-03 P1.3）：从 B 形态分支抽出，两种形态共用同一实现
 * （避免同一段 UI 写两遍再各自漂移——L2-011）。
 */
@Composable
private fun AdviceSection(
    state: OverlayState,
    palette: LoyPalette,
    advisorModel: AdvisorPageModel?,
    advisorMode: String,
    onAdvisorMode: ((String) -> Unit)?,
    aiAdvice: com.loyshowdown.feature.battleui.AdviceUi?,
) {
    if (advisorModel == null) {
        Text(
            text = if (state.ready) stringResource(R.string.overlay_advisor_assembling)
            else stringResource(R.string.overlay_engine_not_ready),
            fontSize = 11.sp,
            color = palette.textTertiary,
            modifier = Modifier.padding(vertical = Tokens.Spacing.Md),
        )
        return
    }
    AdvisorPage(
        model = advisorModel,
        mode = advisorMode,
        onModeChange = { onAdvisorMode?.invoke(it) },
        analysis = aiAdvice?.let { a ->
            AnalysisText(
                summary = a.situationSummary,
                reason = a.myRecommendation.reason,
                annotations = a.myRecommendation.annotations ?: emptyList(),
            )
        },
        // ADR-244（B26）：补位窗口优先呈现；窗口内常规建议暂停
        //（旧建议属上一回合，留着会误导）。
        forcedSwitch = state.forcedSwitch,
    )
}

/**
 * A 形态「血能与场面」区（2026-11-03 P1.3）：HP/生命格/天气 + 速度线。
 *
 * 与 Windows A 的 field 区同义（HpPanel + AlivePanel + SpeedLinePanel）；
 * 速度线两个粒度都保留：区内的横向条（快速对比）+ ADR-206 速度线页（区间收窄/梦境反转）。
 */
/**
 * 受击威胁表（对齐 Windows A 版 `threatTable`）：逐技「这一下掉多少 / 几回合打死我」。
 *
 * 口径全在 Rust：绝对值区间由当前 HP 反算、KO 回合 = ceil(hp/damage)、按伤害降序截断前 4。
 * Kotlin **只排版**；`koTurns == null` 显示「—」而不是 0（HP 未知时不猜）。
 */
@Composable
private fun ThreatTableCard(rows: List<ThreatRowUi>, palette: LoyPalette) {
    if (rows.isEmpty()) return
    Spacer(Modifier.height(Tokens.Spacing.Sm))
    SectionCard {
        SectionLabel(stringResource(R.string.overlay_threat_table), palette)
        rows.forEach { row ->
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Hairline)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                ) {
                    Text(
                        text = row.name,
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = palette.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        text = if (row.hpPctMin == row.hpPctMax) {
                            "${formatPct(row.hpPctMax)}%"
                        } else {
                            "${formatPct(row.hpPctMin)}~${formatPct(row.hpPctMax)}%"
                        },
                        fontSize = Tokens.Text.TinySize,
                        color = palette.textSecondary,
                    )
                    Text(
                        text = row.koTurns?.let {
                            stringResource(R.string.overlay_threat_ko, it)
                        } ?: "—",
                        fontSize = Tokens.Text.TinySize,
                        fontWeight = FontWeight.Bold,
                        color = when {
                            row.koTurns == null -> palette.textTertiary
                            row.koTurns <= 2 -> palette.error
                            row.koTurns <= 4 -> palette.warning
                            else -> palette.textSecondary
                        },
                    )
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(3.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Full))
                        .background(palette.divider),
                ) {
                    val fraction = (row.hpPctMax / 100.0).coerceIn(0.0, 1.0).toFloat()
                    if (fraction > 0f) {
                        Box(
                            modifier = Modifier
                                .weight(fraction)
                                .height(3.dp)
                                .background(
                                    if (fraction > 0.5f) palette.error else palette.warning,
                                ),
                        )
                    }
                    if (fraction < 1f) {
                        Box(modifier = Modifier.weight(1f - fraction).height(3.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun FieldSection(
    state: OverlayState,
    palette: LoyPalette,
    speedModel: SpeedPageModel?,
    speedUi: SpeedUiState,
    onSpeedUi: ((SpeedUiState) -> Unit)?,
    inferenceModel: InferencePageModel?,
) {
    EnergyPanel(state = state, palette = palette)
    // 受击威胁表（2026-11-08 A 面板对齐）：Windows A 版「血能与场面」区同款内容。
    // 数据来自 Rust 单点（threat_ko_rows），这里只排版。
    ThreatTableCard(rows = state.threatRows, palette = palette)
    if (speedModel != null) {
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        SpeedLinePage(
            model = speedModel,
            ui = speedUi,
            onUi = { onSpeedUi?.invoke(it) },
            myNature = state.my.map { it.natureName.takeIf { n -> n.isNotBlank() } },
            enemyNature = state.enemy.map { it.natureName.takeIf { n -> n.isNotBlank() } },
            myTrait = state.my.map { it.traitName.takeIf { n -> n.isNotBlank() } },
            enemyTrait = state.enemy.map { it.traitName.takeIf { n -> n.isNotBlank() } },
            myIv = inferenceModel?.mySide?.pets?.map { it.ivText } ?: emptyList(),
        )
    }
}

/**
 * ① 我方伤害：出战（或钉选）精灵技能 + 预计伤害（Rust 全量引擎，只读）。
 *
 * ADR-266 D3：`focusSlot != null` 时展示**钉选**的那只（用户点队伍行选择），
 * 技能/伤害仍取引擎真值，不因切换视图而重算口径。
 */
@Composable
private fun MyDamagePanel(
    state: OverlayState,
    palette: LoyPalette,
    isEngineActive: Boolean,
    focusSlot: Int? = null,
    onFocus: ((Int) -> Unit)? = null,
) {
    val myPets = state.my
    val pinned = focusSlot?.let { myPets.getOrNull(it) }
    val current = pinned ?: myPets.getOrNull(state.myCurrentIdx)
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
        if (current == null) {
            Text(
                text = stringResource(R.string.overlay_unrecognized_active, localizedSideLabels(state.viewMode).my),
                style = MaterialTheme.typography.bodySmall,
                color = palette.textTertiary,
            )
        } else {
            CurrentSkillCard(
                pet = current,
                palette = palette,
                isEngineActive = isEngineActive,
                // 我方不适用「横幅实测技能置顶」——横幅实测记录的是**敌方**技能
                // （见 [EnemyConfigPanel] 传 [OverlayState.enemyObservedSkills]）。
                observedSkills = emptyList(),
                pinned = pinned != null,
            )
        }
        if (myPets.isNotEmpty()) {
            PetGroup(
                label = stringResource(R.string.overlay_team_my),
                pets = myPets,
                accent = palette.primary,
                currentIdx = state.myCurrentIdx,
                isEngineMode = isEngineActive,
                // 我方配置为引擎真值，无需「可能配置」推测（该语义仅敌方适用，见 [EnemyConfigPanel]）。
                possibleConfigs = emptyList(),
                selectedIdx = focusSlot,
                onSelect = onFocus,
            )
        }
        // 待换人提示（纯只读：仅提示「精灵倒下必须换人」/「需要换人」，无可点换人按钮）
        state.pendingSwitch?.let { pending ->
            PendingSwitchCard(pending = pending)
        }
    }
}

/**
 * 当前出战精灵技能卡（双侧复用，2026-09-03 泛化）：
 * 我方 = 引擎技能打敌方当前出战的最可能伤害%；敌方 = 敌方技能打我方的威胁%。
 *
 * 每行两行式（用户拍板 2026-09-03；§6.1 2026-09-10 明确口径）：第一行 = 技能名 + 值①实测最可能伤害%，
 * 第二行 = 值②引擎全枚举伤害范围（min%~max%；`min == max` 时省略），无标题。
 *
 * @param observedSkills 横幅实测技能名（敌方区传入；按实测顺序置顶 + 「实战」标记）
 */
@Composable
private fun CurrentSkillCard(
    pet: OverlayPet,
    palette: LoyPalette,
    isEngineActive: Boolean,
    observedSkills: List<String> = emptyList(),
    /** ADR-266 D3：true = 该只是用户钉选的视图（非场上），标题标「钉选」以示区分。 */
    pinned: Boolean = false,
) {
    // 实测技能置顶（保持实测时序），其余按槽位序跟随。
    // 带引擎下标：愿力冲击行要按 `wishStrike.index`（行动面末位）定位（ADR-313 D1）。
    val indexedSkills = pet.skills.mapIndexed { idx, skill -> idx to skill }
    val orderedSkills = if (observedSkills.isEmpty()) {
        indexedSkills
    } else {
        val observed = observedSkills.mapNotNull { name ->
            indexedSkills.firstOrNull { it.second.name == name }
        }
        observed + indexedSkills.filterNot { it.second.name in observedSkills }
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(palette.surfaceSecondary)
            .padding(Tokens.Spacing.Sm),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Micro),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // 2026-11-08 重写：原来只有一个「▶」字符，整张卡没有头像——这是"像报表"的
            // 直接来源之一。改用与图鉴/队伍页同源的 PetHeadImage（无图自动回退）。
            PetHeadImage(
                petName = pet.name.ifBlank { pet.displayLabel },
                primaryType = pet.types.firstOrNull() ?: "normal",
                size = 34.dp,
                modifier = Modifier.clip(RoundedCornerShape(Tokens.Radius.Sm)),
            )
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = pet.displayLabel,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Bold,
                color = palette.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (pet.level > 0) {
                Text(
                    text = "  Lv${pet.level}",
                    fontSize = Tokens.Text.TinySize,
                    color = palette.textTertiary,
                )
            }
            // ADR-266 D3：钉选 / 场上 标识——用户一眼知道当前看的是哪只。
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(
                        if (pinned) palette.accent.copy(alpha = 0.16f)
                        else palette.primary.copy(alpha = 0.10f),
                    )
                    .padding(horizontal = Tokens.Spacing.Micro, vertical = Tokens.Spacing.Hairline),
            ) {
                Text(
                    text = if (pinned) stringResource(R.string.overlay_pin) else stringResource(R.string.overlay_on_field),
                    fontSize = Tokens.Text.TinySize,
                    color = if (pinned) palette.accent else palette.textTertiary,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
        // HP（引擎模式显示绝对值 + 血条；否则显示识别百分比）
        if (isEngineActive && pet.maxHp > 0) {
            val fraction = (pet.hp.toFloat() / pet.maxHp).coerceIn(0f, 1f)
            val barColor = when {
                fraction > 0.5f -> palette.success
                fraction > 0.2f -> palette.warning
                else -> palette.error
            }
            Row(modifier = Modifier.fillMaxWidth().height(4.dp)) {
                Box(
                    modifier = Modifier
                        .weight(fraction)
                        .height(4.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Full))
                        .background(barColor.copy(alpha = 0.8f)),
                )
                if (fraction < 1f) {
                    Box(
                        modifier = Modifier
                            .weight(1f - fraction)
                            .height(4.dp)
                            .background(palette.divider),
                    )
                }
            }
            Text(
                text = "HP ${pet.hp}/${pet.maxHp}",
                fontSize = Tokens.Text.TinySize,
                color = palette.textTertiary,
            )
            // 能量（协议实时值/引擎快照；对齐 Windows 血能区）
            if (pet.energyCap > 0) {
                Text(
                    text = stringResource(R.string.overlay_energy_pair, pet.energy, pet.energyCap),
                    fontSize = Tokens.Text.TinySize,
                    color = palette.textTertiary,
                )
            } else if (pet.energy > 0) {
                Text(
                    text = stringResource(R.string.overlay_energy_single, pet.energy),
                    fontSize = Tokens.Text.TinySize,
                    color = palette.textTertiary,
                )
            }
        } else if ((pet.hpPercent ?: -1.0) >= 0) {
            Text(
                text = "HP ${pet.hpPercent!!.toInt()}%",
                fontSize = Tokens.Text.TinySize,
                color = palette.textTertiary,
            )
        }
        // 协议属性（0x132c → 图鉴）：主属性在前；未到则不显示。
        if (pet.types.isNotEmpty()) {
            Text(
                text = stringResource(R.string.overlay_types, pet.types.joinToString("/")),
                fontSize = Tokens.Text.TinySize,
                color = palette.textTertiary,
            )
        }
        // 协议真实携带技能（0x131a 技能池；未到则不显示，不占位、不猜）
        if (pet.protocolSkills.isNotEmpty()) {
            Text(
                text = stringResource(R.string.overlay_protocol_carried, pet.protocolSkills.joinToString(" / ")),
                fontSize = Tokens.Text.TinySize,
                color = palette.textTertiary,
            )
        }
        // 技能 + 伤害百分比（无标题；每技能两行：最可能% / 范围%）
        // ADR-313 D1：愿力冲击作为「第 5 行」插在通用技（聚能）之前；
        // 无通用技时追加在末尾。定位只认 `isCommon`，不认技能名。
        val wish = pet.wishStrike
        if (orderedSkills.isEmpty() && wish == null) {
            Text(
                text = stringResource(R.string.overlay_no_skills),
                fontSize = Tokens.Text.TinySize,
                color = palette.textTertiary,
            )
        } else {
            var wishRendered = false
            orderedSkills.forEach { (_, skill) ->
                if (wish != null && !wishRendered && skill.isCommon) {
                    WishStrikeRow(wish = wish, palette = palette)
                    wishRendered = true
                }
                SkillDamageRow(
                    skill = skill,
                    palette = palette,
                    observed = observedSkills.isNotEmpty() && skill.name in observedSkills,
                )
            }
            if (wish != null && !wishRendered) {
                WishStrikeRow(wish = wish, palette = palette)
            }
        }
    }
}

/**
 * 愿力冲击行（ADR-313 D1，我方确证通道）：
 * 第一行 = 属性点 + 名称〔X系〕 + 来源徽标（血脉/推测） + **未应对**伤害；
 * 第二行 = **应对成功**（对手本回合使用状态技，威力 +150%）伤害；
 * 第三行 = 威力/能耗。
 *
 * 与 [SkillDamageRow] 的差异：愿力冲击**没有屏显值①**（它是决策期授予技，游戏内不显示
 * 伤害数字），故这里的「未应对」直接用引擎预览 `hp_percent`（L1-018 单源，Kotlin 不换算）。
 * 不可用时整行灰显并标「本回合不可用」，不隐藏（防整行时有时无的跳变）。
 */
/**
 * 愿力冲击行（ADR-313 D1，我方确证通道）。
 *
 * 2026-11-14：由 `private` 改为 `internal`，B 三页（InferencePage）复用同一实现——
 * 翻默认形态前 B 没有这一行（相对 A 的功能回退），复制一份会又造出第二套口径。
 */
@Composable
internal fun WishStrikeRow(
    wish: OverlayWishStrike,
    palette: LoyPalette,
) {
    val color = typeColor(wish.type)
    val typeLabel = wish.type.takeIf { it.isNotBlank() }?.let { raw ->
        Tokens.Type.zhNames[raw] ?: raw
    }
    val title = if (typeLabel != null) "${wish.name}〔$typeLabel〕" else wish.name
    val base = wish.hpPercent
    val baseMin = wish.hpPercentMin
    val baseMax = wish.hpPercentMax
    val counter = wish.counterHpPercent
    if (!wish.available) {
        // 敌方被证据排除（D4）：灰显 + 一行原因，不静默消失。
        val reason = when (wish.excludedReason) {
            "resonance_is_evolution_power" -> stringResource(R.string.overlay_wish_strike_excluded_evolution)
            "resonance_is_photosynthesis_heal" -> stringResource(R.string.overlay_wish_strike_excluded_heal)
            else -> stringResource(R.string.overlay_wish_strike_unavailable)
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(palette.divider),
            )
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = wish.name,
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = palette.textTertiary,
            )
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = reason,
                fontSize = Tokens.Text.TinySize,
                color = palette.textTertiary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        return
    }
    Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // ADR-388 附（2026-11-23）：愿力冲击没有「名字→拼音」条目（种子表无愿力行），
            // 改按系别直接取 `JN_yuanlichongji_{系别}`（资源在 assets/icons/skills）。
            // 系别未知/空 ⇒ 回退原 8dp 属性色块（不猜系别）。
            val wishPinyin = wish.type.trim().lowercase()
                .takeIf { it.isNotEmpty() && it != "unknown" }
            if (wishPinyin != null) {
                com.loyshowdown.core.ui.components.SkillIcon(
                    pinyin = "yuanlichongji_$wishPinyin",
                    skillName = wish.name,
                    size = 18.dp,
                )
            } else {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(color),
                )
            }
            Spacer(Modifier.width(Tokens.Spacing.Xs))
            Text(
                text = title,
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = if (wish.usable != false) palette.textPrimary else palette.textTertiary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            // 来源徽标：血脉 = 确证（协议 f47 / 队伍配置）；其他 = 推测（P2 敌方投影）
            val isProjection = wish.carried == "possible" || wish.elementSource == "counter_projection"
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(
                        if (isProjection) palette.warning.copy(alpha = 0.15f)
                        else palette.accent.copy(alpha = 0.15f),
                    )
                    .padding(horizontal = Tokens.Spacing.Micro, vertical = Tokens.Spacing.Hairline),
            ) {
                Text(
                    text = stringResource(
                        if (isProjection) R.string.overlay_wish_strike_tag_projection
                        else R.string.overlay_wish_strike_tag_blood,
                    ),
                    fontSize = Tokens.Text.TinySize,
                    fontWeight = FontWeight.Bold,
                    color = if (isProjection) palette.warning else palette.accent,
                )
            }
            Spacer(Modifier.width(Tokens.Spacing.Micro))
            when {
                wish.usable == false -> Text(
                    text = stringResource(R.string.overlay_wish_strike_unavailable),
                    fontSize = Tokens.Text.TinySize,
                    color = palette.textTertiary,
                )
                base != null && base > 0.0 -> Text(
                    text = if (baseMin != null && baseMax != null && baseMin != baseMax) {
                        stringResource(
                            R.string.overlay_wish_strike_base_range,
                            formatPct(base), formatPct(baseMin), formatPct(baseMax),
                        )
                    } else {
                        stringResource(R.string.overlay_wish_strike_base, formatPct(base))
                    },
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    fontWeight = FontWeight.Bold,
                    color = color,
                )
                else -> Text(
                    text = "—",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = palette.textTertiary,
                )
            }
        }
        // 应对成功（对手使用状态技）——与「未应对」并列呈现（用户 2026-11-07 口径）
        if (wish.usable != false && counter != null && counter > 0.0) {
            Text(
                text = if (wish.counterHpPercentMin != null && wish.counterHpPercentMax != null &&
                    wish.counterHpPercentMin != wish.counterHpPercentMax
                ) {
                    stringResource(
                        R.string.overlay_wish_strike_counter_range,
                        formatPct(counter), formatPct(wish.counterHpPercentMin), formatPct(wish.counterHpPercentMax),
                    )
                } else {
                    stringResource(R.string.overlay_wish_strike_counter, formatPct(counter))
                },
                fontSize = Tokens.Text.TinySize,
                color = palette.textSecondary,
                modifier = Modifier.padding(start = Tokens.Spacing.Md),
            )
        }
        val meta = buildList {
            if (wish.power > 0) add(stringResource(R.string.overlay_skill_power, wish.power))
            if (wish.energyCost > 0) add(stringResource(R.string.overlay_skill_cost, wish.energyCost))
        }.joinToString(" · ")
        if (meta.isNotBlank()) {
            Text(
                text = meta,
                fontSize = Tokens.Text.TinySize,
                color = palette.textTertiary,
                modifier = Modifier.padding(start = Tokens.Spacing.Md),
            )
        }
    }
}

/**
 * 单条技能伤害行（只读，2026-09-03 两行式；2026-09-10 按实施规范 §6.1 明确值①/值②口径）：
 * 第一行 = 属性点 + 技能名(+＊) +「实战」角标 + 值①最可能实际伤害百分比；
 * 第二行 = 值②引擎全枚举伤害范围（min%~max%）。
 *
 * 值① = 游戏屏显单次伤害 × 引擎连击数 ÷ 受击方 max_hp（[OverlaySkill.hpPercent]，写入源唯一）；
 *   屏显未识别 / 状态·防御类技能 → 显示 `—`（**不影响第二行**）。
 * 值② = [OverlaySkill.hpPercentMin] ~ [OverlaySkill.hpPercentMax]（engine 全枚举；
 *   `min == max`（确定）或无枚举数据时省略第二行）。
 *
 * @param observed 横幅实测技能（「实战」角标；敌技能区置顶行）
 */
@Composable
private fun SkillDamageRow(
    skill: OverlaySkill,
    palette: LoyPalette,
    observed: Boolean = false,
) {
    val skillColor = typeColor(skill.type)
    // 值①（最可能实际伤害%，伤害类技能；状态/防御类 null）
    val pct = skill.hpPercent
    val min = skill.hpPercentMin
    val max = skill.hpPercentMax
    // 2026-11-08 重写（用户「像 demo」反馈）：旧实现是「8dp 色块 + 三行纯文字」，
    // 没有技能图标、没有伤害条，整块读起来像日志。现改为：
    //   第一行 [技能真图标 22dp] 名字 / 元信息（威力·能耗·属性·分类）  ……  伤害%
    //   第二行 [伤害条（按当前 HP 百分比）]  ……  伤害区间
    // 图标与推断页同源（`SkillAssetMap` → `SkillIcon`，无图自动回退属性色底+首字）。
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Hairline)) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            com.loyshowdown.core.ui.components.SkillIcon(
                pinyin = com.loyshowdown.core.data.constants.SkillAssetMap.getPinyin(skill.name),
                skillName = skill.name,
                type = skill.type,
                size = 22.dp,
                modifier = Modifier.clip(RoundedCornerShape(Tokens.Radius.Sm)),
            )
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = skill.name + if (skill.isChoiceSkill) "＊" else "",
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        fontWeight = FontWeight.Medium,
                        color = palette.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (observed) {
                        Spacer(Modifier.width(Tokens.Spacing.Micro))
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                .background(palette.accent.copy(alpha = 0.15f))
                                .padding(
                                    horizontal = Tokens.Spacing.Micro,
                                    vertical = Tokens.Spacing.Hairline,
                                ),
                        ) {
                            Text(
                                text = stringResource(R.string.overlay_live_tag),
                                fontSize = Tokens.Text.TinySize,
                                fontWeight = FontWeight.Bold,
                                color = palette.accent,
                            )
                        }
                    }
                }
                // 元信息：威力 / 能耗 / 属性 / 分类（空则不显示）
                val meta = buildList {
                    if (skill.power > 0) add(stringResource(R.string.overlay_skill_power, skill.power))
                    if (skill.energyCost > 0) add(stringResource(R.string.overlay_skill_cost, skill.energyCost))
                    if (skill.type.isNotBlank()) add(skill.type)
                    if (skill.category.isNotBlank()) add(skill.category)
                }.joinToString(" · ")
                if (meta.isNotBlank()) {
                    Text(
                        text = meta,
                        fontSize = Tokens.Text.TinySize,
                        color = palette.textTertiary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            // 值①（右对齐、加粗、技能属性色）
            Text(
                text = if (pct != null && pct > 0.0) "${formatPct(pct)}%" else "—",
                fontSize = Tokens.Text.CaptionSecondarySize,
                fontWeight = FontWeight.Bold,
                color = if (pct != null && pct > 0.0) skillColor else palette.textTertiary,
            )
        }
        // 第二行：伤害条 + 区间。伤害条宽度 = 当前 HP 百分比（封顶 100%），
        // 让"这一下有多疼"从数字变成一个可扫视的长度。
        if ((pct != null && pct > 0.0) || (min != null && max != null && min != max)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                modifier = Modifier.padding(start = 26.dp),
            ) {
                val fraction = ((pct ?: 0.0).coerceIn(0.0, 100.0) / 100.0).toFloat()
                Row(
                    modifier = Modifier
                        .weight(1f)
                        .height(3.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Full))
                        .background(palette.divider),
                ) {
                    if (fraction > 0f) {
                        Box(
                            modifier = Modifier
                                .weight(fraction)
                                .height(3.dp)
                                .background(skillColor.copy(alpha = 0.85f)),
                        )
                    }
                    if (fraction < 1f) {
                        Box(modifier = Modifier.weight(1f - fraction).height(3.dp))
                    }
                }
                if (min != null && max != null && min != max) {
                    Text(
                        text = "${formatPct(min)}~${formatPct(max)}%",
                        fontSize = Tokens.Text.TinySize,
                        color = palette.textTertiary,
                    )
                }
            }
        }
    }
}

/** 百分比格式化：整数值去小数（52.0 → "52"），一位小数保留（45.5 → "45.5"）。 */
private fun formatPct(v: Double): String = formatPercentValue(v)

/** ② 敌方配置：出战（或钉选）精灵威胁技能卡 + 敌方精灵 + 可能配置/可能携带技能（只读）。 */
@Composable
private fun EnemyConfigPanel(
    state: OverlayState,
    palette: LoyPalette,
    focusSlot: Int? = null,
    onFocus: ((Int) -> Unit)? = null,
) {
    val pinned = focusSlot?.let { state.enemy.getOrNull(it) }
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
        // 敌方威胁预览（2026-09-03）：敌方技能打我方的伤害% + 范围；
        // 横幅实测技能置顶 + 「实战」标记（真实使用记录优先于猜测种子）。
        // ADR-266 D3：钉选时切到钉选的那只——「这只如果上场会怎么打我」可直接查。
        (pinned ?: state.enemy.getOrNull(state.enemyCurrentIdx))?.let { current ->
            CurrentSkillCard(
                pet = current,
                palette = palette,
                isEngineActive = true,
                observedSkills = state.enemyObservedSkills,
                pinned = pinned != null,
            )
        }
        PetGroup(
            label = stringResource(R.string.overlay_team_enemy),
            pets = state.enemy,
            accent = palette.accent,
            currentIdx = state.enemyCurrentIdx,
            isEngineMode = false,
            possibleConfigs = state.enemyPossibleConfigs,
            selectedIdx = focusSlot,
            onSelect = onFocus,
        )
        // ADR-270 P0-1：大师以下敌方阵容赛前不公开（0x132c 只在结算下发）⇒ 引擎敌侧可能
        // 只有 1 只。此处明说原因与数量，避免用户把「只看到 1 只」误判为识别失败（L1-019）。
        if (state.protocolEnemyLineup.isBlank() && state.enemy.size < 6) {
            Text(
                text = stringResource(R.string.overlay_enemy_hidden_hint, state.enemy.size),
                fontSize = Tokens.Text.TinySize,
                color = palette.textTertiary,
            )
        }
    }
}

/** ③ 静态信息区：对局信息（回合/命格/天气）+ 双方 12 只精灵速度线对比（纯只读）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun StaticPanel(
    state: OverlayState,
    palette: LoyPalette,
) {
    val sl = localizedSideLabels(state.viewMode)
    val hasMeta = state.turn > 0 || state.weather.isNotBlank() ||
        state.myLives > 0 || state.enemyLives > 0
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
        if (hasMeta) {
            SectionLabel(stringResource(R.string.overlay_match_info), palette)
            Text(
                text = stringResource(
                    R.string.overlay_turn_alive,
                    state.turn,
                    sl.myShort,
                    state.myLives,
                    sl.enemyShort,
                    state.enemyLives,
                ),
                style = MaterialTheme.typography.bodySmall,
                color = palette.textSecondary,
            )
            if (state.weather.isNotBlank()) {
                Text(
                    text = stringResource(R.string.overlay_weather_line, state.weather, state.weatherTurns),
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.textSecondary,
                )
            }
        }
        HorizontalDivider(color = palette.divider, thickness = 1.dp)
        SpeedLineSection(
            myPets = state.my,
            enemyPets = state.enemy,
            palette = palette,
            viewMode = state.viewMode,
        )
    }
}

/**
 * ④ AI 军师区：单动作主卡（MCTS 推荐动作）+ 五区块分析（M2 2-1 · ADR-044 D1）。
 *
 * ⚠️ E-11 双入口语义差异（显式声明）：主卡 = mcts_agent（MCTS 前置止损启发式）；
 * 五区块 = battle_advisor（三规则短路、固定胜率）。两入口建议值/胜率可能不同，
 * 不得默认一致（统一归 M5）。
 * 降级态（M2 2-3 · ADR-044 D3）：degradeBattle 已清两路建议，此处按 [degraded]
 * 显式渲染停发提示（与 Windows AdvicePanel 同义文案）。
 */
@Composable
private fun AdvicePanel(
    aiRecommendation: FloatingBattleEngineManager.AiRecommendation?,
    aiAdvice: com.loyshowdown.feature.battleui.AdviceUi?,
    degraded: Boolean,
    legalActions: List<LegalActionUi>,
    palette: LoyPalette,
) {
    if (degraded) {
        AdviceDegradedNotice(palette = palette)
        return
    }
    if (aiRecommendation == null && aiAdvice == null) {
        Text(
            text = stringResource(R.string.overlay_ai_not_ready),
            style = MaterialTheme.typography.bodySmall,
            color = palette.textSecondary,
        )
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
        aiRecommendation?.let { rec -> AiRecommendationCard(recommendation = rec) }
        aiAdvice?.let { advice -> AdviceFiveBlocks(advice = advice, palette = palette) }
        // 合法动作全集（引擎直出，非推荐）：军师下方分组折叠，供人工校对「推荐是否越界」。
        LegalActionsSection(actions = legalActions, palette = palette)
    }
}

/**
 * 单条合法动作 → 分组标签链（纯函数，JVM 单测 `LegalActionSequenceTest` 锁定）。
 *
 * 顺序按游戏内实际先后：共鸣魔法 → 换人 → 技能；`wait`（引擎 `BattleAction::Wait`，
 * 2026-10-31 眩晕回合）是**独立单动作组**——与技能行区分、**不得并入技能组**。
 */
internal fun legalActionSequenceOf(
    actionId: String,
    waitLabel: String,
    resonanceLabel: String,
    switchLabel: String,
    skillLabel: String,
): String {
    // 动作序列（按游戏内实际先后：共鸣 → 换人 → 技能；等待为独立单动作）
    val hasResonance = actionId == "resonance_only" || actionId.contains("resonance")
    val hasSwitch = actionId.contains("switch_pet:")
    val hasSkill = actionId.contains("use_skill:")
    val isWait = actionId == "wait"
    return buildList {
        if (hasResonance) add(resonanceLabel)
        if (hasSwitch) add(switchLabel)
        if (hasSkill) add(skillLabel)
        // 等待 = 独立单动作组（与技能行区分，不并入技能组）
        if (isWait) add(waitLabel)
    }.joinToString(" + ")
}

/**
 * 合法动作全集（引擎 `LegalActionGenerator` 投影，经 FFI 直出）——**军师下方**的
 * 大分组折叠清单。
 *
 * 为什么需要（用户 2026-10-23）：军师只给推荐结果，历史上出现过「非合法推荐」（后查实为
 * bug）。把引擎自己枚举的全集摆出来，推荐是否越界一眼可见，同时可校对引擎枚举本身。
 *
 * 分组口径（用户 2026-10-23 定）：**两层**
 * 1. 大分组 = 单一动作 / 组合动作（各有条数，可折叠）；
 * 2. 组合动作内按**动作序列**分组（不是按类别）：共鸣魔法 → 换人 → 技能 的实际先后顺序，
 *    故「共鸣+换人」「共鸣+技能」各成一组；**组间按条数从多到少**排序。
 *    「共鸣+换人+技能」不构成独立动作：引擎对主动换入且带迅捷技能的精灵会在技能阶段
 *    **自动释放**迅捷技能（如翼轴授予 1 号位迅捷），该段不是可选动作维度。
 * 合法集会随对局收窄：共鸣用尽 ⇒ 共鸣相关组消失；能量不足 ⇒ 技能标「⚠能量不足」
 *（引擎会拒绝，等价不可选）。
 *
 * 2026-10-31（眩晕回合合法动作）：`action_id == "wait"`（引擎 `BattleAction::Wait`）
 * 是**独立单动作**——归入「等待」组，**不得并入技能组**（等待无技能、0 能耗空过）。
 * 旧实现三个 `contains` 判定全不命中 ⇒ 落到空分组标签「」。
 *
 * 分组序列纯函数见 [legalActionSequenceOf]（JVM 单测 `LegalActionSequenceTest` 锁定
 * 「等待独立成组 / 不并入技能组」；本组件只做渲染）。
 */
@Composable
private fun LegalActionsSection(
    actions: List<LegalActionUi>,
    palette: LoyPalette,
) {
    if (actions.isEmpty()) return
    if (actions.isEmpty()) return
    // 等待组标签（i18n；序列化名 = 引擎动作 `wait`）
    val waitLabel = stringResource(R.string.overlay_legal_action_wait)
    val resonanceLabel = stringResource(R.string.overlay_group_resonance)
    val switchLabel = stringResource(R.string.overlay_group_switch)
    val skillLabel = stringResource(R.string.overlay_group_skill)
    val bySequence = actions.groupBy {
        legalActionSequenceOf(it.actionId, waitLabel, resonanceLabel, switchLabel, skillLabel)
    }
        .toList()
        .sortedWith(compareByDescending<Pair<String, List<LegalActionUi>>> { it.second.size }.thenBy { it.first })
    val single = bySequence.filter { !it.first.contains(" + ") }
    val combo = bySequence.filter { it.first.contains(" + ") }
    var expandedAll by remember { mutableStateOf(false) }
    SectionCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SectionLabel(stringResource(R.string.overlay_legal_actions, actions.size), palette)
            Spacer(Modifier.weight(1f))
            Text(
                text = if (expandedAll) stringResource(R.string.overlay_collapse)
                    else stringResource(R.string.overlay_expand),
                style = MaterialTheme.typography.bodySmall,
                color = palette.primary,
                modifier = Modifier.clickable { expandedAll = !expandedAll },
            )
        }
        if (!expandedAll) {
            Text(
                text = bySequence.joinToString(" · ") { (seq, rows) -> "$seq ${rows.size}" },
                style = MaterialTheme.typography.bodySmall,
                color = palette.textSecondary,
            )
            return@SectionCard
        }
        listOf(
            stringResource(R.string.overlay_legal_single) to single,
            stringResource(R.string.overlay_legal_combo) to combo,
        ).forEach { (groupTitle, groups) ->
            if (groups.isEmpty()) return@forEach
            var groupExpanded by remember(groupTitle) { mutableStateOf(true) }
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "$groupTitle（${groups.sumOf { it.second.size }}）",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Bold,
                    color = palette.primary,
                )
                Spacer(Modifier.weight(1f))
                Text(
                    text = if (groupExpanded) "▴" else "▾",
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.primary,
                    modifier = Modifier.clickable { groupExpanded = !groupExpanded },
                )
            }
            if (!groupExpanded) return@forEach
            groups.forEach { (seq, rows) ->
                Text(
                    text = "$seq（${rows.size}）",
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.Bold,
                    color = palette.textSecondary,
                )
                rows.forEach { row ->
                    val cost = if (row.energyCost > 0) " ⚡${row.energyCost}" else ""
                    val notePart = if (row.note.isNotBlank()) " · ${row.note}" else ""
                    val pay = if (row.affordable) "" else stringResource(R.string.overlay_energy_insufficient)
                    Text(
                        text = "· ${row.label}$cost$notePart$pay",
                        style = MaterialTheme.typography.bodySmall,
                        color = if (row.affordable) palette.textPrimary else palette.warning,
                    )
                }
            }
        }
    }
}

/**
 * 双方速度线对比（纯只读）：我方（primary）/ 敌方（accent）12 只精灵的速度横向条，
 * 条长按「速度 / 双方最大速度」归一化，用于直观对比出手先后。
 */
@Composable
private fun SpeedLineSection(
    myPets: List<OverlayPet>,
    enemyPets: List<OverlayPet>,
    palette: LoyPalette,
    viewMode: String,
) {
    val all = myPets + enemyPets
    val maxSpeed = all.maxOfOrNull { it.speed } ?: 0
    if (maxSpeed <= 0) {
        Text(
            text = stringResource(R.string.overlay_no_speed_data),
            style = MaterialTheme.typography.bodySmall,
            color = palette.textTertiary,
        )
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
        val sl = localizedSideLabels(viewMode)
        SectionLabel(stringResource(R.string.overlay_speed_compare), palette)
        SpeedGroup(label = sl.my, pets = myPets, maxSpeed = maxSpeed, palette = palette, accent = palette.primary)
        SpeedGroup(label = sl.enemy, pets = enemyPets, maxSpeed = maxSpeed, palette = palette, accent = palette.accent)
    }
}

/** 单侧速度组：label + 各精灵速度行。 */
@Composable
private fun SpeedGroup(
    label: String,
    pets: List<OverlayPet>,
    maxSpeed: Int,
    palette: LoyPalette,
    accent: Color,
) {
    Text(
        text = label,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.Bold,
        color = accent,
    )
    if (pets.isEmpty()) {
        Text(
            text = stringResource(R.string.overlay_not_recognized),
            style = MaterialTheme.typography.bodySmall,
            color = palette.textTertiary,
        )
        return
    }
    pets.forEach { pet ->
        val fraction = (pet.speed.toFloat() / maxSpeed).coerceIn(0.02f, 1f)
        Row(
            modifier = Modifier.fillMaxWidth().padding(vertical = Tokens.Spacing.Hairline),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = pet.displayLabel,
                fontSize = Tokens.Text.TinySize,
                color = palette.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.width(56.dp),
            )
            Box(
                modifier = Modifier
                    .weight(1f)
                    .height(8.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(palette.divider),
                contentAlignment = Alignment.CenterStart,
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth(fraction)
                        .height(8.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(accent.copy(alpha = 0.7f)),
                )
            }
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Text(
                text = "${pet.speed}",
                fontSize = Tokens.Text.TinySize,
                color = palette.textSecondary,
                modifier = Modifier.width(22.dp),
                textAlign = TextAlign.End,
            )
        }
    }
}

/**
 * ① 血能区（对齐 Windows 五分区）：双方 HP/生命格 + 对局信息/命格/天气 + 双方速度线。
 *
 * 实际实现效果 = 原「⑤血量」+「③静态信息」合并；分区语义与 Windows ①「血能」同义
 * （队伍/血量/速度线），Android 暂不展示能量绝对值（视觉链无稳定能量源，协议能量后续接）。
 */
@Composable
private fun EnergyPanel(
    state: OverlayState,
    palette: LoyPalette,
) {
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
        SectionCard {
            HpPanel(state = state, palette = palette)
        }
        SectionCard {
            StaticPanel(state = state, palette = palette)
        }
        // 队伍 chips（对齐 Windows 血能区）：名字 + 实时血条 + 当前出战高亮。
        SectionCard {
            TeamChips(
                label = stringResource(R.string.overlay_team_my),
                pets = state.my,
                currentIdx = state.myCurrentIdx,
                palette = palette,
                accent = palette.primary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            TeamChips(
                label = stringResource(R.string.overlay_team_enemy),
                pets = state.enemy,
                currentIdx = state.enemyCurrentIdx,
                palette = palette,
                accent = palette.accent,
            )
        }
    }
}

/**
 * 单侧队伍 chips（对齐 Windows 血能区）：每只一个圆角块，名字 + 3dp 血条；
 * 当前出战主色描边高亮，已倒下置灰。名字优先协议昵称/物种（[OverlayPet.displayLabel]）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TeamChips(
    label: String,
    pets: List<OverlayPet>,
    currentIdx: Int,
    palette: LoyPalette,
    accent: Color,
) {
    if (pets.isEmpty()) return
    SectionLabel(label, palette)
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        pets.forEachIndexed { index, pet ->
            val fraction = when {
                pet.maxHp > 0 -> (pet.hp.toFloat() / pet.maxHp).coerceIn(0f, 1f)
                (pet.hpPercent ?: -1.0) >= 0 -> (pet.hpPercent!! / 100.0).toFloat().coerceIn(0f, 1f)
                else -> -1f
            }
            val active = index == currentIdx
            Column(
                modifier = Modifier
                    .width(76.dp)
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    .background(
                        if (active) accent.copy(alpha = 0.16f) else palette.surfaceSecondaryStrong,
                    )
                    .border(
                        width = if (active) 1.dp else 0.dp,
                        color = if (active) accent else Color.Transparent,
                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                    )
                    .padding(Tokens.Spacing.Xs),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = pet.displayLabel,
                    fontSize = Tokens.Text.TinySize,
                    fontWeight = if (active) FontWeight.Bold else FontWeight.Normal,
                    color = if (pet.fainted) palette.textTertiary else palette.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (fraction >= 0) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(3.dp)
                            .clip(RoundedCornerShape(Tokens.Radius.Full))
                            .background(palette.divider),
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth(fraction)
                                .height(3.dp)
                                .background(
                                    when {
                                        fraction > 0.5f -> palette.success
                                        fraction > 0.2f -> palette.warning
                                        else -> palette.error
                                    },
                                ),
                        )
                    }
                }
            }
        }
    }
}

/** 采集健康横幅（任何 tab 可见）：文案唯一源 = [ProtocolCaptureHints]。 */
@Composable
private fun CaptureHealthBanner(state: OverlayState, palette: LoyPalette) {
    // **ADR-306 W1**：通道健康（Rust 判定）优先于平台侧现象判据——它带原因码，
    // 能区分「零包 / 协议漂移 / 战报停滞」三种完全不同的处置。
    val channelMessage = ProtocolCaptureHints.channelHealthMessage(
        ProtocolCaptureHints.ChannelHealth(
            state = state.channelHealthState,
            reason = state.channelHealthReason,
            totalFrames = 0L,
            lagSeconds = state.channelHealthLagSeconds,
        ),
    )
    if (channelMessage != null) {
        Text(
            text = channelMessage,
            style = MaterialTheme.typography.bodySmall,
            color = palette.warning,
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(palette.warningBg.copy(alpha = 0.9f))
                .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
        )
        return
    }
    val message = ProtocolCaptureHints.message(
        stalled = state.captureStalled,
        predatesProbe = state.connectionsPredateProbe,
        noTraffic = state.noTraffic,
        protocolSilent = state.protocolSilent,
        protocolSilentSeconds = state.protocolSilentSeconds,
        error = state.captureError,
        networkChanged = state.networkChanged,
    ) ?: return
    Text(
        text = message,
        style = MaterialTheme.typography.bodySmall,
        color = palette.warning,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(palette.warningBg.copy(alpha = 0.9f))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
    )
}

/**
 * 面板数据缺口条（P2.3b，2026-11-04）。
 *
 * 把 Rust `PanelSnapshot.gaps` 翻成一句人话：「敌方名单未到 · 出战未判定」……
 * 用户第一次能直接看到「为什么这里是未知」，而不是以为面板坏了。
 *
 * 只在有缺口时出现；**不填值、不猜值**（L1-019）。
 */
@Composable
private fun PanelGapBanner(state: OverlayState, palette: LoyPalette) {
    // ADR-264 D6：文案走 strings 资源（与桌面同键名）；context 供 PanelSnapshotCodes 取串。
    val context = androidx.compose.ui.platform.LocalContext.current
    val labels = PanelSnapshotCodes.labels(context, state.panelGaps)
    if (labels.isEmpty()) return
    Text(
        text = stringResource(R.string.overlay_gap_banner_prefix) + labels.joinToString(" · "),
        fontSize = Tokens.Text.CaptionSecondarySize,
        color = palette.textSecondary,
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(palette.backgroundSecondary.copy(alpha = 0.9f))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
    )
}

/**
 * ⑤ 回合动态（对齐 Windows 五分区）：协议真值（`0x1316` 名单 / `0x131a` 回合）+ 动作日志。
 *
 * 实际实现效果：
 * - 上半 = 协议真值：回合号与双方名单（协议到则显示，未到显式标注，不拿识别值冒充）；
 * - 下半 = 动作日志：引擎会话已记录的动作文本（`OverlayState.events`，视觉链）。
 * - **[TODO-P1-B]** 协议动作行（`0x1324` 施放/换人，roster 名字映射）接入后替换/补全日志。
 */
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
private fun TurnLogPanel(
    state: OverlayState,
    palette: LoyPalette,
    onEditFocusChanged: ((Boolean) -> Unit)? = null,
) {
    val protocolArrived = state.protocolTurn > 0 ||
        state.protocolRoundKnown ||
        state.protocolRounds.isNotEmpty() ||
        state.protocolMyLineup.isNotBlank() ||
        state.protocolEnemyLineup.isNotBlank()
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
        SectionCard {
            SectionLabel(stringResource(R.string.overlay_protocol_truth), palette)
            if (!protocolArrived) {
                Text(
                    text = stringResource(R.string.overlay_turnlog_no_manifest),
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.textSecondary,
                )
            } else {
                if (state.protocolRoundKnown) {
                    Text(
                        text = if (state.protocolTurn > 0) {
                            stringResource(R.string.overlay_rounds_closed, state.protocolTurn)
                        } else {
                            stringResource(R.string.overlay_round_first_in_progress)
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = palette.textPrimary,
                    )
                }
                if (state.protocolMyLineup.isNotBlank()) {
                    Text(
                        text = stringResource(
                            R.string.overlay_lineup_line,
                            localizedSideLabels(state.viewMode).my,
                            state.protocolMyLineup,
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = palette.primary,
                    )
                }
                if (state.protocolEnemyLineup.isNotBlank()) {
                    Text(
                        text = stringResource(
                            R.string.overlay_lineup_line,
                            localizedSideLabels(state.viewMode).enemy,
                            state.protocolEnemyLineup,
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = palette.accent,
                    )
                }
                // 阵容代入明示（2026-10-24 用户口径）：没有这一行时无法区分「真配置」
                // 与「图鉴前 4 技裸跑」，错误会被当成解析错。
                Text(
                    text = if (state.protocolMyTeamName.isNotBlank()) {
                        stringResource(R.string.overlay_team_line, state.protocolMyTeamName)
                    } else {
                        stringResource(R.string.overlay_team_default_line)
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = if (state.protocolMyTeamName.isNotBlank() &&
                        !state.protocolMyTeamName.startsWith("未代入")
                    ) {
                        palette.textPrimary
                    } else {
                        palette.textTertiary
                    },
                )
            }
        }
        SectionCard {
            val rounds = state.protocolRounds
            val protocolActions = state.protocolActions
            SectionLabel(
                if (rounds.isNotEmpty() || protocolActions.isNotEmpty()) stringResource(R.string.overlay_turnlog_title)
                else stringResource(R.string.overlay_turnlog_fallback_title),
                palette,
            )
            // ADR-255 D8（桌面 `0a145fa6d` ④）：**协议回合流缺失**——引擎已开打（回合 ≥1），
            // 但协议一回合都没收束（`round_no` 仍 0）且无任何回合行。
            // 旧提示的条件含 `protocolRoundKnown`（= `roundNo >= 0`，探针一跑就恒真）⇒ 永不可达。
            if (state.turn >= 1 && state.protocolRoundKnown && state.protocolTurn == 0 &&
                rounds.isEmpty()
            ) {
                Text(
                    text = stringResource(R.string.overlay_turnlog_no_stream),
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.warning,
                )
            }
            if (protocolActions.isEmpty() && state.events.isNotEmpty()) {
                Text(
                    text = stringResource(R.string.overlay_turnlog_engine_fallback),
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.textTertiary,
                )
            }
            // **开放式呈现**（ADR-253，2026-11-02）：进行中回合置顶一行，收束后自然被
            // 正式回合取代（不重复）。原「只显示已收束回合」（ADR-189 2026-10-25 用户
            // 裁定与 Windows 同删进行中区）已被 2026-11-01 实机反馈反转——阵亡/换人等
            // 动作要等回合闭合才出现，用户看到的是「阵亡了但回合动态没动」。
            val openRounds = rounds.filter { it.current }
                .sortedByDescending { it.round }
            val closedRounds = rounds.filter { !it.current }
                .sortedByDescending { it.round }
            if (openRounds.isNotEmpty() || closedRounds.isNotEmpty()) {
                var editRound by remember { mutableStateOf(-1L) }
                var editIndex by remember { mutableStateOf(-1) }
                var editText by remember { mutableStateOf("") }
                var editEpoch by remember { mutableStateOf(-1L) }
                var editSnapshot by remember { mutableStateOf("") }
                var editStatus by remember { mutableStateOf("") }
                var crossSkillId by remember { mutableStateOf<Long?>(null) }
                var crossText by remember { mutableStateOf("") }
                var crossStatus by remember { mutableStateOf("") }
                // ADR-211：该行推入时冻结的横幅证据（保存时随修正提交，决定 tier）。
                var crossEvidence by remember {
                    mutableStateOf<BannerEvidenceRing.Evidence?>(null)
                }
                val scope = rememberCoroutineScope()
                val focusRequester = remember { FocusRequester() }
                val editorOpen = editIndex >= 0
                // Service 浮窗宿主持有 FLAG_NOT_FOCUSABLE：编辑期间临时去掉，否则 IME
                // 弹不出来；退出编辑立即恢复（不能长期抢游戏焦点）。
                DisposableEffect(editorOpen) {
                    onEditFocusChanged?.invoke(editorOpen)
                    onDispose { if (editorOpen) onEditFocusChanged?.invoke(false) }
                }
                LaunchedEffect(editorOpen) {
                    if (editorOpen) focusRequester.requestFocus()
                }
                fun closeEditor() {
                    editRound = -1L
                    editIndex = -1
                    editStatus = ""
                    crossSkillId = null
                    crossText = ""
                    crossStatus = ""
                    crossEvidence = null
                }
                val ordered = openRounds + closedRounds
                ordered.forEach { round ->
                    Text(
                        text = if (round.current) {
                            stringResource(R.string.overlay_round_locked, round.round)
                        } else {
                            "R${round.round}"
                        },
                        fontSize = Tokens.Text.CaptionSize,
                        fontWeight = FontWeight.Bold,
                        color = palette.primary,
                        modifier = Modifier.padding(top = Tokens.Spacing.Xs),
                    )
                    round.rows.forEach { row ->
                        val tint = when {
                            row.text.contains("我方") -> palette.primary
                            row.text.contains("敌方") -> palette.accent
                            else -> palette.textTertiary
                        }
                        // 长按 = 人工修正（ADR-187 G20）：改文案 / 上移 / 下移 / 删除。
                        // **禁止再弹 Compose Dialog**：Service 浮窗无 Activity token，旧
                        // AlertDialog 是 BadTokenException 进程崩溃（连带 VPN 断）的根因；
                        // 改为面板内联编辑器（2026-10-25 CORR-UI-010）。
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                text = row.text,
                                style = MaterialTheme.typography.bodySmall,
                                color = tint,
                                modifier = Modifier
                                    .weight(1f, fill = false)
                                    .padding(start = Tokens.Spacing.Xs)
                                // 进行中回合的动作仍在追加：长按修正会与随后的追加/收束
                                // 抢同一行下标（改写目标漂移），故只对已收束回合开放
                                // （ADR-253）。
                                .then(
                                    if (round.current) {
                                        Modifier
                                    } else {
                                        Modifier.combinedClickable(
                                            onClick = {},
                                            onLongClick = {
                                                editRound = round.round.toLong()
                                                editIndex = row.index
                                                editText = row.text
                                                editEpoch = state.protocolEpoch
                                                editSnapshot = row.text
                                                editStatus = ""
                                                crossSkillId = if (row.kind == "cast") row.skillId else null
                                                crossEvidence = row.bannerEvidence
                                                // ADR-211：未收录 id 的占位名（「技能#id」/「未收录」）不作预填，
                                                // 否则用户一保存就把占位串定成名字。
                                                val prefilled = row.skillName ?: row.describe ?: ""
                                                crossText = if (
                                                    prefilled.contains("未收录") || prefilled.startsWith("技能#")
                                                ) "" else prefilled
                                                crossStatus = ""
                                            },
                                        )
                                    },
                                ),
                            )
                            // ADR-255 D8：进行中回合显示「到达时刻」（相对本回合最早到达行）——
                            // 可观察「某个动作什么时候到的」；已收束回合不显示（历史时间无意义）。
                            val delta = arrivalDeltaLabel(round, row)
                            if (delta.isNotEmpty()) {
                                Text(
                                    text = delta,
                                    fontSize = Tokens.Text.TinySize,
                                    color = palette.textTertiary,
                                    modifier = Modifier.padding(start = Tokens.Spacing.Xs),
                                )
                            }
                        }
                    }
                }
                val editRoundUi = ordered.firstOrNull { it.round.toLong() == editRound }
                val currentRowText = editRoundUi?.rows?.getOrNull(editIndex)?.text
                // ADR-211：未收录技能（row.skillName 空 / 占位串）走「本机自定名」分支——
                // ADR-189 旧闸要求 id 已知 + 名字在图鉴，未收录技能两条都不满足 ⇒ 永远改不了。
                val editRow = editRoundUi?.rows?.getOrNull(editIndex)
                val unknownSkillName = editRow?.skillId != null && run {
                    val name = editRow?.skillName
                    name.isNullOrBlank() || name.contains("未收录") || name.startsWith("技能#")
                }
                // 展开期间新动作/换局会让下标漂移：快照不一致就拒绝提交（防错改别的行）。
                val stale = editorOpen && (
                    state.protocolEpoch != editEpoch || currentRowText != editSnapshot
                    )
                // ADR-269：编辑态文案在 composable 作用域解析（applyEdit 是普通函数，
                // 不能在其中调用 stringResource）。
                val editAppliedText = stringResource(R.string.overlay_edit_applied)
                val editFailedText = stringResource(R.string.overlay_edit_failed)
                val editStaleText = stringResource(R.string.overlay_edit_stale)
                // A4：跨局修正文案走资源（本块是普通作用域，提前解析；onClick 内不能调 composable）。
                val correctionUnknownTitle = stringResource(R.string.overlay_correction_unknown_title)
                val correctionKnownTitle = stringResource(R.string.overlay_correction_known_title)
                val correctionUnknownHint = stringResource(R.string.overlay_correction_unknown_hint)
                val correctionKnownHint = stringResource(R.string.overlay_correction_known_hint)
                val correctionSave = stringResource(R.string.overlay_correction_save)
                val correctionCleared = stringResource(R.string.overlay_correction_cleared)
                val correctionNoop = stringResource(R.string.overlay_correction_noop)
                val correctionClear = stringResource(R.string.overlay_correction_clear)
                val correctionUnknownNote = stringResource(R.string.overlay_correction_unknown_note)
                val correctionKnownNote = stringResource(R.string.overlay_correction_known_note)
                fun applyEdit(op: String, text: String? = null) {
                    if (stale) {
                        editStatus = editStaleText
                        return
                    }
                    scope.launch {
                        val ok = ProtocolCaptureProbe.applyRoundEdit(
                            epoch = editEpoch,
                            round = editRound,
                            index = editIndex,
                            op = op,
                            text = text,
                        )
                        editStatus = if (ok) editAppliedText else editFailedText
                        if (ok) closeEditor()
                    }
                }
                if (editorOpen) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = Tokens.Spacing.Xs)
                            .clip(RoundedCornerShape(Tokens.Radius.Sm))
                            .background(palette.surfaceSecondary)
                            .padding(Tokens.Spacing.Sm),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    ) {
                        Text(
                            text = stringResource(
                                R.string.overlay_edit_row_title,
                                editRound.toInt(),
                                editIndex + 1,
                            ),
                            style = MaterialTheme.typography.bodySmall,
                            color = palette.textTertiary,
                        )
                        OutlinedTextField(
                            value = editText,
                            onValueChange = { editText = it },
                            singleLine = true,
                            label = { Text(stringResource(R.string.overlay_edit_hint)) },
                            modifier = Modifier
                                .fillMaxWidth()
                                .focusRequester(focusRequester),
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                            TextButton(onClick = { applyEdit("set_text", editText) }) {
                                Text(stringResource(R.string.overlay_edit_save))
                            }
                            TextButton(onClick = { applyEdit("prev") }) {
                                Text(stringResource(R.string.overlay_edit_up))
                            }
                            TextButton(onClick = { applyEdit("next") }) {
                                Text(stringResource(R.string.overlay_edit_down))
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                            TextButton(onClick = { applyEdit("delete") }) {
                                Text(stringResource(R.string.overlay_edit_delete))
                            }
                            TextButton(onClick = { closeEditor() }) {
                                Text(stringResource(R.string.overlay_edit_cancel))
                            }
                        }
                        if (editStatus.isNotBlank()) {
                            Text(
                                text = editStatus,
                                style = MaterialTheme.typography.bodySmall,
                                color = if (stale) palette.warning else palette.textSecondary,
                            )
                        }
                        // **跨局展示修正**（ADR-189 / ADR-211）：只对 cast 行、且 Rust 已给出 skill_id。
                        // 校验/持久化/审计在 Rust；未收录 id 可本机自定名（仅显示，不上传）。
                        val correctionSkillId = crossSkillId
                        if (correctionSkillId != null) {
                            HorizontalDivider(color = palette.divider, thickness = 1.dp)
                            Text(
                                text = if (unknownSkillName) {
                                    correctionUnknownTitle
                                } else {
                                    correctionKnownTitle
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = palette.textSecondary,
                            )
                            OutlinedTextField(
                                value = crossText,
                                onValueChange = { crossText = it },
                                singleLine = true,
                                label = {
                                    Text(
                                        if (unknownSkillName) correctionUnknownHint
                                        else correctionKnownHint,
                                    )
                                },
                                modifier = Modifier.fillMaxWidth(),
                            )
                            // ADR-211：该行推入时冻结的横幅证据（人给的精确名，视觉只作佐证）。
                            crossEvidence?.let { evidence ->
                                Text(
                                    text = stringResource(R.string.overlay_correction_evidence, evidence.tail),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = palette.textTertiary,
                                )
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                                TextButton(onClick = {
                                    scope.launch {
                                        crossStatus = ProtocolCaptureProbe.applySkillNameCorrection(
                                            correctionSkillId,
                                            crossText,
                                            crossEvidence?.toJson() ?: "",
                                        )
                                    }
                                }) { Text(correctionSave) }
                                TextButton(onClick = {
                                    scope.launch {
                                        crossStatus = if (
                                            ProtocolCaptureProbe.clearSkillNameCorrection(correctionSkillId)
                                        ) {
                                            correctionCleared
                                        } else {
                                            correctionNoop
                                        }
                                    }
                                }) { Text(correctionClear) }
                            }
                            Text(
                                text = if (unknownSkillName) {
                                    correctionUnknownNote
                                } else {
                                    correctionKnownNote
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = palette.textTertiary,
                            )
                            if (crossStatus.isNotBlank()) {
                                Text(
                                    text = crossStatus,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = if (crossStatus.startsWith("已")) {
                                        palette.success
                                    } else {
                                        palette.warning
                                    },
                                )
                            }
                        }
                    }
                }
            } else if (rounds.isNotEmpty()) {
                // 与 Windows stack 同口径：未收束回合不上屏，明确告知「还没成卡」。
                Text(
                    text = stringResource(R.string.overlay_no_closed_rounds),
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.textTertiary,
                )
            }
            // 旧平铺口径：只在没有回合结构时兜底（回合结构存在时上面已渲染，避免重复）。
            if (rounds.isEmpty()) {
            val actionLines = if (protocolActions.isNotEmpty()) protocolActions else state.events
            if (actionLines.isEmpty()) {
                Text(
                    text = stringResource(R.string.overlay_no_action_events),
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.textTertiary,
                )
            } else {
            var lastTurnLabel = ""
            actionLines.forEach { line ->
                // 回合分组（对齐 Windows 回合动态）：同回合动作归在一行组下。
                val turnLabel = Regex("^R(\\d+) ").find(line)?.value?.trim().orEmpty()
                if (turnLabel.isNotEmpty() && turnLabel != lastTurnLabel) {
                    lastTurnLabel = turnLabel
                    Text(
                        text = turnLabel,
                        fontSize = Tokens.Text.CaptionSize,
                        fontWeight = FontWeight.Bold,
                        color = palette.primary,
                    )
                }
                val body = if (turnLabel.isNotEmpty()) line.removePrefix("$turnLabel ") else line
                // 侧别着色：我方主色 / 敌方强调色。
                val tint = when {
                    body.contains("我方") -> palette.primary
                    body.contains("敌方") -> palette.accent
                    else -> palette.textSecondary
                }
                Text(
                    text = body,
                    style = MaterialTheme.typography.bodySmall,
                    color = tint,
                    modifier = Modifier.padding(
                        start = if (turnLabel.isNotEmpty()) Tokens.Spacing.Xs else 0.dp,
                    ),
                )
            }
            }
            }
        }
    }
}

/** ⑤ 血量区：双方生存 + 平均血量条（Android 仅 hpPercent/生命格，聚合展示）。 */
@Composable
private fun HpPanel(
    state: OverlayState,
    palette: LoyPalette,
) {
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
        val sl = localizedSideLabels(state.viewMode)
        HpRow(label = sl.my, pets = state.my, lives = state.myLives, palette = palette, accent = palette.primary)
        HpRow(label = sl.enemy, pets = state.enemy, lives = state.enemyLives, palette = palette, accent = palette.accent)
    }
}

/** 单侧血量行：平均血量百分比进度条 + 生命格（无 HP 数据时回退按生命格估算）。 */
@Composable
private fun HpRow(
    label: String,
    pets: List<OverlayPet>,
    lives: Int,
    palette: LoyPalette,
    accent: Color,
) {
    val withHp = pets.filter { it.hpPercent != null && it.hpPercent!! >= 0 }
    val avgPct = if (withHp.isNotEmpty()) {
        withHp.map { it.hpPercent!! }.average().coerceIn(0.0, 100.0)
    } else {
        (lives.toFloat() / 6f * 100.0).coerceIn(0.0, 100.0)
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.Bold,
            color = palette.textSecondary,
            modifier = Modifier.width(36.dp),
        )
        Box(
            modifier = Modifier
                .weight(1f)
                .height(10.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Sm))
                .background(palette.divider),
            contentAlignment = Alignment.CenterStart,
        ) {
            if (avgPct > 0) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth((avgPct / 100.0).toFloat().coerceIn(0f, 1f))
                        .height(10.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(accent.copy(alpha = 0.85f)),
                )
            }
        }
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Text(
            text = "${avgPct.toInt()}%",
            style = MaterialTheme.typography.bodySmall,
            color = palette.textPrimary,
        )
    }
}

/** 段落小标题（对齐 Flutter `_SectionLabel`，强调色）。 */
/**
 * 分区标题（对齐 Windows 分区头）：左侧主色竖条 + 标题。
 */
@Composable
private fun SectionLabel(text: String, palette: LoyPalette) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .width(3.dp)
                .height(12.dp)
                .clip(RoundedCornerShape(2.dp))
                .background(palette.primary),
        )
        Spacer(Modifier.width(6.dp))
        Text(
            text = text,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Bold,
            color = palette.primary,
        )
    }
}

/**
 * 分区卡片容器（对齐 Windows 分区卡片）：半透明次级底 + 圆角 + 内边距。
 *
 * `surfaceSecondary` 是「黑 5% 叠加」的叠层色，叠在面板 86% 白底上形成浅灰卡片，
 * 不会像实心色那样压暗画面。
 */
@Composable
private fun SectionCard(content: @Composable ColumnScope.() -> Unit) {
    val palette = loyPalette()
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(palette.surfaceSecondary)
            .padding(Tokens.Spacing.Sm),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        content = content,
    )
}

/** 天气 → 中文标注（对齐 Flutter `_weatherLabel`；ADR-206 D3 起补梦境/雷/沙暴）。 */
@Composable
private fun weatherLabel(weather: String): String = when (weather.lowercase()) {
    "sunny" -> stringResource(R.string.overlay_weather_sunny)
    "rain" -> stringResource(R.string.overlay_weather_rain)
    "sand", "sandstorm" -> stringResource(R.string.overlay_weather_sand)
    "snow" -> stringResource(R.string.overlay_weather_snow)
    "thunder" -> stringResource(R.string.overlay_weather_thunder)
    // 霞光梦境必须在页头可见：速度线错位方向反转的唯一解释依据（文案按用户拍板
    // 只写「技能先手反转」——priority/应对成功/换人先后都不反转）。
    "dreamland" -> stringResource(R.string.overlay_weather_dreamland)
    else -> ""
}

// ── 子组件 ──────────────────────────────────────────────────

/**
 * 状态栏一条（去重后）。
 *
 * ADR-253（2026-11-02）：同一特性/状态可能同时来自协议状态板（`statusEffects`，
 * kind=trait）与引擎 buff（`statBuffs`），层数还会被 `+N` 后缀拆成两条。
 *
 * @property label 归一标签（已剥空白与尾部层数后缀）
 * @property stacks 生效层数
 * @property kind 协议分类（`stat_buff|debuff|buff|mark|special_stack|unknown`；空 = 引擎行）
 * @property channel 来源：trait（特性行）/ status（异常·印记）/ buff（能力等级）
 */
internal data class StatusEntry(
    val label: String,
    val stacks: Int,
    val kind: String,
    val channel: String,
    /** ADR-255 D3：协议 buff id（0 = 引擎行/特性行 ⇒ 无官方图标）。 */
    val buffId: Long = 0L,
)

/** 尾部层数后缀（`+1` / `-2` / `x3` / `×2`）——去重前先剥掉，否则同一状态会拆两条。 */
private val STATUS_STACK_SUFFIX =
    Regex("""(?:[+＋]\s*\d+|[-－]\s*\d+|[xX×]\s*\d+)$""")

/**
 * 状态栏条目装配（纯函数，L2-004 可 JVM 单测）。
 *
 * 合并规则（与桌面 2026-11-01 同一口径，改口径须三端同步）：
 * 1. 归一标签 = 去首尾空白 + 去尾部 `+N/-N/xN`；
 * 2. 同标签保留**层数高者**；层数相同优先**特性行**（协议真值高于引擎推算）；
 * 3. 顺序保持首次出现序（协议行 → 引擎行 → 特性行并入）。
 */
internal fun statusBarEntries(pet: OverlayPet): List<StatusEntry> {
    val merged = LinkedHashMap<String, StatusEntry>()
    fun put(rawLabel: String, stacks: Int, kind: String, channel: String, buffId: Long = 0L) {
        val label = rawLabel.trim()
        if (label.isEmpty()) return
        val key = STATUS_STACK_SUFFIX.replace(label, "").trim()
        if (key.isEmpty()) return
        val prev = merged[key]
        merged[key] = when {
            prev == null -> StatusEntry(key, stacks, kind, channel, buffId)
            stacks > prev.stacks -> prev.copy(stacks = stacks, kind = kind, channel = channel, buffId = buffId)
            stacks == prev.stacks && channel == "trait" && prev.channel != "trait" ->
                prev.copy(channel = "trait", kind = "trait")
            prev.buffId == 0L && buffId != 0L -> prev.copy(buffId = buffId)
            else -> prev
        }
    }
    pet.statusEffects.forEach { put(it.type, it.stacks, it.kind, "status", it.buffId) }
    pet.statBuffs.forEach { put(it.label, it.stacks, it.kind, "buff", it.buffId) }
    // ADR-198：特性行（协议 `skill_round_data` type=2/pos=12 真值优先）最后并入，
    // 同层数时覆盖非特性来源的标签（渲染为「特性 · 名×N」）。
    // 特性没有协议层数（`trait_id` 无 stacks）⇒ 传 1 表示「单层」，渲染时不出 `×1`（不编数）。
    if (pet.traitName.isNotBlank()) put(pet.traitName, 1, "trait", "trait")
    return merged.values.toList()
}

/**
 * 单条渲染文本（ADR-255 D3，与桌面 `OverlayRoot.tsx:6118-6136` 同口径）：
 * - 特性 ⇒ `特性 · 名×N`（无协议层数时不出 `×1`）；
 * - 能力等级族 ⇒ `名±N`（符号按分类，下降系是 `debuff`）；
 * - 其余 ⇒ `名×N`（stacks 是**层数**，不是增减量）。
 */
internal fun StatusEntry.displayText(traitLabel: String): String = when {
    channel == "trait" -> if (stacks > 1) "$traitLabel · $label×$stacks" else "$traitLabel · $label"
    channel == "status" -> "$label×$stacks"
    else -> "$label${if (kind == "debuff") "-" else "+"}$stacks"
}

/**
 * 进行中回合的「到达时刻」标签（ADR-255 D8；桌面 `OverlayRoot.tsx` `+Δs` 同口径）：
 * 相对本回合**最早到达行**的秒差，形如 `+1.2s`。
 * 已收束回合 / 无时间戳 ⇒ 空串（不显示；历史时间无意义）。
 */
internal fun arrivalDeltaLabel(
    round: ProtocolCaptureProbe.RoundUi,
    row: ProtocolCaptureProbe.RoundRowUi,
): String {
    if (!round.current) return ""
    val base = round.rows.map { it.tWallUsec }.filter { it > 0L }.minOrNull() ?: return ""
    if (row.tWallUsec <= 0L) return ""
    val deltaMs = (row.tWallUsec - base).coerceAtLeast(0L) / 1000L
    return "+${deltaMs / 1000}.${(deltaMs % 1000) / 100}s"
}

/** 单条配色：特性=次要色 / 印记·特殊=紫 / 减益=红 / 增益=绿 / 引擎异常=警示色。 */
private fun statusEntryColor(entry: StatusEntry, palette: com.loyshowdown.core.ui.theme.LoyPalette): Color =
    when {
        entry.channel == "trait" -> palette.textSecondary
        entry.kind == "mark" || entry.kind == "special_stack" -> palette.accent
        entry.kind == "debuff" -> palette.error
        entry.kind == "buff" || entry.kind == "stat_buff" -> palette.success
        entry.channel == "status" -> palette.warning
        else -> if (entry.stacks > 0) palette.success else palette.error
    }

/** 单侧队伍精灵分组（只读展示 + ADR-266 D3 点选钉选）。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PetGroup(
    label: String,
    pets: List<OverlayPet>,
    accent: Color,
    currentIdx: Int = 0,
    isEngineMode: Boolean = false,
    possibleConfigs: List<EnemyPossibleConfig> = emptyList(),
    /** 当前钉选槽（null = 跟随场上）。 */
    selectedIdx: Int? = null,
    /** 点击某行（同槽重复点击由窗口层解释为「取消钉选」）。 */
    onSelect: ((Int) -> Unit)? = null,
) {
    val palette = loyPalette()
    Text(
        text = label,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.Bold,
        color = accent,
    )
    if (pets.isEmpty()) {
        Text(
            text = stringResource(R.string.overlay_unrecognized),
            style = MaterialTheme.typography.bodySmall,
            color = palette.textTertiary,
        )
    } else {
        pets.forEachIndexed { index, pet ->
            val isCurrent = index == currentIdx
            val isSelected = selectedIdx == index
            val hp = pet.hpPercent
            val hasHp = hp != null && hp >= 0
            val hasEngineData = pet.maxHp > 0

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Hairline)
                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                    // ADR-266 D3：钉选行描边（与「场上」高亮区分：场上=淡底，钉选=强调描边）
                    .then(
                        when {
                            isSelected -> Modifier
                                .background(accent.copy(alpha = 0.10f), RoundedCornerShape(Tokens.Radius.Sm))
                                .border(1.dp, accent.copy(alpha = 0.75f), RoundedCornerShape(Tokens.Radius.Sm))
                            isCurrent -> Modifier
                                .background(accent.copy(alpha = 0.06f), RoundedCornerShape(Tokens.Radius.Sm))
                            else -> Modifier
                        },
                    )
                    .then(
                        if (onSelect != null) {
                            Modifier.clickable(
                                onClickLabel = if (isSelected) {
                                    stringResource(R.string.overlay_pin_clear)
                                } else {
                                    stringResource(R.string.overlay_pin_pet, pet.displayLabel)
                                },
                            ) { onSelect.invoke(index) }
                        } else {
                            Modifier
                        },
                    )
                    .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
            ) {
                // 精灵名 + HP（引擎模式用绝对值，只读模式用百分比）
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = if (isCurrent) "▶ " else "· ",
                        fontSize = Tokens.Text.TinySize,
                        color = accent,
                    )
                    // 队伍行头像（2026-11-04 P1 续）：A 形态的「我方技能/敌方技能」区此前
                    // 只有名字+HP 文本，与 Windows A 的队伍行（带小头像）差距明显。
                    // 复用 core:ui 的 PetHeadImage（四级回退），空名字不画。
                    if (pet.name.isNotBlank()) {
                        PetHeadImage(
                            petName = pet.name,
                            formName = pet.displayName,
                            formType = pet.types.firstOrNull(),
                            primaryType = pet.types.firstOrNull().orEmpty().ifBlank { "normal" },
                            size = 22.dp,
                            modifier = Modifier
                                .clip(CircleShape)
                                .alpha(if (pet.fainted) 0.35f else 1f),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                    }
                    Text(
                        text = pet.displayLabel,
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = if (isCurrent) FontWeight.Bold else FontWeight.Normal,
                        color = if (pet.fainted) palette.textTertiary else palette.textSecondary,
                    )
                    if (hasEngineData) {
                        Text(
                            text = "  HP ${pet.hp}/${pet.maxHp}  E ${pet.energy}/${pet.energyCap}",
                            fontSize = Tokens.Text.TinySize,
                            color = palette.textTertiary,
                        )
                    } else if (hasHp) {
                        Text(
                            text = "  HP ${hp!!.toInt()}%",
                            fontSize = Tokens.Text.TinySize,
                            color = palette.textTertiary,
                        )
                    }
                }

                // HP 进度条
                if (hasEngineData || hasHp) {
                    val fraction = if (hasEngineData && pet.maxHp > 0) {
                        (pet.hp.toFloat() / pet.maxHp).coerceIn(0f, 1f)
                    } else {
                        ((hp ?: 0.0) / 100.0).coerceIn(0.0, 1.0).toFloat()
                    }
                    val barColor = when {
                        fraction > 0.5f -> palette.success
                        fraction > 0.2f -> palette.warning
                        else -> palette.error
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(3.dp)
                            .padding(start = Tokens.Spacing.Lg),
                    ) {
                        if (fraction > 0f) {
                            Box(
                                modifier = Modifier
                                    .weight(fraction)
                                    .height(3.dp)
                                    .clip(RoundedCornerShape(Tokens.Radius.Full))
                                    .background(barColor.copy(alpha = 0.8f)),
                            )
                        }
                        if (fraction < 1f) {
                            Box(
                                modifier = Modifier
                                    .weight(1f - fraction)
                                    .height(3.dp)
                                    .background(palette.divider),
                            )
                        }
                    }
                }

                // 敌方「可能配置」展示（2026-08-26 · 阵容广场数据匹配）
                possibleConfigs.firstOrNull { it.petIndex == index }?.let { cfg ->
                    val ivBoosted = cfg.ivBoostedStats.takeIf { it.isNotEmpty() }?.joinToString("+") { it }
                    val ivLabel = if (ivBoosted != null) stringResource(R.string.overlay_iv, ivBoosted) else null
                    val detail = listOfNotNull(
                        cfg.natureName.takeIf { it.isNotBlank() },
                        ivLabel,
                        cfg.bloodlineLabel,
                    ).joinToString(" / ")
                    Column(modifier = Modifier.padding(start = Tokens.Spacing.Lg, top = Tokens.Spacing.Hairline)) {
                        if (detail.isNotBlank()) {
                            Text(
                                text = stringResource(R.string.overlay_possible_config, detail),
                                fontSize = Tokens.Text.TinySize,
                                color = palette.textTertiary,
                            )
                        }
                        if (cfg.skillNames.isNotEmpty()) {
                            Text(
                                text = stringResource(R.string.overlay_possible_moves, cfg.skillNames.joinToString(" ")),
                                fontSize = Tokens.Text.TinySize,
                                color = palette.textTertiary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }

                // 状态效果 + 增益减益（引擎模式；ADR-198 起协议 buff 也走这两列 ——
                // 协议行带 kind（分类来自帧），引擎行无 kind ⇒ 按层数正负着色，行为不变）
                // ADR-253：渲染前按「归一标签」去重（同特性可能同时出现在协议状态板与
                // 引擎 buff，层数 `+N` 后缀还会拆成两条——实机「迪莫 / 最好 /
                // 最好的伙伴+1 / 最好 / 最好的伙伴」）。
                val statusEntries = statusBarEntries(pet)
                if ((isEngineMode || pet.statusEffects.any { it.kind.isNotBlank() } ||
                        pet.statBuffs.any { it.kind.isNotBlank() }) &&
                    statusEntries.isNotEmpty()
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                        modifier = Modifier.padding(start = Tokens.Spacing.Lg, top = Tokens.Spacing.Hairline),
                    ) {
                        val iconContext = androidx.compose.ui.platform.LocalContext.current
                        statusEntries.forEach { entry ->
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(1.dp),
                            ) {
                                // ADR-255 D3：官方图标按 buffId 精确命中；无图标不占位
                                //（禁止取前两字当图标，桌面 2026-11-02 实机「最好 最好的伙伴」根因）。
                                val icon = remember(entry.buffId) {
                                    EffectIcons.forBuff(iconContext, entry.buffId)
                                }
                                if (icon != null) {
                                    Image(
                                        bitmap = icon,
                                        contentDescription = null,
                                        modifier = Modifier.size(10.dp),
                                    )
                                }
                                Text(
                                    text = entry.displayText(stringResource(R.string.overlay_inf_trait)),
                                    fontSize = Tokens.Text.TinySize,
                                    color = statusEntryColor(entry, palette),
                                )
                            }
                        }
                    }
                }

            }
        }
    }
    HorizontalDivider(color = palette.divider, thickness = 1.dp)
}

/** AI 推荐动作卡片（纯只读：无「执行推荐」按钮）。 */
@Composable
private fun AiRecommendationCard(
    recommendation: FloatingBattleEngineManager.AiRecommendation,
) {
    val palette = loyPalette()
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(palette.primary.copy(alpha = 0.06f))
            .padding(Tokens.Spacing.Sm),
    ) {
        Text(
            text = stringResource(R.string.overlay_ai_recommend),
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.Bold,
            color = palette.primary,
        )
        val actionText = when (recommendation.actionType) {
            "use_skill" -> stringResource(R.string.overlay_use_skill, recommendation.skillName)
            "switch_pet" -> stringResource(R.string.overlay_switch_to, recommendation.petName)
            else -> recommendation.actionType
        }
        Text(
            text = actionText,
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = palette.textPrimary,
        )
        if (recommendation.reason.isNotBlank()) {
            Text(
                text = recommendation.reason,
                fontSize = Tokens.Text.TinySize,
                color = palette.textTertiary,
                maxLines = 2,
            )
        }
    }
}

/** 待换人提示卡片（纯只读：仅提示「精灵倒下必须换人」/「需要换人」，无可点换人按钮）。 */
@Composable
private fun PendingSwitchCard(
    pending: PendingSwitchInfo,
) {
    val palette = loyPalette()
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Md))
            .background(palette.warning.copy(alpha = 0.1f))
            .padding(Tokens.Spacing.Sm),
    ) {
        Text(
            text = if (pending.isFaint) stringResource(R.string.overlay_must_switch)
            else stringResource(R.string.overlay_need_switch),
            fontSize = Tokens.Text.TinySize,
            fontWeight = FontWeight.Bold,
            color = palette.warning,
        )
        if (pending.aliveIndices.isNotEmpty()) {
            Text(
                text = stringResource(
                    R.string.overlay_available_slots,
                    pending.aliveIndices.joinToString(" ") { (it + 1).toString() },
                ),
                fontSize = Tokens.Text.TinySize,
                color = palette.textTertiary,
            )
        }
    }
}

/**
 * 属性→颜色映射（A4，2026-11-04）：**单一来源 = `Tokens.Type`**（tokens.json type 色）。
 *
 * 旧实现自维护一份 18 色表，与 `Tokens.Type` 多色不一致（武/毒/翼/恶/萌…），
 * 实机不同页面的同属性会出现两种颜色。属性色仅数据可视化/属性标识，固定不随主题变。
 */
internal fun typeColor(type: String): Color = Tokens.Type.fromName(type)

// ── 2026-12-24 反馈引导批：首启引导条 + 局末「补充描述」卡片 ──
// 浮窗禁 Dialog（CORR-UI-010 BadTokenException）⇒ 两块 UI 全部内联在面板内，
// 形态对齐 Windows 参照实现（overlay_report_hint / overlay_feedback_prompt）。

/** 局末补充卡片 90s 无交互自动跳过（对齐 Windows FEEDBACK_PROMPT_IDLE_MS；任何输入重置）。 */
private const val FEEDBACK_PROMPT_IDLE_MS = 90_000L

/** 自定义标签交互上限（≤12 字 × 最多 3 个；总标签数上限由 [OverlayFeedbackNote] 收敛）。 */
private const val FEEDBACK_CUSTOM_TAG_MAX_CHARS = 12
private const val FEEDBACK_CUSTOM_TAG_MAX_COUNT = 3

/**
 * 首启引导条：HeaderBar 下一行一次性提示——引导用户点右上角「反馈」。
 * 显示条件由窗口层按一次性标记（`floating_overlay` prefs `feedback_hint_done_v1`）决定；
 * 关闭经窗口层写标记（**关闭时才写**——没看到不算看过，8s 无操作自动关闭同样计一次）。
 */
@Composable
private fun OverlayFeedbackHintBanner(palette: LoyPalette, onDismiss: () -> Unit) {
    LaunchedEffect(Unit) {
        kotlinx.coroutines.delay(8_000L)
        onDismiss()
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs)
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(palette.primary.copy(alpha = 0.10f))
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = stringResource(R.string.overlay_feedback_hint_text),
            style = MaterialTheme.typography.bodySmall,
            color = palette.textSecondary,
            modifier = Modifier.weight(1f),
        )
        TextButton(onClick = onDismiss) {
            Text(
                text = stringResource(R.string.overlay_feedback_hint_ok),
                style = MaterialTheme.typography.labelMedium,
                color = palette.primary,
            )
        }
    }
}

/**
 * 局末「补充描述」卡片（内容区接管）：预设标签 chips + 自定义标签（≤12 字 × 最多 3，
 * 点已添加的自定义 chip = 移除）+ 描述输入（≤1000 字）+ 跳过/提交。
 *
 * 实际实现效果：
 * - 提交需「至少 1 个标签或非空文字」，否则提交钮禁用（跳过恒可用）；
 * - 90s 无交互自动跳过（任何输入重启计时）——结算后浮窗保持是行为变更，不无限期占屏；
 * - 编辑聚焦时经 [onEditFocusChanged] 让窗口临时摘 `FLAG_NOT_FOCUSABLE` 唤起 IME
 *   （既有行内修正编辑器同一通道）；失焦恢复；
 * - 词表/规范化/正文拼装单源 [OverlayFeedbackNote]（服务端 `normalize_feedback_tags` 兜底）；
 *   提交后由服务层上传（挂 /feedback 线程）并走统一收场漏斗。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun OverlayFeedbackPromptCard(
    palette: LoyPalette,
    onEditFocusChanged: ((Boolean) -> Unit)?,
    onSubmit: (tags: List<String>, note: String) -> Unit,
    onSkip: () -> Unit,
) {
    var presetSelected by remember { mutableStateOf(emptySet<String>()) }
    var customTags by remember { mutableStateOf(emptyList<String>()) }
    var customInput by remember { mutableStateOf("") }
    var customInputOpen by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf("") }

    val tags = OverlayFeedbackNote.normalizeTags(presetSelected.toList() + customTags)
    val canSubmit = tags.isNotEmpty() || note.isNotBlank()

    // 90s 无交互自动跳过：key 含全部输入态 ⇒ 任何键入/点选都重启计时。
    LaunchedEffect(presetSelected, customTags, note, customInput, customInputOpen) {
        kotlinx.coroutines.delay(FEEDBACK_PROMPT_IDLE_MS)
        onSkip()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        Text(
            text = stringResource(R.string.overlay_feedback_prompt_title),
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold,
            color = palette.textPrimary,
        )
        Text(
            text = stringResource(R.string.overlay_feedback_prompt_desc),
            style = MaterialTheme.typography.bodySmall,
            color = palette.textSecondary,
        )
        FlowRow(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
            OverlayFeedbackNote.PRESET_TAGS.forEachIndexed { index, tag ->
                val on = tag in presetSelected
                Text(
                    text = tag,
                    style = MaterialTheme.typography.labelMedium,
                    color = if (on) palette.primary else palette.textSecondary,
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Full))
                        .border(
                            1.dp,
                            if (on) palette.primary else palette.divider,
                            RoundedCornerShape(Tokens.Radius.Full),
                        )
                        .clickable {
                            presetSelected = if (on) presetSelected - tag else presetSelected + tag
                        }
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Hairline),
                )
            }
            Text(
                text = stringResource(R.string.overlay_feedback_custom_add),
                style = MaterialTheme.typography.labelMedium,
                color = palette.textTertiary,
                modifier = Modifier
                    .clip(RoundedCornerShape(Tokens.Radius.Full))
                    .border(1.dp, palette.divider, RoundedCornerShape(Tokens.Radius.Full))
                    .clickable { customInputOpen = !customInputOpen }
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Hairline),
            )
            customTags.forEachIndexed { index, tag ->
                // 点已添加的自定义 chip = 移除。
                Text(
                    text = stringResource(R.string.overlay_feedback_custom_chip, tag),
                    style = MaterialTheme.typography.labelMedium,
                    color = palette.primary,
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Full))
                        .border(1.dp, palette.primary, RoundedCornerShape(Tokens.Radius.Full))
                        .clickable { customTags = customTags.filterNot { it == tag } }
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Hairline),
                )
            }
        }
        if (customInputOpen) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                // ADR-201 D1 / ADR-342：新代码用基座 LoyTextField（IME 聚焦桥走 modifier 链
                // onFocusChanged——焦点事件自内部 BasicTextField 沿修饰链上浮，无需改基座）。
                LoyTextField(
                    value = customInput,
                    onValueChange = { if (it.length <= FEEDBACK_CUSTOM_TAG_MAX_CHARS) customInput = it },
                    label = stringResource(R.string.overlay_feedback_custom_hint),
                    singleLine = true,
                    modifier = Modifier
                        .weight(1f)
                        .onFocusChanged { onEditFocusChanged?.invoke(it.isFocused) },
                )
                TextButton(
                    onClick = {
                        val tag = customInput.trim()
                        if (
                            tag.isNotEmpty() &&
                            customTags.size < FEEDBACK_CUSTOM_TAG_MAX_COUNT &&
                            tag !in customTags &&
                            tag !in OverlayFeedbackNote.PRESET_TAGS
                        ) {
                            customTags = customTags + tag
                            customInput = ""
                            customInputOpen = false
                        }
                    },
                    enabled = customInput.isNotBlank() && customTags.size < FEEDBACK_CUSTOM_TAG_MAX_COUNT,
                ) {
                    Text(stringResource(R.string.overlay_feedback_add))
                }
            }
        }
        LoyTextField(
            value = note,
            onValueChange = { if (it.length <= OverlayFeedbackNote.NOTE_MAX_CHARS) note = it },
            label = stringResource(R.string.overlay_feedback_note_hint),
            singleLine = false,
            minLines = 2,
            maxLines = 3,
            modifier = Modifier
                .fillMaxWidth()
                .onFocusChanged { onEditFocusChanged?.invoke(it.isFocused) },
        )
        Text(
            text = stringResource(
                R.string.overlay_feedback_counter_idle,
                note.length,
                OverlayFeedbackNote.NOTE_MAX_CHARS,
            ),
            style = MaterialTheme.typography.labelSmall,
            color = palette.textTertiary,
            modifier = Modifier.align(Alignment.End),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
            TextButton(onClick = onSkip) {
                Text(stringResource(R.string.overlay_feedback_skip), color = palette.textSecondary)
            }
            Button(
                onClick = { onSubmit(tags, note.trim()) },
                enabled = canSubmit,
                modifier = Modifier.weight(1f),
            ) {
                Text(stringResource(R.string.overlay_feedback_submit))
            }
        }
    }
}
