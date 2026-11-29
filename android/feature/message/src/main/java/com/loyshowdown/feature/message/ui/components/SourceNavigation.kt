package com.loyshowdown.feature.message.ui.components

import androidx.navigation.NavController

/**
 * 互动通知 → 来源页跳转（lineup / pet_build / article 三类路由映射）。
 *
 * 收敛说明（ADR-072 P2c）：此前 LikesReceivedScreen / ReplyMentionScreen
 * 各持一份逐字相同的私有实现（违反 L2-011），现收编为模块内单一实现。
 *
 * B4-8 `?comment=` 深链：article 源携带通知的 comment_id → 文章详情定位到该评论
 * （对齐 Web 消息跳转 ?replyTo= 的定位子集；快捷回复入口 Android 不做，登记差异）。
 */
fun navigateToSource(
    navController: NavController,
    sourceType: String,
    sourceId: String,
    commentId: String? = null,
) {
    val route = when (sourceType) {
        "lineup" -> "plaza_lineup/$sourceId"
        // P0-3：精灵配置通知源为广场投稿 ID → 跳投稿详情页（原 pet_build_detail 为本地配置详情，语义错位）。
        "pet_build" -> "plaza_pet_build/$sourceId"
        "article" -> if (commentId.isNullOrBlank()) {
            "article_detail/$sourceId"
        } else {
            "article_detail/$sourceId?comment=${android.net.Uri.encode(commentId)}"
        }
        else -> null
    }
    if (!route.isNullOrBlank() && sourceId.isNotBlank()) {
        navController.navigate(route)
    }
}
