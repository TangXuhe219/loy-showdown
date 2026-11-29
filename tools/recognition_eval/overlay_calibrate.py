# -*- coding: utf-8 -*-
"""叠加式标定工具 v2：自己的截图 + 逐槽换对比头像 + 逐槽独立调整。

操作：
  [打开截图] 选你设备的首发/对局截图（自动吸附最近标定档）
  左键点击槽位 = 选中（黄框高亮）
  选中后拖动 = 移动该槽        滚轮 = 缩放该槽框（等比）
  Shift+滚轮 = 只缩放该槽参考素材大小    方向键 = 微调 1px
  右键槽位 = 换该槽的对比头像图          Tab = 选中下一槽
  [导出标定] 每槽独立输出 left/top/width/height ratio（--apply 直接写标定档）
"""
import argparse
import csv
import json
import sys
import tkinter as tk
from pathlib import Path
from tkinter import filedialog
from PIL import Image, ImageDraw, ImageTk

REPO = Path(__file__).resolve().parents[2]
BUCKETS = [
    (REPO / "assets/config/regions_mobile_2_33(2670x1200).json", 2670.0 / 1200.0),
    (REPO / "assets/config/regions_mobile_2_17(2340x1080).json", 2340.0 / 1080.0),
    (REPO / "assets/config/regions_pc_1_60(1920x1200).json", 1920.0 / 1200.0),
]
PACK_IMAGES = REPO / "exports/ml_pack_partner_v2_1/images"
TRUTH_CSV = REPO / "exports/ml_pack_partner_v2_1/eval_realframes/truth.csv"
MANIFEST_CSV = REPO / "exports/ml_pack_partner_v2_1/mapping/manifest.csv"
OUT_DIR = REPO / "exports/avatar_box_diagnosis"
SCENES = ["lineup", "battle", "battle7"]
SCENE_KEYS = {
    "lineup": [f"{s}_pet_{i}_avatar" for s in ("left", "right") for i in range(1, 7)],
    "battle": ["ally_pet_avatar", "enemy_pet_avatar"],
    "battle7": ["battle7_ally_pet_avatar", "battle7_enemy_pet_avatar"],
}


def snap(w, h):
    return min(BUCKETS, key=lambda b: abs(b[1] - w / h))


def load_truth_sprites(frame_stem):
    out = {}
    if not TRUTH_CSV.exists() or not MANIFEST_CSV.exists():
        return out
    man = {}
    for r in csv.DictReader(open(MANIFEST_CSV, encoding="utf-8-sig")):
        if r["shiny"] == "False" and (r["pet_name"], r["form_name"]) not in man:
            man[(r["pet_name"], r["form_name"])] = r["label_file"].split("/")[-1]
    for t in csv.DictReader(open(TRUTH_CSV, encoding="utf-8-sig")):
        if t["frame"] != frame_stem:
            continue
        name = man.get((t["pet_name"], t["form_name"]))
        if name and (PACK_IMAGES / name).exists():
            out[int(t["slot"])] = str(PACK_IMAGES / name)
    return out


class App:
    def __init__(self, root, frame_path, scene, apply):
        self.root = root
        self.apply_flag = apply
        self.scene = scene
        self.frame_path = Path(frame_path) if frame_path else None
        self.alpha = tk.DoubleVar(value=0.55)
        self.show_sprites = tk.BooleanVar(value=True)   # 素材对比层开关
        self.sel = None            # 兼容保留
        self.boxes = {}            # key -> [l, t, w, h] 像素（由圆+相对关系派生）＝唯一标定产物
        self.sprite_img = {}       # key -> PIL RGBA
        self.show_circle = True    # 圆圈=对齐目标，默认显示（C 键切换）
        self.active_col = "left"   # 参数面板当前作用的列
        self.circle = {"left": {}, "right": {}}  # 圆锚（对齐目标）：cx=圆心X, y0=首行圆心Y, d=直径, step=行距
        self.spm = {"left": {}, "right": {}}     # 素材层（对比参考）：sx, sy, step(独立行距), ssize(px)
        self.sprite_bb = {}   # key -> (dx,dy,w,h) 素材内容 bbox（归一，相对图中心）——框推导用

        root.title("叠加标定 v8（圆锚：对齐圆圈，框自动派生）")
        bar = tk.Frame(root)
        bar.pack(fill=tk.X)
        tk.Button(bar, text="打开截图…", command=self.open_frame).pack(side=tk.LEFT)
        for sc in SCENES:
            tk.Button(bar, text=sc, command=lambda sc=sc: self.set_scene(sc)).pack(side=tk.LEFT)
        self.scene_lbl = tk.Label(bar, text=f"当前:{self.scene}")
        self.scene_lbl.pack(side=tk.LEFT, padx=8)
        tk.Label(bar, text="素材透明度").pack(side=tk.LEFT)
        tk.Scale(bar, variable=self.alpha, from_=0.1, to=0.95, resolution=0.05,
                 orient=tk.HORIZONTAL, length=140, command=lambda _v: self.redraw()).pack(side=tk.LEFT)
        tk.Button(bar, text="导出标定", command=self.export).pack(side=tk.RIGHT)
        self.hint = tk.Label(root, text="调整全在右侧面板：滑块=粗调，±按钮=微调 | 画面拖动=整列平移 | 右键槽=换对比图 | C=圆圈开关")
        self.hint.pack(fill=tk.X)

        # 右侧参数面板（先 pack 面板再建画布，固定宽度防挤压）
        panel = tk.Frame(root, width=380, bd=2, relief=tk.GROOVE)
        panel.pack(side=tk.RIGHT, fill=tk.Y)
        panel.pack_propagate(False)
        self.mode_lbl = tk.Label(panel, text="", font=("msyh", 11, "bold"))
        self.mode_lbl.pack(fill=tk.X)
        modebtn = tk.Frame(panel)
        modebtn.pack(fill=tk.X)
        tk.Button(modebtn, text="调框层(标定产物)", command=lambda: self.set_mode("box")).pack(side=tk.LEFT, fill=tk.X, expand=1)
        tk.Button(modebtn, text="调素材层(对比参考)", command=lambda: self.set_mode("sprite")).pack(side=tk.LEFT, fill=tk.X, expand=1)
        self.col_sel_lbl = tk.Label(panel, text="")
        self.col_sel_lbl.pack(fill=tk.X)
        colbtn = tk.Frame(panel)
        colbtn.pack(fill=tk.X)
        tk.Button(colbtn, text="我方列", command=lambda: self.set_active_col("left")).pack(side=tk.LEFT, fill=tk.X, expand=1)
        tk.Button(colbtn, text="敌方列", command=lambda: self.set_active_col("right")).pack(side=tk.LEFT, fill=tk.X, expand=1)

        # 圆圈对齐层（4 参数，对准真实圆底座）
        self.circle_panel = tk.Frame(panel)
        self.circle_panel.pack(fill=tk.X)
        self.sliders = {}
        self._make_slider(self.circle_panel, "圆心X", "cx", 0.0, 1.0, 0.0002, 0.0006, mode="circle")
        self._make_slider(self.circle_panel, "首行圆心Y", "y0", 0.0, 1.0, 0.0002, 0.0006, mode="circle")
        self._make_slider(self.circle_panel, "圆直径", "d", 0.02, 0.20, 0.0005, 0.001, mode="circle")
        self._make_slider(self.circle_panel, "行距", "step", 0.05, 0.20, 0.0005, 0.001, mode="circle")
        tk.Label(self.circle_panel, text="红框=自动推导（圆+素材像素边界），不可调").pack(fill=tk.X)
        tk.Button(self.circle_panel, text="重置圆层", command=self.reset_box).pack(fill=tk.X, pady=4)
        # 素材对比层（4 参数，行距独立于圆层）
        self.spr_panel = tk.Frame(panel)   # 初始不 pack，切到素材层时显示
        self._make_slider(self.spr_panel, "素材中心X", "sx", 0.0, 1.0, 0.0002, 0.0006, mode="sprite")
        self._make_slider(self.spr_panel, "首行素材中心Y", "sy", 0.0, 1.0, 0.0002, 0.0006, mode="sprite")
        self._make_slider(self.spr_panel, "素材行距", "step", 0.05, 0.20, 0.0005, 0.001, mode="sprite")
        self._make_slider(self.spr_panel, "素材大小px", "ssize", 20, 600, 2, 6, mode="sprite")
        tk.Button(self.spr_panel, text="素材对齐圆心(重置)", command=self.reset_sprite).pack(fill=tk.X, pady=4)

        self.canvas = tk.Canvas(root, width=1280, height=780, bg="black", highlightthickness=0)
        self.canvas.pack(fill=tk.BOTH, expand=True)
        self.canvas.bind("<Button-1>", self.on_press)
        self.canvas.bind("<B1-Motion>", self.on_drag)
        self.canvas.bind("<ButtonRelease-1>", lambda e: setattr(self, "dragging", False))
        self.canvas.bind("<Button-3>", self.pick_sprite)
        # 滚轮不绑定任何参数（精度差，用户裁定弃用）；全部调整走滑块/±按钮/拖动
        root.bind("<Left>", lambda e: self.nudge(-1, 0))
        root.bind("<Right>", lambda e: self.nudge(1, 0))
        root.bind("<Up>", lambda e: self.nudge(0, -1))
        root.bind("<Down>", lambda e: self.nudge(0, 1))
        root.bind("<c>", lambda e: self.toggle_circle())
        root.bind("<C>", lambda e: self.toggle_circle())
        self.dragging = False
        self.view_k = 1.0
        self._load_frame(self.frame_path)
        self.set_active_col("left")

    # ---- 圆锚模型：圆（对齐目标）+ 素材层（对比参考）→ 框自动推导（不可调） ----
    def _side_of(self, key):
        return "right" if key.startswith(("right", "enemy")) else "left"

    def _slot_of(self, key):
        parts = key.split("_")
        return int(parts[2]) if len(parts) > 2 and parts[2].isdigit() else 1

    def init_col_params(self):
        for side in ("left", "right"):
            keys = [k for k in self.keys if self._side_of(k) == side]
            r1 = self.regions_all[keys[0]]
            rN = self.regions_all[keys[-1]]
            n = max(1, len(keys) - 1)
            self.circle[side] = {
                "cx": r1["left_ratio"] + r1["width_ratio"] / 2,
                "y0": r1["top_ratio"] + r1["height_ratio"] / 2,
                "d": r1["height_ratio"],
                "step": ((rN["top_ratio"] + rN["height_ratio"] / 2) - (r1["top_ratio"] + r1["height_ratio"] / 2)) / n,
            }
            self.spm[side] = {
                "sx": self.circle[side]["cx"],
                "sy": self.circle[side]["y0"],
                "step": self.circle[side]["step"],
                "ssize": self.circle[side]["d"] * self.h * 1.3,
            }
        self.rebuild()

    def rebuild(self):
        # 素材层布局（独立行距）
        self.sprites_geo = {}
        for side in ("left", "right"):
            sp = self.spm[side]
            for key in [k for k in self.keys if self._side_of(k) == side]:
                i = self._slot_of(key)
                cy = (sp["sy"] + (i - 1) * sp["step"]) * self.h
                size = sp["ssize"]
                self.sprites_geo[key] = [sp["sx"] * self.w - size / 2, cy - size / 2, size, size]
        # 框推导：素材内容 bbox（映射到屏幕）在「圆心坐标系」下的包络 + 5% 余量，列内统一
        self.boxes = {}
        for side in ("left", "right"):
            c = self.circle[side]
            L = R = T = B = None
            for key in [k for k in self.keys if self._side_of(k) == side]:
                gl, gt, gw, gh = self.sprites_geo[key]
                dx, dy, bw_, bh_ = self.sprite_bb.get(key, (0, 0, 1, 1))
                if side == "right":
                    dx = -dx  # 敌方镜像显示
                ccx = gl + gw / 2 + dx * gw
                ccy = gt + gh / 2 + dy * gh
                cw, ch = bw_ * gw, bh_ * gh
                l = ccx - cw / 2 - c["cx"] * self.w
                r_ = l + cw
                t_ = ccy - ch / 2 - (c["y0"] + (self._slot_of(key) - 1) * c["step"]) * self.h
                b_ = t_ + ch
                L = l if L is None else min(L, l)
                R = r_ if R is None else max(R, r_)
                T = t_ if T is None else min(T, t_)
                B = b_ if B is None else max(B, b_)
            if L is None:
                continue
            m = 0.05
            bw = (R - L) * (1 + 2 * m)
            bh = (B - T) * (1 + 2 * m)
            ox, oy = (L + R) / 2, (T + B) / 2
            for key in [k for k in self.keys if self._side_of(k) == side]:
                i = self._slot_of(key)
                ccx = c["cx"] * self.w
                ccy = (c["y0"] + (i - 1) * c["step"]) * self.h
                self.boxes[key] = [ccx + ox - bw / 2, ccy + oy - bh / 2, bw, bh]

    def set_active_col(self, side):
        self.active_col = side
        self.col_sel_lbl.config(text=f"正在调整：{'我方(左)' if side=='left' else '敌方(右)'}列")
        self.update_sliders()

    def set_mode(self, mode):
        self.mode = mode
        if mode == "box":
            self.circle_panel.pack(fill=tk.X)
            self.spr_panel.pack_forget()
            self.mode_lbl.config(text="调圆层（对齐圆圈，框自动派生）")
        else:
            self.spr_panel.pack(fill=tk.X)
            self.circle_panel.pack_forget()
            self.mode_lbl.config(text="调素材层（对比参考，不影响标定）")
        self.update_sliders()

    def _layer_store(self, layer):
        return (self.circle if layer == "circle" else self.spm)[self.active_col]

    def update_sliders(self):
        for (layer, name), (var, _frame) in self.sliders.items():
            store = self._layer_store(layer)
            if name in store:
                var.set(store[name])

    def _make_slider(self, parent, label, key, frm, to, res, fine, mode="box"):
        layer = mode
        row = tk.Frame(parent)
        row.pack(fill=tk.X, padx=4, pady=1)
        tk.Label(row, text=label, width=10, anchor="w").pack(side=tk.LEFT)
        var = tk.DoubleVar()
        def on_slide(v):
            self._layer_store(layer)[key] = float(v)
            self.rebuild()
            self.redraw()
        tk.Scale(row, variable=var, from_=frm, to=to, resolution=res, orient=tk.HORIZONTAL,
                 length=105, command=on_slide).pack(side=tk.LEFT, fill=tk.X, expand=1)
        tk.Button(row, text="−", width=2, command=lambda: self.bump(key, -fine, layer)).pack(side=tk.LEFT)
        tk.Button(row, text="+", width=2, command=lambda: self.bump(key, fine, layer)).pack(side=tk.LEFT)
        self.sliders[(layer, key)] = (var, row)

    def bump(self, key, delta, layer=None):
        layer = layer or "circle"
        store = self._layer_store(layer)
        store[key] += delta
        self.rebuild()
        self.update_sliders()
        self.redraw()

    def reset_box(self):
        self.init_col_params()
        self.redraw()

    def reset_sprite(self):
        """素材重置=对齐圆心（行距也回到圆层行距）。"""
        for side in ("left", "right"):
            self.spm[side]["sx"] = self.circle[side]["cx"]
            self.spm[side]["sy"] = self.circle[side]["y0"]
            self.spm[side]["step"] = self.circle[side]["step"]
            self.spm[side]["ssize"] = self.circle[side]["d"] * self.h * 1.3
        self.rebuild()
        self.update_sliders()
        self.redraw()

    # ---- 载入/切换截图 ----
    def open_frame(self):
        path = filedialog.askopenfilename(title="选择你的首发/对局截图",
                                          filetypes=[("图片", "*.png *.jpg *.jpeg *.webp"), ("全部", "*.*")])
        if path:
            self._load_frame(Path(path))

    def _load_frame(self, path):
        if path is None:
            return
        self.frame_path = path
        self.im = Image.open(path).convert("RGB")
        self.w, self.h = self.im.size
        self.bucket_path, _ = snap(self.w, self.h)
        self.bucket_name = self.bucket_path.name
        self.regions_all = json.loads(self.bucket_path.read_text(encoding="utf-8"))["regions"]
        self.keys = SCENE_KEYS[self.scene]
        self.view_k = min(1280 / self.w, 780 / self.h, 1.0)
        self.sprite_img = {}
        self.sprite_bb = {}
        for key in self.keys:
            self.set_sprite(key, None)
        truth_map = load_truth_sprites(path.stem)
        for key in self.keys:
            if not key.startswith("left_pet_"):
                continue
            slot = int(key.split("_")[2])
            if slot in truth_map:
                self.set_sprite(key, truth_map[slot])
        self.scene_lbl.config(text=f"当前:{self.scene} 档:{self.bucket_name}  ({self.w}x{self.h})")
        self.init_col_params()
        self.redraw()

    def set_sprite(self, key, path):
        """设置槽位对比素材并缓存其内容 bbox（归一到图中心，供框自动推导）。"""
        if path is None:
            path = str(sorted(PACK_IMAGES.glob("*.webp"))[0])
        with Image.open(path) as s:
            img = s.convert("RGBA")
        bb = img.getchannel("A").getbbox() or (0, 0, img.width, img.height)
        w, h = img.size
        self.sprite_img[key] = img
        self.sprite_bb[key] = ((bb[0] + bb[2]) / 2 / w - 0.5,
                               (bb[1] + bb[3]) / 2 / h - 0.5,
                               (bb[2] - bb[0]) / w,
                               (bb[3] - bb[1]) / h)

    def set_scene(self, sc):
        self.scene = sc
        if self.frame_path:
            self._load_frame(self.frame_path)

    def reset_slot(self):
        self._load_frame(self.frame_path)

    def toggle_circle(self):
        self.show_circle = not self.show_circle
        self.redraw()

    def _hit(self, x, y):
        best, bd = None, 1e18
        for key, (l, t, w, h) in self.boxes.items():
            dx = x - (l + w / 2)
            dy = y - (t + h / 2)
            d = dx * dx + dy * dy
            if d < bd:
                best, bd = key, d
        return best

    # ---- 交互（两层同构：拖动=平移，滚轮=围绕列中心缩放，全部改参数后派生） ----
    def on_press(self, ev):
        x, y = ev.x / self.view_k, ev.y / self.view_k
        self.set_active_col("left" if x < self.w / 2 else "right")
        self.drag_pos = (x, y)
        self.dragging = True

    def on_drag(self, ev):
        if not getattr(self, "dragging", False):
            return
        x, y = ev.x / self.view_k, ev.y / self.view_k
        c = self.circle[self.active_col]
        c["cx"] += (x - self.drag_pos[0]) / self.w
        c["y0"] += (y - self.drag_pos[1]) / self.h
        self.drag_pos = (x, y)
        self.rebuild()
        self.update_sliders()
        self.redraw()

    def on_wheel(self, ev):
        f = 1.02 if (getattr(ev, "num", 0) == 4 or ev.delta > 0) else 1 / 1.02
        self.set_active_col("left" if ev.x / self.view_k < self.w / 2 else "right")
        c = self.circle[self.active_col]
        c["d"] = max(0.02, min(0.20, c["d"] * f))
        self.rebuild()
        self.update_sliders()
        self.redraw()

    def nudge(self, dx, dy):
        c = self.circle[self.active_col]
        c["cx"] += dx / self.w
        c["y0"] += dy / self.h
        self.rebuild()
        self.update_sliders()
        self.redraw()

    def next_slot(self, ev=None):
        return "break"

    def pick_sprite(self, ev):
        x, y = ev.x / self.view_k, ev.y / self.view_k
        key = self._hit(x, y)
        if not key:
            return
        path = filedialog.askopenfilename(
            title=f"选择 {key} 的对比头像图",
            filetypes=[("图片", "*.webp *.png *.jpg *.jpeg"), ("全部", "*.*")])
        if not path:
            return
        self.set_sprite(key, path)
        self.rebuild()   # 素材 bbox 变化 → 框重新推导
        self.redraw()

    # ---- 渲染 ----
    def redraw(self):
        if not hasattr(self, "im"):
            return
        base = self.im.resize((int(self.w * self.view_k), int(self.h * self.view_k)),
                              Image.LANCZOS).convert("RGBA")
        layer = Image.new("RGBA", base.size, (0, 0, 0, 0))
        ld = ImageDraw.Draw(layer)
        a = int(self.alpha.get() * 255)
        for key in self.keys:
            l, t, w, h = self.boxes[key]
            vs = self.view_k
            side = self._side_of(key)
            slot_i = int(key.split("_")[2]) if key.split("_")[2].isdigit() else 1
            ld.rectangle([l * vs, t * vs, (l + w) * vs, (t + h) * vs],
                         outline=(255, 60, 60, 255), width=2)
            if self.show_circle:
                c = self.circle[side]
                ccx = c["cx"] * self.w * vs
                ccy = (c["y0"] + (slot_i - 1) * c["step"]) * self.h * vs
                cr = c["d"] * self.h / 2 * vs
                ld.ellipse([ccx - cr, ccy - cr, ccx + cr, ccy + cr],
                           outline=(80, 180, 255, 255), width=3)
            if self.show_sprites.get():
                sp_img = self.sprite_img[key]
                gl, gt, gw, gh = self.sprites_geo[key]
                sw, sh = int(gw * vs), int(gh * vs)
                spr = sp_img.resize((max(1, sw), max(1, sh)), Image.LANCZOS)
                if key.startswith("right"):
                    spr = spr.transpose(Image.FLIP_LEFT_RIGHT)  # 敌方列表显示的是素材的左右镜像
                tmp = Image.new("RGBA", layer.size, (0, 0, 0, 0))
                tmp.paste(spr, (int(gl * vs), int(gt * vs)), spr)
                tmp = tmp.point(lambda v: int(v * self.alpha.get()) if v else 0)
                layer = Image.alpha_composite(layer, tmp)
                ld = ImageDraw.Draw(layer)
        base = Image.alpha_composite(base, layer)
        self.photo = ImageTk.PhotoImage(base.convert("RGB"))
        self.canvas.delete("all")
        self.canvas.create_image(0, 0, image=self.photo, anchor=tk.NW)
        self.canvas.create_text(12, 12, anchor=tk.NW, fill="yellow",
                                text=f"选中:{self.sel}  {self.w}x{self.h}  档:{self.bucket_name}")

    # ---- 导出 ----
    def export(self):
        prop = {}
        for key in self.keys:
            l, t, w, h = self.boxes[key]
            prop[key] = {"left_ratio": round(l / self.w, 4),
                         "top_ratio": round(t / self.h, 4),
                         "width_ratio": round(w / self.w, 4),
                         "height_ratio": round(h / self.h, 4)}
        # 锚点元数据（供 calibration_geometry.json 合并，实现「标一次 → sync 全档」）
        if self.scene == "lineup":
            anchors = {"lineup": {"left_cx": round(self.circle["left"]["cx"], 5),
                                  "right_cx": round(self.circle["right"]["cx"], 5),
                                  "first_row_cy": round(self.circle["left"]["y0"], 5),
                                  "step": round(self.circle["left"]["step"], 5)}}
        else:
            anchors = {self.scene: {"ally_cx": round(self.circle["left"]["cx"], 5),
                                    "enemy_cx": round(self.circle["right"]["cx"], 5),
                                    "cy": round(self.circle["left"]["y0"], 5)}}
        doc = {"frame": str(self.frame_path), "scene": self.scene,
               "bucket": self.bucket_name, "regions": prop,
               "geometry_anchors": anchors,
               "sprite_layer": {s: {k: round(v, 4) for k, v in self.sp[s].items()} for s in ("left", "right")}}
        OUT_DIR.mkdir(parents=True, exist_ok=True)
        stem = self.frame_path.stem if self.frame_path else "untitled"
        f = OUT_DIR / f"calibration_{self.scene}_{stem}.json"
        f.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
        if self.apply_flag:
            doc2 = json.loads(self.bucket_path.read_text(encoding="utf-8"))
            doc2["regions"].update(prop)
            self.bucket_path.write_text(json.dumps(doc2, ensure_ascii=False, indent=2), encoding="utf-8")
            print("APPLIED ->", self.bucket_path.name)
        print("proposal ->", f)
        print("anchors  ->", json.dumps(anchors, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--frame", default=None, help="可选；不传则启动后点「打开截图」")
    ap.add_argument("--scene", default="lineup", choices=SCENES)
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args()
    root = tk.Tk()
    App(root, args.frame, args.scene, args.apply)
    root.mainloop()


if __name__ == "__main__":
    sys.exit(main())
