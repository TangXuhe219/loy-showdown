package com.loyshowdown.feature.battleui.contract

import android.graphics.Bitmap
import com.loyshowdown.core.data.service.OcrServiceContract

/**
 * 识别区域配置加载契约（ADR-007：实现保留在 app 壳，battle-ui 仅依赖契约）。
 *
 * 内置标定资产消费：将屏幕尺寸/场景映射到 Rust FFI 的 regions_json / region_texts_json。
 */
interface RegionConfigLoaderContract {

    /**
     * 标定区域比例坐标（契约层数据类，供 debug overlay 消费）。
     */
    data class CalibRegion(
        val id: String,
        val scene: String,
        val topRatio: Double,
        val leftRatio: Double,
        val widthRatio: Double,
        val heightRatio: Double,
        /** 顺时针旋转角度（度），绕区域中心；0 = 水平（技能栏等倾斜元素非 0）。 */
        val rotation: Double = 0.0,
        /**
         * 叠层标签（与 [scene] 正交，对齐标定 JSON 的 `overlay_layer`）。
         *
         * 语义：叠在战斗主背景之上的横幅类元素，**按出现时机门控**而非时间边界切分；
         * 该区域非空即认为该叠层出现。空串 = 普通场景区域。
         * 取值见标定契约 `RegionOverlayLayer`：`fainted_notice`（居中通知横幅）/
         * `trait_tooltip`（特性说明浮层）。
         */
        val overlayLayer: String = "",
    )

    /**
     * 加载全部标定区域（id → 比例坐标），供 debug overlay 计算像素矩形。
     *
     * 返回 null 表示加载失败。
     */
    fun loadCalibrationRegions(width: Int, height: Int): Map<String, CalibRegion>? = null

    /**
     * 生成 Rust FFI regions_json（像素坐标）。
     *
     * [sceneType] Rust 场景检测返回值；[width]/[height] 截图尺寸。
     * 无匹配家族/场景时返回空串（管线退化为仅场景检测）。
     */
    fun regionsJsonFor(sceneType: String, width: Int, height: Int): String

    /**
     * 名称区域文本几何关联（复用全局 OCR 文本框，零额外 OCR 开销）。
     *
     * 输出 key 与 [regionsJsonFor] 一致做前缀适配（ally_/battle7_ally_ → my_）。
     *
     * @param sceneType Rust 场景检测返回值
     * @param width 截图宽度
     * @param height 截图高度
     * @param textBoxes 全局 OCR 行文本框列表
     * @param bitmap 截图原图（可选）：battle_result_aux_1 感叹号图标颜色匹配用；
     *               为 null 时跳过图标匹配（仅文本区域）。
     * @return Rust FFI region_texts JSON；无匹配返回空串。
     */
    fun regionTextsFor(
        sceneType: String,
        width: Int,
        height: Int,
        textBoxes: List<OcrServiceContract.OcrTextBox>,
        bitmap: Bitmap? = null,
    ): String

    /**
     * 返回本次实际使用的区域详情 JSON（实施规范 v1 §3.3，2026-08-27；B 批 v1.1 统一 key；
     * 2026-09-10 全区域扩展）。
     *
     * 与 [regionsJsonFor] 同一套家族吸附 + 场景过滤 + 像素换算，输出供 recog_verify
     * 导出、样本回流（`regions_used.json`）与开发机对照模式叠加区域框使用：
     * ```json
     * { "family_id": "2_33(2670x1200)", "platform_family": "mobile",
     *   "resolution": "2670x1200", "scene": "battle", "override_hit": false,
     *   "regions": [ { "id": "my_pet_avatar", "calib_id": "ally_pet_avatar", "name": "己方精灵头像",
     *                  "x": 50, "y": 100, "w": 60, "h": 60, "rotation": 0.0 } ] }
     * ```
     * - `family_id` = 标定资产文件名去掉平台前缀与扩展名的**完整 token**（含分辨率，B 批
     *   v1.1 用户决策「直接改 family_id 的值，统一才不容易出问题」；旧纯比例值 `2_33` 淘汰），
     *   同一值同时作为样本上传的 `bucket`（单一真相源，禁止各端自行拼接）；
     * - `platform_family` = `pc` / `mobile`（ADR-017 平台隔离）；
     * - `override_hit` = 本次是否命中 `regions_override` 热更文件。
     *
     * `regions` **输出当前场景的全部标定区域**（2026-09-10 全区域扩展：此前只输出 `_avatar`
     * 头像区域，导致开发机对照页看不到技能名/横幅/HP/能量/玩家名/结算锚点/问号角标等其他
     * 标定区域，偏了也无从发现）。每项字段：
     * - `id`：管线 id（`ally_`/`battle7_ally_` → `my_` 前缀适配），供对照页叠加框/框偏/真值键；
     * - `calib_id`：标定资产原始 id（未适配），供对照页导出/回写该档位 `regions_*.json`；
     * - `name`：标定名称；
     * - `rotation`：顺时针角度（仅非 0 时写入）。
     *
     * 无匹配家族/场景时返回空串。
     */
    fun regionsUsedDetail(sceneType: String, width: Int, height: Int): String

    /**
     * 本次截图尺寸吸附到的标定家族 token（= `regionsUsedDetail.family_id`，单一真相源）。
     *
     * 由资产文件名解析（`regions_mobile_2_33(2670x1200).json` → `2_33(2670x1200)`），
     * 供采集/上传侧取档位 key，**禁止调用方自行拼接**。无匹配返回空串。
     */
    fun familyId(width: Int, height: Int): String = ""

    /**
     * 本次截图尺寸吸附到的平台家族标记（`pc` / `mobile`）。
     *
     * 与 [familyId] 同源解析（同一份资产文件名），无匹配返回空串。
     */
    fun platformFamily(width: Int, height: Int): String = ""

    /**
     * ROI 区域定义（ADR-034 Path A：Android 早期裁剪的像素矩形）。
     *
     * [id] 为管线 id（头像/名称区域已做 ally_ → my_ / battle7_ally_ → my_ 前缀适配，
     * 与 [regionsJsonFor] 输出、Rust `recognize_*_v2` 消费 id 一致）。[textOnly] 为 true
     * 表示该区域仅提供 OCR 文本（名称/技能/锚点），不参与头像像素匹配；false（头像区域）
     * 须携带 RGBA 子图像素供 Rust 匹配。
     */
    data class RoiRegionDef(
        val id: String,
        val x: Int,
        val y: Int,
        val w: Int,
        val h: Int,
        val textOnly: Boolean,
    )

    /**
     * Pass1 探针区域 id 集（ADR-034 §十 阶段一 / 两遍 ROI：先探针集判场景）。
     *
     * 跨场景通用探针，仅覆盖「判定场景所需的少量文字区域」：首发确认按钮、对战
     * 【「60级」字形锚点 aux1/aux2】（4/7 技能各一组）、4/7 技能区分锚点 skill_5、
     * 结算标题 aux2 + 感叹号图标 aux1。返回 id 直接来自标定文件（不做前缀适配）。
     *
     * @return 标定文件中的区域 id 无序集合。
     */
    fun probeRegionIds(): List<String>

    /**
     * Pass1 探针区域定义（像素矩形），供截图后端早期裁剪 + 区域 OCR（ADR-034 D1：尽早裁剪）。
     *
     * 与 [probeRegionIds] 同一集合，仅补全像素几何：探针区域全部为 `textOnly=true`
     * （只产出 OCR 文本供 [SceneDetector] 判定场景，不携带 RGBA / 不参与头像匹配）。
     * id 直接来自标定文件（不做前缀适配，避免破坏 [recognizeSceneV2] 场景判定 key）。
     *
     * @param width 截图宽度
     * @param height 截图高度
     * @return 探针 ROI 区域列表；无匹配家族返回空表。
     */
    fun probeRoiRegions(width: Int, height: Int): List<RoiRegionDef>

    /**
     * 按场景生成 ROI 区域定义（像素矩形），供截图后端早期裁剪（ADR-034 D1：尽早裁剪）。
     *
     * 头像区域带 RGBA（[RoiRegionDef.textOnly]=false）供 Rust 头像匹配，其余文本/技能/
     * 锚点区域 [textOnly]=true 仅供 OCR 文本。产出与 Rust `recognize_lineup_v2` 消费的
     * region id / 语义严格对齐（avatar 参与匹配、`*_name` 供显示名、skill/锚点供场景判定）。
     *
     * @param sceneType Rust 场景检测返回值（[probeRoiRegions] 判定的结果）
     * @param width 截图宽度
     * @param height 截图高度
     * @return 该场景下应裁剪的 ROI 区域列表；无匹配家族/场景返回空表。
     */
    fun roiRegionsFor(sceneType: String, width: Int, height: Int): List<RoiRegionDef>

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
    fun aux1IconActive(width: Int, height: Int, bitmap: Bitmap? = null): Boolean
}
