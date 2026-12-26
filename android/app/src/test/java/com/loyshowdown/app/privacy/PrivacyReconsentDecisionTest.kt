package com.loyshowdown.app.privacy

import com.loyshowdown.core.data.constants.PrivacyPolicy
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 隐私政策重同意门判据单测（ADR-568 · 账号级版本）。
 *
 * 锁定口径（与 web `computeNeedsReconsent`、服务端回填判据同语义）：
 * - 已同意 + 版本 = 当前 → 不弹（**账号级**：任何端同意过，其余端登录都不弹）；
 * - 已同意 + 版本落后 / 无版本记录 → 弹一次全文重同意；
 * - 旧服务端不回 `policy_version` 字段（present=false）→ 不弹（不因服务端未升级误弹；
 *   Android 此前本就没有门，此分支即「维持原状」）；
 * - 未同意 → 不弹（未同意本就无门可弹，同意入口在设置页/注册页）。
 *
 * ✅ 符合 L2-004（判定纯函数可脱离平台单测）
 */
class PrivacyReconsentDecisionTest {

    @Test
    fun `已同意且版本为当前 → 不弹（账号级，换端不再重复）`() {
        assertFalse(
            PrivacyPolicy.needsReconsent(
                consented = true,
                versionFieldPresent = true,
                version = PrivacyPolicy.VERSION,
            ),
        )
    }

    @Test
    fun `已同意但版本落后 → 弹一次全文重同意`() {
        assertTrue(
            PrivacyPolicy.needsReconsent(
                consented = true,
                versionFieldPresent = true,
                version = "2026-01-01-v1",
            ),
        )
    }

    @Test
    fun `已同意但服务端无版本记录（显式 null）→ 弹`() {
        assertTrue(
            PrivacyPolicy.needsReconsent(
                consented = true,
                versionFieldPresent = true,
                version = null,
            ),
        )
    }

    @Test
    fun `旧服务端不回版本字段 → 不弹（维持 Android 原状，不误弹）`() {
        assertFalse(
            PrivacyPolicy.needsReconsent(
                consented = true,
                versionFieldPresent = false,
                version = null,
            ),
        )
    }

    @Test
    fun `未同意 → 不弹`() {
        assertFalse(
            PrivacyPolicy.needsReconsent(
                consented = false,
                versionFieldPresent = true,
                version = null,
            ),
        )
    }
}
