package com.loyshowdown.app.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.loyshowdown.app.viewmodel.PrivacyReconsentViewModel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
// 字符串键 privacy_reconsent_* / legal_privacy_policy_* 定义于 feature/account（政策文本
// 单一真相源）；nonTransitiveRClass 下 app 的 R 不含库资源，须引用库模块 R。
import com.loyshowdown.feature.account.R
import com.loyshowdown.feature.account.ui.components.PrivacyPolicySectionList
import com.loyshowdown.feature.account.ui.components.PrivacyPolicyVersionLine

/**
 * 隐私政策重同意门（ADR-568 · Android 原生全屏门；欠账 B91 的 v2 全文重同意部分）。
 *
 * 展示条件：账号已同意 且 服务端版本落后（判定在 [PrivacyReconsentViewModel]，
 * 账号级——网页/桌面同意过则此处不弹，反之亦然；换设备只弹一次）。
 *
 * 内容：**完整政策全文**（[PrivacyPolicySectionList]，与文档页同一渲染源，不给摘要——
 * 用户口径「先展示完整正文」）+ 生效日期/版本行 + 同意 / 撤回两个出口。
 *
 * 落位 app 模块（与 LoyShowdownApp 挂载点同模块；字符串键 `privacy_reconsent_*` 定义于
 * feature/account 并经资源合并进 app R——政策文本单一真相源仍在 feature/account）。
 *
 * 与 Web 门的显式差异：无「功能引导」第二步（Android 无对局总结/补全/上传总开关功能，
 * 弹引导即宣称未实现功能，L1-019；差异登记 ADR-568）。
 *
 * 交互：点外部/返回键不关闭（必须明确选择，对齐 PIPL 单独同意与 Web 门口径）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/L-008（令牌化）、L1-014（状态在 VM）、L2-018（复用共用正文组件）
 */
@Composable
fun PrivacyReconsentGate() {
    val viewModel: PrivacyReconsentViewModel = hiltViewModel()
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    if (!state.visible) return

    val title = stringResource(R.string.privacy_reconsent_title)
    val desc = stringResource(R.string.privacy_reconsent_desc)
    val agreeLabel = stringResource(R.string.privacy_reconsent_agree)
    val withdrawLabel = stringResource(R.string.privacy_reconsent_withdraw)
    val errorLabel = stringResource(R.string.privacy_reconsent_error)

    Dialog(
        onDismissRequest = { /* 必须明确选择，禁止点外部关闭 */ },
        properties = DialogProperties(
            dismissOnBackPress = false,
            dismissOnClickOutside = false,
            usePlatformDefaultWidth = false,
        ),
    ) {
        // 对齐 HarmonyOS 对话框最大宽 400dp（ui.md 设计规范）。
        Surface(
            shape = RoundedCornerShape(Tokens.Radius.Lg),
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = Tokens.Card.Elevation,
            modifier = Modifier
                .widthIn(max = 400.dp)
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Xxl, vertical = Tokens.Spacing.Xl),
        ) {
            Column(modifier = Modifier.padding(Tokens.Spacing.Xxl)) {
                Text(
                    text = title,
                    fontSize = Tokens.Text.TitleLargeSize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                PrivacyPolicyVersionLine()
                Spacer(Modifier.height(Tokens.Spacing.Md))
                Text(
                    text = desc,
                    fontSize = Tokens.Text.BodySecondarySize,
                    color = LoyThemeColors.TextSecondary,
                    lineHeight = 21.sp,
                )
                Spacer(Modifier.height(Tokens.Spacing.Md))

                // 完整正文（与文档页共用单源渲染；限高可滚动，按钮常驻可见）。
                Column(
                    modifier = Modifier
                        .heightIn(max = 420.dp)
                        .verticalScroll(rememberScrollState()),
                ) {
                    PrivacyPolicySectionList()
                }

                if (state.error) {
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    Text(
                        text = errorLabel,
                        fontSize = Tokens.Text.CaptionSize,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                Spacer(Modifier.height(Tokens.Spacing.Lg))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm, Alignment.End),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    OutlinedButton(
                        onClick = { viewModel.withdraw() },
                        enabled = !state.busy,
                    ) {
                        Text(withdrawLabel, fontSize = Tokens.Text.BodySmallSize)
                    }
                    Button(
                        onClick = { viewModel.agree() },
                        enabled = !state.busy,
                    ) {
                        Text(
                            agreeLabel,
                            fontSize = Tokens.Text.BodySmallSize,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }
    }
}
