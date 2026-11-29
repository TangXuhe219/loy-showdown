package com.loyshowdown.feature.battleui.contract

import android.content.Context
import android.graphics.Bitmap
import com.loyshowdown.core.data.service.OcrServiceContract

/**
 * 阵容识别服务契约（ADR-007：实现保留在 app 壳，battle-ui 仅依赖契约）。
 *
 * 编排截图 → OCR → Rust Core 识别管线：
 * 1. [ScreenshotServiceContract.captureScreenshot] → Bitmap
 * 2. [OcrServiceContract.recognize] → 识别文字
 * 3. Rust Core recognizeScene() → 场景检测
 * 4. Rust Core recognizeLineup() → 综合识别（场景 + 颜色指纹 + pHash + NCC）
 */
interface RecognitionServiceContract {

    /** 完整识别结果。 */
    data class LineupResult(
        val myTeam: List<RecognizedPet>,
        val enemyTeam: List<RecognizedPet>,
        val sceneType: String,
        val tier: String,
        val confidence: Double,
        /** 任意区域 OCR 文本（键=区域 id，值=该区域 OCR 文本；全字段对齐 2026-08-31）。 */
        val regionTexts: Map<String, String> = emptyMap()
    )

    /** 识别出的精灵。 */
    data class RecognizedPet(
        /** 形态业务键 form_uid 字符串（如 `96a1980085f510c1`），空串=未解析（2026-09-07 由 Int 改 String：hex 无法装进 Int）。 */
        val formId: String,
        val petName: String,
        /** 形态名（命中模板的 form 字段，空串=默认形态；form 级识别 2026-08-27）。 */
        val formName: String = "",
        val displayName: String? = null,
        /** 该槽是否为随机精灵（Rust v2 问号角标像素判定透传，2026-09-08）。 */
        val isRandom: Boolean = false,
        val skills: List<String>,
        val hpPercent: Double? = null,
        /** 槽位头像匹配置信度（ffi recognize_lineup 返回；识别验证导出用，2026-08-31 对齐 VM 字段）。 */
        val confidence: Double = 0.0,
    )

    /**
     * 形态名 → form_uid（String）反查（app 壳种子库实现；feature 模块零仓库依赖）。
     *
     * form 级识别落地后的 id 唯一真相源：Rust 资产只带形态名（防 Rust/App 双 id 映射），
     * 识别结果解析时统一经本方法补全 formId。查无/空名返回空串（调用方按未解析处理）。
     */
    suspend fun resolveFormId(petName: String, formName: String): String

    /**
     * 从 assets 加载头像模板数据并通过 FFI 传入 Rust Core。
     * 仅在首次调用时生效（OnceLock 语义），后续调用静默忽略。
     *
     * @param context Android Context（用于访问 assets）。
     * @return 成功加载的模板数量，失败返回 0。
     */
    fun initDatabase(context: Context): Int

    /**
     * 设置本局识别候选白名单（悬浮助手 §5.3，修复「混入本局未上场精灵」现象③）。
     *
     * 开局由 App 壳以本局真值（我方 [resolveSavedMyTeam]、敌方 [buildCorrectedRosterFromPayload]）
     * 下传 `(petName, formName)` 二元组集合；识别链在匹配前按分区预筛模板池。
     *
     * @param myJson 我方 JSON 数组字符串，元素为 `[petName, formName]`；空串/`[]` 表示不设限。
     * @param enemyJson 敌方 JSON 数组字符串，语义同上；两分区互相隔离。
     * @return true=写入成功；任一侧 JSON 非法则整体不写入并返回 false。
     */
    fun setRecognitionWhitelist(myJson: String, enemyJson: String): Boolean

    /**
     * 执行完整识别管线（必须在后台线程调用）。
     *
     * @param inBattle 对局上下文门禁（2026-09-18）：结算判定的唯一判据是感叹号图标
     *                 （`battle_result_aux_1_icon`），而图标颜色匹配可能被暖色动画误触发，
     *                 故仅在对局上下文内采信。调用方传会话态 `battleSession.inBattle`
     *                 （phase ∈ STARTER_SELECT / BATTLE / RESULT）。
     * @throws IllegalStateException 截图失败时抛出
     */
    suspend fun recognizeLineup(inBattle: Boolean): LineupResult

    /**
     * 基于外部截图的识别入口（自动轮询路径，2026-08-31）。
     *
     * 与 [recognizeLineup]（内部截图）不同：接收服务层已截取的 [Bitmap]，按 model_meta.json 的
     * `roi_enabled` 分派 v1/v2 管线（roi=true → 两遍 ROI：Pass1 探针判场景 → Pass2 按场景 ROI；
     * roi=false → v1 全屏）。VM 自动路径本应经此入口而非直接调 FFI recognizeLineup，
     * 否则 roi_enabled 对自动识别形同虚设（ADR-034 阶段一）。
     *
     * @param bitmap 已截取的对局画面
     * @param sceneOverride 调用方已确认的稳定场景（auto 路径的投票稳定场景，如 battle_4skills）。
     *                      当 ROI 管线 Pass1 探针因 OCR 抖动返回 unknown 时回退到该场景取 ROI，
     *                      避免空 ROI 导致 result.sceneType=unknown（浮窗闪烁/横幅区域漏采样，双首发帧根因）。
     *                      null = 完全信任 Pass1 探针判定。
     * @param inBattle 对局上下文门禁，语义同 [recognizeLineup]；调用方传 `battleSession.inBattle`。
     * @return 完整识别结果（v1/v2 输出结构一致，字段已统一解析）
     */
    suspend fun recognizeLineupFromBitmap(
        bitmap: Bitmap,
        sceneOverride: String? = null,
        inBattle: Boolean,
    ): LineupResult

    /**
     * 首发头像真值采集入口（ADR-188 P0 · 协议模式专用）。
     *
     * 与 [recognizeLineupFromBitmap] 的区别：**强制按 `starter_select` 取 ROI**，不采信
     * Pass1 探针的场景判定。协议 0x3bc 到达时画面可能仍处转场/含「60级」锚点，Pass1
     * 有概率误判 battle；走本入口确保 12 头像 crop 与 tier 判定（敌方是否可见）来自首发框。
     *
     * 内部复用两遍 ROI 管线与 `recordStarterAvatarTruth`（tier=master_above 才采敌方；
     * 样本贡献/上传门禁同源）。`roi_enabled=false` 或无标定加载器时返回 null。
     */
    suspend fun captureStarterTruth(bitmap: Bitmap): LineupResult? = null

    /**
     * 基于外部截图的场景检测入口（自动轮询粗判路径，2026-08-31）。
     *
     * 与 [recognizeLineupFromBitmap] 的 Pass1 一致：裁探针集 → 区域 OCR → recognizeSceneV2，
     * 复用校准探针锚点（含 start_lineup_confirme「确认首发」的高优先级）。避免粗判依赖整屏 OCR
     * 文本做 `recognizeScene`——首发页左侧出战列表每帧多达 6 处「60级」，整屏文本缺失「确认首发」
     * 时会被抢判为 battle。`roi_enabled=false` 时回退 v1 整屏 OCR + recognizeScene。
     *
     * @param bitmap 已截取的对局画面
     * @param inBattle 对局上下文门禁，语义同 [recognizeLineup]；调用方传 `battleSession.inBattle`。
     * @return 场景类型字符串（starter_select / battle_4skills / battle_7skills / battle_result / unknown）
     */
    suspend fun recognizeSceneFromBitmap(bitmap: Bitmap, inBattle: Boolean): String
}
