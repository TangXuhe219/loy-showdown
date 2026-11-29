"""应用图标生成工具：从品牌图标源文件生成各平台标准图标。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
品牌图标源文件（loyshowdownicon.png）为 1086×976 的白底 PNG，
主体仅占 28.4%，且非正方形。各平台要求正方形图标，且 Android 8.0+
推荐使用自适应图标（Adaptive Icon）。本脚本统一处理源图并生成
Android / Windows / Web 全平台图标资源。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
处理流程
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
1. 源图预处理
   - 自动检测主体边界框（剔除白底留白）
   - 白色背景转透明（带羽化，保留主体边缘抗锯齿）
   - 居中放入正方形透明画布（边长=主体最大边）
2. Android 传统图标：mipmap-{density}/ic_launcher.png（5 密度）
3. Android 自适应图标（API 26+）
   - 前景图 mipmap-{density}/ic_launcher_foreground.png（主体占安全区 ~60%）
   - 背景颜色资源 values/ic_launcher_background.xml（品牌蓝 #085EF3）
   - 配置 mipmap-anydpi-v26/ic_launcher.xml（前景+背景引用）
4. Windows：runner/resources/app_icon.ico（多尺寸 16/32/48/64/128/256）
5. Web：favicon.png + icons/Icon-192/512 + maskable-192/512

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
自适应图标规范（Android 8.0+）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- 画布总尺寸：108×108 dp
- 安全区域（中心）：66×66 dp（≈61.1%），系统裁剪可见区为 72×72 dp
- 前景层：主体居中，控制在安全区内避免被启动器形状裁剪
- 背景层：纯色或图片，本脚本使用品牌主色蓝 #085EF3

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Web Maskable 图标规范
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- 安全区域为中心 80%，主体缩放到画布 80% 居中
- 确保不同浏览器形状裁剪（圆形/圆角方形）下主体完整可见

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    # 默认使用项目内源图，生成全平台图标
    python tools/generate_app_icons.py

    # 指定源图路径
    python tools/generate_app_icons.py --src path/to/icon.png

    # 仅生成指定平台（android/windows/web）
    python tools/generate_app_icons.py --platforms android windows

依赖：Pillow (PIL)、numpy
"""
import argparse
import logging
import sys
from pathlib import Path

import numpy as np
from PIL import Image

# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

# 项目根目录（脚本位于 tools/ 下，父目录即项目根）
PROJECT_ROOT = Path(__file__).resolve().parent.parent

# 源图标默认路径
DEFAULT_SRC = PROJECT_ROOT / "temp_references" / "loyshowdownicon.png"

# 各平台输出根目录
ANDROID_RES = PROJECT_ROOT / "android" / "app" / "src" / "main" / "res"
WINDOWS_RES = PROJECT_ROOT / "windows" / "runner" / "resources"
WEB_ROOT = PROJECT_ROOT / "web"

# 品牌主色（取自图标主体中心像素），用于自适应图标背景层
BRAND_COLOR_HEX = "#085EF3"  # RGB(8, 94, 243)

# 白底转透明的阈值配置
# 源图背景像素 min(R,G,B) 在 248~255 之间，主体深色 min 远低于此。
# 设定双阈值：高于 WHITE_HIGH 视为纯白(透明)，低于 WHITE_LOW 视为纯主体(不透明)，
# 中间线性过渡，保留主体边缘的抗锯齿过渡像素。
WHITE_HIGH = 248  # >= 此值视为背景（透明）
WHITE_LOW = 220   # <= 此值视为主体（不透明）

# Android 传统图标密度→尺寸映射（px）
ANDROID_DENSITIES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}

# Android 自适应图标前景图密度→画布尺寸映射（px，对应 108dp）
ANDROID_FOREGROUND_DENSITIES = {
    "mipmap-mdpi": 108,
    "mipmap-hdpi": 162,
    "mipmap-xhdpi": 216,
    "mipmap-xxhdpi": 324,
    "mipmap-xxxhdpi": 432,
}
# 自适应图标安全区域占比（66/108 ≈ 0.611），前景主体缩放到画布的此比例
ADAPTIVE_SAFE_RATIO = 0.611

# Windows ICO 包含的尺寸
ICO_SIZES = [16, 32, 48, 64, 128, 256]

# Web 图标尺寸
WEB_FAVICON_SIZE = 16
WEB_ICON_SIZES = [192, 512]
# Maskable 图标主体占比（安全区 80%）
MASKABLE_SAFE_RATIO = 0.80

# 自适应图标背景颜色资源 XML 内容
# 放置在 res/values/ic_launcher_background.xml，供 mipmap-anydpi-v26/ic_launcher.xml 引用
BACKGROUND_COLOR_XML = """<?xml version="1.0" encoding="utf-8"?>
<!-- 自适应图标背景层颜色（品牌主色蓝，取自图标主体中心像素）。
     前景层为透明主体，叠加在蓝色背景上形成完整自适应图标。
     Android 8.0+ 启动器会按系统形状（圆形/圆角方形等）裁剪外层。 -->
<resources>
    <color name="ic_launcher_background">{color}</color>
</resources>
""".format(color=BRAND_COLOR_HEX)

# 自适应图标 mipmap-anydpi-v26/ic_launcher.xml 配置
# 引用前景 drawable 与背景颜色，由 Android 系统在 API 26+ 合成
ADAPTIVE_ICON_XML = """<?xml version="1.0" encoding="utf-8"?>
<!-- Android 8.0+ 自适应图标：前景层(主体) + 背景层(品牌色)。
     - foreground: 引用 mipmap 下的 ic_launcher_foreground drawable
     - background: 引用 values 中的 ic_launcher_background 颜色
     系统按启动器形状自动裁剪外层 18dp 边距区域。 -->
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
"""

# 自适应图标 round 变体（圆形启动器），共用同一前景+背景
ADAPTIVE_ICON_ROUND_XML = ADAPTIVE_ICON_XML  # 圆形与默认使用相同配置

# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
log = logging.getLogger("icon_gen")


# ══════════════════════════════════════════════════════════════
# 源图预处理
# ══════════════════════════════════════════════════════════════

def detect_subject_bbox(img: Image.Image) -> tuple[int, int, int, int]:
    """自动检测非白色主体边界框。

    通过扫描像素 min(R,G,B) < 240 判定为主体，返回 (left, top, right, bottom)。
    若检测失败（整图全白）则回退到整图边界。
    """
    arr = np.array(img.convert("RGB"))
    # 主体判定：任意通道 < 240 视为非白
    mask = np.any(arr < 240, axis=2)
    if not mask.any():
        log.warning("未检测到主体（整图近白），使用整图边界")
        return 0, 0, img.width - 1, img.height - 1
    rows = np.any(mask, axis=1)
    cols = np.any(mask, axis=0)
    top = int(np.where(rows)[0][0])
    bottom = int(np.where(rows)[0][-1])
    left = int(np.where(cols)[0][0])
    right = int(np.where(cols)[0][-1])
    return left, top, right, bottom


def white_to_transparent(img: Image.Image) -> Image.Image:
    """白色背景转透明（带羽化过渡）。

    算法：
        alpha = clip((WHITE_HIGH - min(R,G,B)) * 255 / (WHITE_HIGH - WHITE_LOW), 0, 255)
    - min >= WHITE_HIGH → alpha=0（纯白透明）
    - min <= WHITE_LOW  → alpha=255（主体不透明）
    - 中间值线性过渡，保留边缘抗锯齿
    """
    arr = np.array(img.convert("RGB")).astype(np.float32)
    min_channel = arr.min(axis=2)  # (H, W)，越大越白
    # 线性映射到 alpha
    alpha = np.clip(
        (WHITE_HIGH - min_channel) * (255.0 / (WHITE_HIGH - WHITE_LOW)),
        0, 255,
    ).astype(np.uint8)
    rgba = np.dstack([arr.astype(np.uint8), alpha])
    return Image.fromarray(rgba, "RGBA")


def build_square_icon(src: Image.Image) -> Image.Image:
    """源图预处理：裁剪主体 → 白底转透明 → 居中放入正方形透明画布。

    返回 RGBA 正方形图标，边长 = max(主体宽, 主体高)。
    """
    bbox = detect_subject_bbox(src)
    left, top, right, bottom = bbox
    log.info(
        "主体边界框: left=%d top=%d right=%d bottom=%d (主体 %dx%d)",
        left, top, right, bottom, right - left + 1, bottom - top + 1,
    )
    # 裁剪主体区域
    cropped = src.crop((left, top, right + 1, bottom + 1))
    # 白底转透明
    transparent = white_to_transparent(cropped)
    # 居中放入正方形画布（边长=主体最大边）
    side = max(transparent.width, transparent.height)
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    offset = ((side - transparent.width) // 2, (side - transparent.height) // 2)
    canvas.paste(transparent, offset, transparent)
    log.info("生成正方形透明图标: %dx%d", side, side)
    return canvas


def paste_subject_on_canvas(subject: Image.Image, canvas_size: int,
                            subject_ratio: float) -> Image.Image:
    """将主体按比例缩放后居中放到指定尺寸的透明画布上。

    Args:
        subject: 透明背景的主体图（正方形）
        canvas_size: 目标画布尺寸
        subject_ratio: 主体占画布的比例（0~1）

    用于自适应图标前景（ratio≈0.611）与 maskable 图标（ratio≈0.80）。
    """
    target_size = int(canvas_size * subject_ratio)
    # 用 LANCZOS 高质量缩放，保持透明度
    scaled = subject.resize((target_size, target_size), Image.LANCZOS)
    canvas = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    offset = ((canvas_size - target_size) // 2, (canvas_size - target_size) // 2)
    canvas.paste(scaled, offset, scaled)
    return canvas


# ══════════════════════════════════════════════════════════════
# 平台生成函数
# ══════════════════════════════════════════════════════════════

def generate_android_legacy(square_icon: Image.Image) -> None:
    """生成 Android 传统启动器图标（mipmap-*/ic_launcher.png，5 密度）。"""
    log.info("── 生成 Android 传统图标 ──")
    for density, size in ANDROID_DENSITIES.items():
        out_dir = ANDROID_RES / density
        out_dir.mkdir(parents=True, exist_ok=True)
        out_path = out_dir / "ic_launcher.png"
        # 传统图标：主体填满整个画布（透明背景）
        resized = square_icon.resize((size, size), Image.LANCZOS)
        resized.save(out_path, "PNG")
        log.info("  %s/ic_launcher.png (%dx%d)", density, size, size)


def generate_android_adaptive(square_icon: Image.Image) -> None:
    """生成 Android 8.0+ 自适应图标（前景图 + 背景色 + 配置 XML）。

    前景图：主体居中占安全区（~61.1%），背景透明。
    背景层：颜色资源 values/ic_launcher_background.xml（品牌蓝）。
    配置：mipmap-anydpi-v26/ic_launcher.xml 与 ic_launcher_round.xml。
    """
    log.info("── 生成 Android 自适应图标 ──")

    # 1. 生成前景图（5 密度）
    for density, canvas_size in ANDROID_FOREGROUND_DENSITIES.items():
        out_dir = ANDROID_RES / density
        out_dir.mkdir(parents=True, exist_ok=True)
        fg_path = out_dir / "ic_launcher_foreground.png"
        # 主体缩放到安全区比例，居中放置在透明画布上
        fg = paste_subject_on_canvas(square_icon, canvas_size, ADAPTIVE_SAFE_RATIO)
        fg.save(fg_path, "PNG")
        log.info("  %s/ic_launcher_foreground.png (%dx%d, 主体占比 %.1f%%)",
                 density, canvas_size, canvas_size, ADAPTIVE_SAFE_RATIO * 100)

    # 2. 生成背景颜色资源
    values_dir = ANDROID_RES / "values"
    values_dir.mkdir(parents=True, exist_ok=True)
    bg_path = values_dir / "ic_launcher_background.xml"
    bg_path.write_text(BACKGROUND_COLOR_XML, encoding="utf-8")
    log.info("  values/ic_launcher_background.xml (颜色 %s)", BRAND_COLOR_HEX)

    # 3. 生成 anydpi-v26 配置 XML（默认 + round 变体）
    v26_dir = ANDROID_RES / "mipmap-anydpi-v26"
    v26_dir.mkdir(parents=True, exist_ok=True)
    (v26_dir / "ic_launcher.xml").write_text(ADAPTIVE_ICON_XML, encoding="utf-8")
    (v26_dir / "ic_launcher_round.xml").write_text(ADAPTIVE_ICON_ROUND_XML, encoding="utf-8")
    log.info("  mipmap-anydpi-v26/ic_launcher.xml + ic_launcher_round.xml")


def generate_windows(square_icon: Image.Image) -> None:
    """生成 Windows 应用图标 app_icon.ico（多尺寸嵌入）。"""
    log.info("── 生成 Windows 图标 ──")
    WINDOWS_RES.mkdir(parents=True, exist_ok=True)
    out_path = WINDOWS_RES / "app_icon.ico"
    # Windows 图标背景：透明（与品牌一致）。如需白底可在此处合成。
    # ICO 支持多尺寸，PIL 会自动嵌入所有指定尺寸。
    sizes = [(s, s) for s in ICO_SIZES]
    square_icon.save(out_path, format="ICO", sizes=sizes)
    log.info("  app_icon.ico (尺寸: %s)", ICO_SIZES)


def generate_web(square_icon: Image.Image) -> None:
    """生成 Web 图标（favicon + icons/Icon-192/512 + maskable 变体）。"""
    log.info("── 生成 Web 图标 ──")

    # favicon.png（16×16，透明）
    fav_path = WEB_ROOT / "favicon.png"
    square_icon.resize((WEB_FAVICON_SIZE, WEB_FAVICON_SIZE), Image.LANCZOS).save(fav_path, "PNG")
    log.info("  favicon.png (%dx%d)", WEB_FAVICON_SIZE, WEB_FAVICON_SIZE)

    # icons/ 目录
    icons_dir = WEB_ROOT / "icons"
    icons_dir.mkdir(parents=True, exist_ok=True)

    # 普通图标（主体填满画布，透明背景）
    for size in WEB_ICON_SIZES:
        p = icons_dir / f"Icon-{size}.png"
        square_icon.resize((size, size), Image.LANCZOS).save(p, "PNG")
        log.info("  icons/Icon-%d.png (%dx%d)", size, size, size)

    # Maskable 图标（主体缩放到 80% 居中，符合 PWA maskable 安全区规范）
    for size in WEB_ICON_SIZES:
        p = icons_dir / f"Icon-maskable-{size}.png"
        m = paste_subject_on_canvas(square_icon, size, MASKABLE_SAFE_RATIO)
        m.save(p, "PNG")
        log.info("  icons/Icon-maskable-%d.png (%dx%d, 主体占比 %.0f%%)",
                 size, size, size, MASKABLE_SAFE_RATIO * 100)


# ══════════════════════════════════════════════════════════════
# 主入口
# ══════════════════════════════════════════════════════════════

def main() -> int:
    parser = argparse.ArgumentParser(description="从品牌图标生成各平台标准应用图标")
    parser.add_argument("--src", type=Path, default=DEFAULT_SRC,
                        help=f"源图标路径（默认: {DEFAULT_SRC}）")
    parser.add_argument("--platforms", nargs="+", default=["android", "windows", "web"],
                        choices=["android", "windows", "web"],
                        help="要生成的平台（默认全部）")
    args = parser.parse_args()

    src_path: Path = args.src
    if not src_path.exists():
        log.error("源图标不存在: %s", src_path)
        return 1

    log.info("═══════════════════════════════════════════════════════")
    log.info("开始生成应用图标")
    log.info("源图: %s", src_path)
    log.info("平台: %s", ", ".join(args.platforms))
    log.info("═══════════════════════════════════════════════════════")

    # 加载并预处理源图
    src = Image.open(src_path)
    log.info("源图原始尺寸: %s, 模式: %s", src.size, src.mode)
    square_icon = build_square_icon(src)

    # 按平台生成
    if "android" in args.platforms:
        generate_android_legacy(square_icon)
        generate_android_adaptive(square_icon)
    if "windows" in args.platforms:
        generate_windows(square_icon)
    if "web" in args.platforms:
        generate_web(square_icon)

    log.info("═══════════════════════════════════════════════════════")
    log.info("✓ 全部图标生成完成")
    log.info("═══════════════════════════════════════════════════════")
    return 0


if __name__ == "__main__":
    sys.exit(main())