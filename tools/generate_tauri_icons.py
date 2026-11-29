"""生成 Tauri 桌面端图标（desktop/src-tauri/icons/）。

源图：assets/icons/app_logo.png
产出（对齐 tauri.conf.json bundle.icons 清单）：
- icon.ico（Windows 多尺寸 16/32/48/64/128/256）
- 32x32.png / 128x128.png / 128x128@2x.png（256px）
- icon.icns（macOS；Windows 构建不需要，若源图不可用则跳过）
"""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "assets" / "icons" / "app_logo.png"
OUT = ROOT / "desktop" / "src-tauri" / "icons"

ICO_SIZES = [16, 32, 48, 64, 128, 256]


def main() -> int:
    if not SRC.exists():
        print(f"[icons] 源图不存在，跳过: {SRC}")
        return 1

    OUT.mkdir(parents=True, exist_ok=True)
    img = Image.open(SRC).convert("RGBA")

    # 非正方形则居中放入正方形画布（避免拉伸变形）
    side = max(img.width, img.height)
    if img.width != img.height:
        canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        canvas.paste(img, ((side - img.width) // 2, (side - img.height) // 2), img)
        img = canvas

    # Windows .ico（多尺寸）
    ico = img.resize((256, 256), Image.LANCZOS)
    ico.save(OUT / "icon.ico", format="ICO", sizes=[(s, s) for s in ICO_SIZES])
    print(f"[icons] icon.ico ({ICO_SIZES})")

    # PNG 规格（32 / 128 / 128@2x=256）
    for name, size in [("32x32.png", 32), ("128x128.png", 128), ("128x128@2x.png", 256)]:
        img.resize((size, size), Image.LANCZOS).save(OUT / name, "PNG")
        print(f"[icons] {name} ({size}x{size})")

    # macOS icns：Pillow 不支持写 icns，源图不可用则提示（Windows 构建不阻塞）
    try:
        # 尝试用 Pillow 内置 icns 支持（部分版本支持读取，不保证写入）
        img.save(OUT / "icon.icns", format="ICNS")
        print("[icons] icon.icns")
    except Exception as e:  # noqa: BLE001
        print(f"[icons] icon.icns 生成失败（Windows 构建可忽略）: {e}")

    print("[icons] ✓ 完成")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
