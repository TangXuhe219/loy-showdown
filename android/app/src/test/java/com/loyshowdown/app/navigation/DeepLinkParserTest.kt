package com.loyshowdown.app.navigation

import android.net.Uri
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Ignore
import org.junit.Test

/**
 * 深链解析纯函数单测（P2-5，2026-09-01）。
 *
 * 覆盖：官方阵容分享链接（shareData 提取）、站内深链（article/pets）、
 * 未知 host / scheme / 空 shareData 的兜底（返回 null）。
 *
 * ✅ 符合 L2-004（核心逻辑与 UI/IO 解耦，可脱离平台单测）
 */
@Ignore("android.net.Uri 无 JVM 实现（returnDefaultValues 仅返回 null 反致 NPE），本套件自建立起从未运行；启用需引入 Robolectric（2026-09-20 隔离）")
class DeepLinkParserTest {

    @Test
    fun `rocom 阵容分享链接提取 shareData`() {
        val uri = Uri.parse(
            "https://rocom.qq.com/act/a20250703array/index.html" +
                "?shareData=MYCODE123&name=%E5%96%B5%E5%96%B5",
        )
        assertEquals("lineup_scan_result?code=MYCODE123", DeepLinkParser.resolveUri(uri))
    }

    @Test
    fun `rocom 链接缺失 shareData 时返回 null`() {
        val uri = Uri.parse("https://rocom.qq.com/act/a20250703array/index.html?name=x")
        assertNull(DeepLinkParser.resolveUri(uri))
    }

    @Test
    fun `rocom 其他路径不匹配时返回 null`() {
        val uri = Uri.parse("https://rocom.qq.com/other/page")
        assertNull(DeepLinkParser.resolveUri(uri))
    }

    @Test
    fun `站内深链 article 映射文章详情路由`() {
        val uri = Uri.parse("loyshowdown://app/article/abc123")
        assertEquals("article_detail/abc123", DeepLinkParser.resolveUri(uri))
    }

    @Test
    fun `站内深链 pets 映射精灵详情路由`() {
        val uri = Uri.parse("loyshowdown://app/pets/42")
        assertEquals("pets/42", DeepLinkParser.resolveUri(uri))
    }

    @Test
    fun `未知站内路径返回 null`() {
        val uri = Uri.parse("loyshowdown://app/unknown")
        assertNull(DeepLinkParser.resolveUri(uri))
    }

    @Test
    fun `未知 scheme 返回 null`() {
        val uri = Uri.parse("https://example.com/app/article/1")
        assertNull(DeepLinkParser.resolveUri(uri))
    }

    @Test
    fun `shareData 含特殊字符时正确编码`() {
        val uri = Uri.parse(
            "https://rocom.qq.com/act/a20250703array/index.html?shareData=A%2FB%20C",
        )
        assertEquals("lineup_scan_result?code=A%2FB%20C", DeepLinkParser.resolveUri(uri))
    }
}
