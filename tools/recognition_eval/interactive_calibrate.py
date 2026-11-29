# -*- coding: utf-8 -*-
"""首发槽位交互式标定工具（底边锚定口径）。

用法：python tools/recognition_eval/interactive_calibrate.py --frame 你的首发截图.png

界面：
  左 = 真实截图（可缩放）；槽位上叠加合成的头像素材（半透明蓝框=当前标定框、黄线=素材底边锚）。
  滑块三参数：
    渲染缩放   素材画布高 = 框高 × scale（初始 1.55）
    底边位置   素材画布底边 y = 框底 − gap × H（初始 0.008）
    列中心     我方列中心 x（ratio of W，敌方镜像 1−x）
  「应用到标定档」把滑块换算的 24 槽 ratio 写入 regions_mobile_*.json（吸附最近比档）。
  「导出 JSON」只输出提案不写档。

素材来源：exports/ml_pack_partner_v2_1/images（truth 有则按槽贴对应精灵，否则顺序贴）。
"""
import argparse
import json
import sys
import tkinter as tk
from pathlib import Path
from PIL import Image, ImageDraw, ImageTk

REPO = Path(__file__).resolve().parents[2]
BUCKETS = [
    (REPO / "assets/config/regions_mobile_2_33(2670x1200).json", 2670.0 / 1200.0),
    (REPO / "assets/config/regions_mobile_2_17(2340x1080).json", 2340.0 / 1080.0),
    (REPO / "assets/config/regions_pc_1_60(1920x1200).json", 1920.0 / 1200.0),
]
PACK_IMAGES = REPO / "exports/ml_pack_partner_v2_1/images"


def snap(w, h):
    return min(BUCKETS, key=lambda b: abs(b[1] - w / h))


class App:
    def __init__(self, root, frame_path):
        self.frame_path = Path(frame_path)
        self.im = Image.open(self.frame_path).convert("RGB")
        self.w, self.h = self.im.size
        self.bucket_path, _ = snap(self.w, self.h)
        self.regions = json.loads(self.bucket_path.read_text(encoding="utf-8"))["regions"]
        self.sprites = []
        for p in sorted(PACK_IMAGES.glob("*.webp"))[:12]:
            if "__shiny" not in p.name and "_" + p.stem.split(".")[0] not in p.stem:
                with Image.open(p) as s:
                    self.sprites.append(s.convert("RGBA").resize((128, 128), Image.LANCZOS))
            if len(self.sprites) >= 12:
                break

        self.scale_k = tk.DoubleVar(value=1.55)
        self.gap = tk.DoubleVar(value=0.008)
        self.colx = tk.DoubleVar(value=0.0862)
        self.show_overlay = tk.BooleanVar(value=True)

        root.title("首发槽位交互标定（底边锚定）")
        bar = tk.Frame(root)
        bar.pack(fill=tk.X)
        for label, var, a, b, res in (("渲染缩放", self.scale_k, 1.0, 2.5, 0.01),
                                      ("底边gap", self.gap, -0.05, 0.08, 0.001),
                                      ("我方列中心x", self.colx, 0.03, 0.15, 0.0005)):
            tk.Label(bar, text=label).pack(side=tk.LEFT)
            tk.Scale(bar, variable=var, from_=a, to=b, resolution=res,
                     orient=tk.HORIZONTAL, length=200, command=lambda _v: self.redraw()).pack(side=tk.LEFT)
        tk.Checkbutton(bar, text="显示叠加", variable=self.show_overlay,
                       command=self.redraw).pack(side=tk.LEFT)
        tk.Button(bar, text="导出 JSON", command=self.export).pack(side=tk.RIGHT)
        tk.Button(bar, text="应用到标定档", command=self.apply).pack(side=tk.RIGHT)

        self.canvas = tk.Canvas(root, width=1400, height=800, bg="black")
        self.canvas.pack(fill=tk.BOTH, expand=True)
        self.canvas.bind("<Button-1>", self.click)
        self.view_scale = 1.0
        self.redraw()

    def click(self, ev):
        """点击 = 设置我方列中心 x（把某个位置对齐某个位置的落地：点一下槽内头像中心）。"""
        x = ev.x / self.view_scale / self.disp_scale
        self.colx.set(round(x / self.w, 4))
        self.redraw()

    def current_boxes(self):
        """由列中心 + 档内行/尺寸常量推 12 槽框（像素）。"""
        regs = self.regions
        base = regs["left_pet_1_avatar"]
        bw = base["width_ratio"] * self.w
        bh = base["height_ratio"] * self.h
        out = []
        for slot in range(1, 7):
            for side in ("left", "right"):
                r = regs[f"{side}_pet_{slot}_avatar"]
                t = r["top_ratio"] * self.h
                cx = self.colx.get() * self.w if side == "left" else (1 - self.colx.get()) * self.w
                out.append((side, slot, cx - bw / 2, t, cx + bw / 2, t + bh))
        return out

    def redraw(self):
        disp_w = 1400
        self.disp_scale = disp_w / self.w
        disp = self.im.resize((disp_w, int(self.h * self.disp_scale)), Image.LANCZOS).copy()
        dr = ImageDraw.Draw(disp)
        if self.show_overlay.get():
            vs = self.disp_scale
            boxes = self.current_boxes()
            for i, (side, slot, l, t, r, b) in enumerate(boxes):
                dr.rectangle([l * vs, t * vs, r * vs, b * vs], outline="red", width=3)
                sp = self.sprites[i % len(self.sprites)]
                ch = int((b - t) * self.scale_k.get() * vs)
                sw = int(sp.width * ch / sp.height)
                spr = sp.resize((max(1, sw), max(1, ch)), Image.LANCZOS)
                cx = (l + r) / 2 * vs
                by = b * vs - self.gap.get() * self.h * vs
                tmp = Image.new("RGBA", disp.size, (0, 0, 0, 0))
                tmp.paste(spr, (int(cx - sw / 2), int(by - ch)), spr)
                disp = Image.alpha_composite(disp.convert("RGBA"), tmp).convert("RGB")
                dr = ImageDraw.Draw(disp)
                dr.line([(l * vs - 20, by), (r * vs + 20, by)], fill="yellow", width=2)
                dr.text((l * vs, t * vs - 14), f"{'我' if side=='left' else '敌'}{slot}", fill="lime")
        self.photo = ImageTk.PhotoImage(disp)
        self.canvas.delete("all")
        self.canvas.create_image(0, 0, image=self.photo, anchor=tk.NW)
        self.canvas.config(width=disp.width, height=min(900, disp.height))

    def proposal(self):
        """滑块 → 24 槽 ratio 提案（行 top/尺寸取档常量，列中心/底边由参数定）。"""
        regs = self.regions
        out = {}
        bw = regs["left_pet_1_avatar"]["width_ratio"]
        bh = regs["left_pet_1_avatar"]["height_ratio"]
        for slot in range(1, 7):
            for side in ("left", "right"):
                r = regs[f"{side}_pet_{slot}_avatar"]
                # 底边 gap 移到 top：新 top = 旧底 − gap − 高（保持框高不变，底边定义随 gap）
                new_top = r["top_ratio"] - self.gap.get()
                cx = self.colx.get() if side == "left" else 1 - self.colx.get()
                out[f"{side}_pet_{slot}_avatar"] = {
                    "left_ratio": round(cx - bw / 2, 4),
                    "top_ratio": round(new_top, 4),
                    "width_ratio": bw,
                    "height_ratio": bh,
                }
        return out

    def export(self):
        p = self.proposal()
        f = self.frame_path.with_suffix(".calibration_proposal.json")
        f.write_text(json.dumps({"frame": str(self.frame_path), "bucket": self.bucket_path.name,
                                 "params": {"scale": self.scale_k.get(), "gap": self.gap.get(),
                                            "colx": self.colx.get()},
                                 "regions": p}, ensure_ascii=False, indent=1), encoding="utf-8")
        print("proposal ->", f)

    def apply(self):
        doc = json.loads(self.bucket_path.read_text(encoding="utf-8"))
        doc["regions"].update(self.proposal())
        self.bucket_path.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")
        print("applied ->", self.bucket_path.name)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--frame", required=True)
    args = ap.parse_args()
    root = tk.Tk()
    App(root, args.frame)
    root.mainloop()


if __name__ == "__main__":
    sys.exit(main())
