package com.loyshowdown.core.data.model

/**
 * 数据包身份 = 「这个 APK / 这个安装实例当前实际在用哪一版数据包」的唯一表示。
 *
 * 字段直接取自随包分发的 `manifest.json`（`pack_version` + `build_id`），
 * Web 端同名概念见 `pack_meta.active_pack_version` / `data_build_id`。
 *
 * ## 为什么需要它（2026-11-10 事故）
 *
 * 此前客户端上报的数据包版本是 `ServerConfig` 里**硬编码的 `"1.0.0"`**
 * （`PACK_VERSION` / `DATA_VERSION` / `DATA_BUILD_ID` 三个常量），而实际内置包是
 * `2.0.65 / 20261107060629`。后果三连：
 * 1. `/check-update` 恒上报 1.0.0 ⇒ 服务端 `client != active` 恒真 ⇒ 每次启动弹
 *    「发现新版本数据包 pack 1.0.0 → 2.0.64」（假警报，用户实报）；
 * 2. `ensureSeedDb` 的版本键判据失效（读到 1.0.0 ≠ 内置，永远走覆盖/复用分支）；
 * 3. ADR-116 热更分支判据 `hotfix_data_build_id == data_build_id` 结构性不可达
 *    ⇒ 热更下载的包永远不生效。
 *
 * ## 生效规则（[select]，纯函数）
 *
 * **热更包仅在严格新于内置包时生效**。内置包的版本随 APK 携带的 manifest 走，
 * 所以「App 升级带回更新的内置包」会自动压过热更包；反之热更包领先时不会被
 * 内置包回退（防降级）。同版本不同 build_id 视为同版（重建包），沿用内置。
 */
data class DataPackageIdentity(
    /** 数据包语义版本（`manifest.pack_version`，如 `2.0.65`）。 */
    val packVersion: String = "",
    /** 数据包构建标识（`manifest.build_id`，如 `20261107060629` 或 git short sha）。 */
    val buildId: String = "",
    /** 来源：内置 assets / 热更目录 / 未知（文件缺失或解析失败）。 */
    val source: Source = Source.UNKNOWN,
) {

    enum class Source {
        /** APK 内置（`assets/seed_data/manifest.json`）。 */
        BUNDLED,

        /** 热更目录（`filesDir/seed_hotfix/manifest.json`，由 DataPackageUpdater 落盘）。 */
        HOTFIX,

        /** 无从判定（manifest 缺失/损坏）：调用方按「未知」处理，不得当成某一版。 */
        UNKNOWN,
    }

    /** 是否读到了有效版本（两个键至少一个非空）。 */
    val isKnown: Boolean get() = packVersion.isNotBlank() || buildId.isNotBlank()

    /** 同一份数据包（两键全等）；来源不同但内容同一版时用于跳过重拷。 */
    fun sameAs(other: DataPackageIdentity?): Boolean =
        other != null && packVersion == other.packVersion && buildId == other.buildId

    companion object {
        /** 未知身份（manifest 缺失）：语义上「不是任何一版」，禁止当 0.0.0 参与比较。 */
        val UNKNOWN = DataPackageIdentity(source = Source.UNKNOWN)

        /**
         * 选出本次应生效的数据包（纯函数，单测锚点）。
         *
         * 判定顺序：
         * 1. 热更缺失/不可解析 → 内置；
         * 2. 内置不可解析 → 热更（至少还能用）；
         * 3. 两者都可解析 → 热更仅当 `semver_less(bundled.packVersion, hotfix.packVersion)`；
         *    相等或内置更高 → 内置（防降级）。
         *
         * 版本号非法（无法解析为 X.Y.Z）时 [Semver] 按「非法 < 合法」处理，
         * 故畸形热更包不会压过正常内置包。
         */
        fun select(bundled: DataPackageIdentity, hotfix: DataPackageIdentity?): DataPackageIdentity =
            when {
                hotfix == null || !hotfix.isKnown -> bundled
                !bundled.isKnown -> hotfix
                Semver.isLessThan(bundled.packVersion, hotfix.packVersion) -> hotfix
                else -> bundled
            }
    }
}
