package com.loyshowdown.app

/**
 * 发布版功能开关（BuildConfig 注入，ADR-385 · 2026-11-22）。
 *
 * 悬浮助手尚未通过测试：发布版隐藏全部相关 UI（入口卡 / 标题行开关 / 设置分组）；
 * 采集与悬浮服务代码保留但不暴露入口，debug 构建保留 true 供内部测试。
 *
 * ✅ 符合 L1-016（单点开关）/ L1-019（不静默暴露未验证能力）
 */
object FeatureFlags {
    /** 悬浮助手相关 UI 是否可见（发布版 false）。 */
    val floatingAssistant: Boolean get() = BuildConfig.ENABLE_FLOATING_ASSISTANT
}
