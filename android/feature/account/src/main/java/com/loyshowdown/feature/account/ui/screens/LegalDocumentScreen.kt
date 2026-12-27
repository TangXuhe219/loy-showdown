package com.loyshowdown.feature.account.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavController
import com.loyshowdown.feature.account.R
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.account.ui.components.LegalSection
import com.loyshowdown.feature.account.ui.components.PrivacyPolicySectionList
import com.loyshowdown.feature.account.ui.components.PrivacyPolicyVersionLine

/**
 * 法律文档页（服务协议 / 隐私政策，migration035 法务同意留痕配套）。
 *
 * 纯文档查看（Compose 复用单页，按 [docType] 渲染不同正文）：
 * - 服务协议（用户协议）为合同性质，不提供同意/撤回开关（「同意」仅随注册勾选落时间戳）；
 * - 隐私政策为可撤回的个人信息处理同意，设置页「隐私设置 → 隐私政策」弹窗已提供同意/撤回，
 *   本页仅作文档查看入口（与 Web /privacy 文档页同语义）。
 *
 * 入口：
 * - 注册页《用户协议》《隐私政策》勾选链接（route legal/agreement、legal/privacy）
 * - 关于页「软件许可及服务协议」「隐私保护指引」（route legal/service、legal/privacy_guide，
 *   经 [title] 覆盖标题）
 *
 * 正文（2026-08-24 填充）：内容对齐 temp_references/docs/服务协议.md 与
 * 隐私政策_App版.md（草案 v0.1 / v0.4），运营主体/邮箱等占位字段待法务确认后替换。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L2-015~018（Kotlin/Compose）
 */
enum class LegalDocType { USER_AGREEMENT, PRIVACY_POLICY }

// 法律文档区块模型与隐私政策节清单已移至 ui/components/PrivacyPolicyBody.kt
// （ADR-568：文档页与重同意门共用同一渲染源，L1-016 单点）。

/**
 * 法律文档页。
 *
 * @param navController 返回上一页
 * @param docType 文档类型（服务协议 / 隐私政策）
 * @param title 标题覆盖（默认按 [docType] 取"用户协议"/"隐私政策"；
 *   关于页传"软件许可及服务协议"/"隐私保护指引"，与入口文案一致）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LegalDocumentScreen(
    navController: NavController,
    docType: LegalDocType,
    title: String? = null,
) {
    val defaultTitle = if (docType == LegalDocType.USER_AGREEMENT) {
        stringResource(R.string.legal_default_user_agreement_title)
    } else {
        stringResource(R.string.legal_default_privacy_policy_title)
    }
    val screenTitle = title ?: defaultTitle

    // 页面滚动状态（供公共「回到顶部」浮球 BackToTopFab 复用）
    val scrollState = rememberScrollState()

    val sections = if (docType == LegalDocType.USER_AGREEMENT) {
        listOf(
            LegalSection(
                stringResource(R.string.legal_user_agreement_title_1),
                stringResource(R.string.legal_user_agreement_body_1),
            ),
            LegalSection(
                stringResource(R.string.legal_user_agreement_title_2),
                stringResource(R.string.legal_user_agreement_body_2),
            ),
            LegalSection(
                stringResource(R.string.legal_user_agreement_title_3),
                stringResource(R.string.legal_user_agreement_body_3),
            ),
            LegalSection(
                stringResource(R.string.legal_user_agreement_title_4),
                stringResource(R.string.legal_user_agreement_body_4),
            ),
            LegalSection(
                stringResource(R.string.legal_user_agreement_title_5),
                stringResource(R.string.legal_user_agreement_body_5),
            ),
            LegalSection(
                stringResource(R.string.legal_user_agreement_title_6),
                stringResource(R.string.legal_user_agreement_body_6),
            ),
            LegalSection(
                stringResource(R.string.legal_user_agreement_title_7),
                stringResource(R.string.legal_user_agreement_body_7),
            ),
            LegalSection(
                stringResource(R.string.legal_user_agreement_title_8),
                stringResource(R.string.legal_user_agreement_body_8),
            ),
            LegalSection(
                stringResource(R.string.legal_user_agreement_title_9),
                stringResource(R.string.legal_user_agreement_body_9),
            ),
            LegalSection(
                stringResource(R.string.legal_user_agreement_title_10),
                stringResource(R.string.legal_user_agreement_body_10),
            ),
        )
    } else {
        // 隐私政策正文不再在此拼清单：改走共用 PrivacyPolicySectionList（ADR-568 单源渲染，
        // 与重同意门同一节清单；新增节只改 ui/components/PrivacyPolicyBody.kt + 字符串资源）。
        emptyList()
    }

    Scaffold(
        topBar = {
            HarmonyTopBar(
                title = { Text(screenTitle) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(scrollState = scrollState) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(scrollState)
                .padding(horizontal = Tokens.Spacing.Xxl),
        ) {
            if (docType == LegalDocType.USER_AGREEMENT) {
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
            } else {
                // 隐私政策：版本行（§七「标注生效日期与版本」）+ 共用全文（ADR-568 单源）。
                PrivacyPolicyVersionLine()
                PrivacyPolicySectionList()
            }
            Spacer(Modifier.height(Tokens.Spacing.Xxl))
        }
    }
}
