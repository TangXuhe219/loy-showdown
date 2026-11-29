package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.SubcomposeAsyncImage
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 技能图标组件。
 *
 * 加载优先级：
 * 1. assets 预置 png：`icons/skills/JN_{pinyin}.png`（554 个文件）
 * 2. 加载失败 → 属性色背景 + 技能名首字
 *
 * [pinyin] 为技能拼音名（如 "antuxi"、"anxiangcaozuo"），
 * 由 [SkillAssetMap] 从技能名称查找。
 * 为 null 或查找失败时直接显示占位。
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）
 */
@Composable
fun SkillIcon(
    pinyin: String?,
    skillName: String,
    type: String = "normal",
    size: Dp = 32.dp,
    modifier: Modifier = Modifier,
) {
    val color = LoyThemeColors.Primary
    // 路径拼接与 pinyin 绑定，包 remember 缓存（每次组合仅依赖 pinyin 变化时重算）。
    val assetPath = remember(pinyin) {
        if (pinyin != null) "icons/skills/JN_${pinyin}.png" else null
    }

    Box(
        modifier = modifier
            .size(size)
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(color.copy(alpha = 0.15f)),
        contentAlignment = Alignment.Center,
    ) {
        if (assetPath != null) {
            SubcomposeAsyncImage(
                model = assetPath,
                contentDescription = skillName,
                contentScale = ContentScale.Fit,
                modifier = Modifier
                    .size(size)
                    // USS role 对齐（2026-08-20，报告 §4 skill_list）：
                    // 显式声明 role=Image，使采集器产出 image 而非 icon，
                    // 与 Flutter 端技能图标角色一致。
                    .semantics { role = Role.Image },
                error = {
                    SkillIconFallback(skillName = skillName, color = color, size = size)
                },
                loading = {
                    Box(modifier = Modifier.size(size))
                },
            )
        } else {
            SkillIconFallback(skillName = skillName, color = color, size = size)
        }
    }
}

/**
 * 随机技能图标（2026-08-22 随机精灵支持）。
 *
 * 游戏随机技能图标（pak BattleUI 图集 img_Random.webp → assets/icons/skills/random_skill.webp），
 * 用于随机精灵槽位的技能槽展示（阵容码技能哨兵 [com.loyshowdown.core.data.model.RANDOM_SKILL_GAME_ID]，
 * 游戏内显示为「???」交叉箭头图标）。加载失败回退「?」占位。
 */
@Composable
fun RandomSkillIcon(
    size: Dp = 32.dp,
    modifier: Modifier = Modifier,
) {
    val color = LoyThemeColors.Primary
    Box(
        modifier = modifier
            .size(size)
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(color.copy(alpha = 0.15f)),
        contentAlignment = Alignment.Center,
    ) {
        SubcomposeAsyncImage(
            model = "icons/skills/random_skill.webp",
            contentDescription = "随机技能",
            contentScale = ContentScale.Fit,
            modifier = Modifier.size(size),
            error = {
                Text(
                    text = "?",
                    color = color,
                    fontSize = (size.value * 0.5f).sp,
                    fontWeight = FontWeight.Bold,
                )
            },
            loading = {
                Box(modifier = Modifier.size(size))
            },
        )
    }
}

/** 技能图标回退：属性色背景 + 技能名首字。 */
@Composable
private fun SkillIconFallback(
    skillName: String,
    color: Color,
    size: Dp,
) {
    Box(
        modifier = Modifier
            .size(size)
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(color.copy(alpha = 0.25f)),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = skillName.take(1),
            color = color,
            fontSize = (size.value * 0.5f).sp,
            fontWeight = FontWeight.Bold,
        )
    }
}