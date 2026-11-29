package com.loyshowdown.feature.account.ui.screens

import android.widget.Toast
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Download
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyCard
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.account.R
import com.loyshowdown.feature.account.easter.EasterEggConfig
import com.loyshowdown.feature.account.easter.EasterEggUnlockState
import com.loyshowdown.feature.account.viewmodel.EasterEggViewModel

/** 背景立绘水印透明度（与 Web 端 GlobalBackdrop opacityLight 同档；纯装饰，不影响正文可读性） */
private const val EASTER_BACKDROP_ALPHA = 0.2f

/** 水印立绘边长（dp） */
private val EASTER_BACKDROP_SIZE = 260.dp

/** 水印出血偏移（正值 = 向右/向下移出内容边界，避免贴边生硬） */
private val EASTER_BACKDROP_BLEED = 24.dp

/**
 * 彩蛋页（隐藏路由，Android 平台适配版 —— 对齐 Web 端 pages/EasterEggPage.tsx）。
 *
 * 入口：关于页（AboutScreen）「输入口令」→ 命中口令后 navigate 到本页。
 * 本页**不挂任何导航入口**：不出现在底部 Tab / 「我的」页 / 关于页列表中。
 *
 * 结构：标题 + 一句说明 + 两个下载卡片（有趣的事物 1 / 2）。
 *
 * 背景：右下角出血的黑化加尔立绘水印（R.drawable.easter_backdrop，透明度
 * EASTER_BACKDROP_ALPHA），页面底色仍跟随用户明暗主题 —— 与用户口径
 * 「只把水印立绘换成黑化加尔、底色仍随主题」一致，也与 Web 端形态对齐。
 *
 * 下载：走系统 DownloadManager，素材托管在 Web 站点（见 EasterEggConfig.downloadUrl）。
 *
 * ✅ 符合 L1-003（UI 仅渲染，口令/地址在 EasterEggConfig）、L1-007（令牌化 UI）、
 *    L2-018（复用 HarmonyCard / HarmonyTopBar，不复制粘贴）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EasterEggScreen(navController: NavController) {
    val unlocked = EasterEggUnlockState.unlocked.collectAsStateWithLifecycle().value

    // 口令准入闸：未命中口令就退回上一页，且**不渲染任何内容**（避免「先闪一下
    // 彩蛋页再被弹走」）。现状无外部直达路径，此闸是「口令准入」不变量的兜底，
    // 详见 EasterEggUnlockState KDoc。
    if (!unlocked) {
        LaunchedEffect(Unit) { navController.popBackStack() }
        return
    }

    // 离开即重新上锁：退回关于页后不能「直接跳回来」，必须重新输口令
    DisposableEffect(Unit) {
        onDispose { EasterEggUnlockState.lock() }
    }

    // 下载走 ViewModel：素材已无公开地址，必须带 Authorization 头，而 token 的取用
    // 收敛在仓库层（L1-005/L1-013：UI 不直接碰仓库）。
    val viewModel: EasterEggViewModel = hiltViewModel()

    val context = LocalContext.current
    val scrollState = rememberScrollState()

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_easter_egg" },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_easter_egg" },
                title = { Text(stringResource(R.string.easter_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = stringResource(R.string.about_back),
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        floatingActionButton = { BackToTopFab(scrollState = scrollState) },
    ) { padding ->
        Box(modifier = Modifier.fillMaxSize()) {
            // 背景立绘水印：右下角出血、低透明度。纯装饰 —— contentDescription = null，
            // 不参与无障碍语义（对齐 Web 端 GlobalBackdrop 的 aria-hidden）。
            Image(
                painter = painterResource(R.drawable.easter_backdrop),
                contentDescription = null,
                contentScale = ContentScale.Fit,
                alpha = EASTER_BACKDROP_ALPHA,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .size(EASTER_BACKDROP_SIZE)
                    .offset(x = EASTER_BACKDROP_BLEED, y = EASTER_BACKDROP_BLEED),
            )

            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .verticalScroll(scrollState),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Spacer(Modifier.height(Tokens.Spacing.Xxl))

                // ── 页头 ──
                Icon(
                    imageVector = Icons.Default.AutoAwesome,
                    contentDescription = null,
                    tint = LoyThemeColors.Accent,
                    modifier = Modifier.size(32.dp),
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Text(
                    text = stringResource(R.string.easter_title),
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.Bold,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Text(
                    text = stringResource(R.string.easter_subtitle),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(horizontal = Tokens.Spacing.Xl),
                )

                Spacer(Modifier.height(Tokens.Spacing.Xl))

                // ── 两个下载项（数据驱动渲染，新增 / 替换素材只改 EasterEggConfig） ──
                EasterEggConfig.DOWNLOADS.forEach { item ->
                    HarmonyCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs)
                            .semantics { testTag = "easter_download_${item.id}" },
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = stringResource(item.titleRes),
                                    style = MaterialTheme.typography.bodyLarge,
                                    fontWeight = FontWeight.SemiBold,
                                )
                                Spacer(Modifier.height(Tokens.Spacing.Xs))
                                Text(
                                    text = stringResource(item.descRes),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = LoyThemeColors.TextSecondary,
                                )
                            }
                            Spacer(Modifier.width(Tokens.Spacing.Md))
                            Button(onClick = {
                                val ok = viewModel.enqueueDownload(
                                    context = context,
                                    slot = item.slot,
                                    title = context.getString(item.titleRes),
                                )
                                Toast.makeText(
                                    context,
                                    context.getString(
                                        if (ok) R.string.easter_download_started
                                        else R.string.easter_download_failed,
                                    ),
                                    Toast.LENGTH_SHORT,
                                ).show()
                            }) {
                                Icon(
                                    imageVector = Icons.Default.Download,
                                    contentDescription = null,
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(Modifier.width(Tokens.Spacing.Xs))
                                Text(stringResource(R.string.easter_download_action))
                            }
                        }
                    }
                }

                Spacer(Modifier.height(Tokens.Spacing.Xxl))
            }
        }
    }
}

