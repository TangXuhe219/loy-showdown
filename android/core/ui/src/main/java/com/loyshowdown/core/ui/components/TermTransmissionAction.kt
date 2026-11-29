package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.TermGlossary
import com.loyshowdown.core.ui.theme.LoyThemeColors

/**
 * 「传动」术语的 official_desc_id —— 判定术语弹窗是否显示「跳转到传动模拟」按钮的**唯一依据**。
 *
 * 对齐 Web `TermTransmissionAction.tsx` 的 `TRANSMISSION_TERM_DESC_ID = 1033`：技能 / 精灵
 * 描述里的可点击名词标记 100% 使用 `<desc_id=N>` 形态，故按 [TermGlossary.officialDescId]
 * 判定（不看 uid，避免各端 uid 口径分叉）。
 */
const val TRANSMISSION_TERM_DESC_ID: Long = 1033L

/**
 * 术语弹窗标题行右侧的「传动」跳转按钮（2026-09-14 新增）。
 *
 * 由 [TermRichText] 的 `termAction` 槽位注入：术语弹窗标题行右侧渲染，仅当该术语是
 * 「传动」（[TermGlossary.officialDescId] == [TRANSMISSION_TERM_DESC_ID]）时显示；
 * 其他术语返回空（不发射任何内容），因此调用方可无条件传入本组件。
 *
 * 实际实现效果：
 * - 视觉对齐 Web `term_transmission_jump`：28dp 圆形、1dp 描边、surface 底、primary 前景、
 *   右向箭头图标（15dp）；
 * - 点击触发 [onClick]（由调用方决定导航目标与是否先回写编辑态，本组件不感知路由）；
 * - 无跳动 / 无涟漪以外的动效。
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）、L2-014（行为注释）
 *
 * @param term 当前弹窗术语（据此判定是否显示按钮）
 * @param onClick 点击回调（调用方负责 `navController.navigate(...)` 与编辑态回写）
 */
@Composable
fun TermTransmissionAction(
    term: TermGlossary,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    // 仅「传动」术语显示按钮；其余术语不渲染（对齐 Web 同一判定）。
    if (term.officialDescId != TRANSMISSION_TERM_DESC_ID) return

    Box(
        modifier = modifier
            .size(28.dp)
            .clip(CircleShape)
            .background(LoyThemeColors.Surface)
            .border(1.dp, LoyThemeColors.Divider, CircleShape)
            .clickable(onClick = onClick)
            .semantics { testTag = "term_transmission_jump" },
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            imageVector = Icons.AutoMirrored.Filled.ArrowForward,
            contentDescription = "跳转到传动模拟",
            tint = LoyThemeColors.Primary,
            modifier = Modifier.size(15.dp),
        )
    }
}
