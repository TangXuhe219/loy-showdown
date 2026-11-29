package com.loyshowdown.feature.team.ui.screens

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ContentPaste
import androidx.compose.material.icons.filled.FileDownload
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.core.content.FileProvider
import com.loyshowdown.core.data.model.DecodedLineup
import com.loyshowdown.core.data.model.DecodedPetInfo
import com.loyshowdown.core.data.model.bloodIdToBloodlineName
import com.loyshowdown.core.data.model.decodeLineupCode
import com.loyshowdown.core.data.model.natureIdToName
import com.loyshowdown.core.data.model.parsePetNamesFromComment
import com.loyshowdown.core.data.model.parseSkillNamesFromComment
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.SectionTitle
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.feature.team.qr.LineupQrDecoder
import com.loyshowdown.feature.team.viewmodel.LineupScanViewModel
import java.io.File
import java.io.FileOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 阵容码扫描/导入页。
 *
 * 功能：
 * - 粘贴阵容码文本（支持含注释的完整复制文本）
 * - 解码并展示阵容信息（版本、宠物数量、每只宠物的详细配置）
 * - 导入解码结果到队伍编辑页（通过 SavedStateHandle 回传原始阵容码）
 *
 * ✅ 符合 L1-003（UI 无业务逻辑）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LineupScanScreen(
    navController: NavController,
    lineupScanViewModel: LineupScanViewModel = hiltViewModel(),
) {
    var codeText by remember { mutableStateOf("") }
    var decodedLineup by remember { mutableStateOf<DecodedLineup?>(null) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var petNames by remember { mutableStateOf<List<String>>(emptyList()) }
    var skillNamesMap by remember { mutableStateOf<Map<String, List<String>>>(emptyMap()) }
    var isScanningImage by remember { mutableStateOf(false) }
    /** 扫码原图落盘路径（2026-10-27）：随跳转带到编辑页做「对照原图逐条修正」；Bitmap 已 recycle */
    var scanImagePath by remember { mutableStateOf<String?>(null) }

    // 阶段二：全图 OCR 回退结果（二维码未命中时输出文字块）
    val ocrState by lineupScanViewModel.ocrState.collectAsStateWithLifecycle()

    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    // 页面滚动状态（供回到顶部浮球判定显隐）。
    val scrollState = rememberScrollState()

    // 阶段一/二：图片处理共享入口（相册选图 / 拍照共用，P0-4 对齐 Flutter _pickImage）。
    // 2026-10-30 修复「带二维码阵容图一直识别失败」：多策略解码（二值器×反色×放大，
    // 对齐 Web jsQR attemptBoth+重试）+ 高分辨率重载（≤3200，救回被 ≤1600 降采样压进
    // ZXing ~2.2px/模块悬崖的小码）+ 提取候选逐个验证（对齐 Web 四参数名+原文先验）。
    // QR 完全未解出才回退 Rust 阵容识别（OCR + pHash，阶段三/四）。
    val onImageSelected: (Uri) -> Unit = { uri ->
        scope.launch {
            isScanningImage = true
            errorMessage = null
            // base（≤1600）：首轮解码 + OCR 回退共用一次加载
            val base = withContext(Dispatchers.Default) {
                loadImageFromUri(context, uri, MAX_QR_SCAN_DIMENSION)
            }
            if (base == null) {
                isScanningImage = false
                decodedLineup = null
                errorMessage = "图片加载失败，请重试"
                return@launch
            }
            var qrRawText = withContext(Dispatchers.Default) { decodeQrRawText(base) }
            // 高分辨率重载（≤3200）：仅首轮未中时执行，尺寸与 base 相同（图本身小）则跳过
            var hiRes: Bitmap? = null
            if (qrRawText == null) {
                val loaded = withContext(Dispatchers.Default) {
                    loadImageFromUri(context, uri, HI_RES_QR_SCAN_DIMENSION)
                }
                if (loaded != null && (loaded.width != base.width || loaded.height != base.height)) {
                    hiRes = loaded
                    qrRawText = withContext(Dispatchers.Default) { decodeQrRawText(loaded) }
                } else {
                    loaded?.recycle()
                }
            }
            // 提取候选（原文/四参数名/正则/纯码启发式）逐个经 decodeLineupCode 验证
            // （= Web extractLineupCode 逐候选验证语义；本函数只找候选不判有效性）。
            val shareData = qrRawText?.let { raw ->
                LineupQrDecoder.extractShareDataCandidates(raw).firstNotNullOfOrNull { c ->
                    if (decodeLineupCode(c) != null) c else null
                }
            }
            if (shareData != null) {
                // 二维码快速路径命中
                // 先落盘原图（Bitmap 即将 recycle，编辑页修正向导需要对照原图）；
                // 落盘失败只是失去对照能力，不阻断导入。
                val snapshotPath = withContext(Dispatchers.IO) {
                    persistScanImage(context, base)
                }
                base.recycle()
                hiRes?.recycle()
                isScanningImage = false
                codeText = shareData
                val result = decodeLineupCode(shareData)
                if (result != null) {
                    decodedLineup = result
                    errorMessage = null
                    scanImagePath = snapshotPath
                    // 图片识别无注释，不解析名称（ID 展示由后续阶段改善）
                    petNames = emptyList()
                    skillNamesMap = emptyMap()
                } else {
                    decodedLineup = null
                    errorMessage = "二维码内容不是有效的阵容码"
                }
            } else {
                // 二维码未命中 → 回退全图 OCR → Rust 阵容卡片识别（阶段三/四）。
                // recognizeFromImage 内部在后台线程执行 OCR（阶段二）并调用 Rust
                // FfiLineupRecognizer（阶段三）；结果经 toJson() 序列化后导航结果页。
                isScanningImage = false
                decodedLineup = null
                val recResult = lineupScanViewModel.recognizeFromImage(base)
                base.recycle()
                hiRes?.recycle()
                if (recResult != null) {
                    // 识别成功（含 failed 兜底结果）→ 导航结果页展示识别结果。
                    errorMessage = null
                    navController.navigate(
                        "lineup_scan_result?code=&result=${Uri.encode(recResult.toJson())}",
                    )
                } else {
                    // QR 已解出但候选均非阵容码 vs QR 完全未解出：分开给诊断信息
                    // （保留旧「解出但无效也走 OCR 回退」——兼容「图里无关二维码 + 可见阵容文字」混合场景）
                    errorMessage = if (qrRawText != null) {
                        "二维码内容不是有效的阵容码"
                    } else {
                        "未识别到二维码，且无法从图片提取到阵容信息"
                    }
                }
            }
        }
    }

    // 相册选图（PickVisualMedia 免权限，对齐 Flutter _pickImage）
    val photoPicker = rememberLauncherForActivityResult(
        ActivityResultContracts.PickVisualMedia(),
    ) { uri -> if (uri != null) onImageSelected(uri) }

    // 拍照（P0-4，2026-09-01）：TakePicture 写 FileProvider 临时文件，免 CAMERA 权限
    // （由系统相机应用拍摄后回传 URI）；选中后与相册共用 onImageSelected 同一处理链路。
    var cameraUri by remember { mutableStateOf<Uri?>(null) }
    val cameraPicker = rememberLauncherForActivityResult(
        ActivityResultContracts.TakePicture(),
    ) { success -> if (success) cameraUri?.let(onImageSelected) }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_lineup_scan" },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_lineup_scan" },
                title = { Text("阵容码扫描") },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        floatingActionButton = {
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
            BackToTopFab(scrollState = scrollState)
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(scrollState)
                .padding(Tokens.Spacing.Md),
        ) {
            // ── 阵容码输入 ──
            SectionTitle(title = "粘贴阵容码")
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            OutlinedTextField(
                value = codeText,
                onValueChange = {
                    codeText = it
                    decodedLineup = null
                    errorMessage = null
                },
                placeholder = { Text("在此粘贴游戏复制的阵容码...") },
                minLines = 5,
                maxLines = 12,
                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                modifier = Modifier.fillMaxWidth(),
            )

            Spacer(Modifier.height(Tokens.Spacing.Md))

            // ── 扫描按钮 ──
            // 主按钮：品牌色 pill（复刻模式规范 #5，对齐 Flutter FilledButton pill）
            Button(
                onClick = {
                    val trimmed = codeText.trim()
                    if (trimmed.isEmpty()) {
                        errorMessage = "请先粘贴阵容码"
                        decodedLineup = null
                        return@Button
                    }
                    val result = decodeLineupCode(trimmed)
                    if (result != null) {
                        decodedLineup = result
                        errorMessage = null
                        petNames = parsePetNamesFromComment(trimmed)
                        skillNamesMap = parseSkillNamesFromComment(trimmed)
                    } else {
                        decodedLineup = null
                        errorMessage = "阵容码格式无效，请检查后重试"
                    }
                },
                enabled = codeText.isNotBlank(),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp),
                shape = RoundedCornerShape(Tokens.Radius.Pill),
            ) {
                Icon(Icons.Default.ContentPaste, contentDescription = null, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text("扫描")
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 相册选图入口（阶段一：二维码快速路径，对齐 Flutter `_pickImage`）──
            // 走 PickVisualMedia 免权限选图，选中后由 decodeShareDataFromSelectedImage
            // 用 ZXing 静态解码二维码 → 提取 shareData → decodeLineupCode。
            OutlinedButton(
                onClick = {
                    photoPicker.launch(
                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                    )
                },
                enabled = !isScanningImage && !ocrState.isRecognizing,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp),
                shape = RoundedCornerShape(Tokens.Radius.Pill),
            ) {
                Icon(Icons.Default.PhotoLibrary, contentDescription = null, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text("从相册选择图片识别二维码")
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 拍照入口（P0-4，2026-09-01，对齐 Flutter `_pickImage(ImageSource.camera)`）──
            // TakePicture 写 FileProvider 缓存文件（scan_images/），免 CAMERA 权限；
            // 拍摄结果与相册共用 onImageSelected：二维码快速路径 + OCR/Rust 阵容识别。
            OutlinedButton(
                onClick = {
                    val dir = File(context.cacheDir, "scan_images").apply { mkdirs() }
                    val file = File(dir, "scan_camera_${System.currentTimeMillis()}.jpg")
                    val uri = FileProvider.getUriForFile(
                        context,
                        "${context.packageName}.fileprovider",
                        file,
                    )
                    cameraUri = uri
                    cameraPicker.launch(uri)
                },
                enabled = !isScanningImage && !ocrState.isRecognizing,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp),
                shape = RoundedCornerShape(Tokens.Radius.Pill),
            ) {
                Icon(Icons.Default.PhotoCamera, contentDescription = null, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text("拍照识别阵容")
            }

            // ── 图片识别进度 ──
            if (isScanningImage) {
                Spacer(Modifier.height(Tokens.Spacing.Md))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(20.dp),
                        strokeWidth = 2.dp,
                        color = LoyThemeColors.Primary,
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = "正在识别二维码...",
                        fontSize = Tokens.Text.BodySecondarySize,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
            }

            // ── 错误提示 ──
            errorMessage?.let { msg ->
                Spacer(Modifier.height(Tokens.Spacing.Md))
                // HarmonyUtilityCard 模式：16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter 卡片）
                Card(
                    shape = RoundedCornerShape(Tokens.Radius.Xl),
                    colors = CardDefaults.cardColors(
                        containerColor = LoyThemeColors.ErrorBg,
                    ),
                    elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                ) {
                    Row(
                        modifier = Modifier.padding(Tokens.Spacing.Md),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            Icons.Default.Warning,
                            contentDescription = null,
                            tint = LoyThemeColors.Error,
                            modifier = Modifier.size(20.dp),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            text = msg,
                            fontSize = Tokens.Text.BodySecondarySize,
                            color = LoyThemeColors.Error,
                        )
                    }
                }
            }

            // ── 解码结果 ──
            decodedLineup?.let { lineup ->
                Spacer(Modifier.height(Tokens.Spacing.Lg))
                SectionTitle(title = "解码结果")
                Spacer(Modifier.height(Tokens.Spacing.Sm))

                // 概览卡片
                // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter 卡片）
                Card(
                    shape = RoundedCornerShape(Tokens.Radius.Xl),
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.surface,
                    ),
                    elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                ) {
                    Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                        SummaryRow(label = "版本", value = "${lineup.version}")
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                        SummaryRow(label = "宠物数量", value = "${lineup.petNum}")
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                        SummaryRow(label = "队伍类型", value = "${lineup.teamType}")
                        lineup.magicId?.let { magic ->
                            Spacer(Modifier.height(Tokens.Spacing.Sm))
                            SummaryRow(label = "共鸣魔法 ID", value = "$magic")
                        }
                    }
                }

                Spacer(Modifier.height(Tokens.Spacing.Md))

                // ── 每只宠物详情 ──
                lineup.pets.forEachIndexed { index, pet ->
                    val name = petNames.getOrNull(index)
                    val skills = name?.let { skillNamesMap[it] }
                    PetInfoCard(
                        index = index,
                        pet = pet,
                        petName = name,
                        skillsFromComment = skills,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                }

                Spacer(Modifier.height(Tokens.Spacing.Lg))

                // ── 导入队伍按钮 ──
                // 主按钮：品牌色 pill（复刻模式规范 #5，对齐 Flutter FilledButton pill）
                // ADR-063 D4（死链根治）：原实现写 previousBackStackEntry.savedStateHandle
                // "lineupCode" 后返回，但全仓无任何读取方 → 阵容码静默丢弃。改为携带解码码
                // 直跳队伍编辑（复用 scanResult 参数的 Uri.encode 模式），popUpTo 扫描页自身
                // 避免返回栈残留；TeamEditScreen 到达后自动预填并解析（停在确认态，仍需确认）。
                Button(
                    onClick = {
                        // 2026-10-27：带上原图路径（Uri.encode），编辑页修正向导内对照原图
                        val imageArg = scanImagePath?.let { "&scanImagePath=${Uri.encode(it)}" } ?: ""
                        navController.navigate("teams?scanImportCode=${Uri.encode(codeText.trim())}$imageArg") {
                            popUpTo("lineup_scan") { inclusive = true }
                        }
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp),
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                ) {
                    Icon(Icons.Default.FileDownload, contentDescription = null, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(Tokens.Spacing.Sm))
                    Text("导入队伍")
                }

                Spacer(Modifier.height(Tokens.Spacing.Xl))
            }

            // ── OCR 全图文字（阶段二回退输出） ──
            // 二维码未命中时对整图做 ML Kit 中文 OCR；此处展示识别到的文字块，
            // 完整阵容识别（Rust pHash + 文本匹配）在阶段三/四接入。
            if (ocrState.isRecognizing || ocrState.text != null) {
                Spacer(Modifier.height(Tokens.Spacing.Lg))
                SectionTitle(title = "识别到的文字（OCR 回退）")
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Card(
                    shape = RoundedCornerShape(Tokens.Radius.Xl),
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.surface,
                    ),
                    elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
                ) {
                    Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                        if (ocrState.isRecognizing) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.Center,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(20.dp),
                                    strokeWidth = 2.dp,
                                    color = LoyThemeColors.Primary,
                                )
                                Spacer(Modifier.width(Tokens.Spacing.Sm))
                                Text(
                                    text = "正在识别图片文字...",
                                    fontSize = Tokens.Text.BodySecondarySize,
                                    color = LoyThemeColors.TextSecondary,
                                )
                            }
                        } else {
                            Text(
                                text = ocrState.text.orEmpty(),
                                style = MaterialTheme.typography.bodySmall,
                                color = LoyThemeColors.TextPrimary,
                            )
                        }
                    }
                }
            }
        }
    }
}

// ── 子组件 ──

/** 概览信息行：标签 + 值。 */
@Composable
private fun SummaryRow(label: String, value: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextSecondary,
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
        )
    }
}

/**
 * 单只宠物信息卡片。
 *
 * 展示解码后的宠物配置：baseConfId、血脉、性格、技能 ID 列表，
 * 以及从注释中解析出的精灵名和技能名（如有）。
 */
@Composable
private fun PetInfoCard(
    index: Int,
    pet: DecodedPetInfo,
    petName: String?,
    skillsFromComment: List<String>?,
) {
    Card(
        // HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影 + 0 elevation（对齐 Flutter 卡片）
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.surface,
        ),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // 宠物标题
            Text(
                text = if (petName != null) "第${index + 1}只 · $petName" else "第${index + 1}只",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // baseConfId
            InfoRow(label = "基础配置 ID", value = "${pet.baseConfId}")

            // 血脉
            val bloodlineName = bloodIdToBloodlineName(pet.bloodId)
            InfoRow(
                label = "血脉",
                value = bloodlineName ?: "无 (ID: ${pet.bloodId})",
            )

            // 性格
            val natureName = natureIdToName[pet.natureId]
            InfoRow(
                label = "性格",
                value = natureName ?: "未知 (ID: ${pet.natureId})",
            )

            // 技能
            val skillText = if (pet.skillIds.all { it == 0 }) {
                "无技能"
            } else {
                pet.skillIds.mapIndexed { i, id ->
                    if (id == 0) {
                        "空"
                    } else {
                        val name = skillsFromComment?.getOrNull(i)
                        if (name != null) "$name (ID: $id)" else "ID: $id"
                    }
                }.joinToString("、")
            }
            InfoRow(label = "技能", value = skillText)

            // 个体值属性
            if (pet.ivAttributes.isNotEmpty()) {
                InfoRow(
                    label = "个体加点",
                    value = pet.ivAttributes.joinToString(", ") { "属性 $it" },
                )
            }
        }
    }
}

/** 信息行：标签 + 值。 */
@Composable
private fun InfoRow(label: String, value: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.width(80.dp),
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextPrimary,
        )
    }
}

/// 首轮检测前图片长边上限（像素）。
///
/// ZXing 对超大图解码易失败/内存溢出，检测前按 inSampleSize 降采样到长边不超过此值。
/// 对齐 Flutter QrScanService / Web MAX_CANVAS_EDGE。
private const val MAX_QR_SCAN_DIMENSION = 1600

/// 高分辨率重载上限（2026-10-30）：首轮 ≤1600 未解出时以 ≤3200 重载再试。
///
/// 实测（LineupQrDecoderTest 悬崖矩阵）：box 降采样把码压到 ≤2.2px/模块后 ZXing 结构性
/// 失败且事后放大救不回（采样信息已丢）；1080×2400 截图在 3200 cap 下以全分辨率进解码
/// （小码 ~2.4px/模块 直接可解）。inSampleSize 仍 2 的幂，仅放宽 cap。
private const val HI_RES_QR_SCAN_DIMENSION = 3200

/**
 * 扫码原图落盘（2026-10-27）：修正界面要「对照原图逐条核对」，而 Bitmap 在导航前已 recycle。
 *
 * 落 `filesDir/scan_images`（不进 cacheDir：系统清理 cache 会让修正确认期间的图消失），
 * 只保留最近 5 张防膨胀。失败返回 null —— 仅失去对照能力，不阻断导入。
 */
private fun persistScanImage(context: Context, bitmap: Bitmap): String? = runCatching {
    val dir = File(context.filesDir, "scan_images").apply { mkdirs() }
    val file = File(dir, "scan_${System.currentTimeMillis()}.jpg")
    FileOutputStream(file).use { out -> bitmap.compress(Bitmap.CompressFormat.JPEG, 85, out) }
    dir.listFiles()?.sortedByDescending { it.lastModified() }?.drop(5)?.forEach { it.delete() }
    file.absolutePath
}.getOrNull()

/**
 * 从相册选中图片读取降采样后的 Bitmap（相册选图 + OCR 共用一次加载）。
 *
 * 实际实现效果（对齐 Flutter `QrScanService`；2026-10-30 加 cap 参数支持高分辨率重载）：
 * 1. 先读边界，按 inSampleSize 降采样解码 Bitmap（超大图 ZXing/OCR 均易失败/内存溢出）
 * 2. 返回可用于二维码解码与全图 OCR 的 Bitmap（调用方负责 recycle）
 */
private fun loadImageFromUri(context: Context, uri: Uri, maxDimension: Int): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use { stream ->
        BitmapFactory.decodeStream(stream, null, bounds)
    }

    var sampleSize = 1
    if (bounds.outWidth > 0 && bounds.outHeight > 0) {
        val longest = maxOf(bounds.outWidth, bounds.outHeight)
        while (longest / sampleSize > maxDimension) {
            sampleSize *= 2
        }
    }

    val opts = BitmapFactory.Options().apply {
        inSampleSize = sampleSize
        inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    return context.contentResolver.openInputStream(uri)?.use { stream ->
        BitmapFactory.decodeStream(stream, null, opts)
    }
}

/**
 * 从 Bitmap 像素解码 QR 原始文本（多策略链薄适配器，纯逻辑在 [LineupQrDecoder]）。
 *
 * 实际实现效果（2026-10-30 起替代旧「Hybrid 单次解码」）：
 * 取像素 → LineupQrDecoder.decodeQrText（二值器×反色×2~4× 放大，首个命中即返回）。
 * 返回 QR 原始文本（可能是 URL 或纯阵容码），提取与验证由调用方完成；
 * 全策略未命中返回 null，交由上层高分辨率重载 / OCR 回退。
 */
private fun decodeQrRawText(bitmap: Bitmap): String? {
    val width = bitmap.width
    val height = bitmap.height
    if (width <= 0 || height <= 0) {
        return null
    }
    return try {
        val pixels = IntArray(width * height)
        bitmap.getPixels(pixels, 0, width, 0, 0, width, height)
        LineupQrDecoder.decodeQrText(pixels, width, height)
    } catch (_: Exception) {
        // 读取像素失败，返回 null 交由上层回退
        null
    }
}