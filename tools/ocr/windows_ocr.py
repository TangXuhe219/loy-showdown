"""Windows OCR 工具 — 通过 pytesseract 实现中文 OCR。

实际实现效果：
- 接收截图文件路径 + 裁剪区域坐标，输出识别到的文字块（JSON）
- 使用 Tesseract OCR 引擎（需预先安装）+ pytesseract Python 包
- 支持中文（chi_sim）+ 英文混合识别
- 裁剪区域由 Dart 侧计算好绝对像素坐标传入

依赖安装：
  1. 安装 Tesseract OCR：https://github.com/UB-Mannheim/tesseract/wiki
     （安装时勾选中文语言包，或手动下载 chi_sim.traineddata 放到 tessdata 目录）
  2. pip install pytesseract pillow

用法：
  python windows_ocr.py --image <path> --x <x> --y <y> --width <w> --height <h>
  输出 JSON 到 stdout：{"blocks": [{"text": "...", "left": x, "top": y, "width": w, "height": h}]}
  支持 --x=0 --y=0 --width=0 --height=0 表示识别整张图片。
"""

import argparse
import json
import sys

try:
    from PIL import Image
    import pytesseract
except ImportError as e:
    print(json.dumps({"error": f"缺少依赖: {e}。请执行: pip install pytesseract pillow"}), flush=True)
    sys.exit(1)


def recognize(image_path: str, x: int, y: int, width: int, height: int) -> dict:
    """对指定区域执行 OCR 识别，返回文字块列表。"""
    try:
        img = Image.open(image_path)
    except Exception as e:
        return {"error": f"图片打开失败: {e}"}

    # 裁剪区域（全图时跳过裁剪）
    if width > 0 and height > 0:
        # 确保裁剪区域在图片范围内
        x = max(0, min(x, img.width - 1))
        y = max(0, min(y, img.height - 1))
        w = min(width, img.width - x)
        h = min(height, img.height - y)
        if w <= 0 or h <= 0:
            return {"error": "裁剪区域无效"}
        img = img.crop((x, y, x + w, y + h))

    # OCR 识别（中文 + 英文）
    try:
        data = pytesseract.image_to_data(
            img,
            lang='chi_sim+eng',
            output_type=pytesseract.Output.DICT,
            config='--psm 6'  # 假设为统一的文字块
        )
    except Exception as e:
        return {"error": f"OCR 识别失败: {e}。请确认 Tesseract 已安装且中文语言包可用。"}

    # 构建结果
    blocks = []
    for i in range(len(data['text'])):
        text = data['text'][i].strip()
        if not text:
            continue
        conf = int(data['conf'][i])
        if conf < 20:  # 过滤低置信度结果
            continue
        blocks.append({
            "text": text,
            "left": data['left'][i] + (0 if width <= 0 else x),
            "top": data['top'][i] + (0 if height <= 0 else y),
            "width": data['width'][i],
            "height": data['height'][i],
            "confidence": conf,
        })

    return {"blocks": blocks, "count": len(blocks)}


def main():
    parser = argparse.ArgumentParser(description='Windows OCR 工具')
    parser.add_argument('--image', required=True, help='截图文件路径')
    parser.add_argument('--x', type=int, default=0, help='裁剪区域左上角 X')
    parser.add_argument('--y', type=int, default=0, help='裁剪区域左上角 Y')
    parser.add_argument('--width', type=int, default=0, help='裁剪区域宽度（0=全图）')
    parser.add_argument('--height', type=int, default=0, help='裁剪区域高度（0=全图）')
    args = parser.parse_args()

    result = recognize(args.image, args.x, args.y, args.width, args.height)
    print(json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()