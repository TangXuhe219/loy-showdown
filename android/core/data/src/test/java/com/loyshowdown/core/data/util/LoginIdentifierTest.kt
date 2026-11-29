package com.loyshowdown.core.data.util

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 登录标识符归一化回归闸（2026-10-31「Android 登录恒 401」）。
 *
 * 服务端对「查不到账号」与「密码错」都回 401 空正文，客户端无法区分；能本地兜住的
 * 只有「肉眼正确但夹带不可见字符」这一类输入污染，故用纯函数单测锁定口径。
 */
class LoginIdentifierTest {

    @Test
    fun plainEmailOrUsernameUnchanged() {
        assertEquals("loy@example.com", normalizeLoginIdentifier("loy@example.com"))
        assertEquals("唐煦和", normalizeLoginIdentifier("唐煦和"))
    }

    @Test
    fun surroundingWhitespaceTrimmed() {
        assertEquals("loy@example.com", normalizeLoginIdentifier("  loy@example.com \n\t"))
    }

    @Test
    fun zeroWidthSpaceInsideIsRemoved() {
        // 从备忘录/微信粘贴邮箱时的典型污染：零宽空格夹在可见字符之间
        assertEquals("loy@example.com", normalizeLoginIdentifier("loy\u200B@example.com"))
        assertEquals("loy@example.com", normalizeLoginIdentifier("\u200Bloy@example.com\u200B"))
    }

    @Test
    fun otherFormatCharsRemoved() {
        // ZWNJ / ZWJ / 词连接符 / BOM 同属 Cf，一律剔除
        assertEquals("abc", normalizeLoginIdentifier("a\u200Cb\u200Dc"))
        assertEquals("abc", normalizeLoginIdentifier("\u2060a\uFEFFbc"))
    }

    @Test
    fun fullWidthCharsPreserved() {
        // 刻意不做 NFKC：全角字符是可见差异，转换会让「注册时全角、登录时半角」这类
        // 已注册数据与查询口径分叉（客户端只负责去不可见字符）。
        assertEquals("ＡＢＣ", normalizeLoginIdentifier("ＡＢＣ"))
    }

    @Test
    fun blankInputStaysEmpty() {
        assertEquals("", normalizeLoginIdentifier(""))
        assertEquals("", normalizeLoginIdentifier("   "))
        assertEquals("", normalizeLoginIdentifier("\u200B"))
    }
}
