package com.loyshowdown.feature.team.data

/**
 * 热门威胁精灵清单（ADR-060 v1.7 M4-Android · AD-10 威胁数据源阶梯）。
 *
 * V0 curated（内置清单，B站玩家口述 + 用户拍板 2026-09-24）：
 * 地/恶/幻热门 = 银月狼王 / 罗隐 / 布灵布灵 / 恶魔狼。
 * 与 Web `web-app/src/services/popularOffenders.ts` 及
 * `tools/lineup_stress/popular_offenders_v1.json` 同源——改一处须三处同步（§6.2 契约）。
 *
 * V1（使用率）/ V2（使用率×对位胜率）就绪后在此切换装配来源（source 字段即口径戳，
 * L1-019 禁止静默混用）。
 */
object PopularOffenders {

    /** 威胁清单条目（§4.4 契约 Kotlin 镜像）。 */
    data class Offender(
        val petName: String,
        val threatWeight: Double,
    )

    /** 威胁数据口径戳（AD-10 阶梯：curated → usage → usage_x_winrate）。 */
    const val SOURCE: String = "curated"

    /** 当前生效清单（V1/V2 就绪后在此切换装配来源）。 */
    val CURRENT: List<Offender> = listOf(
        Offender("银月狼王", 1.0),
        Offender("罗隐", 1.0),
        Offender("布灵布灵", 1.0),
        Offender("恶魔狼", 1.0),
    )
}
