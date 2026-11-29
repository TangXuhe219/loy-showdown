package com.loyshowdown.app.overlay

/**
 * 精灵搜索名录（进程级共享，ADR-183 实机补丁）。
 *
 * 为什么不用「服务实例字段 + 注入」：注入依赖 `onServiceConnected` 时序与 suspend 加载
 * 完成时机，面板在注入前打开就拿到空名录（实机症状：**输全名也搜不到**，视觉链 2026-08-27
 * 也踩过同坑）。改为进程级单例：
 * - `MainActivity` 加载完成后 `set(...)`（幂等，只增不改空）；
 * - `FloatingBallService` 构造面板载荷时直接 `names` 读取 —— 无时序窗口。
 *
 * 条目格式 = 「名称（形态）」（默认形态为纯名称），与 `LineupSelectionPanel.splitPetForm` 契约一致。
 */
object ProtocolPetCatalog {

    @Volatile
    private var cached: List<String> = emptyList()

    /** 名录是否已就绪（空 = 未加载；面板据此显示降级提示）。 */
    val isReady: Boolean
        get() = cached.isNotEmpty()

    fun set(names: List<String>) {
        if (names.isNotEmpty()) cached = names
    }

    val names: List<String>
        get() = cached
}
