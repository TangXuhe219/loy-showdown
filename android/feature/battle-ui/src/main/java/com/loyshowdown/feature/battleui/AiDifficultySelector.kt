package com.loyshowdown.feature.battleui

/**
 * AI 难度自适应选择器（P0-5 · 对齐 Flutter `local_ai_difficulty_selector.dart` +
 * `device_tier_mapping.dart` 两层语义）。
 *
 * 纯逻辑、无 Android 依赖（设备核数由调用方注入），可单元测试。
 *
 * ## 实际实现效果（2026-09-02，Android 落地映射）
 *
 * 参考端两层：
 * 1. **设备分级**（device_tier_mapping）：TFLite delegate（NNAPI/Metal）+ CPU 核数
 *    → free/standard/elite，弱机降档但绝不回退服务器。
 *    Android 无 TFLite delegate（Rust Core MCTS 纯 CPU 推理），故以 **CPU 逻辑核数**
 *    为唯一代理指标，阈值沿用参考端（4 / 8）：
 *    - 核数 < 4 → Free
 *    - 4 ≤ 核数 < 8 → Standard
 *    - 核数 ≥ 8 → Elite
 * 2. **胜率动态升降档**（local_ai_difficulty_selector）：最近 [sampleSize] 场对 AI
 *    （pvp_ai）胜率，< [downgradeThreshold]（55%）降一档；> [upgradeThreshold]（70%）
 *    升一档；样本 < [minSample]（5）保持设备基准；Elite 档不参与动态调整
 *    （对齐参考端 ADR §2.5：master 档算力开销大 + 顶级挑战性，不自动升降）。
 *
 * 输出档位字符串与 FFI `grade_config`（lib.rs）/ 服务端上报映射一致：
 * "Free" / "Standard" / "Elite"。
 */
object AiDifficultySelector {

    /** 采样窗口大小（最近 N 场对 AI 对局，对齐参考端 sampleSize=10）。 */
    const val SAMPLE_SIZE = 10

    /** 最小有效样本数：不足时保持设备基准档位（避免单场波动，对齐参考端 minSample=5）。 */
    const val MIN_SAMPLE = 5

    /** 降级阈值：胜率低于此值时降低一档（对齐参考端 0.55）。 */
    const val DOWNGRADE_THRESHOLD = 0.55

    /** 升级阈值：胜率高于此值时提高一档（对齐参考端 0.70）。 */
    const val UPGRADE_THRESHOLD = 0.70

    /** 设备分级阈值（对齐参考端 DeviceTierThresholds：standard 下限 4 / elite 下限 8）。 */
    const val MIN_CORES_STANDARD = 4
    const val MIN_CORES_ELITE = 8

    /** 依据设备 CPU 逻辑核数选择基准档位（Android 无 TFLite delegate → 核数为唯一代理）。
     *  与参考端 selectAiTierForDevice 的映射结论一致：弱机降档，但仅影响算力预算档。 */
    fun deviceBaseGrade(processorCount: Int): String = when {
        processorCount >= MIN_CORES_ELITE -> "Elite"
        processorCount >= MIN_CORES_STANDARD -> "Standard"
        else -> "Free"
    }

    /**
     * 依据设备基准档位与近期对 AI 胜率选择本局档位（对齐参考端 LocalAiDifficultySelector.selectConfig）。
     *
     * @param deviceGrade 设备基准档位（[deviceBaseGrade] 结果，或手动覆盖值）。
     * @param totalGames 采样窗口内对 AI 的总场数。
     * @param wins 采样窗口内胜场数。
     */
    fun selectGrade(deviceGrade: String, totalGames: Int, wins: Int): String {
        // Elite 档不参与动态调整（ADR §2.5：算力开销大 + 顶级挑战性）。
        if (deviceGrade == "Elite") return deviceGrade
        // 样本不足：首次对局 / 数据量少时保持设备基准档位。
        if (totalGames < MIN_SAMPLE) return deviceGrade
        val rate = if (totalGames <= 0) 0.0 else wins.toDouble() / totalGames
        return when {
            rate < DOWNGRADE_THRESHOLD -> downgrade(deviceGrade)
            rate > UPGRADE_THRESHOLD -> upgrade(deviceGrade)
            else -> deviceGrade
        }
    }

    /** 降一档（最低 Free；Elite 仅防御，调用前已排除 Elite）。 */
    private fun downgrade(current: String): String = when (current) {
        "Elite" -> "Standard"
        "Standard" -> "Free"
        else -> "Free"
    }

    /** 升一档（最高 Standard/Expert，不升 Elite——对齐参考端 master 不参与动态）。 */
    private fun upgrade(current: String): String = when (current) {
        "Free" -> "Standard"
        "Standard" -> "Standard"
        else -> current
    }
}
