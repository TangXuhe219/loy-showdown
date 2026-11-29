package com.loyshowdown.core.data.service

import uniffi.loy_showdown_ffi.normalizeTradToSimp

/**
 * 名字比对用的繁→简归一化（薄包装，2026-09-17）。
 *
 * # 为什么需要
 * OCR 名字来源帧/区域/字体不同（如悬浮助手「首发帧玩家名」vs「结算帧胜利方名」、
 * 横幅精灵名 vs 首发阵容映射），同一名字可能一侧出简体、一侧出繁体（实测：
 * 「無敵戰神DQ」被识别为「無神DQ」/「无敌战神DQ」），**精确比对会静默判为 draw 或匹配失败**。
 *
 * # 单一真相源
 * 映射表与折叠规则只在 Rust Core 实现（`core/battle-ai/src/text_normalize.rs`），
 * 经 UniFFI [normalizeTradToSimp] 下发（L1-016 / L1-018：禁止各端自造映射，禁止内联繁体→简体表）。
 * 本对象**只做调用 + 原生库不可用时的兜底**，不含任何映射数据。
 *
 * # 口径（与调用方约定）
 * - 只做**繁→简单字**折叠，**幂等**：已简体文本原样返回；
 * - **比对双方必须同时折叠**（一侧折叠、一侧不折叠等于不折叠）；
 * - 空白 / 标点 / 大小写 / 编辑距离等其余口径属调用方（由各比对点自己处理）；
 * - **禁止写回展示字段**：折叠仅用于比较，展示原文（浮窗昵称、历史记录）不得被覆盖。
 *
 * # 兜底
 * 原生库未加载（JVM 单测、`.so` 缺失/加载失败）时折叠**退化为原样返回**，不抛异常、不阻断
 * 识别主链路；`LinkageError` 一次性降级后不再重试（避免每帧比对反复触发类加载失败）。
 * 参照既有先例 `PetDetailViewModel` 对旧 `.so` 的 `UnsatisfiedLinkError` 容错。
 *
 * ✅ 符合 L1-012（跨语言边界收敛至 core:data）、L1-016（单一实现）、L1-018（规则数值单一真相源）、
 *    L2-010/L2-011（在线/离线双路径复用同一实现）、F4（工具=结构化输出）
 */
object NameNormalizer {

    /** 原生库是否已确认不可用（一次性降级，避免反复触发类加载失败）。 */
    @Volatile
    private var nativeUnavailable = false

    /**
     * 繁→简折叠（幂等；原生库不可用时原样返回）。
     *
     * @param text 待折叠文本（OCR 名字 / 候选名 / 展示名均可）
     * @return 折叠后文本；[text] 为空或原生库不可用时返回原值
     */
    fun tradToSimp(text: String): String {
        if (text.isEmpty() || nativeUnavailable) return text
        return try {
            normalizeTradToSimp(text)
        } catch (e: LinkageError) {
            nativeUnavailable = true
            text
        }
    }
}
