"""把 loy_showdown 图标的底色从透明/品牌蓝改为白色。

背景：
    原图标为「透明背景 + 品牌蓝字母 S」。在 Android adaptive icon 中，
    背景层 ic_launcher_background.xml = #085EF3（品牌蓝），与蓝色 S 字母
    完全融合导致看不清。PWA maskable 图标同样依赖 manifest 的
    background_color 兜底，也存在蓝底蓝字问题。

方案：
    1. 对所有「单层图标」（PWA Icon/favicon/Android 旧版 ic_launcher.png）：
       读取原 PNG（透明 + 蓝字 S），合成到纯白背景上，输出「白底 + 蓝字 S」。
       100% 保留原 S 的形状、大小、位置、颜色，只把透明像素替换为白色。
    2. 对 Android adaptive icon 前景层 ic_launcher_foreground.png：
       保持透明不变。adaptive icon 的白底由背景层
       ic_launcher_background.xml = #FFFFFF 提供，前景层必须透明以符合
       adaptive icon 分层设计规范。

使用：
    python tools/regenerate_icons.py

注意：
    本脚本为一次性图标重生工具，幂等可重复执行。
    如需后续调整 S 形状，需要重新设计源 SVG（项目当前无 512x512 app 图标 SVG 源）。
"""

from PIL import Image
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def composite_on_white(src_path: Path) -> None:
    """把透明背景 PNG 合成到纯白背景上，保留前景像素不变。

    实现：创建与原图同尺寸的纯白 RGBA 画布，用 Image.alpha_composite
    把原图（含 alpha 通道）叠加到白底上，最后转 RGB（背景已不透明，
    去掉 alpha 通道可减小文件体积）。
    """
    img = Image.open(src_path).convert("RGBA")
    white_bg = Image.new("RGBA", img.size, (255, 255, 255, 255))
    result = Image.alpha_composite(white_bg, img).convert("RGB")
    result.save(src_path, "PNG", optimize=True)
    print(f"  ✓ {src_path.relative_to(PROJECT_ROOT)}  ({img.size[0]}x{img.size[1]})")


def main() -> None:
    # 需要白底烧入的图标清单（单层图标，无背景层兜底）
    targets = [
        # Web PWA 图标
        "web/favicon.png",
        "web/icons/Icon-192.png",
        "web/icons/Icon-512.png",
        "web/icons/Icon-maskable-192.png",
        "web/icons/Icon-maskable-512.png",
        # Android 旧版启动器图标（Android 7.0 及以下，非 adaptive）
        "android/app/src/main/res/mipmap-mdpi/ic_launcher.png",
        "android/app/src/main/res/mipmap-hdpi/ic_launcher.png",
        "android/app/src/main/res/mipmap-xhdpi/ic_launcher.png",
        "android/app/src/main/res/mipmap-xxhdpi/ic_launcher.png",
        "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png",
    ]

    print("开始重生图标（透明底 → 白底）...")
    for rel in targets:
        p = PROJECT_ROOT / rel
        if not p.exists():
            print(f"  ✗ 跳过（文件不存在）: {rel}")
            continue
        composite_on_white(p)

    # 提示：ic_launcher_foreground.png 保持透明，由 ic_launcher_background.xml 提供白底
    print("\n注意: ic_launcher_foreground.png 保持透明未修改。")
    print("      Android adaptive icon 白底由 ic_launcher_background.xml = #FFFFFF 提供。")
    print("      请确保已同步修改 android/.../values/ic_launcher_background.xml。")
    print("\n完成。")


if __name__ == "__main__":
    main()
