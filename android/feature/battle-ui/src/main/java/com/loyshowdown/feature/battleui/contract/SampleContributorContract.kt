package com.loyshowdown.feature.battleui.contract

/**
 * 样本贡献器契约（ADR-007：实现保留在 app 壳，battle-ui 仅依赖契约）。
 *
 * 识别成功 → 采集样本入队（门禁在内部），按 T 主导策略定期 flush 上报。
 */
interface SampleContributorContract {

    /**
     * 采集入口：从识别结果提取样本并入队。
     *
     * 门禁：本地开关（样本贡献 OR 推送标识）且对应远端总开关均开启，才采集。
     *
     * B 批（2026-09-10）扩展：新增 [regionsUsedJson] / [platformFamily] / [frameRole] /
     * [sessionId] 四个缺省参数（老调用点零改动即可编译），用于「对局代表帧 + 标定值回流」。
     *
     * @param screenshotJpeg 同帧完整截屏（JPEG）。
     * @param scene 场景类型（starter_select / starter_select_corrected / battle_4skills /
     *   battle_7skills / banner / battle_result / unknown）。`banner` 为采集侧逻辑场景标签
     *   （Rust 场景检测无此枚举，仅用于训练侧区分帧来源）。
     * @param bucket **标定家族 token**（= `regionsUsedDetail.family_id`，如 `2_33(2670x1200)`）。
     *   B 批 v1.1 起与 `family_id` 同源同值，**禁止再按比例自算**（历史 `2_22` 口径淘汰）。
     * @param platform 运行平台（"android" / "windows"）。
     * @param labelsJson 识别标签 JSON 数组：[{side, slot, pet_name, form_id, confidence}]。
     * @param regionsUsedJson 本次实际生效的标定区域 JSON（`regions_used.json` 全文，可为空串）。
     * @param platformFamily 平台家族标记（`pc` / `mobile`，ADR-017 平台隔离；可为空串）。
     * @param frameRole 帧角色（本批代表帧统一 `representative`；空串表示非代表帧）。
     * @param sessionId 对局会话 id（一局一 id，供训练按局聚合；空串表示非对局帧）。
     * @param metaJson 附加元数据 JSON（如 `{"source":"auto_representative"}`）；空串表示无。
     *   服务端按其中的 `source` 归类单帧来源（ADR-013 S0-3），缺失时记 `auto_calibration`。
     * @param imageWidth / [imageHeight] 截图**原始像素**尺寸（B 批 2026-09-10 补：此前契约无帧尺寸，
     *   自动链路入包的 `meta.resolution` 恒为 `0x0`，真机实测发现——训练/评估侧读该字段会拿到 0。
     *   缺省 0 = 调用方不提供）。
     * @return 是否实际入队（false = 门禁未开 / 空截图 / 无可识别标签）。
     */
    suspend fun capture(
        screenshotJpeg: ByteArray,
        scene: String,
        bucket: String,
        platform: String,
        labelsJson: String,
        regionsUsedJson: String = "",
        platformFamily: String = "",
        frameRole: String = "",
        sessionId: String = "",
        metaJson: String = "",
        imageWidth: Int = 0,
        imageHeight: Int = 0,
    ): Boolean

    /** 立即尝试 flush（到点才实际上传；失败不抛异常）。 */
    suspend fun tryFlushNow()

    /**
     * 头像真值批次上传（ADR-188 P0）。
     *
     * 扫描本地 `avatar_truth/truth/` 中未上传的单局真值目录，打包后复用
     * `/floating/samples` 通道（`source=avatar_truth`）；失败保留本地，下次 flush 重试。
     * 默认 `false`（未装配/未启用 SERVER 目的地时不产生副作用）。
     */
    suspend fun flushAvatarTruth(): Boolean = false

    /**
     * 头像真值采集门禁（ADR-188 P0）：仅当 **SERVER** 目的地开启时返回 true。
     *
     * 目的：SERVER 未开时真值无法上传，继续采集只会在客户端堆积；默认 false。
     */
    suspend fun isAvatarTruthEnabled(): Boolean = false

    /** 周期 flush 任务（内部循环；应用内常驻）。 */
    suspend fun runPeriodicFlush()

    /** 清空本地队列（应用退出时兜底）。 */
    suspend fun clearLocalQueue()

    /** 客户端指纹提示（用于上传元数据）。 */
    fun clientIdHint(): String
}
