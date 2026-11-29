package com.loyshowdown.app.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material3.FilterChip
import com.loyshowdown.core.ui.components.LoyFilterPill
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.app.R
import com.loyshowdown.app.viewmodel.SettingsViewModel
import com.loyshowdown.core.data.model.SkillGroupMode
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 设置二级页 · 战斗（B5 2026-10-28，审计 #11 修复方向 2）。
 *
 * - 接收对战挑战（DataStore + 服务端同步开关）。
 * - 技能选择分类（消费点 = TeamEdit / PetBuildEdit / DamageCalc 技能选择面板）。
 * capability：无平台依赖（全平台战斗偏好）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun SettingsBattleScreen(navController: NavController) {
    val viewModel: SettingsViewModel = hiltViewModel()
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()

    SettingsSubPageScaffold(title = stringResource(R.string.settings_group_battle), navController = navController) {
        SettingsSection(title = stringResource(R.string.settings_battle)) {
            // B5（2026-10-27 · 审计 #11）：「允许匹配 AI 对手」死开关已移除——Android
            // 匹配入队（OnlineBattleViewModel.enterMatchmaking 的 allow_ai）从不读此
            // 设置，文案承诺「仅匹配人类」不成立。若产品要回此设置，接线点 =
            // enterMatchmaking(allowAi)；DataStore 字段保留（旧值无害）。
            SettingsSwitchItem(
                icon = Icons.Default.NotificationsActive,
                title = stringResource(R.string.settings_accept_challenge),
                subtitle = if (uiState.acceptChallenge) {
                    stringResource(R.string.settings_challenge_on)
                } else {
                    stringResource(R.string.settings_challenge_off)
                },
                checked = uiState.acceptChallenge,
                onCheckedChange = viewModel::setAcceptChallenge,
            )
        }

        Spacer(Modifier.height(Tokens.Spacing.Xxl))

        // ── 技能选择分类方式（2026-10-04）：技能选择器分组维度，选项文案带分组示例
        //（用户拍板「两处都要」：设置页与浮层两处呈现都体现分组形态）。──
        SettingsSection(title = stringResource(R.string.settings_skill_group_mode)) {
            FlowRow(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                listOf(
                    SkillGroupMode.LEARN_METHOD to stringResource(R.string.settings_skill_group_mode_learn_method),
                    SkillGroupMode.CATEGORY to stringResource(R.string.settings_skill_group_mode_category),
                ).forEach { (mode, label) ->
                    LoyFilterPill(
                        text = label,
                        selected = uiState.skillGroupMode == mode,
                        onClick = { viewModel.setSkillGroupMode(mode) },
                    )
                }
            }
        }
    }
}
