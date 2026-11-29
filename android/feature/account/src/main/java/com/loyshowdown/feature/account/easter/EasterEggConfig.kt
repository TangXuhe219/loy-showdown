package com.loyshowdown.feature.account.easter

import androidx.annotation.StringRes
import com.loyshowdown.feature.account.R

/**
 * 彩蛋（隐藏界面）配置 —— 客户端只保留「界面需要知道的东西」。
 *
 * **这里刻意没有口令**（ADR-088 §七：口令只存在服务端环境变量 `EASTER_EGG_PASSCODE`）。
 * APK 可被反编译，口令若留在本地就等于公开；客户端做的是「把用户输入提交给服务端请它裁定」
 * （`POST /easter-egg/unlock`），而不是自己判断对不对。
 * 单测（`androidTest` 之外的结构性约束见 ADR-088）与代码审查都盯着这条：不得在本文件加回口令常量。
 *
 * **素材也没有公开地址**：改为服务端鉴权端点按**槽位**下发
 * （`ServerConfig.easterEggFileUrl(slot)`），站点与 CDN 上不再有可直连下载的副本。
 *
 * 背景立绘（黑化加尔）：res/drawable-nodpi/easter_backdrop.webp。
 *
 * 为什么不用 assets/images/sprites/pets/JL_heihuajiaer.webp（已有的同一张图）：
 * 发版构建带 -PxExcludeLocalAssets（见 android/app/build.gradle.kts），会把
 * assets/images 与 assets/sprites 两棵目录整棵物理剔除（瘦包口径），而 drawable 随 res
 * 打包恒定携带 —— 与 app_logo.png 同款处置。
 */
object EasterEggConfig {

    /** 彩蛋页导航 route（与 Web 端同名同义；Android 无地址栏，深链解析为闭集，见 ADR-088 §六） */
    const val ROUTE: String = "easter_egg"

    /** 背景立绘 drawable 名（res/drawable-nodpi） */
    const val BACKDROP_DRAWABLE: String = "easter_backdrop"

    /** 下载项：标题/说明资源 + 服务端槽位 + 建议文件名。 */
    data class DownloadItem(
        /** 稳定 id（测试标签 / 列表定位用） */
        val id: String,
        @StringRes val titleRes: Int,
        @StringRes val descRes: Int,
        /** 服务端素材槽位（对应 server 端 routes/easter_egg.rs 的 SLOTS 白名单）。 */
        val slot: Int,
        /** 建议保存文件名（DownloadManager 的 setTitle 用；实际落盘名由 URL 末段决定）。 */
        val fileName: String,
    )

    val DOWNLOADS: List<DownloadItem> = listOf(
        DownloadItem(
            id = "fun-thing-1",
            titleRes = R.string.easter_download_1_title,
            descRes = R.string.easter_download_1_desc,
            slot = 1,
            fileName = "interesting-thing-1.txt",
        ),
        DownloadItem(
            id = "fun-thing-2",
            titleRes = R.string.easter_download_2_title,
            descRes = R.string.easter_download_2_desc,
            slot = 2,
            fileName = "interesting-thing-2.txt",
        ),
    )
}
