package com.loyshowdown.core.ui.components

// ═════════════════════════════════════════════════════════════════════
//  个体值选择器（IvSelector）— 对齐 Flutter lib/widgets/iv_selector.dart
//
//  实际实现效果：
//  - 6 项属性（HP/物攻/魔攻/物防/魔防/速度）× 4 档用户视角值（7/8/9/10），
//    内部存储 ×6（0/42/48/54/60），换算统一走 GameConstants.ivToStored /
//    ivToUserView（单一真相源，L2-011）；
//  - 同时最多选中 3 项（GameConstants.IV_MAX_SELECTED），已选项再点击可取消；
//  - 数据源约定对齐 SkillConfigSheet 的 ivs: Map<String, Int>：
//    键为 "hp"/"attack"/"magicAttack"/"defense"/"magicDefense"/"speed"，
//    值为引擎内部存储值（×6）；
//  - 纯展示组件：状态由父组件持有，点击通过 [onIvChange] 回调通知父组件
//    （每次回调携带内部存储值）；
//  - 超上限拦截为组件内 UI 局部状态（行内错误提示），不引入业务状态。
//
//  ✅ 符合 L1-003（纯渲染）、L1-007（令牌化）、L2-011（复用 GameConstants）
// ═════════════════════════════════════════════════════════════════════

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.constants.GameConstants
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/** 个体值 6 项属性键（与 SkillConfigSheet ivs Map 键约定一致；公开供调用方构造 ivs Map / 回调映射）。 */
val IV_STAT_KEYS = listOf("hp", "attack", "magicAttack", "defense", "magicDefense", "speed")

/** 个体值 6 项属性标签（对齐 Flutter IvSelector 默认 labels）。 */
private val IV_STAT_LABELS = listOf("HP", "物攻", "魔攻", "物防", "魔防", "速度")

/** 超过上限时的行内错误提示文案。 */
private const val IV_LIMIT_ERROR_TEXT = "个体值最多只能同时选中 3 项"

/**
 * 个体值选择器（对齐 Flutter lib/widgets/iv_selector.dart）。
 *
 * 6 项属性 × 4 档（7/8/9/10），同时最多选中 3 项，已选项再点击可取消。
 * 输入输出均为引擎内部存储值（用户视角 ×6：0/42/48/54/60），
 * 档位换算由 [GameConstants] 统一处理。
 *
 * 典型用法（与 SkillConfigSheet ivs 约定一致）：
 * ```kotlin
 * IvSelector(
 *     ivs = ivs,
 *     onIvChange = { key, value -> viewModel.onIvChange(key, value) },
 * )
 * ```
 *
 * @param ivs 6 项属性的内部存储值（键：hp/attack/magicAttack/defense/magicDefense/speed）。
 * @param onIvChange 档位变更回调（携带属性键 + 内部存储值，未选为 0）。
 */
@Composable
fun IvSelector(
    ivs: Map<String, Int>,
    onIvChange: (String, Int) -> Unit,
    modifier: Modifier = Modifier,
    compact: Boolean = false,
    labels: List<String>? = null,
) {
    val selectedCount = ivs.values.count { it > 0 }
    // 标签可由调用方注入（compact 模式传入本地化资源文案；null = 默认中文标签）。
    val statLabels = labels ?: IV_STAT_LABELS

    // 超上限拦截提示：仅组件内 UI 局部状态，点击被拒时展示，下次有效操作清除。
    var showLimitError by remember { mutableStateOf(false) }

    // 档位点击公共逻辑（标准 / compact 两模式共用，语义一致）：
    // 点击已选中档位 → 取消；从 0 新增且已达上限 → 行内拦截提示；否则写入存储值。
    fun tapOption(key: String, v: Int) {
        val stored = ivs[key] ?: 0
        val userView = GameConstants.ivToUserView(stored)
        if (userView == v && stored > 0) {
            showLimitError = false
            onIvChange(key, 0)
            return
        }
        if (stored <= 0 && selectedCount >= GameConstants.IV_MAX_SELECTED) {
            showLimitError = true
            return
        }
        showLimitError = false
        onIvChange(key, GameConstants.ivToStored(v))
    }

    Column(modifier = modifier) {
        if (compact) {
            // compact（B25 · ADR-238）：无大标题/提示行（调用方自带分区语境），
            // 每维标签上置 + 档位 chips 均分整行宽度——左标签行布局（48dp 标签 + 4 chips）
            // 在 ≈158dp 半宽列内必然溢出，不能用于伤害计算器等半宽分区。
            if (showLimitError) {
                Text(
                    text = IV_LIMIT_ERROR_TEXT,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.Error,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
            }
            IV_STAT_KEYS.forEachIndexed { i, key ->
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = Tokens.Spacing.Xs),
                ) {
                    Text(
                        text = statLabels[i],
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Chip))
                    Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                        GameConstants.IV_USER_OPTIONS.forEach { v ->
                            IvOptionChip(
                                value = v,
                                selected = GameConstants.ivToUserView(ivs[key] ?: 0) == v,
                                onClick = { tapOption(key, v) },
                                modifier = Modifier.weight(1f),
                                fillHeightPadding = true,
                            )
                        }
                    }
                }
            }
            return@Column
        }

        Text(
            text = "个体值（已选 $selectedCount / ${GameConstants.IV_MAX_SELECTED}）",
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = "点击选择数值，已选项再点击可取消。最多同时选 3 项。",
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
        )
        if (showLimitError) {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = IV_LIMIT_ERROR_TEXT,
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.Error,
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))

        IV_STAT_KEYS.forEachIndexed { i, key ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = Tokens.Spacing.Xs),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = IV_STAT_LABELS[i],
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.width(48.dp),
                )
                Row {
                    GameConstants.IV_USER_OPTIONS.forEach { v ->
                        IvOptionChip(
                            value = v,
                            selected = GameConstants.ivToUserView(ivs[key] ?: 0) == v,
                            onClick = { tapOption(key, v) },
                        )
                    }
                }

            }
        }
    }
}

/**
 * 单个 IV 档位 chip。
 *
 * 选中态：主色 12% 淡底 + 主色边框 + 主色加粗文字（对齐 TypeChip 3 色约束）；
 * 未选中态：无底色 + 分隔线边框。圆角取 Tokens.Radius.Md（对齐 Flutter 8dp）。
 *
 * @param modifier chip 外部修饰符（compact 模式传 `Modifier.weight(1f)` 均分行宽，
 *   需在 RowScope 调用点传入；默认无 = 内容自适应宽，标准模式行为不变）。
 * @param fillHeightPadding true = 加高内边距（Sm，compact 触控更稳）；默认 Xs 与既有行为一致。
 */
@Composable
private fun IvOptionChip(
    value: Int,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    fillHeightPadding: Boolean = false,
) {
    Surface(
        modifier = modifier.clickable(onClick = onClick),
        shape = RoundedCornerShape(Tokens.Radius.Md),
        color = if (selected) LoyThemeColors.PrimarySoft else MaterialTheme.colorScheme.surface,
        border = BorderStroke(
            width = 1.dp,
            color = if (selected) LoyThemeColors.Primary else LoyThemeColors.Divider,
        ),
    ) {
        Text(
            text = "$value",
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
            color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(
                horizontal = Tokens.Spacing.Sm,
                vertical = if (fillHeightPadding) Tokens.Spacing.Sm else Tokens.Spacing.Xs,
            ),
        )
    }
}
