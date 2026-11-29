package com.loyshowdown.app.capture

import android.util.Log
import com.loyshowdown.app.overlay.EnemyPossibleConfig
import org.json.JSONObject
import uniffi.loy_showdown_ffi.rawIvFromEffective

/**
 * B4 双源事实折算（ADR-351 B4 双源仲裁批 · 2026-11-17）。
 *
 * ## 职责（单一：值域映射与归一，**不含任何优先级判断**）
 *
 * 把两路配置源折算成 `PanelInput` 的 `plazaConfig` / `beliefConfig` 事实，经
 * [PanelTruthExtras] 转递到装配点；「广场优先、反解收窄后接管、矛盾不出错值」的
 * 仲裁在 Rust `panel_truth::arbitrate_config` 单点（L1-016），本对象零仲裁。
 *
 * - **广场源**：[EnemyPossibleConfig]（`EnemyConfigMatcher` 服务端广场匹配）。
 *   ivs 值域**实核为 0-60 内部计算值**（`PetForm.TeamSlot.ivHp` 契约注明
 *   「个体值（0-60，内部计算值）」；老数据回退路径 `deriveIvValues` 产 0/60 两档、
 *   e2e 样本含 31/30/20——**均非原始档 0~10**），故每维须先经 damage-core
 *   `raw_iv_from_effective`（FFI 直转，stage=5）映射回原始档 {0,7,8,9,10}
 *   （ADR-327 + 2026-11-17 用户裁定）；**域外（31/25 等连续值）⇒ 该维按未解出（0）
 *   丢弃留痕**，禁止就近取整（L1-019）。性格名归一为规范短名（广场存量两形态：
 *   短名「固执」/ 全串「固执 物攻+ 魔攻-」——取首段反查性格表，查无 ⇒ null 不猜）。
 * - **反解源**：FFI `enemy_belief_summary` 的 `configs`（natures = ±stat key 对
 *   〔snake_case〕+ 逐维公式档区间〔stat_reverse 恒钉 5 星 = 原始×6〕）→ ±对反查
 *   性格表得中文短名（snake→camel 归一后查表）；区间上下界各经映射，**某界映射
 *   None ⇒ 该维区间整体置 null（无信息）**。
 *
 * ## 可测性
 *
 * FFI 依赖（iv 映射 / 性格表）全部以函数参数注入，默认实现走 FFI（真源直转，
 * 不本地复制规则，L1-018）；JVM 单测注入纯 lambda 即可离线跑。
 *
 * ✅ 符合 L1-003（装配层，非 UI）、L1-016（仲裁单点在 Rust）、L1-018（映射规则
 *    damage-core 真源）、L1-019（域外丢弃留痕，禁止近似）。
 */
internal object PanelConfigFacts {

    private const val TAG = "LoyPanelCfg"

    /** stat_reverse 5 星 PVP 口径（公式个体 = 原始 × 6）。 */
    private const val STAGE_PVP = 5

    /** 信念配置的六维键序（FFI `belief_configs_json` KEYS 同序 → PlazaConfigIn.ivs 同序）。 */
    private val BELIEF_IV_KEYS =
        listOf("hp", "attack", "magic_attack", "defense", "magic_defense", "speed")

    // ── FFI 默认实现（真源直转；失败兜底 = null ⇒ 上层按未解出/无信息处理）──

    /** 公式档 → 原始档（damage-core `raw_iv_from_effective` 直转；域外/FFI 失败 ⇒ null）。 */
    private fun ffiRawIv(effective: Int): Int? = runCatching {
        rawIvFromEffective(effective, STAGE_PVP)
    }.onFailure {
        Log.w(TAG, "rawIvFromEffective 调用失败（旧 .so 缺符号?）: ${it.javaClass.simpleName}: ${it.message}")
    }.getOrNull()

    /** 性格名（短名/全串）→ 规范短名（性格表 FFI 派生表反查；查无 ⇒ null 不猜）。 */
    private fun ffiNatureShortName(raw: String): String? = runCatching {
        val short = raw.trim().substringBefore(' ')
        val id = com.loyshowdown.core.data.model.natureNameToId[short] ?: return null
        com.loyshowdown.core.data.model.natureIdToName[id]
    }.onFailure {
        Log.w(TAG, "性格表查询失败（nature=$raw）: ${it.javaClass.simpleName}: ${it.message}")
    }.getOrNull()

    /** ±stat key 对（increased/decreased，snake 或 camel）→ 规范短名（查无 ⇒ null）。 */
    private fun ffiNatureNameOfModifier(increased: String?, decreased: String?): String? =
        runCatching {
            val inc = increased?.let(::camelStatKey) ?: return@runCatching null
            val dec = decreased?.let(::camelStatKey) ?: return@runCatching null
            com.loyshowdown.core.data.model.natureModifierToName[inc to dec]
        }.onFailure {
            Log.w(TAG, "性格表 ±对反查失败: ${it.javaClass.simpleName}: ${it.message}")
        }.getOrNull()

    /** snake_case stat key → camelCase（`magic_attack` → `magicAttack`；已是 camel 则原样）。 */
    private fun camelStatKey(key: String): String =
        key.split('_').mapIndexed { i, part -> if (i == 0) part else part.replaceFirstChar { it.uppercase() } }
            .joinToString("")

    // ── 广场源折算 ──────────────────────────────────────────────────────────

    /**
     * 广场候选列表 → 每槽事实（`petIndex` 0 基 → 协议槽 1 基）。
     * 取档口径与旧 HUD 渲染一致：每 `petIndex` 一档（匹配器已按 sample_count 降序取
     * top1），不在此重排。
     */
    fun plazaRowsFrom(
        possible: List<EnemyPossibleConfig>,
        mapIv: (Int) -> Int? = ::ffiRawIv,
        natureShort: (String) -> String? = ::ffiNatureShortName,
    ): List<PanelTruthExtras.PlazaConfigIn> = possible.map { cfg ->
        PanelTruthExtras.PlazaConfigIn(
            slot = cfg.petIndex + 1,
            natureName = cfg.natureName.takeIf { it.isNotBlank() }?.let(natureShort),
            ivs = (0..5).map { i ->
                val v = cfg.ivs.getOrElse(i) { 0 }
                if (v > 0) mapIv(v) ?: 0 else 0 // 域外/未解出 ⇒ 0（该维不猜）
            },
        )
    }

    // ── 反解源折算 ──────────────────────────────────────────────────────────

    /**
     * `enemy_belief_summary` JSON → 该槽信念配置面（`configs` 缺席/无信念/损坏 ⇒ null）。
     *
     * @param petSlot 引擎敌方槽（0 基，与 FFI `pet_slot` 同基）
     */
    fun beliefFrom(
        summaryJson: String,
        petSlot: Int,
        mapIv: (Int) -> Int? = ::ffiRawIv,
        natureNameOf: (String?, String?) -> String? = ::ffiNatureNameOfModifier,
    ): PanelTruthExtras.BeliefConfigIn? {
        if (summaryJson.isBlank()) return null
        return runCatching {
            val configs = JSONObject(summaryJson).optJSONObject("configs") ?: return null
            // 性格候选：±stat key 对 → 规范短名（查无的条目跳过；去重保序）。
            val natures = buildList {
                val arr = configs.optJSONArray("natures") ?: return@buildList
                for (i in 0 until arr.length()) {
                    val row = arr.optJSONObject(i) ?: continue
                    natureNameOf(row.optString("increased").nullIfBlank(), row.optString("decreased").nullIfBlank())
                        ?.let { if (it !in this) add(it) }
                }
            }
            // 逐维区间：公式档上下界各映射；某界域外 ⇒ 该维整体 null（无信息，不猜）。
            val rangesObj = configs.optJSONObject("iv_ranges")
            val ivRanges = BELIEF_IV_KEYS.map { key ->
                val pair = rangesObj?.optJSONArray(key) ?: return@map null to null
                val lo = pair.opt(0) as? Int ?: return@map null to null
                val hi = pair.opt(1) as? Int ?: return@map null to null
                val mappedLo = mapIv(lo) ?: return@map null to null
                val mappedHi = mapIv(hi) ?: return@map null to null
                mappedLo to mappedHi
            }
            PanelTruthExtras.BeliefConfigIn(
                slot = petSlot + 1,
                natureNames = natures,
                ivRanges = ivRanges,
            )
        }.getOrNull()
    }

    private fun String.nullIfBlank(): String? = takeIf { it.isNotBlank() }
}
