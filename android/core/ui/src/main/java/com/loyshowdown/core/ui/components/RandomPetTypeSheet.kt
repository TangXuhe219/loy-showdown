package com.loyshowdown.core.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 随机精灵「指定属性」选择面板（二级弹层）。
 *
 * 大师以下对局可选择随机精灵位（不绑定具体精灵，每局由游戏随机抽取）；
 * 真实游戏允许为随机精灵**指定属性**（阵容码 baseConfId=10000+unit_type 编码验证）。
 *
 * 交互（2026-08-24 用户确认「二级面板 chips」方案）：
 * 选精灵面板点「随机精灵」→ 弹出本面板（18 系属性 chips + 「不指定属性」）→ 点「确定」入槽。
 *
 * 数据契约：randomType 为属性英文枚举名（Tokens.Type.allNames / gameUnitTypeToElementName 键，
 * 与阵容码 unit_type 编解码、槽位渲染 TypeIcon 叠加全链路 round-trip）；null = 不指定属性（纯随机）。
 *
 * @param onDismiss 取消/下滑关闭
 * @param onConfirm 确认回调（randomType：选中属性英文名；null = 不指定属性）
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun RandomPetTypeSheet(
    onDismiss: () -> Unit,
    onConfirm: (randomType: String?) -> Unit,
) {
    // 默认「不指定属性」（纯随机），与当前槽位默认语义一致
    var selected by remember { mutableStateOf<String?>(null) }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        shape = RoundedCornerShape(topStart = Tokens.Radius.Xl, topEnd = Tokens.Radius.Xl),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Md)
                .padding(bottom = Tokens.Spacing.Md),
        ) {
            Text(
                text = "随机精灵 · 指定属性",
                fontWeight = FontWeight.Bold,
                fontSize = Tokens.Text.TitleLargeSize,
                modifier = Modifier.padding(bottom = Tokens.Spacing.Xs),
            )
            Text(
                text = "大师以下可携带，每局由系统随机抽取；可不指定属性（纯随机）",
                fontSize = Tokens.Text.CaptionSize,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
                modifier = Modifier.padding(bottom = Tokens.Spacing.Md),
            )

            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                // 「不指定属性」：纯随机位（阵容码 unit_type=0 哨兵语义）
                RandomTypeChip(
                    label = "不指定属性",
                    selected = selected == null,
                ) { selected = null }

                // 18 系属性（与 gameUnitTypeToElementName 键一致，全部可指定）
                Tokens.Type.allNames.forEach { type ->
                    RandomTypeChip(
                        label = Tokens.Type.zhNames[type] ?: type,
                        selected = selected == type,
                        type = type,
                    ) { selected = type }
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Md))
            Button(
                onClick = { onConfirm(selected) },
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            ) {
                Text("确定")
            }
        }
    }
}

/**
 * 随机精灵属性选择 chip（与 SkillConfigSheet.BloodlineChip 同构：图标 + 文字，
 * 选中态主色淡底 + 主色边框 + 主色文字）。
 *
 * @param label 显示文案（「不指定属性」或属性中文名）
 * @param selected 是否选中
 * @param type 属性英文枚举名（null = 无属性图标，用于「不指定属性」）
 * @param onClick 点击回调
 */
@Composable
private fun RandomTypeChip(
    label: String,
    selected: Boolean,
    type: String? = null,
    onClick: () -> Unit,
) {
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Chip),
        color = if (selected) LoyThemeColors.PrimarySoft else MaterialTheme.colorScheme.surface,
        border = BorderStroke(
            width = 1.dp,
            color = if (selected) LoyThemeColors.Primary else LoyThemeColors.Divider,
        ),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (type != null) {
                TypeIcon(
                    type = type,
                    zhName = Tokens.Type.zhNames[type.lowercase()] ?: label,
                    size = 16.dp,
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
            }
            Text(
                text = label,
                style = MaterialTheme.typography.bodySmall,
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
            )
        }
    }
}
