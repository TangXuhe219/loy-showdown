package com.loyshowdown.core.data.util

/**
 * 登录标识符（邮箱 / 用户名）归一化 —— 登录与注册共用的单一实现。
 *
 * 实际实现效果：
 * - 去掉首尾空白（`trim()`，含换行/制表/普通空格）；
 * - 去掉 Unicode **格式类（Cf）** 不可见字符：U+200B 零宽空格 / U+200C ZWNJ /
 *   U+200D ZWJ / U+2060 词连接符 / U+FEFF BOM 等；
 * - 其余字符**原样保留**：不做大小写折叠、不做全角→半角（NFKC）转换——大小写由
 *   服务端 `trim().to_lowercase()` 统一裁定，客户端再造一套口径会与已注册数据分叉。
 *
 * 为什么必须做（2026-10-31 用户反馈「Web 同邮箱能登录、Android 点登录恒 401」）：
 * 服务端 `/auth/login` 对「查不到账号」与「密码不匹配」都只回 **401 空正文**，
 * 客户端只能显示 `HTTP 401`。安卓侧从备忘录 / 聊天窗口粘贴邮箱时经常夹带零宽字符，
 * 肉眼与正确邮箱完全一致，`String.trim()` 又不会去掉它们（`Char.isWhitespace()`
 * 对 Cf 字符为 false）⇒ 服务端按原串查不到账号 ⇒ 必然 401，且用户无法自查。
 *
 * 密码不经过本函数：密码一个字符都不能改（改动会让已注册账号无法登录）。
 */
fun normalizeLoginIdentifier(raw: String): String {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return trimmed
    val sb = StringBuilder(trimmed.length)
    for (ch in trimmed) {
        // Character.FORMAT 是 Byte 常量，getType 返回 Int，需显式收窄比较。
        if (Character.getType(ch).toByte() != Character.FORMAT) sb.append(ch)
    }
    return sb.toString()
}
