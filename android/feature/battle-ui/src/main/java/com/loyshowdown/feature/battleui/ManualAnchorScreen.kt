package com.loyshowdown.feature.battleui

import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow

/**
 * 手动锚点页 —— 手动选择锚点精灵。
 *
 * Phase 3（2026-08-15）：基础骨架，后续接入精灵搜索 + 选择逻辑。
 * 对应 Flutter: manual_anchor_page
 *
 * 视觉复刻（2026-08-22，对齐 Flutter manual_anchor_page）：
 * - 顶栏标题「手工标注锚点」（对齐 Flutter AppBar）
 * - 搜索框 pill 圆角（对齐 Flutter 输入框规范）
 * - 精灵卡片 HarmonyUtilityCard 模式（白底 16dp 圆角 + 右下中性阴影 0x1A000000 + 0 elevation）
 *
 * 说明：Flutter ManualAnchorPage 为「截图 12 锚点标注」交互页（名称/技能图标交替点击 +
 * 撤销/清空 + 开始识别），Android 当前为精灵选择骨架（Phase 3），
 * 截图标注链路待接入（记录于 ViewModel TODO）。
 *
 * ✅ 符合 L2-015~018（Kotlin 编码：ViewModel + StateFlow）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ManualAnchorScreen(
    navController: NavController,
    manualAnchorViewModel: ManualAnchorViewModel = hiltViewModel(),
) {
    val uiState by manualAnchorViewModel.uiState.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()

    Scaffold(
        topBar = {
            HarmonyTopBar(
                title = { Text("手工标注锚点") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
            )
        },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(listState = listState) },
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .padding(Tokens.Spacing.Lg),
        ) {
            // 搜索框（pill 圆角，对齐 Flutter 输入框规范）。
            OutlinedTextField(
                value = uiState.searchQuery,
                onValueChange = { manualAnchorViewModel.updateSearchQuery(it) },
                label = { Text("搜索精灵") },
                leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(Tokens.Radius.Pill),
                singleLine = true,
            )

            Spacer(modifier = Modifier.height(Tokens.Spacing.Md))

            Text(
                "选择一只精灵作为队伍锚点",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            Spacer(modifier = Modifier.height(Tokens.Spacing.Sm))

            LazyColumn(
                state = listState,
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                items(uiState.filteredPets) { pet ->
                    // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter 卡片）。
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                        shape = RoundedCornerShape(Tokens.Radius.Xl),
                        color = MaterialTheme.colorScheme.surface,
                        onClick = {
                            manualAnchorViewModel.selectPet(pet.id)
                            navController.popBackStack()
                        },
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(Tokens.Spacing.Md),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                pet.name,
                                style = MaterialTheme.typography.bodyLarge,
                            )
                            Icon(
                                Icons.Default.Check,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.primary,
                            )
                        }
                    }
                }
            }
        }
    }
}