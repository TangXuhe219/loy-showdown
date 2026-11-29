package com.loyshowdown.feature.aiassistant.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.compose.foundation.layout.PaddingValues
import com.loyshowdown.core.data.repository.AiAssistantRepository
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.components.LoyCardVariant
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.aiassistant.R
import com.loyshowdown.feature.aiassistant.viewmodel.AiModelProfilesViewModel

/**
 * 模型档案管理页（ADR-045 AD-7 对齐批 2026-10-24 · 欠账 B2）。
 *
 * 实际实现效果：档案卡片列表（名称/协议·模型/接口/Key 掩码/思考档/默认徽标）+
 * 新建/编辑表单弹层（连通性自检按钮原样呈现 reason 封闭集）+ 删除确认。
 * key 留空 = 保留原 Key；is_default 只置不取消（已默认的档案不显示开关）。
 * ✅ 符合 L1-003（UI 只渲染）、L1-007（令牌化）、L2-016 服务经 ViewModel 收敛
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AiModelProfilesScreen(
    navController: androidx.navigation.NavController,
    viewModel: AiModelProfilesViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsState()

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.ai_profiles_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.Outlined.ArrowBack, contentDescription = null)
                    }
                },
                actions = {
                    IconButton(onClick = viewModel::openCreate) {
                        Icon(Icons.Outlined.Add, contentDescription = stringResource(R.string.ai_profile_new))
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        if (uiState.profiles.isEmpty() && !uiState.loading) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = stringResource(R.string.ai_profile_empty),
                    color = LoyThemeColors.TextSecondary,
                )
            }
        } else {
            LazyColumn(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(Tokens.Spacing.Lg),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
            ) {
                items(uiState.profiles, key = { it.id }) { profile ->
                    ProfileCard(
                        profile = profile,
                        onEdit = { viewModel.openEdit(profile) },
                        onDelete = { viewModel.requestDelete(profile) },
                    )
                }
            }
        }
    }

    uiState.form?.let { form ->
        ProfileFormDialog(
            form = form,
            supportsThinking = viewModel::supportsThinking,
            onTransform = viewModel::updateForm,
            onTest = viewModel::testConnectivity,
            onSave = viewModel::save,
            onDismiss = viewModel::dismissForm,
        )
    }

    uiState.deleteTarget?.let { target ->
        AlertDialog(
            onDismissRequest = viewModel::dismissDelete,
            title = { Text(stringResource(R.string.ai_delete)) },
            text = {
                Text(stringResource(R.string.ai_profile_delete_confirm, target.name))
            },
            confirmButton = {
                TextButton(onClick = viewModel::confirmDelete) {
                    Text(stringResource(R.string.ai_confirm))
                }
            },
            dismissButton = {
                TextButton(onClick = viewModel::dismissDelete) {
                    Text(stringResource(R.string.ai_cancel))
                }
            },
        )
    }
}

@Composable
private fun ProfileCard(
    profile: AiAssistantRepository.ModelProfile,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
) {
    // 卡壳收编（B54 W2）：裸 M3 Card → LoyCard(Elevated)
    LoyCard(
        variant = LoyCardVariant.Elevated,
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        contentPadding = PaddingValues(Tokens.Spacing.Lg),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = profile.name,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    if (profile.isDefault) {
                        Spacer(Modifier.padding(Tokens.Spacing.Xs))
                        Text(
                            text = stringResource(R.string.ai_profile_default_badge),
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.Accent,
                        )
                    }
                }
                Text(
                    text = "${profile.protocol} · ${profile.model}",
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
                profile.endpoint?.takeIf { it.isNotBlank() }?.let {
                    Text(
                        text = it,
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextTertiary,
                        maxLines = 1,
                    )
                }
                profile.keyMasked?.let {
                    Text(
                        text = stringResource(R.string.ai_profile_masked_key, it),
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
                profile.thinkingLevel?.let {
                    Text(
                        text = stringResource(R.string.ai_profile_thinking) + ": " + it,
                        style = MaterialTheme.typography.bodySmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
            }
            IconButton(onClick = onEdit) {
                Icon(Icons.Outlined.Edit, contentDescription = stringResource(R.string.ai_profile_edit))
            }
            IconButton(onClick = onDelete) {
                Icon(
                    Icons.Outlined.Delete,
                    contentDescription = stringResource(R.string.ai_delete),
                    tint = LoyThemeColors.Error,
                )
            }
        }
    }
}

/** 新建/编辑表单弹层（key 留空 = 保留原 Key；自检 reason 原样呈现）。 */
@Composable
private fun ProfileFormDialog(
    form: AiModelProfilesViewModel.FormState,
    supportsThinking: (String) -> Boolean,
    onTransform: ((AiModelProfilesViewModel.FormState) -> AiModelProfilesViewModel.FormState) -> Unit,
    onTest: () -> Unit,
    onSave: () -> Unit,
    onDismiss: () -> Unit,
) {
    var protocolMenu by rememberSaveable { mutableStateOf(false) }
    var thinkingMenu by rememberSaveable { mutableStateOf(false) }
    val protocols = listOf("anthropic_messages", "openai_responses", "openai_chat")
    val thinkingLevels = listOf(
        null to stringResource(R.string.ai_profile_thinking_off),
        "low" to stringResource(R.string.ai_profile_thinking_low),
        "medium" to stringResource(R.string.ai_profile_thinking_medium),
        "high" to stringResource(R.string.ai_profile_thinking_high),
    )

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Text(
                stringResource(
                    if (form.id == null) R.string.ai_profile_new else R.string.ai_profile_edit,
                ),
            )
        },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                // 表单字段（B54 W2）：6 处裸 OTF → 基座 LoyTextField（40dp / 令牌描边）
                LoyTextField(
                    value = form.name,
                    onValueChange = { v -> onTransform { it.copy(name = v, nameError = false) } },
                    label = stringResource(R.string.ai_profile_name),
                    placeholder = stringResource(R.string.ai_profile_name_hint),
                    isError = form.nameError,
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                // 协议（DropdownMenu 枚举三值；只读锚点）
                Box {
                    LoyTextField(
                        value = form.protocol,
                        onValueChange = {},
                        label = stringResource(R.string.ai_profile_protocol),
                        readOnly = true,
                        singleLine = true,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickableNoRipple { protocolMenu = true },
                    )
                    DropdownMenu(expanded = protocolMenu, onDismissRequest = { protocolMenu = false }) {
                        protocols.forEach { p ->
                            DropdownMenuItem(
                                text = { Text(p) },
                                onClick = {
                                    onTransform { it.copy(protocol = p) }
                                    protocolMenu = false
                                },
                            )
                        }
                    }
                }
                LoyTextField(
                    value = form.model,
                    onValueChange = { v -> onTransform { it.copy(model = v, modelError = false) } },
                    label = stringResource(R.string.ai_profile_model),
                    placeholder = stringResource(R.string.ai_profile_model_hint),
                    isError = form.modelError,
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                LoyTextField(
                    value = form.endpoint,
                    onValueChange = { v -> onTransform { it.copy(endpoint = v) } },
                    label = stringResource(R.string.ai_profile_endpoint),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                LoyTextField(
                    value = form.key,
                    onValueChange = { v -> onTransform { it.copy(key = v, keyError = false) } },
                    label = stringResource(R.string.ai_profile_key),
                    placeholder = form.keyMasked ?: stringResource(R.string.ai_profile_key_hint),
                    isError = form.keyError,
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (supportsThinking(form.protocol)) {
                    Box {
                        LoyTextField(
                            value = thinkingLevels.firstOrNull { it.first == form.thinkingLevel }?.second.orEmpty(),
                            onValueChange = {},
                            label = stringResource(R.string.ai_profile_thinking),
                            readOnly = true,
                            singleLine = true,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickableNoRipple { thinkingMenu = true },
                        )
                        DropdownMenu(expanded = thinkingMenu, onDismissRequest = { thinkingMenu = false }) {
                            thinkingLevels.forEach { (value, label) ->
                                DropdownMenuItem(
                                    text = { Text(label) },
                                    onClick = {
                                        onTransform { it.copy(thinkingLevel = value) }
                                        thinkingMenu = false
                                    },
                                )
                            }
                        }
                    }
                }
                if (form.canSetDefault) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Switch(
                            checked = form.isDefault,
                            onCheckedChange = { v -> onTransform { it.copy(isDefault = v) } },
                        )
                        Spacer(Modifier.padding(Tokens.Spacing.Xs))
                        Text(stringResource(R.string.ai_profile_default))
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = onTest, enabled = !form.testing && form.model.isNotBlank()) {
                        Text(
                            stringResource(
                                if (form.testing) R.string.ai_profile_testing else R.string.ai_profile_test,
                            ),
                        )
                    }
                    form.testResult?.let { result ->
                        Text(
                            text = if (result == "ok") {
                                stringResource(R.string.ai_profile_test_ok)
                            } else {
                                stringResource(R.string.ai_profile_test_failed, result)
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = if (result == "ok") LoyThemeColors.Success else LoyThemeColors.Error,
                        )
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onSave, enabled = !form.saving) {
                Text(stringResource(R.string.ai_profile_save))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.ai_cancel))
            }
        },
    )
}

/** 只读文本框的点击转发（readOnly TextField 不消费点击，用透明 clickable 转发开菜单）。 */
private fun Modifier.clickableNoRipple(onClick: () -> Unit): Modifier =
    this.clickable(
        interactionSource = androidx.compose.foundation.interaction.MutableInteractionSource(),
        indication = null,
        onClick = onClick,
    )
