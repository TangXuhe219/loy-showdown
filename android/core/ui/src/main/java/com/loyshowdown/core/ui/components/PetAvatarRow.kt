package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Pets
import androidx.compose.material.icons.filled.WorkspacePremium
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.dp
import coil.compose.SubcomposeAsyncImage
import com.loyshowdown.core.data.model.PetBuild
import com.loyshowdown.core.data.model.PetForm
import com.loyshowdown.core.data.model.ResonanceMagic
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 精灵头像映射 key（对齐 Flutter pet_avatar_row.dart 的 PetAvatarKey）。
 *
 * Android 侧头像资源映射仅依赖 [petName]，由 [PetHeadImage] 按
 * head_big → head → 立绘（[com.loyshowdown.core.data.constants.PetAssetMap]）→ 爪子图标
 * 四级回退链解析；全部未命中时回退淡色爪子图标（非首字占位、无底色），因此无需 Flutter 端
 * formType 推断逻辑；[formName] / [primaryType] 供展示与占位着色使用。
 *
 * 提供两个工厂方法适配不同数据源，避免调用方重复实现取值逻辑：
 * - [fromPetBuild]：从应用层 [PetBuild] 构建（队伍编辑 / 阵容卡片场景）
 * - [fromPetForm]：从 [PetForm] 构建（广场分享阵容详情等按 formUid 精确映射场景）
 */
data class PetAvatarKey(
    /** 精灵名称（头像查找与展示用）。 */
    val petName: String,
    /** 2026-10-27：显式空槽（用于按原槽位保序渲染；true 时走灰爪空槽分支）。 */
    val isEmpty: Boolean = false,
    /** 形态名称（首领化名 / 变体名），默认形态为 null。 */
    val formName: String? = null,
    /** 形态类型（default/variant/leader，对齐 Flutter），null 按 default 处理。 */
    val formType: String? = null,
    /** 主属性（英文枚举名，立绘占位着色用）。 */
    val primaryType: String = "normal",
    /** 是否随机精灵槽位（2026-08-22 随机精灵支持；渲染小爪子占位而非立绘）。 */
    val isRandom: Boolean = false,
    /**
     * 随机精灵指定属性（英文枚举名；未指定为 null，2026-08-22 随机精灵支持）。
     *
     * [isRandom] 且非 null 时叠加右上属性图标（游戏内随机精灵可指定属性，
     * 对齐游戏分享图随机槽位视觉：占位 + 属性图标）。
     */
    val randomType: String? = null,
    /**
     * 未解析形态 conf id（B52 · CORR-UI-029）：服务端在 conf 映射未命中时回退
     * **裸数字 conf**（`conf_form_map::lineup_subject_names`）。非 null 时渲染
     * 「未识别 + id」虚线小卡（对齐 Web `PetAvatarByName` 未解析分支），不猜名字、
     * 不落爪子占位（L1-019：缺口可见且可审计）。字段刻意放参数列表末尾防位置错位。
     */
    val unresolvedId: String? = null,
) {
    companion object {
        /** 从 [PetBuild] 构建。 */
        fun fromPetBuild(build: PetBuild): PetAvatarKey = PetAvatarKey(
            petName = build.petName,
            formName = build.formName.ifEmpty { null },
            // PetBuild 无 formType 字段（持久化未含），保持 null → 按 default 形态查头像
            //（variant/leader 形态的 build 回退 default 资源，与 Flutter 回退链一致）。
            formType = null,
            primaryType = build.primaryType,
        )

        /** 从 [PetForm] 构建。 */
        fun fromPetForm(form: PetForm): PetAvatarKey = PetAvatarKey(
            petName = form.petName,
            formName = form.formName.ifEmpty { null },
            formType = form.formType,
            primaryType = form.primaryType,
        )
    }
}

/**
 * 6 个精灵头像槽位行（对齐 Flutter pet_avatar_row.dart 的 PetAvatarRow）。
 *
 * 总是渲染 6 个位置，未配置的槽位显示淡色爪子图标占位（保持 6 槽位视觉节奏，
 * 避免「缺位」的视觉断层，对齐 Flutter _pawPlaceholder）。
 *
 * 复用位置：阵容卡片（Showdown 主页 / 阵容列表页）、队友推荐卡片、左右互搏顶部队伍概览。
 *
 * 数据源：调用方先用 [PetAvatarKey.fromPetForm] / [PetAvatarKey.fromPetBuild] 转换，
 * 或直接构造 [PetAvatarKey]（组件只做渲染，业务映射由调用方完成，L1-003）。
 *
 * @param members 队伍成员（最多 6 个，超出部分截断，不足 6 个补空槽位）
 * @param slotSize 单个槽位尺寸（正方形，默认 50dp 对齐 Flutter TeamCard；紧凑场景可用 36dp）
 * @param spacing 槽位间距
 * @param wrap 是否允许换行（默认 false 单行；true 时改用 FlowRow，
 *   窄半边场景（如左右互搏顶部概览）可自动折行避免横向溢出）
 * @param onTapMember 单个成员头像点击回调（可选，仅对已配置槽位触发；空槽位不触发）
 * @param modifier 布局修饰符
 *
 * ✅ 符合 L1-003（纯渲染）、L1-007（令牌化）、L2-011（组件复用）
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PetAvatarRow(
    members: List<PetAvatarKey>,
    slotSize: Dp = 50.dp,
    spacing: Dp = 4.dp,
    wrap: Boolean = false,
    modifier: Modifier = Modifier,
    onTapMember: ((PetAvatarKey) -> Unit)? = null,
) {
    if (wrap) {
        // 窄半边场景：按可用宽度折行，宽屏一行、窄屏多行，彻底规避横向溢出。
        FlowRow(
            modifier = modifier,
            horizontalArrangement = Arrangement.spacedBy(spacing, Alignment.CenterHorizontally),
            verticalArrangement = Arrangement.spacedBy(spacing),
        ) {
            repeat(6) { i ->
                AvatarSlot(
                    member = members.getOrNull(i),
                    slotSize = slotSize,
                    onTapMember = onTapMember,
                )
            }
        }
    } else {
        Row(
            modifier = modifier,
            horizontalArrangement = Arrangement.spacedBy(spacing),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            repeat(6) { i ->
                AvatarSlot(
                    member = members.getOrNull(i),
                    slotSize = slotSize,
                    onTapMember = onTapMember,
                )
            }
        }
    }
}

/**
 * 单个精灵头像槽位（对齐 Flutter PetAvatarSlot）。
 *
 * 直接渲染精灵小头像（[PetHeadImage]）占满整个 [slotSize]；空槽位显示淡色爪子图标占位。
 * 小头像资源回退链由 [PetHeadImage] 内部处理（head_big → head → 立绘 → 爪子图标）。
 */
@Composable
private fun AvatarSlot(
    member: PetAvatarKey?,
    slotSize: Dp,
    onTapMember: ((PetAvatarKey) -> Unit)?,
) {
    if (member == null || member.isEmpty) {
        // 空槽位：虚线圆角框 + 「+」（对齐 Web `PetAvatar` 空槽：1px dashed border + ＋），
        // 与随机槽（主色爪 + 属性角标）明确区分；此前灰爪无容器，读作「图片加载失败」。
        // 颜色在组合期取好（LoyThemeColors 是 @Composable getter，不能在 DrawScope 内读）。
        val outlineColor = LoyThemeColors.DividerStrong
        Box(
            modifier = Modifier
                .size(slotSize)
                .drawBehind {
                    drawRoundRect(
                        color = outlineColor,
                        cornerRadius = CornerRadius(6.dp.toPx()),
                        style = Stroke(
                            width = 1.dp.toPx(),
                            pathEffect = PathEffect.dashPathEffect(
                                floatArrayOf(4.dp.toPx(), 3.dp.toPx()),
                            ),
                        ),
                    )
                },
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = Icons.Filled.Add,
                contentDescription = null,
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(slotSize * 0.4f),
            )
        }
        return
    }

    if (member.isRandom) {
        // 随机精灵槽位（2026-11-01 提取为共享实现 RandomPetAvatarTile）：
        // 主色淡底 + 主色爪子 + 右上角标，与空槽（灰爪、无底无框）明确区分——
        // 此前两者完全同形，用户以为「随机精灵没显示」。
        RandomPetAvatarTile(randomType = member.randomType, size = slotSize)
        return
    }

    if (member.unresolvedId != null) {
        // 未识别形态槽（B52 · CORR-UI-029）：虚线框 + 「未识别」+ conf id 小卡，
        // 与空槽（+ 号）/随机槽（爪印）区分。占位态若取名字首字，3804/3811 都显示
        // 成「3」，既看不出是 id、两只也无法区分（对齐 Web 同判据 ^\d+$ 分支）。
        UnresolvedPetTile(unresolvedId = member.unresolvedId, size = slotSize)
        return
    }

    if (onTapMember != null) {
        Box(
            modifier = Modifier
                .size(slotSize)
                .clickable { onTapMember(member) },
        ) {
            PetHeadImage(
                petName = member.petName,
                formName = member.formName,
                formType = member.formType,
                primaryType = member.primaryType,
                size = slotSize,
            )
        }
    } else {
        PetHeadImage(
            petName = member.petName,
            formName = member.formName,
            formType = member.formType,
            primaryType = member.primaryType,
            size = slotSize,
        )
    }
}

/**
 * 随机精灵小头像槽位（2026-11-01 提取为共享实现）。
 *
 * 生成规则（跨端同口径，Web 对应 `shared-ui/RandomPetAvatar`）：
 * - **不铺底色、不描边**（用户 2026-11-01 口径「不要背景色，用实心的爪子和真实的属性图标」）——
 *   槽位外壳交给调用方容器，与 `PetHeadImage`（真实小头像，同样不带底色）同契约；
 * - 居中**实心**主色爪印（`size * 0.65`；`Icons.Filled.Pets` 本身即实心）——随机位不绑定精灵，不画立绘；
 * - 右上角标：指定属性 → `TypeIcon`（`size * 0.4`，真实属性图标）；纯随机 → 主色「?」圆点
 *   （**不伪造属性**）。与空槽（灰爪、无角标）仍可区分：主色 + 角标。
 *
 * 复用位置：[PetAvatarRow] 槽位（队伍卡 / 主页出战阵容 / 广场阵容卡）与
 * `SharedLineupCard` 卡面小头像行——随机位在**小头像层级**的唯一实现（L2-011）。
 *
 * ✅ 符合 L1-003（纯渲染）、L1-007（令牌取色）、L2-011（单一实现）
 */
@Composable
internal fun RandomPetAvatarTile(
    randomType: String?,
    size: Dp,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier.size(size),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            imageVector = Icons.Filled.Pets,
            contentDescription = "随机精灵",
            // 主色淡化 65%（用户 2026-11-01「爪子颜色可以淡一点」；实心 primary 太重），
            // 与 Web `RandomPetAvatar` 的 fillOpacity 同口径
            tint = LoyThemeColors.Primary.copy(alpha = 0.65f),
            modifier = Modifier.size(size * 0.65f),
        )
        val badgeSize = size * 0.4f
        if (randomType != null) {
            TypeIcon(
                type = randomType,
                zhName = Tokens.Type.zhNames[randomType.lowercase()] ?: randomType,
                size = badgeSize,
                modifier = Modifier.align(Alignment.TopEnd),
            )
        } else {
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .size(badgeSize)
                    .clip(RoundedCornerShape(percent = 50))
                    .background(LoyThemeColors.Primary),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = "?",
                    color = Color.White,
                    fontSize = (badgeSize.value * 0.62f).sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
    }
}

/**
 * 未识别形态小卡（B52 · CORR-UI-029；与 Web `PetAvatarByName` 未解析分支同形）：
 * 1px 虚线圆角框（与空槽同描边语义 = 「缺数据」）+ 两行文案「未识别 / conf id」。
 * 字号随槽位尺寸缩放（40dp 槽 ≈ 9/11sp，32dp 变体行更小），保持轻量 chip 形态。
 */
@Composable
private fun UnresolvedPetTile(unresolvedId: String, size: Dp) {
    val outlineColor = LoyThemeColors.DividerStrong
    Column(
        modifier = Modifier
            .size(size)
            .drawBehind {
                drawRoundRect(
                    color = outlineColor,
                    cornerRadius = CornerRadius(6.dp.toPx()),
                    style = Stroke(
                        width = 1.dp.toPx(),
                        pathEffect = PathEffect.dashPathEffect(
                            floatArrayOf(4.dp.toPx(), 3.dp.toPx()),
                        ),
                    ),
                )
            }
            .padding(horizontal = 2.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            text = "未识别",
            fontSize = (size.value * 0.22f).sp,
            color = LoyThemeColors.TextTertiary,
        )
        Text(
            text = unresolvedId,
            fontSize = (size.value * 0.28f).sp,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/**
 * 共鸣魔法图标（对齐 Flutter pet_avatar_row.dart 的 ResonanceMagicIcon / Web 同名组件）。
 *
 * 加载优先级（ADR-278 D3）：
 * 1. 种子库 `icon_local_path`（`icons/resonance_magics/` 下的 webp，已随 assets 打包）；
 *    经 Coil 相对路径映射（`LoyShowdownApp.AssetPathStringMapper`）读 `android_asset`；
 * 2. 路径缺失 / 加载失败 → 金色皇冠兜底（对齐 Flutter `Icons.workspace_premium`）。
 *
 * 历史缺陷：此前恒画皇冠、且在调用方用 3 条 mock 常量反查，导致「共鸣魔法显示占位图」
 * 与另外 4 条魔法直接空白（模型其实早有 `iconLocalPath`，见 ResonanceMagic.kt）。
 *
 * @param magic 共鸣魔法对象，null 表示未选择（渲染空占位保持布局稳定）
 * @param size 图标尺寸（默认 64dp 对齐 Flutter TeamCard；队伍卡用 40dp）
 *
 * ✅ 符合 L1-003（纯渲染）、L1-007（令牌化）
 */
@Composable
fun ResonanceMagicIcon(
    magic: ResonanceMagic?,
    size: Dp = 64.dp,
    modifier: Modifier = Modifier,
) {
    if (magic == null) {
        // 未选择共鸣魔法：空占位（对齐 Flutter SizedBox(width, height)）
        Box(modifier = modifier.size(size))
        return
    }
    val iconPath = magic.iconLocalPath
    if (iconPath.isNullOrBlank()) {
        ResonanceMagicCrown(magic.name, size, modifier)
        return
    }
    SubcomposeAsyncImage(
        model = iconPath,
        contentDescription = magic.name,
        contentScale = ContentScale.Fit,
        modifier = modifier.size(size),
        loading = { Box(Modifier.size(size)) },
        error = { ResonanceMagicCrown(magic.name, size, Modifier) },
    )
}

/** 皇冠兜底（对齐 Flutter Tokens.Ranking.MetallicGold）。 */
@Composable
private fun ResonanceMagicCrown(name: String, size: Dp, modifier: Modifier = Modifier) {
    Icon(
        imageVector = Icons.Filled.WorkspacePremium,
        contentDescription = name,
        tint = CrownGold,
        modifier = modifier.size(size),
    )
}

/** 皇冠兜底金色（对齐 Flutter Tokens.Ranking.MetallicGold）。 */
private val CrownGold = Tokens.Ranking.MetallicGold
