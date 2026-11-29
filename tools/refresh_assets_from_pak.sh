#!/usr/bin/env bash
# 游戏更新后一键刷新图片资源与映射表（半自动流水线，2026-10-17 固化）。
#
# 流程：pak 密钥诊断 → NrcUnpack 数据提取（九大资源目录 + 配置表）→ 真值导入 → 三端映射同步。
# 真源与口径见 docs/对表_官方配置表_战斗域_20261015.md §3.1 与 docs/数据债台账.md DBT-ASSET-001 §④。
#
# 依赖（一次性准备，见 §3.1 工具锚点）：
#   WORK=/d/pak_unpack_test 下已有 rocom-go-parse（含 data-meta/NrcUnpack）与 CUE4Parse-LukeFZ（nrc2 分支）；
#   dotnet SDK 10+、python(含 PIL/pypinyin)。
# 用法：
#   bash tools/refresh_assets_from_pak.sh            # 全流程
#   PAKS="D:/游戏/Paks" bash tools/refresh_assets_from_pak.sh   # 覆盖 Paks 目录
#
# [TODO] 下一批（用户 2026-10-17 拍板，勿忘）：
#   1. 特性/技能/Buff/六维/共鸣图标导入（FeatureIcon 240/SkillIcon 695/BuffIcon 301 帧/
#      PetSystem 57 帧/Item190，源已数据提取在 parsed/ 待绑定命名）；
#   2. 图集切图脚本：Paper2D 图集（BuffIcon/PetSystem 等）的位置表已随数据提取导出为
#      Frames/*_png.json 的 PaperSprite 字段（BakedSourceUV/BakedSourceDimension/
#      BakedSourceTexture=母图引用，母图在 Textures/*.png），PIL 按表确定性切图，
#      不再需要外部工具逐个人工校对（用户旧流程痛点）。
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${WORK:-/d/pak_unpack_test}"
PAKS="${PAKS:-D:\\WeGameApps\\rail_apps\\RocoKingdom(2002304)\\Win64\\NRC\\Content\\Paks}"
PARSED="${PARSED:-$WORK/parsed}"
TOOLS="$WORK/rocom-go-parse"
export CUE4PARSE_DIR="${CUE4PARSE_DIR:-$WORK/CUE4Parse-LukeFZ}"

echo "== 1/4 pak 密钥与策略诊断（密钥失效/换钥时先停下来看输出）=="
python "$TOOLS/scripts/data-meta.py" "$PAKS" | tail -3

echo "== 2/4 NrcUnpack 数据提取（增量；跳过三维美术/音频等默认排除项）=="
( cd "$TOOLS" && ./scripts/unpack.sh --paks "$PAKS" --out "$PARSED" \
    --filter NRC/Content/ScriptC/Data \
    --filter NRC/Content/NewRoco/Modules/System/Common/Icon/Pet1024 \
    --filter NRC/Content/NewRoco/Modules/System/Common/Icon/Pet256 \
    --filter NRC/Content/NewRoco/Modules/System/Common/Icon/HeadIcon \
    --filter NRC/Content/NewRoco/Modules/System/Common/Icon/BigHeadIcon256 \
    --filter NRC/Content/NewRoco/Modules/System/Common/Icon/BuffIcon \
    --filter NRC/Content/NewRoco/Modules/System/Common/Icon/Item190 \
    --filter NRC/Content/NewRoco/Modules/System/BattleUI/Raw/Atlas/FeatureIcon \
    --filter NRC/Content/NewRoco/Modules/System/BattleUI/Raw/Atlas/SkillIcon \
    --filter NRC/Content/NewRoco/Modules/System/BattleUI/Raw/Atlas/PetSystem \
    --filter NRC/Content/NewRoco/Modules/System/BattleUI/Raw/Atlas/Combat )

echo "== 3/5 暂存（PETBASE×MODEL×DB 绑定 → 暂存区，不进资产库）=="
python "$REPO/tools/import_data-package_assets.py" --stage

echo "== 4/5 人工审核门（用户口径 2026-10-17：入库前须人工过目）=="
echo "  ① 浏览器打开 tools/_staging/review.html 逐格核对「图 ↔ 名」"
echo "  ② 不合格的直接删除对应暂存 webp（删除即否决）"
echo "  ③ 确认后执行：python tools/import_data-package_assets.py --promote"

echo "== 5/5（promote 之后）三端映射同步 =="
echo "  python tools/sync_web_assets.py && python tools/sync_android_asset_maps.py"
echo "暂存完成，等待人工审核。审计报告：tools/_audit_out/data-package_import_report.json"
