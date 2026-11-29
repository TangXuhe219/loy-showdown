package com.loyshowdown.core.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillEffect
import com.loyshowdown.core.data.model.TermGlossary
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 技能详情浮窗（共享组件，2026-09-14 由 `TeamEditScreen.TeamSkillDetailOverlay` 抽出）。
 *
 * 对齐 Flutter `SkillDetailPopup`（页面顶部悬浮卡片）：
 * - 容器：由宿主页面叠加在内容之上（Box 顶部对齐 / Positioned top:0 语义），
 *   品牌色 30% 边框 + 阴影浮起，不改变底层布局
 * - 右上角关闭按钮（唯一关闭入口；关闭技能选择浮层时由调用方联动清除）
 * - 内容：技能图标 + 名称 / 属性·威力·分类行 / 结构化效果条目（skill_effects 表）/
 *   可变威力规则 / 描述（最多 3 行，对齐 Flutter maxDescriptionLines: 3）
 *
 * 描述走 [TermRichText] 解析 `<desc_id=N>名词</>` 标记：
 * - 命中术语表 → 主色 + 下划线可点，点击弹出解释弹窗
 * - 未命中 → 主色半透明弱化、不可点击；无标记时内部短路（等价纯文本）
 *
 * @param skill 展示的技能（详情条目按 [Skill.skillUid] 拉取）
 * @param onClose 关闭回调（宿主清除详情状态）
 * @param fetchSkillEffects 技能结构化效果加载（宿主注入，避免共享层直连数据源）
 * @param onTermTransmissionClick 术语弹窗内「跳转到传动模拟」动作；null = 不追加动作按钮
 *        （与 [TermTransmissionAction] 内部「仅传动术语渲染」判定共同决定按钮是否出现）。
 *        宿主负责在回调内完成「跳转前回写编辑态 + 构造带来源页参数的路由」。
 * @param modifier 宿主叠加定位（顶部对齐 + 水平内边距等）
 */
@Composable
fun SkillDetailOverlay(
    skill: Skill,
    onClose: () -> Unit,
    fetchSkillEffects: suspend (String) -> List<SkillEffect>,
    onTermTransmissionClick: (() -> Unit)? = null,
    /**
     * 可选「查看技能图鉴」入口（ADR-382：工具页搜索结果的两步交互——先看浮窗再进图鉴）。
     * null = 维持现有消费方（队伍编辑等）行为不变；文案由宿主传入 [openDexLabel]。
     */
    onOpenDex: (() -> Unit)? = null,
    openDexLabel: String = "",
    modifier: Modifier = Modifier,
) {
    var skillEffects by remember(skill.skillUid) {
        mutableStateOf<List<SkillEffect>>(emptyList())
    }
    LaunchedEffect(skill.skillUid) {
        skillEffects = fetchSkillEffects(skill.skillUid.orEmpty())
    }

    Surface(
        modifier = modifier
            .shadow(
                elevation = 8.dp,
                shape = RoundedCornerShape(Tokens.Radius.Md),
                clip = false,
            ),
        shape = RoundedCornerShape(Tokens.Radius.Md),
        color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, LoyThemeColors.Primary.copy(alpha = 0.3f)),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // 关闭按钮（右上角，唯一关闭入口）
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
            ) {
                IconButton(onClick = onClose, modifier = Modifier.size(24.dp)) {
                    Icon(
                        imageVector = Icons.Filled.Close,
                        contentDescription = "关闭",
                        tint = LoyThemeColors.TextSecondary,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
            // 头部：技能图标 + 名称
            Row(verticalAlignment = Alignment.CenterVertically) {
                SkillIcon(
                    pinyin = SkillAssetMap.getPinyin(skill.name),
                    skillName = skill.name,
                    type = skill.type,
                    size = 36.dp,
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = skill.name,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            // 属性 · 威力 · 分类行
            val zhType = Tokens.Type.zhNames[skill.type.lowercase()] ?: skill.type
            val powerText = when {
                skill.powerType == "variable" && skill.power > 0 -> "${skill.power}+"
                skill.power > 0 -> "${skill.power}"
                else -> "-"
            }
            val categoryZh = when (skill.category) {
                "physical" -> "物攻"
                "magical" -> "魔攻"
                "defense" -> "防御"
                else -> "状态"
            }
            // 属性图标 + 中文名（ui.md §3.3 属性展示铁律：禁止纯文字属性标签）
            Row(verticalAlignment = Alignment.CenterVertically) {
                TypeIcon(type = skill.type, zhName = zhType, size = 16.dp)
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = "属性：$zhType · 威力：$powerText · 分类：$categoryZh",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }
            // 机制标签（蓄力 / 迅捷 / 巧变 / 连击 / 打断；2026-09-21 新增）：
            // 数据字段驱动，与技能列表 / Web 端同标签集（codereview 10.9）
            SkillMechanicTags(skill = skill)
            // 结构化效果条目（effectLabel 加粗前缀 + effectText）
            skillEffects.forEach { effect ->
                Row {
                    Text(
                        text = effect.effectLabel.ifEmpty { "效果" },
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.TextPrimary,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = effect.effectText,
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
            }
            if (skill.powerDescription.isNotEmpty()) {
                Text(
                    text = skill.powerDescription,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
            // 「传动」术语弹窗内追加「跳转到传动模拟」按钮；onTermTransmissionClick
            // 为 null 时不追加（本页未接入传动跳转时的默认形态）。
            // 显式声明可空 @Composable 函数类型，供 TermRichText 的 termAction 槽位推断。
            val termActionSlot: (@Composable (TermGlossary) -> Unit)? =
                if (onTermTransmissionClick == null) {
                    null
                } else {
                    { term -> TermTransmissionAction(term = term, onClick = onTermTransmissionClick) }
                }
            // 技能描述（最多 3 行省略）：TermRichText 解析 `<desc_id=N>名词</>` 标记。
            if (skill.description.isNotEmpty()) {
                TermRichText(
                    text = skill.description,
                    // TermRichText 无独立 color 参数，颜色并入 style
                    style = MaterialTheme.typography.bodyMedium.copy(color = LoyThemeColors.TextPrimary),
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                    termAction = termActionSlot,
                )
            }
            // 「查看技能图鉴」入口（ADR-382；仅宿主显式提供时才出现）
            if (onOpenDex != null && openDexLabel.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.End,
                ) {
                    TextButton(onClick = onOpenDex) {
                        Text(
                            text = openDexLabel,
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = FontWeight.SemiBold,
                            color = LoyThemeColors.Primary,
                        )
                    }
                }
            }
        }
    }
}
