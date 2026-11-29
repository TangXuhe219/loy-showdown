package com.loyshowdown.app.navigation

import androidx.compose.runtime.Composable
import androidx.lifecycle.ViewModelProvider
import androidx.navigation.NavBackStackEntry

/**
 * Feature 路由契约（ADR-009 §5.1 / Track C M3）。
 *
 * M2 起每个 `:feature:*` 模块（`:feature:tools` / `:feature:team` / `:feature:battle-ui` /
 * `:feature:plugin-host`，命名对齐 ADR-029）只向 :app 壳暴露 Screen + ViewModel +
 * 本路由契约三样东西；内部 repository 实现 / 状态机细节一律不跨模块（L1-005 / AD-4）。
 *
 * 当前阶段（M1 + M3）：:app 单模块内先立契约形态，feature 尚未拆出。
 * 已 internal 化的仓库 / Store 实现即「实现留 app/私有模块」的落点（ADR-009 §3.2）。
 */
interface FeatureRoute {
    /** 导航路由路径（如 "tools" / "team/{teamId}"），注册进 :app NavHost。 */
    val route: String

    /** 深层链接（可选）。 */
    val deepLinks: List<String>
}

/**
 * Feature 页面路由的最小可装配单元：
 * - [screen]：Composable 页面入口（经 [NavBackStackEntry] 取参）。
 * - [viewModelFactory]：ViewModel 工厂（Hilt 生成的 Factory 实例），供 :app 壳注入。
 */
interface FeatureScreenRoute : FeatureRoute {
    val screen: @Composable (NavBackStackEntry) -> Unit
    val viewModelFactory: ViewModelProvider.Factory
}
