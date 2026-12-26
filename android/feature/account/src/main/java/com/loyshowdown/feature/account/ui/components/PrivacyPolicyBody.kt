package com.loyshowdown.feature.account.ui.components

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import com.loyshowdown.feature.account.R
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 法律文档区块（标题 + 正文）——用户协议与隐私政策共用的区块模型。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/L1-008（令牌化样式）
 */
data class LegalSection(val title: String, val body: String)

/**
 * 隐私政策**全部区块清单**（Android 政策文本的单一渲染源，L1-016）。
 *
 * - 节键 = `feature/account` res 的 `legal_privacy_policy_*`（zh/en 同键）；
 * - 2026-12-27 ADR-568：新增十二（对局总结与公开分享）/ 十三（对局决策数据、AI 建议补全
 *   与轻量反馈）两节对齐政策 v2；修订一（运营主体/邮箱）、七（政策变更）、二（四）（系统
 *   捕获提示说明）、八（联系邮箱）同步落于字符串资源；
 * - LegalDocumentScreen（文档页）与 PrivacyReconsentGate（重同意门）共用本清单，
 *   禁止任一处另抄一份节列表（会分叉，见 app 模块旧副本被合并覆盖的前车之鉴）。
 */
@Composable
fun privacyPolicySections(): List<LegalSection> = listOf(
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_1),
        stringResource(R.string.legal_privacy_policy_body_1),
    ),
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_2_1),
        stringResource(R.string.legal_privacy_policy_body_2_1),
    ),
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_2_2),
        stringResource(R.string.legal_privacy_policy_body_2_2),
    ),
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_2_3),
        stringResource(R.string.legal_privacy_policy_body_2_3),
    ),
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_2_4),
        stringResource(R.string.legal_privacy_policy_body_2_4),
    ),
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_2_5),
        stringResource(R.string.legal_privacy_policy_body_2_5),
    ),
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_2_6),
        stringResource(R.string.legal_privacy_policy_body_2_6),
    ),
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_2_7),
        stringResource(R.string.legal_privacy_policy_body_2_7),
    ),
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_2_8),
        stringResource(R.string.legal_privacy_policy_body_2_8),
    ),
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_3),
        stringResource(R.string.legal_privacy_policy_body_3),
    ),
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_4),
        stringResource(R.string.legal_privacy_policy_body_4),
    ),
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_5),
        stringResource(R.string.legal_privacy_policy_body_5),
    ),
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_6),
        stringResource(R.string.legal_privacy_policy_body_6),
    ),
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_7),
        stringResource(R.string.legal_privacy_policy_body_7),
    ),
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_8),
        stringResource(R.string.legal_privacy_policy_body_8),
    ),
    // ADR-089：云同步阵容训练贡献条款（opt-out 政策 + 设置页开关的明示）。
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_9),
        stringResource(R.string.legal_privacy_policy_body_9),
    ),
    // ADR-135：对手行为画像条款（训练对手/AI 改进用途 + 聚合受同一开关控制）。
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_10),
        stringResource(R.string.legal_privacy_policy_body_10),
    ),
    // 2026-10-18 Beta：对局账本 / 报错数据 / Android 推进顺序。
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_11),
        stringResource(R.string.legal_privacy_policy_body_11),
    ),
    // ADR-539 政策 v2 十二：对局总结与公开分享（web §11 同步；当前网页/桌面端提供）。
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_12),
        stringResource(R.string.legal_privacy_policy_body_12),
    ),
    // ADR-539 政策 v2 十三：对局决策数据、AI 建议补全与轻量反馈（web §12 同步）。
    LegalSection(
        stringResource(R.string.legal_privacy_policy_title_13),
        stringResource(R.string.legal_privacy_policy_body_13),
    ),
)

/**
 * 隐私政策版本行（生效日期 + 版本号）——政策 §七「本政策标注生效日期与版本」的落地，
 * 文档页与重同意门共用（web `/privacy` 页顶部同语义）。
 */
@Composable
fun PrivacyPolicyVersionLine(modifier: Modifier = Modifier) {
    Text(
        text = stringResource(
            R.string.legal_privacy_policy_version_line,
            com.loyshowdown.core.data.constants.PrivacyPolicy.EFFECTIVE_DATE,
            com.loyshowdown.core.data.constants.PrivacyPolicy.VERSION,
        ),
        fontSize = Tokens.Text.CaptionSize,
        color = LoyThemeColors.TextTertiary,
        modifier = modifier,
    )
}

/**
 * 隐私政策全文区块列表（标题 + 正文，逐节渲染）。
 *
 * LegalDocumentScreen（文档页）与 PrivacyReconsentGate（ADR-568 重同意门）共用，
 * 样式与文档页历史渲染一致（L1-016 单源）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/L-008（令牌化）
 */
@Composable
fun PrivacyPolicySectionList(modifier: Modifier = Modifier) {
    val sections = privacyPolicySections()
    Column(modifier = modifier) {
        sections.forEach { s ->
            Text(
                text = s.title,
                fontSize = Tokens.Text.TitleMediumSize,
                fontWeight = FontWeight.Medium,
                color = LoyThemeColors.TextPrimary,
                modifier = Modifier.padding(top = Tokens.Spacing.Lg, bottom = Tokens.Spacing.Xs),
            )
            Text(
                text = s.body,
                fontSize = Tokens.Text.BodySecondarySize,
                lineHeight = 20.sp,
                color = LoyThemeColors.TextSecondary,
            )
        }
    }
}
