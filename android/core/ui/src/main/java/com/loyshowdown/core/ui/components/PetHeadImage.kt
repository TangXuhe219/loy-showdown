package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Pets
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.loyshowdown.core.data.constants.PetAssetMap
import com.loyshowdown.core.data.constants.PetHeadAssetMap
import com.loyshowdown.core.data.constants.PetHeadBigAssetMap
import com.loyshowdown.core.ui.theme.LoyThemeColors

/**
 * 精灵小头像组件（对齐 Flutter pet_avatar_row.dart 的 PetAvatarSlot 回退链）。
 *
 * 资源回退链（按优先级，首个命中的路径即作为加载目标）：
 * 1. 高清小头像：`PetHeadBigAssetMap` → `images/icons/pets/head_big/{headicon_256_*}.webp`
 * 2. 标准小头像：`PetHeadAssetMap` → `images/icons/pets/head/{headicon_*}.webp`
 * 3. 立绘兜底：`PetAssetMap` → `images/sprites/pets/JL_{pinyin}.webp`
 * 4. 最终兜底：淡色爪子图标 `Icons.Filled.Pets`
 *
 * 与 [PetSpriteImage]（立绘，且内部带淡色底）不同，本组件用于「头像/槽位」等
 * 只需小头像的场景，**不渲染任何底色背景、也不做圆形裁剪**（对齐 Flutter 正常态与
 * Web `PetAvatar`：无底色 + `ContentScale.Fit` 完整显示）。
 *
 * 实际实现效果（Android 侧，2026-08-31 对齐 Flutter 三维 key）：
 * - 资源映射表由 tools/sync_android_asset_maps.py 从参考端 pet_asset_map.dart 生成，
 *   key 为 `{精灵名}|{form_type}|{form_name}` 三维结构（含 default/variant/leader 全形态）。
 * - [resolveHeadAssetPath] 优先按 [formType] + [formName] 精确匹配当前形态资源，
 *   查不到回退 default 形态；`formType` 传 null 时直接按 default 查找（兼容旧调用）。
 * - **每一级都做资产存在性探测**（2026-11-10 事故修复）：映射表命中不代表文件在包里。
 *   ADR-321 把映射表切到 `headicon_conf_*` 后，Android 资产目录没同步这批图标
 *   （Web public 有 591 张、`assets/images/icons/pets/head/` 0 张），旧实现「命中即返回」
 *   ⇒ Coil 加载失败 ⇒ 透明 ⇒ 底层爪子透出，实机 589/712（82%）形态全变占位爪。
 *   现在按优先级逐个探测，缺失即降级到下一级（head_big → head → 立绘 → 爪子），
 *   漏图只丢清晰度、不再丢头像本身。
 * - 全部未命中时回退爪子图标。
 *
 * @param petName 精灵名称（头像映射查找与无障碍描述用）
 * @param formName 形态名称（与 [formType] 共同精确匹配三维 key，可为 null）
 * @param formType 形态类型（default/variant/leader，对齐 Flutter；null 按 default 处理）
 * @param primaryType 主属性（英文枚举名，保留用于未来扩展占位着色）
 * @param size 头像尺寸（正方形，默认 50dp）
 * @param modifier 布局修饰符
 * @param badge ADR-293：角标内容（如随机位「?」），叠在**左上角**；null = 无角标（现有调用零改动）
 *
 * ✅ 符合 L1-003（纯渲染）、L1-007（令牌化，底色不硬编码）、L2-011（组件复用）
 */
@Composable
fun PetHeadImage(
    petName: String,
    formName: String? = null,
    formType: String? = null,
    primaryType: String = "normal",
    size: Dp = 50.dp,
    modifier: Modifier = Modifier,
    /**
     * ADR-295：异色（shiny）——解析到的小头像 stem 追加 `_yise` 取异色变体
     * （`head`/`head_big` 本地资源命名规律，2026-11-06 实测 581 张 head_big 异色）。
     * 资源不存在时经 assets 探测回退普通头像（不猜、不落占位爪）。
     */
    shiny: Boolean = false,
    badge: (@Composable BoxScope.() -> Unit)? = null,
) {
    // 2026-08-31 性能优化：资源路径解析（三维 Map 查找）只依赖三维 key，包 remember 缓存，
    // 列表滚动/重组时避免每次 3 次 Map 查找（原实现每重组执行）。
    val context = androidx.compose.ui.platform.LocalContext.current
    val assetPath = remember(petName, formType, formName, shiny, context) {
        // 存在性探测（assets 内 zip 查表，毫秒级；已按三维 key remember，滚动不重算）
        val exists: (String) -> Boolean = { path ->
            runCatching {
                context.assets.open(path).close()
                true
            }.getOrDefault(false)
        }
        val base = resolveHeadAssetPath(
            petName = petName,
            formType = formType,
            formName = formName,
            exists = exists,
        )
        if (!shiny || base == null) {
            base
        } else {
            val shinyPath = base.replace(".webp", "_yise.webp")
            // 异色文件缺失 ⇒ 回退普通头像（Coil 对 404 只会落占位爪，不如显式回退）。
            shinyPath.takeIf(exists) ?: base
        }
    }

    Box(modifier = modifier.size(size)) {
        Box(
            modifier = Modifier.size(size),
            contentAlignment = Alignment.Center,
        ) {
            if (assetPath != null) {
                // 性能优化（2026-08-31）：SubcomposeAsyncImage 会为 loading/error 建立子组合（subcomposition），
                // 网格/详情页大量使用时显著拖慢首帧与滚动；改为轻量 AsyncImage（无子组合，纯 Painter 绘制）。
                // 错误回退改为「底层透出」：爪子在底层常驻，AsyncImage 加载中/失败时透明，占位自然透出。
                PawPlaceholder(size = size)
                AsyncImage(
                    model = assetPath,
                    contentDescription = petName,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier
                        .size(size)
                        // 2026-09-21（用户拍板 · 小头像形态统一）：移除圆形裁剪（原 `.clip(CircleShape)`）。
                        // 方形小头像被圆裁会切掉四角（耳 / 角 / 翅膀等即用户所报「圆形裁剪遮挡一部分小头像」），
                        // 与 Web `PetAvatar`（object-fit: contain，不裁剪）同口径：完整显示，无底色背景。
                        .semantics { role = Role.Image },
                )
            } else {
                PawPlaceholder(size = size)
            }
        }
        // ADR-293：角标（随机位「?」）——独立叠层，不改变头像本体。
        if (badge != null) {
            Box(
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .offset(x = (-2).dp, y = (-2).dp),
            ) {
                badge()
            }
        }
    }
}

/**
 * 按优先级解析小头像资源路径（head_big → head → 立绘 → null 交回退）。
 *
 * 2026-08-31（对齐 Flutter 三维 key）：所有映射表按「精灵名|形态类型|形态名」查找，
 * 优先精确匹配当前形态（variant/leader 有专属资源时命中），查不到回退 default 形态。
 *
 * 2026-10-14（头像查表根因修复）：入参 petName / formName 先经
 * [normalizeNameForLookup] 归一再查表（见该函数注释的根因说明）。
 *
 * 2026-11-06（快照只有 form_name、没有 form_type）：广场/分享快照成员只带形态名，
 * 三维 key 拼不出来（`formType` 传 null 会退成 `{名}|default|{形态名}`，必然落空 ⇒ 回退
 * default 形态）。此场景先走 [PetHeadBigAssetMap.getByFormName] /
 * [PetHeadAssetMap.getByFormName]（跨形态类型索引），与 Web
 * `petHeadUrlByPetNameForm`（`buildHeadFormIndex`）同语义；仍未命中再走原三维链。
 */
private fun resolveHeadAssetPath(
    petName: String,
    formType: String?,
    formName: String?,
    /** 资产存在性探测：false = 该级资源未打进包，继续下一级（不漏成爪子）。 */
    exists: (String) -> Boolean,
): String? {
    val name = normalizeNameForLookup(petName)
    val form = normalizeNameForLookup(formName)
    val candidates = buildList {
        if (formType.isNullOrEmpty() && form.isNotEmpty()) {
            PetHeadBigAssetMap.getByFormName(name, form)?.let {
                add("images/icons/pets/head_big/$it.webp")
            }
            PetHeadAssetMap.getByFormName(name, form)?.let {
                add("images/icons/pets/head/$it.webp")
            }
        }
        PetHeadBigAssetMap.get(name, formType, form)?.let {
            add("images/icons/pets/head_big/$it.webp")
        }
        // 标准小头像资源为 .webp（assets/images/icons/pets/head/headicon_*.webp），
        // 与 head_big / 立绘均为 WebP；此前误写成 .png 导致命中后按 .png 解析失败，
        // 实际全部落到立绘兜底，槽位/头像显示立绘而非小头像（2026-08-31 修正回 .webp）。
        PetHeadAssetMap.get(name, formType, form)?.let {
            add("images/icons/pets/head/$it.webp")
        }
        PetAssetMap.getPinyin(name, formType, form)?.let { add("images/sprites/pets/JL_$it.webp") }
    }
    return candidates.firstOrNull(exists)
}

/** 最终兜底：淡色爪子图标（对齐 Flutter _pawPlaceholder）。 */
@Composable
private fun PawPlaceholder(size: Dp) {
    Icon(
        imageVector = Icons.Filled.Pets,
        contentDescription = null,
        tint = LoyThemeColors.TextTertiary,
        modifier = Modifier.size(size * 0.5f),
    )
}

/**
 * 名字归一（头像/立绘映射查表键；Web `petCatalog.normalizeNameForLookup` 的同语义镜像）。
 *
 * **当前实际实现效果**：剥离零宽字符（U+200B/U+200C/U+200D/U+FEFF）与不换行空格
 * （U+00A0），并把所有空白折叠为空串（内部空白一并移除，与协议侧 nameKey 空白处理同语义）。
 * 归一仅作用于**查表边界**（本文件 resolveHeadAssetPath），不影响 UI 展示的名字文本。
 *
 * **根因**（用户 2026-10-14 报告「霹雳迪迪头像在综合评价/悬浮面板总是没有，阵容配对正常」）：
 * 游戏协议名单实测混入 U+200B（「\u200b\u200b霹雳迪迪」），与映射表键
 * 「霹雳迪迪|default|」精确字符串不等 ⇒ 按名字查表的链路全部落空，落到首字占位
 * （首字恰是零宽字符，渲染成空白圆）；而阵容配对走 familyId+formId 精确解析不受影响。
 * 任何来源（协议/OCR/手工修正）的脏名字在查表边界统一挡下。
 */
private fun normalizeNameForLookup(name: String?): String {
    if (name.isNullOrEmpty()) return ""
    return name.replace(ZERO_WIDTH_AND_SPACE, "")
}

/** 零宽字符（U+200B~U+200D/U+FEFF）+ 不换行空格（U+00A0）+ 全部空白（Java `\s` 不含 U+00A0，故显式列出）。 */
private val ZERO_WIDTH_AND_SPACE = Regex("[\\u200B\\u200C\\u200D\\uFEFF\\u00A0\\s]")
