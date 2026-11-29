package com.loyshowdown.feature.team.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 详情「标签-值」行（两端对齐：次级色标签 + 主文字色值）。
 *
 * 收敛说明（ADR-072 P2b）：此前 PetBuildDetailScreen（InfoRow）与
 * PlazaPetBuildDetailScreen（改名拷贝 InfoRow2）各持一份逐字相同实现
 * （违反 L2-011），现收编为模块内单一实现。PetDetailScreen 另有一个
 * **不同实现**的同名私有 InfoRow，不在本次收敛范围（登记待后续判断）。
 */
@Composable
fun InfoRow(label: String, value: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Chip),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextSecondary,
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.Medium,
            color = LoyThemeColors.TextPrimary,
        )
    }
}
