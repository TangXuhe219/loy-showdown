package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Text
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.navigation.NavController
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.ui.components.TraitRatingSection

/**
 * 特性评级独立页（2026-10-27 · ADR-201 D3「一功能一入口」）。
 *
 * 此前 Android 把评级塞在「工具 → 数据 → 精灵 → 第 5 子 Tab」里：
 * - 页面归属错（顶栏写「数据」、上方还有精灵/阵容主 Tab）；
 * - 进入评级仍会实例化 DataHubViewModel，后台白跑 seasons/pets/teams/overview 四个
 *   analytics 请求（用户设备上纯属浪费）。
 *
 * 现为独立路由 `trait_rating`，页面壳只做标题 + 返回，内容直接复用
 * [TraitRatingSection]（其 ViewModel/数据源本就自洽，不依赖 DataHub 状态）。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TraitRatingScreen(navController: NavController) {
    Scaffold(
        modifier = Modifier,
        topBar = {
            HarmonyTopBar(
                title = { Text(stringResource(R.string.trait_rating_page_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = stringResource(R.string.back),
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        TraitRatingSection(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
            onNavigateToDex = { uid -> navController.navigate("pets/$uid") },
            onNavigateToShare = { names ->
                val encoded = android.net.Uri.encode(names.joinToString(","))
                navController.navigate("trait_rating_share?names=$encoded")
            },
        )
    }
}
