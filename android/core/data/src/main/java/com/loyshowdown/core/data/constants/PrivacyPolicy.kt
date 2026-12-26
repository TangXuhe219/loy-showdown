package com.loyshowdown.core.data.constants

/**
 * 隐私政策版本锚（ADR-568）——账号级重同意判据的**跨语言契约常量**。
 *
 * 同值参照（改动须三处同步并走 ADR，L1-016 单点语义）：
 * - Web：`web-app/src/stores/privacyConsentStore.ts` 的 `PRIVACY_POLICY_VERSION`
 * - 服务端：`core/battle-server/src/db/mod.rs` 的 `PRIVACY_POLICY_V2_VERSION`
 *
 * v2（2026-12-25 生效）：新增「对局总结与公开分享」「对局决策数据/AI 建议补全/轻量反馈」
 * 两节，修订「政策的变更」节，正文写入运营主体/联系邮箱/在线保留期。
 *
 * ✅ 符合 L1-016（版本口径单点）、L1-018（常量集中配置层）
 */
object PrivacyPolicy {
    /** 当前隐私政策版本（与注册 / 重同意 PUT 提交的 `privacy_policy_version` 同值）。 */
    const val VERSION = "2026-12-25-v2"

    /** 政策 v2 生效日期（北京时间 2026-12-25；文档页/重同意门版本行展示用）。 */
    const val EFFECTIVE_DATE = "2026-12-25"

    /** 政策 v2 生效点（北京时间 2026-12-25 00:00 = UTC 2026-12-24T16:00:00Z）。 */
    const val EFFECTIVE_AT_UTC = "2026-12-24T16:00:00Z"

    /**
     * 重同意门判据（纯函数，供单测）：账号已同意 且 服务端**回传了版本字段** 且 版本 ≠ 当前。
     *
     * - 旧服务端不回 `policy_version` 字段（[versionFieldPresent]=false）→ 不弹门
     *   （无从判断，且 Android 此前本就没有重同意门——不因服务端未升级而误弹）；
     * - 新服务端显式 null（同意过但无版本记录，如早于 v2 生效点）→ 弹一次全文重同意；
     * - 版本 = 当前 → 不弹（账号级：换设备/换端只弹一次）。
     */
    fun needsReconsent(consented: Boolean, versionFieldPresent: Boolean, version: String?): Boolean {
        return consented && versionFieldPresent && version != VERSION
    }
}
