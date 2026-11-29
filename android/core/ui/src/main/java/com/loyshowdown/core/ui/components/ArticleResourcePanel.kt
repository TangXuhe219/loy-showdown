package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 游戏资源引用面板（B4-5，对齐 Web MarkdownEditor 资源面板 EMBED_KIND_TABS 六类）。
 *
 * 实际实现效果：6 Tab（精灵/技能/属性/血脉/魔法/特性，顺序对齐 Web）× 词库网格，
 * 点击条目回传 [LexiconEntry.marker]（语法与 Web 逐字一致：
 * `【精灵:名|形态名|形态类型】`/`【技能:名】`/`【属性:英文枚举】`/`【血脉:leader】`/
 * `【血脉:type|英文枚举】`/`【魔法:名】`/`【特性:名】`）；插入与选中外显语义由
 * `MarkdownBlockEditorState.insertEmbed` 承接（有选区 → `【类型:payload:选中】`）。
 * 词库由调用方构建（[entries]），本组件纯展示（L1-003）。
 *
 * ✅ 符合 L1-003（纯渲染）、L1-007（令牌化）、L1-006（LazyVerticalGrid 惰性）
 */
@Composable
fun ArticleResourcePanel(
    tabs: List<ResourcePanelTab>,
    modifier: Modifier = Modifier,
) {
    var selectedTab by remember { mutableIntStateOf(0) }
    val tab = tabs.getOrNull(selectedTab) ?: return

    Column(modifier = modifier) {
        TabRow(
            selectedTabIndex = selectedTab,
            modifier = Modifier.fillMaxWidth(),
            contentColor = MaterialTheme.colorScheme.onSurface,
        ) {
            tabs.forEachIndexed { index, t ->
                Tab(
                    selected = selectedTab == index,
                    onClick = { selectedTab = index },
                    text = {
                        Text(
                            text = t.title,
                            fontSize = Tokens.Text.CaptionSize,
                            maxLines = 1,
                        )
                    },
                )
            }
        }
        LazyVerticalGrid(
            columns = GridCells.Adaptive(minSize = 96.dp),
            modifier = Modifier
                .fillMaxWidth()
                .height(180.dp),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(Tokens.Spacing.Sm),
        ) {
            items(tab.entries, key = { it.marker }) { entry ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(LoyThemeColors.SurfaceSecondary)
                        .clickable { tab.onPick(entry.marker) }
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = entry.name,
                        fontSize = Tokens.Text.TinySize,
                        color = LoyThemeColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
    }
}

/** 资源面板单 Tab 数据（title + 词库条目 + 点击回传 onPick(marker)）。 */
data class ResourcePanelTab(
    val title: String,
    val entries: List<LexiconEntry>,
    val onPick: (String) -> Unit = {},
)

/** 词库条目（name 展示 / marker 插入产物；leading 图标槽留待类型图标接入）。 */
data class LexiconEntry(
    val name: String,
    val marker: String,
)
