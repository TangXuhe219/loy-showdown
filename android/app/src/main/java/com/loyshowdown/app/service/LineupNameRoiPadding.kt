package com.loyshowdown.app.service

import com.loyshowdown.feature.battleui.contract.RegionConfigLoaderContract.RoiRegionDef

/**
 * 首发名字区域 OCR 留边（2026-10-25 证据报告）。
 *
 * 真机 20 帧/160 槽复核：固定 ROI 名字非空 158/160，4 个真实漏识别
 * （starter_landscape_001 left1 / right6、002 right2 / right6）全部可由
 * **上下各扩约 40% 高度**恢复；紧裁剪会截断描边/顶部文字，甚至让 ML Kit 输出错字
 * （001 right6 原 ROI 返回「羽量翼」，扩边后为「圣羽翼王」）。
 *
 * 仅作用于首发槽位名字 `{left|right}_pet_{1..6}_name`（`textOnly=true`）：
 * - 头像区域（`textOnly=false`）保持原矩形（像素参与匹配，不得扩边）；
 * - 其他文本区（技能名/锚点/玩家名）不动，避免把相邻 UI 拉进 OCR；
 * - 横向不扩（漏识别是纵向截断；横向扩会把费用图标/等级数字带进来）。
 *
 * 下界 10px 兜底小分辨率；扩边越界由 `cropRoi` 的透明填充语义处理。
 */
internal fun paddedLineupNameRegion(region: RoiRegionDef): RoiRegionDef {
    if (!region.textOnly) return region
    if (!LINEUP_NAME_ID.matches(region.id)) return region
    val padY = maxOf(region.h * 2 / 5, 10)
    return region.copy(y = region.y - padY, h = region.h + 2 * padY)
}

private val LINEUP_NAME_ID = Regex("^(left|right)_pet_[1-6]_name$")
