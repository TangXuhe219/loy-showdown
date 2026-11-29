package com.loyshowdown.app.service

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Rect
import android.util.Log
import com.loyshowdown.core.data.service.OcrServiceContract
import com.loyshowdown.feature.battleui.contract.RegionConfigLoaderContract
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import javax.inject.Inject
import org.json.JSONObject

/**
 * 区域配置加载器 —— 消费内置移动端标定文件，为 Rust 识别管线供给 RegionDef（2026-08-22）。
 *
 * 背景（平台分工决策）：标定工作不在手机端做（精度差），Android 仅「消费」标定产物：
 * - 标定资产 = Flutter 时代 Windows 精细标定产出（ADR-017 平台隔离 mobile_ 家族），
 *   随 APK 内置于 assets/config/（regions_mobile_2_33 / regions_mobile_2_17）；
 * - 运行时按截图宽高比吸附到最近 mobile 家族（ADR-017 snapFamily 语义），
 *   比例坐标 × 截图尺寸 → 像素坐标，序列化为 Rust FFI regions_json 格式
 *   （`[{"id","x","y","w","h"}]`，见 core/ffi recognize_lineup 注释）。
 *
 * 场景映射（Rust SceneType 字符串 → 标定文件 scene 字段）：
 * - starter_select → lineup_selection（left/right_pet_N_avatar，前缀已匹配管线分队规则）
 * - battle_4skills → battle；battle_7skills → battle_7skills
 * - battle_result → battle_result（结算界面，2026-08-23 §4.1）
 *
 * 管线适配：Rust recognize_with_regions 按 id 前缀分队（left_/my_ = 我方，right_/enemy_ = 敌方），
 * 标定文件 battle 场景用 ally_ 前缀 → 重命名为 my_ 前缀；且仅供给头像区域（id 以 _avatar 结尾），
 * 名称/血量等文字区域由 OCR 全局文本处理，不参与头像裁剪（避免污染匹配）。
 * 文本型区域（首/结算玩家名、结算辅助区、战斗横幅区）不走头像裁剪，由 [TEXT_REGION_IDS_FOR_SCENE]
 * 白名单经 [regionTextsFor] 做几何关联，参与场景判定、胜负匹配（§4.1）与横幅四类句法解析（§4.3）。
 *
 * 后续扩展：服务端 official 模板（GET /floating/regions/latest?bucket=）合并优先级高于内置资产
 * （方案 A 众包同步，当前未接入，[TODO-区域同步]）。
 *
 * ✅ 符合 L1-007/008（标定清单集中常量）、L2-004（纯解析逻辑可单测）
 */
class RegionConfigLoader @Inject constructor(
    @ApplicationContext private val context: Context,
) : RegionConfigLoaderContract {

    companion object {
        private const val TAG = "RegionConfigLoader"

        // 诊断日志复用设备端实时抓取过滤器已有 TAG（只保留 RecognitionService/LoyAccessibility/LoyFloating），
        // 否则 RegionConfigLoader 的日志不会被 /sdcard/roi_live.txt 抓到；消息内用 [RegionConfig] 前缀区分。
        private const val DIAG_TAG = "LoyFloating"

        /** override 热更目录（实施规范 v1 §4.1-2）：开发机 adb push 同名标定文件即生效，免重装 APK。 */
        private const val OVERRIDE_DIR = "regions_override"

        /** 标定资产统一前缀（`regions_{platform}_{family}({resolution}).json`，ADR-017 平台隔离）。 */
        private const val ASSET_PREFIX = "regions_"

        /**
         * 由标定资产文件名解析「平台标记 + 家族 token」（B 批 v1.1 · 档位 key 单一真相源）。
         *
         * 纯函数（无 IO，可单测）：`regions_mobile_2_33(2670x1200).json` → `("mobile", "2_33(2670x1200)")`。
         * 家族 token **含分辨率**——B 批用户决策「直接改 family_id 的值，统一才不容易出问题」，
         * 该值同时用作 `regionsUsedDetail.family_id` 与样本上传 `bucket`，禁止各端自行拼接
         * （此前 Android 上传侧用 `%.2f` 比例得 `2_22`、标定家族叫 `2_33`，两者对不上）。
         *
         * @return (platformFamily, familyId)；文件名不符合契约时返回 null。
         */
        @JvmStatic
        fun parseFamilyToken(fileName: String): Pair<String, String>? {
            val body = fileName.substringAfterLast('/').removeSuffix(".json")
            if (!body.startsWith(ASSET_PREFIX)) return null
            val rest = body.removePrefix(ASSET_PREFIX)
            val platform = rest.substringBefore('_', missingDelimiterValue = "")
            val family = rest.substringAfter('_', missingDelimiterValue = "")
            if (platform.isBlank() || family.isBlank()) return null
            return platform to family
        }

        /**
         * mobile 平台家族清单（宽高比真值 → 资产路径，ADR-017 平台隔离：仅在 mobile_ 内吸附）。
         * 2.225 = 2670/1200；2.1667 = 2340/1080。
         */
        private val MOBILE_FAMILIES = listOf(
            2670.0 / 1200.0 to "config/regions_mobile_2_33(2670x1200).json",
            2340.0 / 1080.0 to "config/regions_mobile_2_17(2340x1080).json",
        )

        /** Rust 场景类型 → 标定文件 scene 字段。 */
        private val SCENE_MAP = mapOf(
            "starter_select" to "lineup_selection",
            "battle_4skills" to "battle",
            "battle_7skills" to "battle_7skills",
            // 结算界面（2026-08-23，§4.1）：无「胜负」字样，靠 winner_player_name + 辅助识别区域判定。
            "battle_result" to "battle_result",
        )

        /**
         * Rust 原始场景类型 → 标定文件 scene 字段（幂等：未命中返回原值）。
         * overlay 绘制（DebugOverlayView）按标定框过滤场景时须先经此映射，否则
         * `battle_4skills` 匹配不到 `battle`，当前场景的旋转标定框会被全部跳过（2026-08-29 真机定位）。
         */
        @JvmStatic
        fun mapSceneType(raw: String): String = SCENE_MAP[raw] ?: raw

        // ---- 几何关联偏移容错参数（2026-08-23，复用全局 OCR 文本框，零额外 OCR 开销）----
        // 背景：ML Kit 的 line.boundingBox 相对标定区域偶有位移（数像素~十像素级），
        // 硬性「中心点必须落入标定矩形」会漏字。此处以「外扩吸收位移 + IoU 兜底 + 同基线合并」
        // 在保证速度的同时尽量不丢字。参数按名称区域小尺寸特征取值，均可调。

        /** 外扩矩形横向宽度占名称区域宽度的比例（吸收水平位移）。 */
        private const val MARGIN_X_RATIO = 0.06
        /** 外扩矩形纵向高度占名称区域高度的比例（名称区高小，纵向位移更敏感，取更宽容值）。 */
        private const val MARGIN_Y_RATIO = 0.35
        /** 外扩最小像素（防止极小区域外扩为 0）。 */
        private const val MIN_PAD_PX = 8
        /** 中心点未落入外扩矩形时，与（原始）区域的 IoU 下限（作为兜底召回）。 */
        private const val IOU_THRESHOLD = 0.10f
        /** 同基线判定系数：垂直中心差 ≤ 锚框高一半 × 该系数 视为同一行。 */
        private const val V_BAND_RATIO = 0.5f
        /** 同一名称区内碎片框合并时允许的最大水平间隙（像素）。 */
        private const val MERGE_GAP_PX = 24

        /**
         * 非头像「文本型」识别区域白名单（按 scene 分组）。
         *
         * 背景（§4.1/§4.3）：玩家名、结算辅助区、战斗横幅区都不是 `_avatar` 结尾，
         * 不能走「头像派生 _name」路径，但需参与 OCR 文本几何关联：
         * - lineup_selection：首发界面左右玩家名（胜利判定需与结算呈现名匹配）；
         * - battle_result：胜利方玩家名 + 结算辅助识别区域（aux_1 感叹号图标由 [matchAux1Icon]
         *   颜色匹配，是结算场景的**唯一判据**；aux_2「我方战况」标题不可靠、已退出判定，
         *   区域仅保留采集）；
         * - battle / battle_7skills：战斗横幅区 + **技能名/伤害/HP/能量区**（2026-08-29
         *   完整消费：此前仅横幅，技能名/伤害标定了但整条链路从未消费），
         *   经 [toPipelineId] 统一为我方 my_/敌方 enemy_ 前缀。
         * 键 = 标定 JSON 区域 id；输出 key 经 [toPipelineId] 做前缀适配
         * （ally_/battle7_ally_ → my_），battle 与 battle_7skills 两场景的横幅 key
         * 在消费层统一为 my_/enemy_skill_banner。
         */
        private val TEXT_REGION_IDS_FOR_SCENE = mapOf(
            "lineup_selection" to setOf("left_player_name", "right_player_name"),
            "battle_result" to setOf("winner_player_name", "battle_result_aux_1", "battle_result_aux_2"),
            "battle" to buildSet {
                add("ally_skill_banner"); add("enemy_skill_banner")
                // 技能栏（倾斜元素，rotation 非 0；经外接矩形关联，2026-08-29 完整消费）
                for (n in 1..4) { add("skill_${n}_name"); add("skill_${n}_damage") }
                // 场上信息：HP（绝对/百分比）、能量
                add("ally_hp_percent"); add("enemy_hp_percent")
                add("ally_pet_energy"); add("enemy_pet_energy")
                // 力竭居中通知（ADR-103 批 A4 防御性接入）：移动端标定含此区域（overlay_layer=
                // fainted_notice）即产文本供力竭句解析；无此区域时 byId 查不到自然零产物。
                add("fainted_notice")
            },
            "battle_7skills" to buildSet {
                add("battle7_ally_skill_banner"); add("battle7_enemy_skill_banner")
                for (n in 1..7) { add("battle7_skill_${n}_name"); add("battle7_skill_${n}_damage") }
                add("battle7_ally_hp_percent"); add("battle7_enemy_hp_percent")
                add("battle7_ally_pet_energy"); add("battle7_enemy_pet_energy")
                add("fainted_notice")
            },
        )

        /**
         * Pass1 探针区域 id 集（ADR-034 §十 阶段一 / 两遍 ROI：先探针集判场景）。
         *
         * 跨场景通用探针，仅覆盖「判定场景所需的少量区域」：
         * - 首发确认按钮 `start_lineup_confirme`（「确认首发」→ StarterSelect）
         * - 对战「60级」字形锚点 aux1/aux2（4/7 技能各一组：battle_aux_1/2、battle7_aux_1/2）
         * - 7 技能区分锚点 `battle7_skill_5_name`（标定文件无独立 skill_5_name，Rust
         *   `classify_battle_skill_count` 同时查 skill_5_name / battle7_skill_5_name）
         * - 结算感叹号图标 aux1（颜色匹配，由 [aux1IconActive] / [matchAux1Icon] 判定）——
         *   结算的**唯一判据**；aux_2「我方战况」标题不再参与判定（标定区域 id 仍保留采集）
         *
         * 探针 id 直接来自标定文件（**不做前缀适配**，避免破坏 [recognizeSceneV2] 场景判定 key）。
         * 探针区域全部 [RegionConfigLoaderContract.RoiRegionDef.textOnly]=true（只产 OCR 文本
         * 供 `SceneDetector` 判定场景，不携 RGBA、不参与头像匹配）。
         */
        private val PROBE_REGION_IDS = setOf(
            "start_lineup_confirme",
            "battle_aux_1", "battle_aux_2",
            "battle7_aux_1", "battle7_aux_2",
            "battle7_skill_5_name",
            "battle_result_aux_1", "battle_result_aux_2",
        )

        /** aux_1 感叹号图标颜色匹配阈值：区域内高饱和暖色像素占比下限（0..1）。 */
        private const val AUX1_ICON_COLOR_MIN_RATIO = 0.04
        /** aux_1 像素采样最多行数（区域极小，全采样不贵；设上限防异常超大区域）。 */
        private const val AUX1_MAX_SAMPLE_ROWS = 96
    }

    /** 标定区域比例坐标（字段对齐标定 JSON：name + *_ratio + rotation + 可选 overlay_layer）。 */
    data class RegionRatio(
        val id: String,
        val scene: String,
        val name: String,
        val topRatio: Double,
        val leftRatio: Double,
        val widthRatio: Double,
        val heightRatio: Double,
        val rotation: Double,
        /** 叠层标签（与 scene 正交，按出现时机门控）；空串 = 普通场景区域。取值见标定契约 {@code RegionOverlayLayer}。 */
        val overlayLayer: String = "",
    )

    /**
     * 加载标定区域（id → 比例坐标），供 debug overlay 计算像素矩形。
     *
     * 返回 null 表示加载失败（overlay 退化为无矩形标注）。
     */
    override fun loadCalibrationRegions(width: Int, height: Int): Map<String, RegionConfigLoaderContract.CalibRegion>? {
        if (width <= 0 || height <= 0) return null
        val regions = loadFamily(snapFamily(width, height)) ?: return null
        return regions.associateBy(
            keySelector = { it.id },
            valueTransform = {
                RegionConfigLoaderContract.CalibRegion(
                    id = it.id, scene = it.scene,
                    topRatio = it.topRatio, leftRatio = it.leftRatio,
                    widthRatio = it.widthRatio, heightRatio = it.heightRatio,
                    rotation = it.rotation,
                    overlayLayer = it.overlayLayer,
                )
            }
        )
    }

    /**
     * 头像真值采集区域（ADR-188 P0 扩展 · 与视觉识别链解耦）。
     *
     * 协议探针模式禁用视觉首发面板，但仍要采图：
     * - 场上双方头像：场景内全部 `_avatar` 区域（battle → my_pet_avatar / enemy_pet_avatar；
     *   battle_7skills → 同前缀适配后的 my_/enemy_）；
     * - 换人背包/待出战队伍栏：标定 `jini_to_be_deployed_1..5`（本人 5 个后备位；敌方不显示）。
     *   7 技能场景对应 `battle7_jini_to_be_deployed_*`，保留原始 id 以便区分。
     *
     * 返回的 [RoiRegionDef] 为像素外接矩形（rotation≠0 时与识别链同口径吸收旋转），
     * `textOnly=false`（调用方需要 RGBA 落盘）。无匹配家族/场景返回空表。
     */
    fun avatarTruthRegions(
        sceneType: String,
        width: Int,
        height: Int,
    ): List<RegionConfigLoaderContract.RoiRegionDef> {
        if (width <= 0 || height <= 0) return emptyList()
        val scene = SCENE_MAP[sceneType] ?: return emptyList()
        val regions = loadFamily(snapFamily(width, height)) ?: return emptyList()
        val out = mutableListOf<RegionConfigLoaderContract.RoiRegionDef>()
        for (region in regions) {
            if (region.scene != scene) continue
            when {
                region.id.endsWith("_avatar") ->
                    out += toRoiDef(toPipelineId(region.id), region, width, height, textOnly = false)
                region.id.startsWith("jini_to_be_deployed_") ||
                    region.id.startsWith("battle7_jini_to_be_deployed_") ->
                    out += toRoiDef(region.id, region, width, height, textOnly = false)
            }
        }
        return out
    }

    /** 家族资产解析缓存（资产只读，进程内缓存免重复 IO）。 */
    private val cache = mutableMapOf<String, List<RegionRatio>>()

    /**
     * 生成 Rust FFI regions_json（像素坐标）。
     *
     * [sceneType] Rust 场景检测返回值；[width]/[height] 截图尺寸（比例→像素换算基准）。
     * 无匹配家族/场景时返回空串（管线退化为仅场景检测，双保险不阻断识别）。
     */
    override fun regionsJsonFor(sceneType: String, width: Int, height: Int): String {
        val scene = SCENE_MAP[sceneType] ?: return ""
        if (width <= 0 || height <= 0) return ""

        val regions = loadFamily(snapFamily(width, height)) ?: return ""

        val arr = org.json.JSONArray()
        for (region in regions) {
            if (region.scene != scene || !region.id.endsWith("_avatar")) continue
            // 管线分队前缀适配：ally_ → my_（battle/battle7 场景；lineup 场景 left_/right_ 已匹配）
            val pipelineId = toPipelineId(region.id)
            arr.put(
                JSONObject().apply {
                    put("id", pipelineId)
                    put("x", (region.leftRatio * width).toInt())
                    put("y", (region.topRatio * height).toInt())
                    put("w", (region.widthRatio * width).toInt())
                    put("h", (region.heightRatio * height).toInt())
                }
            )
        }
        return arr.toString()
    }

    /**
     * 名称区域文本几何关联（复用全局 OCR 文本框，零额外 OCR 开销）。
     *
     * 原理：同一 [OcrService.recognize] 已产出每行文本+框（[OcrServiceContract.OcrTextBox]），
     * 这里将标定名称区域（left/right/ally/battle7_*_name）换算为像素矩形，与文本框做
     * 「中心点落入外扩矩形 + IoU 兜底 + 同基线合并」匹配，容忍 boundingBox 相对标定的偶发偏移。
     *
     * 偏移容错策略（速度与精度折中，见 companion 常量）：
     * 1. 按区域尺寸比例外扩矩形吸收位移；
     * 2. 候选框须「中心点落入外扩矩形」或「与原始区域 IoU ≥ IOU_THRESHOLD」；
     * 3. 候选框取与原始区域重叠面积最大者为锚框，再合并同基线、横向相邻的碎片框（防一行被切多框漏字）；
     * 4. 合并后空串返回 null（表示该名称区无匹配文本）。
     *
     * 输出 key 与 [regionsJsonFor] 一致做前缀适配（ally_/battle7_ally_ → my_），
     * 与 Rust recognize_with_regions 由 *_avatar 派生的 name_key 完全对齐：
     *   left_pet_1_avatar → left_pet_1_name；ally_pet_avatar → my_pet_name。
     *
     * @param sceneType Rust 场景检测返回值
     * @param width 截图宽度
     * @param height 截图高度
     * @param textBoxes 全局 OCR 行文本框列表
     * @return Rust FFI region_texts JSON（如 {"left_pet_1_name":"拾贝的棒棒糖味猫猫", ...}）；无匹配返回空串。
     */
    override fun regionTextsFor(
        sceneType: String,
        width: Int,
        height: Int,
        textBoxes: List<OcrServiceContract.OcrTextBox>,
        bitmap: Bitmap?,
    ): String {
        // scene 允许为 null（如结算界面 recognizeScene 返回 unknown，SCENE_MAP 无对应条目）。
        // 此时仍须向下走 battle_result 候选白名单（§4.1 打破鸡生蛋），故不做早期返回。
        val scene = SCENE_MAP[sceneType]
        if (width <= 0 || height <= 0 || textBoxes.isEmpty()) return ""

        val regions = loadFamily(snapFamily(width, height)) ?: return ""
        val byId = regions.associateBy { it.id }

        val obj = org.json.JSONObject()

        // 1) 头像派生 _name 链路（battle/battle7 的 pet 名称）：逐 _avatar → _name 做文本几何关联。
        //    仅当拥有已知场景（scene != null）时生效；battle_result/unknown 无头像派生名称可取。
        if (scene != null) {
            for (region in regions) {
                if (region.scene != scene || !region.id.endsWith("_avatar")) continue
                val nameId = region.id.replace("_avatar", "_name")
                val nameRegion = byId[nameId] ?: continue
                val rect = toCalibRect(nameRegion, width, height)
                val text = matchNameText(rect, textBoxes) ?: continue
                obj.put(toPipelineId(nameId), text)
            }
        }

        // 2) 文本型区域白名单：当前场景白名单 ∪ battle_result 候选白名单。
        //    （§4.1 打破「场景→区域」鸡生蛋：结算界面下 recognizeScene 返回 unknown，无法路由到
        //     battle_result 场景；故始终合并 battle_result 候选区域文本，供 Rust detect_with_regions
        //     判定 BattleResult。结算判据只有 aux_1 感叹号图标（颜色匹配，见下），aux_2 标题不可靠、
        //     已退出判定；首发/对战关键字优先级由 Rust 保证不误判。）
        //    2026-08-29 完整消费：battle/battle7 的技能名/伤害/HP/能量区全部入白名单，
        //    倾斜区（rotation≠0）经外接矩形关联（见 [toCalibRect]）。
        val textIds = buildSet {
            addAll(scene?.let { TEXT_REGION_IDS_FOR_SCENE[it] }.orEmpty())
            addAll(TEXT_REGION_IDS_FOR_SCENE["battle_result"].orEmpty())
        }
        // 先整体收集，再统一裁决 winner（横幅互斥 + 图标误读两道守门）。
        val collected = mutableMapOf<String, String>()
        for (textId in textIds) {
            val textRegion = byId[textId] ?: continue
            val rect = toCalibRect(textRegion, width, height)
            val text = matchNameText(rect, textBoxes) ?: continue
            collected[textId] = text
        }
        // aux_1 感叹号图标（颜色匹配，非文本）：结算场景的**唯一判据**。检测到 → 写 "!" 标记。
        // 图标颜色以运行时调色板校验兜底（无结算样本前阈值保守，见 [matchAux1Icon]）。
        if (bitmap != null) {
            val aux1 = byId["battle_result_aux_1"]
            if (aux1 != null && matchAux1Icon(aux1, width, height, bitmap)) {
                collected["battle_result_aux_1_icon"] = "!"
                Log.d(TAG, "battle_result_aux_1 感叹号图标命中（颜色匹配）")
            }
        }
        // winner 守门②（2026-08-29 第二局真机样本）：结算界面没有战斗横幅——本帧
        // 任一横幅区域取到文本即可断言「在对局中」，winner 框此时套到的必是对局 UI
        // 文本（曾实测套到敌方精灵名「泡泡糖味猫猫」，纯中文绕过图标误读过滤，会把
        // 会话误推进 RESULT）。互斥特征比文本特征可靠。
        val bannerAlive = collected["ally_skill_banner"]?.isNotBlank() == true ||
            collected["enemy_skill_banner"]?.isNotBlank() == true ||
            collected["battle7_ally_skill_banner"]?.isNotBlank() == true ||
            collected["battle7_enemy_skill_banner"]?.isNotBlank() == true
        for ((textId, text) in collected) {
            if (textId == "winner_player_name") {
                if (bannerAlive) {
                    Log.d(TAG, "winner_player_name 丢弃（横幅在场=对局中互斥）: $text")
                    continue
                }
                if (looksLikeIconMisread(text)) {
                    Log.d(TAG, "winner_player_name 疑似图标误读，丢弃: $text")
                    continue
                }
            }
            obj.put(toPipelineId(textId), text)
        }
        return obj.toString()
    }

    /**
     * 标定比例区域 → 像素矩形；rotation≠0 时返回**四角旋转后的外接矩形**（轴对齐）。
     *
     * 背景（2026-08-29 完整消费）：技能栏标定时带旋转角（标定页绕框中心顺时针绘制），
     * OCR 行框是水平的，水平矩形与斜文本的 IoU 差、外扩吸附不稳；外接矩形吸收两轴
     * 旋转位移，几何关联召回更好（旋转方向 ±θ 对外接矩形无差别）。
     */
    private fun toCalibRect(r: RegionRatio, width: Int, height: Int): Rect {
        val left = (r.leftRatio * width).toFloat()
        val top = (r.topRatio * height).toFloat()
        val right = left + (r.widthRatio * width).toFloat()
        val bottom = top + (r.heightRatio * height).toFloat()
        if (r.rotation == 0.0) {
            return Rect(left.toInt(), top.toInt(), right.toInt(), bottom.toInt())
        }
        val cx = (left + right) / 2f
        val cy = (top + bottom) / 2f
        val theta = Math.toRadians(r.rotation)
        val cos = Math.cos(theta).toFloat()
        val sin = Math.sin(theta).toFloat()
        var minX = Float.MAX_VALUE
        var minY = Float.MAX_VALUE
        var maxX = -Float.MAX_VALUE
        var maxY = -Float.MAX_VALUE
        val xs = floatArrayOf(left, right, right, left)
        val ys = floatArrayOf(top, top, bottom, bottom)
        for (i in 0 until 4) {
            val rx = cx + (xs[i] - cx) * cos - (ys[i] - cy) * sin
            val ry = cy + (xs[i] - cx) * sin + (ys[i] - cy) * cos
            if (rx < minX) minX = rx
            if (ry < minY) minY = ry
            if (rx > maxX) maxX = rx
            if (ry > maxY) maxY = ry
        }
        return Rect(minX.toInt(), minY.toInt(), maxX.toInt(), maxY.toInt())
    }

    /**
     * 标定比例区域 → [RegionConfigLoaderContract.RoiRegionDef]（像素矩形，ROI 裁剪用）。
     *
     * 与 [toCalibRect] 共用几何换算（含 rotation≠0 的外接矩形吸收），x/y/w/h 即裁剪矩形。
     * [id] 为管线 id（调用方已做前缀适配）；[textOnly] 标记该区域是否仅产 OCR 文本。
     */
    private fun toRoiDef(
        id: String,
        region: RegionRatio,
        width: Int,
        height: Int,
        textOnly: Boolean,
    ): RegionConfigLoaderContract.RoiRegionDef {
        val rect = toCalibRect(region, width, height)
        return RegionConfigLoaderContract.RoiRegionDef(
            id = id,
            x = rect.left,
            y = rect.top,
            w = rect.width(),
            h = rect.height(),
            textOnly = textOnly,
        )
    }

    /**
     * aux_1 感叹号图标颜色匹配（结算场景**唯一判据**）。
     *
     * 图标为图形非文字，OCR 无意义；颜色匹配：区域内高饱和且亮度居中上的像素占比
     * 超阈值判定命中。阈值保守（[AUX1_ICON_COLOR_MIN_RATIO]），并 Log 输出区域调色板
     * 摘要（top 色相占比），供首页结算样本产出后校验/校准。
     *
     * 命中信号只在**对局上下文内**被采信（Rust `is_result_screen` 的 `in_battle` 门禁），
     * 防暖色动画误触发；本方法只负责给出信号，门禁由调用链传入。
     *
     * @return true = 判定感叹号图标在场
     */
    private fun matchAux1Icon(r: RegionRatio, width: Int, height: Int, bitmap: Bitmap): Boolean {
        val rect = toCalibRect(r, width, height)
        if (rect.width() <= 0 || rect.height() <= 0) return false
        // 收缩到框内 70%，避免套住区域边缘背景
        val cx = rect.centerX()
        val cy = rect.centerY()
        val sw = (rect.width() * 0.7f).toInt().coerceAtLeast(4)
        val sh = (rect.height() * 0.7f).toInt().coerceAtLeast(4)
        val src = Rect(cx - sw / 2, cy - sh / 2, cx + sw / 2, cy + sh / 2)
        src.intersect(0, 0, width, height)
        if (src.width() <= 0 || src.height() <= 0) return false
        // 限制采样行数（区域小，通常 1 轮即完；超限跳行采样）
        val step = (src.height() / AUX1_MAX_SAMPLE_ROWS).coerceAtLeast(1)
        val hits = IntArray(src.width() * src.height())
        val row = IntArray(src.width())
        var vivid = 0
        var sampled = 0
        var rAcc = 0.0; var gAcc = 0.0; var bAcc = 0.0; var maxSat = 0f
        for (y in 0 until src.height() step step) {
            bitmap.getPixels(hits, 0, src.width(), src.left, src.top + y, src.width(), 1)
            for (x in 0 until src.width()) {
                val p = hits[x]
                val rr = (p ushr 16) and 0xFF
                val gg = (p ushr 8) and 0xFF
                val bb = p and 0xFF
                val maxV = maxOf(rr, gg, bb)
                val minV = minOf(rr, gg, bb)
                val sat = (maxV - minV).toFloat()
                // 高饱和暖色（感叹号惯例为黄/橙/红警戒色）：排除近黑近灰
                if (sat > 55 && maxV > 120 && rr >= bb) {
                    vivid++
                }
                rAcc += rr; gAcc += gg; bAcc += bb
                if (sat > maxSat) maxSat = sat
            }
            sampled += src.width()
        }
        if (sampled == 0) return false
        val ratio = vivid.toFloat() / sampled
        val avg = "(${(rAcc / sampled).toInt()},${(gAcc / sampled).toInt()},${(bAcc / sampled).toInt()})"
        Log.d(
            TAG,
            "aux_1 调色板: vivid=$ratio avg=$avg maxSat=${maxSat.toInt()} (${src.width()}x${src.height()})",
        )
        return ratio >= AUX1_ICON_COLOR_MIN_RATIO
    }

    /** 图标/星级误读特征：含装饰符号，或无任何 CJK 字符且含数字（玩家名极少此形态）。 */
    private fun looksLikeIconMisread(text: String): Boolean {
        if (text.contains(Regex("[★☆◆◇●○◎①-⑳⭐]"))) return true
        val hasCjk = text.any { it.code in 0x4E00..0x9FFF }
        val hasDigit = text.any { it.isDigit() }
        return !hasCjk && hasDigit
    }

    /** 管线分队前缀适配：battle/battle7 的 ally_/enemy_ → my_/enemy_（lineup 的 left_/right_ 原样保留）。
     *  2026-09-08（ADR-013 S0-4）：补 battle7_enemy_ → enemy_——此前 battle7 帧的敌方头像
     *  （battle7_enemy_pet_avatar）不匹配 Rust 分队的 enemy_ 前缀，7 技能对局敌方精灵恒不进
     *  enemy_team。横幅/HP/能量同理归一；下游消费已核实兼容（isBattleBannerFrame 三键判定、
     *  probeBannerEvents null 安全、BannerTimelineBuilder 走原始标定 id 不受影响）。 */
    private fun toPipelineId(id: String): String = when {
        id.startsWith("battle7_ally_") -> id.replaceFirst("battle7_ally_", "my_")
        id.startsWith("battle7_enemy_") -> id.replaceFirst("battle7_enemy_", "enemy_")
        id.startsWith("ally_") -> id.replaceFirst("ally_", "my_")
        else -> id
    }

    /**
     * 将问号角标区域映射到其所属头像槽位（标定区域 id）。
     *
     * 随机精灵在首发确认页头像左上角叠加「黑底白问号」角标；用户实际标定已各框一格问号区域，
     * 其语义写入 `name`（如「左侧随机精灵1问号」）。此函数：
     * ① 优先解析 name 的「左右侧 + 序号 N」→ 直接定位 `{side}_pet_{N}_avatar`（最精确）；
     * ② 无法解析时，按问号区域中心点就近（欧氏距离）映射到同侧（左/右由中心 x 相对屏幕中线判定）
     *    最近的头像槽。
     *
     * @return 命中的头像槽位标定区域；未命中返回 null（调用方跳过该问号区域）。
     */
    private fun questionAvatarSlot(
        question: RegionRatio,
        regions: List<RegionRatio>,
        width: Int,
        height: Int,
    ): RegionRatio? {
        // ① name 解析：标定命名语义「{左|右}侧随机精灵{N}问号」。
        val m = Regex("(左|右)侧随机精灵(\\d+)问号").find(question.name)
        if (m != null) {
            val side = if (m.groupValues[1] == "左") "left" else "right"
            val idx = m.groupValues[2]
            return regions.firstOrNull { it.id == "${side}_pet_${idx}_avatar" }
        }
        // ② 几何兜底：问号中心点就近映射到同侧最近头像槽。
        val qcx = question.leftRatio * width + question.widthRatio * width / 2
        val qcy = question.topRatio * height + question.heightRatio * height / 2
        val side = if (qcx < width / 2.0) "left" else "right"
        var best: RegionRatio? = null
        var bestDist = Double.MAX_VALUE
        for (r in regions) {
            if (!r.id.endsWith("_avatar") || !r.id.startsWith("${side}_pet_")) continue
            val rcx = r.leftRatio * width + r.widthRatio * width / 2
            val rcy = r.topRatio * height + r.heightRatio * height / 2
            val dx = qcx - rcx
            val dy = qcy - rcy
            val d = dx * dx + dy * dy
            if (d < bestDist) {
                bestDist = d
                best = r
            }
        }
        return best
    }

    /**
     * 在名称区域 [region] 内匹配出该行文本。
     *
     * 返回 null 表示无匹配（该名称区本轮未识别到文本，调用方跳过该项）。
     */
    private fun matchNameText(region: Rect, boxes: List<OcrServiceContract.OcrTextBox>): String? {
        val marginX = (region.width() * MARGIN_X_RATIO).toInt().coerceAtLeast(MIN_PAD_PX)
        val marginY = (region.height() * MARGIN_Y_RATIO).toInt().coerceAtLeast(MIN_PAD_PX)
        val expanded = Rect(
            region.left - marginX, region.top - marginY,
            region.right + marginX, region.bottom + marginY,
        )

        // 候选框：与外扩矩形相交，且中心点落入外扩矩形 或 与原始区域 IoU 达到兜底阈值。
        val candidates = boxes
            .filter { b ->
                val box = b.box
                if (!Rect.intersects(expanded, box)) return@filter false
                val centerIn = expanded.contains(box.centerX(), box.centerY())
                centerIn || iou(region, box) >= IOU_THRESHOLD
            }
            // 锚框 = 与原始区域重叠面积最大的候选（最贴合标定矩形的那一行）。
            .sortedWith(compareByDescending { overlapArea(region, it.box) })
        if (candidates.isEmpty()) return null

        val anchor = candidates.first()
        val bandHalf = (anchor.box.height() / 2f) * V_BAND_RATIO

        // 同基线合并：垂直中心与锚框同带、水平相邻（避免过宽横向加入邻列文本）。
        val sameLine = candidates
            .filter { b ->
                val box = b.box
                val vCenter = box.centerY()
                vCenter >= anchor.box.top - bandHalf && vCenter <= anchor.box.bottom + bandHalf &&
                    box.right >= anchor.box.left - MERGE_GAP_PX &&
                    box.left <= anchor.box.right + MERGE_GAP_PX
            }
            .sortedBy { it.box.left }

        // 拼接：横向相邻直接拼（中文名无空格）；间隙过大才补空格，避免同带邻列被误串。
        val sb = StringBuilder()
        var prevRight: Int? = null
        for (b in sameLine) {
            val box = b.box
            if (prevRight != null && box.left - prevRight > MERGE_GAP_PX) sb.append(' ')
            sb.append(b.text)
            prevRight = box.right
        }
        val text = sb.toString().replace(Regex("[\\s\\u00A0]+"), " ").trim()
        return text.ifEmpty { null }
    }

    /** 两矩形交并比 IoU（0 安全兜底）。 */
    private fun iou(a: Rect, b: Rect): Float {
        val inter = overlapArea(a, b).toFloat()
        if (inter <= 0f) return 0f
        val union = (a.width() * a.height() + b.width() * b.height() - inter).toFloat()
        return if (union <= 0f) 0f else inter / union
    }

    /** 两矩形重叠面积（无重叠返回 0）。 */
    private fun overlapArea(a: Rect, b: Rect): Int {
        val l = maxOf(a.left, b.left)
        val top = maxOf(a.top, b.top)
        val r = minOf(a.right, b.right)
        val bottom = minOf(a.bottom, b.bottom)
        val w = r - l
        val h = bottom - top
        return if (w > 0 && h > 0) w * h else 0
    }

    /** 按截图宽高比吸附最近 mobile 家族资产路径（横屏截图 w>h；竖屏取长边比短边）。 */
    private fun snapFamily(width: Int, height: Int): String {
        val aspect = maxOf(width, height).toDouble() / minOf(width, height).toDouble()
        return MOBILE_FAMILIES.minByOrNull { (familyAspect, _) ->
            kotlin.math.abs(familyAspect - aspect)
        }?.second ?: MOBILE_FAMILIES.first().second
    }

    /**
     * 加载并解析家族标定资产（实施规范 v1 §4.1-2 override 热更，2026-08-27）。
     *
     * 加载优先级：
     * 1. `files/regions_override/{同名文件}`（若存在）——开发机 adb push 即生效，**不缓存**
     *    （进程内缓存会吞掉热更文件变化），family 一致性由「同名文件 = 同家族」天然保证
     *    （文件名 `regions_mobile_{family}({resolution}).json` 唯一标识家族）；
     * 2. 内置 `assets/config/`（兜底，进程内缓存）。
     *
     * 解析失败返回 null，识别退化为无区域（双保险不阻断）。
     */
    /**
     * regions_override 热更候选目录（实施规范 v1 §4.1-2）：
     * 外部 `/sdcard/Android/data/{pkg}/files/regions_override` 优先（开发机 adb 直推可达），
     * 内部 `filesDir/regions_override` 兜底（run-as 推送场景）。
     */
    private fun overrideDirs(): List<File> = listOfNotNull(
        context.getExternalFilesDir(null)?.let { File(it, OVERRIDE_DIR) },
        File(context.filesDir, OVERRIDE_DIR),
    )

    private fun loadFamily(assetPath: String): List<RegionRatio>? =
        loadFamilyWithSource(assetPath)?.first

    /**
     * 与 [loadFamily] 同源加载，额外返回「是否命中 override 热更文件」。
     *
     * B 批新增：`regions_used.json` 需携带 `override_hit`（开发机排查「本次识别的区域框
     * 到底来自内置资产还是 adb push 的热更文件」）。override 目录优先、不缓存（进程内
     * 缓存会吞掉热更文件变化），内置资产走 [cache]。
     *
     * @return (区域列表, overrideHit)；加载/解析失败返回 null。
     */
    private fun loadFamilyWithSource(assetPath: String): Pair<List<RegionRatio>, Boolean>? {
        val fileName = assetPath.substringAfterLast('/')
        for (dir in overrideDirs()) {
            val overrideFile = File(dir, fileName)
            if (overrideFile.exists()) {
                val parsed = parseRegionsJson(overrideFile.readText(), "$OVERRIDE_DIR/$fileName")
                return parsed?.let { it to true }
            }
        }
        cache[assetPath]?.let { return it to false }
        return try {
            val json = context.assets.open(assetPath).use { it.bufferedReader().readText() }
            parseRegionsJson(json, assetPath)?.also { cache[assetPath] = it }?.let { it to false }
        } catch (e: Exception) {
            Log.w(TAG, "标定资产加载失败（识别退化为无区域）: $assetPath, ${e.message}")
            null
        }
    }

    /** 解析标定 JSON 的 regions 对象为比例坐标列表（override / 内置共用，失败返回 null）。 */
    private fun parseRegionsJson(json: String, source: String): List<RegionRatio>? {
        return try {
            val regionsObj = JSONObject(json).optJSONObject("regions") ?: return null
            val result = mutableListOf<RegionRatio>()
            for (id in regionsObj.keys()) {
                val region = regionsObj.optJSONObject(id) ?: continue
                result.add(
                    RegionRatio(
                        id = id,
                        name = region.optString("name", ""),
                        scene = region.optString("scene", ""),
                        topRatio = region.optDouble("top_ratio", 0.0),
                        leftRatio = region.optDouble("left_ratio", 0.0),
                        widthRatio = region.optDouble("width_ratio", 0.0),
                        heightRatio = region.optDouble("height_ratio", 0.0),
                        rotation = region.optDouble("rotation", 0.0),
                        // 叠层标签（可选；缺省空串 = 普通场景区域，与 scene 正交）
                        overlayLayer = region.optString("overlay_layer", ""),
                    )
                )
            }
            Log.i(TAG, "标定资产加载完成: $source, regions=${result.size}")
            result
        } catch (e: Exception) {
            Log.w(TAG, "标定资产解析失败: $source, ${e.message}")
            null
        }
    }

    /**
     * 返回本次实际使用的区域详情 JSON（实施规范 v1 §3.3，2026-08-27；B 批 v1.1 统一 key；
     * 2026-09-10 全区域扩展）。
     *
     * 与 [regionsJsonFor] 同一套家族吸附 + 场景过滤 + 像素换算；输出供 recog_verify
     * 导出、样本回流（`regions_used.json`）与开发机对照模式叠加区域框。
     *
     * B 批 v1.1 变更：`family_id` 改为**资产文件名完整 token**（含分辨率，如 `2_33(2670x1200)`），
     * 并追加 `platform_family` / `override_hit`——与样本上传 `bucket` 同源同值（修「上传用
     * `2_22` 比例、标定家族叫 `2_33`、服务端存另一个 bucket」的三处不一致）。
     *
     * 2026-09-10 全区域扩展（开发机工具修正需求）：此前 `regions` **只输出 `_avatar` 头像区域**，
     * 导致桌面对照页只能看到/修正小头像框，技能名/横幅/HP/能量/玩家名/结算锚点/问号角标等其他
     * 标定区域偏了也无从发现。现改为输出**当前场景的全部标定区域**，并为每项补：
     * - `calib_id`：标定资产原始 id（未做管线前缀适配，如 `ally_pet_avatar`）——桌面对照页
     *   导出/回写该档位 `regions_*.json` 时必须用它（`id` 是管线 id，battle 场景已改为 `my_` 前缀）；
     * - `name`：标定名称（如「左侧精灵头像1」），供对照页区域列表/画布标签显示；
     * - `rotation`：旋转角度（仅非 0 时写入），供对照页旋转框渲染与可视化编辑。
     *
     * @note `id` 仍保持既有管线 id 语义（`toPipelineId` 前缀适配），既有消费方
     * （`tools/add_avatar_templates.py` 按 `left_pet_N_avatar` / `my_pet_avatar` 反查）零改动。
     */
    override fun regionsUsedDetail(sceneType: String, width: Int, height: Int): String {
        val scene = SCENE_MAP[sceneType] ?: return ""
        if (width <= 0 || height <= 0) return ""
        val assetPath = snapFamily(width, height)
        val loaded = loadFamilyWithSource(assetPath) ?: return ""
        val (regions, overrideHit) = loaded
        val fileName = assetPath.substringAfterLast('/')
        val token = parseFamilyToken(fileName)
        val familyId = token?.second ?: fileName
        val platformFamily = token?.first ?: ""
        val resolution = fileName.substringAfter('(', "").substringBefore(')')
        val arr = org.json.JSONArray()
        for (region in regions) {
            // 全区域输出（含头像/名称/技能/横幅/HP/能量/锚点/问号角标），不再只留 `_avatar`
            if (region.scene != scene) continue
            arr.put(
                JSONObject().apply {
                    put("id", toPipelineId(region.id))
                    put("calib_id", region.id)
                    put("name", region.name)
                    put("x", (region.leftRatio * width).toInt())
                    put("y", (region.topRatio * height).toInt())
                    put("w", (region.widthRatio * width).toInt())
                    put("h", (region.heightRatio * height).toInt())
                    if (region.rotation != 0.0) put("rotation", region.rotation)
                }
            )
        }
        return JSONObject()
            .put("family_id", familyId)
            .put("platform_family", platformFamily)
            .put("resolution", resolution)
            .put("scene", scene)
            .put("override_hit", overrideHit)
            .put("regions", arr)
            .toString()
    }

    /**
     * 本次截图尺寸吸附到的标定家族 token（B 批 v1.1 · 档位 key 单一真相源）。
     *
     * 与 [regionsUsedDetail] 的 `family_id` 同源同值（同一 [snapFamily] + [parseFamilyToken]），
     * 供采集/上传侧取 `bucket`，禁止调用方自行按比例拼接。
     */
    override fun familyId(width: Int, height: Int): String {
        if (width <= 0 || height <= 0) return ""
        return parseFamilyToken(snapFamily(width, height))?.second ?: ""
    }

    /** 本次截图尺寸吸附到的平台家族标记（`pc` / `mobile`）；与 [familyId] 同源解析。 */
    override fun platformFamily(width: Int, height: Int): String {
        if (width <= 0 || height <= 0) return ""
        return parseFamilyToken(snapFamily(width, height))?.first ?: ""
    }

    /**
     * Pass1 探针区域 id 集（ADR-034 §十 阶段一 / 两遍 ROI：先探针集判场景）。
     *
     * 探针 id 直接来自标定文件（不做前缀适配，避免破坏 [recognizeSceneV2] 场景判定 key）。
     *
     * @return 标定文件中的探针区域 id 集合（无序，但保持 [PROBE_REGION_IDS] 定义顺序）。
     */
    override fun probeRegionIds(): List<String> = PROBE_REGION_IDS.toList()

    /**
     * Pass1 探针区域定义（像素矩形），供截图后端早期裁剪 + 区域 OCR（ADR-034 D1：尽早裁剪）。
     *
     * 与 [probeRegionIds] 同一集合，仅补全像素几何；探针区域全部 `textOnly=true`
     * （只产出 OCR 文本供 `SceneDetector` 判定场景，不携带 RGBA / 不参与头像匹配）。
     * id 直接来自标定文件（不做前缀适配，避免破坏 [recognizeSceneV2] 场景判定 key）。
     *
     * @param width 截图宽度
     * @param height 截图高度
     * @return 探针 ROI 区域列表；无匹配家族返回空表。
     */
    override fun probeRoiRegions(width: Int, height: Int): List<RegionConfigLoaderContract.RoiRegionDef> {
        if (width <= 0 || height <= 0) return emptyList()
        val regions = loadFamily(snapFamily(width, height)) ?: return emptyList()
        val byId = regions.associateBy { it.id }
        // 用探针 id 集顺序输出（LinkedHashSet 保序），便于日志与真值对齐；未命中 id 跳过。
        return PROBE_REGION_IDS.mapNotNull { id ->
            val region = byId[id] ?: return@mapNotNull null
            toRoiDef(id, region, width, height, textOnly = true)
        }
    }

    /**
     * 按场景生成 ROI 区域定义（像素矩形），供截图后端早期裁剪（ADR-034 D1：尽早裁剪）。
     *
     * 产出与 Rust `recognize_lineup_v2` 消费的 region id / 语义严格对齐：
     * - 头像区域（scene 匹配且 `_avatar` 结尾）`textOnly=false`——携带 RGBA 供 Rust 头像匹配；
     * - 头像派生名称区域（`_avatar` → `_name`，存在于标定文件时）`textOnly=true`——供显示名；
     * - 文本型白名单区域（[TEXT_REGION_IDS_FOR_SCENE][scene]，含技能/横幅/HP/能量/玩家名/结算锚点）
     *   `textOnly=true`——仅产 OCR 文本。
     * id 统一经 [toPipelineId] 做前缀适配（ally_/battle7_ally_ → my_），与 [regionsJsonFor] /
     * `recognize_lineup_v2` 消费 id 一致；重复 id 以先到者为准去重。
     *
     * @param sceneType Rust 场景检测返回值（[probeRoiRegions] 判定的结果）
     * @param width 截图宽度
     * @param height 截图高度
     * @return 该场景下应裁剪的 ROI 区域列表；无匹配家族/场景返回空表。
     */
    override fun roiRegionsFor(
        sceneType: String,
        width: Int,
        height: Int,
    ): List<RegionConfigLoaderContract.RoiRegionDef> {
        val scene = SCENE_MAP[sceneType] ?: return emptyList()
        if (width <= 0 || height <= 0) return emptyList()
        val famPath = snapFamily(width, height)
        val regions = loadFamily(famPath) ?: return emptyList()
        val byId = regions.associateBy { it.id }
        Log.i(
            DIAG_TAG,
            "[RegionConfig] scene=$scene snapFamily=$famPath regions=${regions.size} frame=${width}x${height}",
        )

        val added = mutableSetOf<String>()
        val result = mutableListOf<RegionConfigLoaderContract.RoiRegionDef>()
        // 去重：同一管线 id（如横幅/HP 区域经 toPipelineId 归并到 my_/enemy_）只输出一次。
        fun append(id: String, region: RegionRatio, textOnly: Boolean) {
            if (!added.add(id)) return
            val def = toRoiDef(id, region, width, height, textOnly)
            Log.i(
                DIAG_TAG,
                "[RegionConfig] roi id=$id src=${region.id} ratioW=${region.widthRatio} ratioH=${region.heightRatio} " +
                    "srcName=${region.name} -> rect=${def.w}x${def.h}@(${def.x},${def.y}) textOnly=$textOnly",
            )
            result += def
        }

        // 1) 头像区域（textOnly=false，携带 RGBA 供 Rust 头像匹配）。
        for (region in regions) {
            if (region.scene != scene || !region.id.endsWith("_avatar")) continue
            append(toPipelineId(region.id), region, textOnly = false)
        }
        // 1b) 随机精灵问号角标区域（textOnly=false，携带 RGBA 供 Rust 检测「黑底白问号」判定随机槽）。
        // 按标定 name（「左/右侧随机精灵N问号」）就近映射到头像槽，产出 `<头像槽id>_question`
        // （left_pet_1_avatar → left_pet_1_question），id 前缀与 [toPipelineId] 保持一致；
        // 本区域像素矩形取自问号区域自身（左上角小黑框格），供 Rust 与头像区域屏幕坐标做几何交叠剔除。
        for (question in regions) {
            if (question.scene != scene) continue
            // 只处理真正的问号角标区（标定 id 以 random_mark 开头，或名称含「问号」）。
            // 之前遍历了所有 region，导致头像区先以自身几何(约100x103)产出 `_question`，
            // 真正的问号角标(约29x29)映射到同一槽位后被去重跳过，故必须在此过滤。
            if (!question.id.startsWith("random_mark") && !question.name.contains("问号")) {
                continue
            }
            val slot = questionAvatarSlot(question, regions, width, height)
            if (slot == null) {
                Log.i(
                    DIAG_TAG,
                    "[RegionConfig] question未命中槽位 id=${question.id} name=${question.name} " +
                        "ratio=${question.leftRatio},${question.topRatio},${question.widthRatio},${question.heightRatio}",
                )
                continue
            }
            val avatarPipelineId = toPipelineId(slot.id)
            val outId = avatarPipelineId.removeSuffix("_avatar") + "_question"
            Log.i(
                DIAG_TAG,
                "[RegionConfig] question id=${question.id} name=${question.name} " +
                    "ratio=${question.leftRatio},${question.topRatio},${question.widthRatio},${question.heightRatio} " +
                    "-> slot=${slot.id} -> $outId",
            )
            append(outId, question, textOnly = false)
        }
        // 2) 头像派生名称区域（textOnly=true，供显示名；标定文件无对应 `_name` 则跳过）。
        for (region in regions) {
            if (region.scene != scene || !region.id.endsWith("_avatar")) continue
            val nameId = region.id.replace("_avatar", "_name")
            val nameRegion = byId[nameId] ?: continue
            append(toPipelineId(nameId), nameRegion, textOnly = true)
        }
        // 3) 文本型白名单区域（skill/banner/HP/能量/玩家名/结算锚点，均 textOnly=true）。
        for (textId in TEXT_REGION_IDS_FOR_SCENE[scene].orEmpty()) {
            val textRegion = byId[textId] ?: continue
            append(toPipelineId(textId), textRegion, textOnly = true)
        }
        return result
    }

    /**
     * 结算页 aux_1 感叹号图标是否在场（Pass1/Pass2 ROI 处理用，ADR-034 §十）。
     *
     * 图标为图形非文字，ML Kit OCR 读不到，须靠颜色匹配判定（[matchAux1Icon]）。
     * 命中时调用方应写入 region key `battle_result_aux_1_icon = "!"`，供 Rust
     * `SceneDetector::is_result_screen` 作为结算的**唯一判据**（须在对局上下文内采信，
     * 由 FFI 入参 `in_battle` 提供门禁；aux_2「我方战况」标题不可靠、已退出判定）。
     *
     * @param width 截图宽度
     * @param height 截图高度
     * @param bitmap 截图原图（null 时跳过，返回 false）
     * @return true = 判定感叹号图标在场
     */
    override fun aux1IconActive(width: Int, height: Int, bitmap: Bitmap?): Boolean {
        if (bitmap == null || width <= 0 || height <= 0) return false
        val regions = loadFamily(snapFamily(width, height)) ?: return false
        val aux1 = regions.firstOrNull { it.id == "battle_result_aux_1" } ?: return false
        return matchAux1Icon(aux1, width, height, bitmap)
    }
}
