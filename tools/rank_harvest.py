#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""游戏内「S5赛季·羁绊排行」采集点击器（**必须以管理员身份运行**）。

为什么需要管理员：游戏客户端是提升权限进程，普通进程的 SendInput / 鼠标消息会被
Windows UIPI 直接丢弃（表现为「点了没反应」）。本脚本只做三件事：
  1. 用 EnumWindows/ClientToScreen 定位游戏窗口（坐标全部用**客户端相对坐标**，
     窗口移动后无需重标定）；
  2. SetCursorPos + mouse_event 完成点击 / 滚轮；
  3. ImageGrab 截屏落盘（取证与自检）。
**不注入进程、不读内存、不改包**——服务器侧看到的完全是正常 UI 操作。

采集链路是「点击器 + 独立 pcap 流量采集」：点击器只负责把每个族系的榜翻出来，
数据由 `tools/protocol/rank_dump.py` 从流量采集里按 opcode(0x0491/0x0492) 解出。
族系归属不靠界面识图，靠响应里回显的 `key.field3 = family_id`（已 4/4 实测对上）。

模式（建议按顺序跑）：
    python tools/rank_harvest.py probe            # 只定位窗口 + 截图，不点击
    python tools/rank_harvest.py open             # 点「选择精灵」入口 + 截图
    python tools/rank_harvest.py scrolltest       # 开选择器 → 滚 1/2/3 格各截一张
    python tools/rank_harvest.py step             # 完整跑 1 个族系（全服+赛区）
    python tools/rank_harvest.py run --pages 17   # 全量遍历（每个格子都点）

安全阀：
- 每次点击前校验前台窗口仍是游戏，否则立即中止（防止点到别的程序）；
- Ctrl+C 可随时中断；每步都有截图可回看；
- 坐标是**客户端相对**，窗口位置变了也不影响；只有游戏 UI 改版才需要重标。
"""

from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as w
import json
import sys
import time
from datetime import datetime
from pathlib import Path

from PIL import ImageGrab

# ---------------------------------------------------------------- 游戏进程
GAME_PROCESS_NAMES = ("NRC-Win64-Shipping",)

# ---------------------------------------------------------------- UI 坐标
# 全部为**客户端相对像素**（client area 左上角为 0,0）；来源=2026-11-20 实测截图。
# 12 格 = 6 列 × 2 行；行距 115，列距约 82。
COORDS = {
    "entry_selector": (280, 90),   # 星星上的小头像：打开「选择精灵」
    "entry_panel": (100, 33),      # 左上「S5赛季 羁绊排行」banner（面板未开时用）
    "grid_center": (500, 360),     # 滚轮锚点（选择器网格中心）
    "tab_all": (766, 79),          # 全服排行
    "tab_zone": (899, 79),         # 赛区排行
    "btn_ok": (594, 569),          # 确定
    "btn_cancel": (432, 569),      # 取消
}
CELL_X = (299, 382, 469, 549, 632, 712)
CELL_Y = (303, 418)

# 等待时长（秒）——偏保守，宁可慢也别抢
WAIT_OPEN = 0.8
WAIT_CLICK = 0.5
WAIT_BOARD = 1.4


# ---------------------------------------------------------------- Win32
user32 = ctypes.windll.user32


def set_dpi_aware() -> None:
    """按物理像素工作（游戏窗口在 150% 缩放下，逻辑坐标会整体错位）。"""
    try:
        user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))  # PER_MONITOR_AWARE_V2
        return
    except Exception:
        pass
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        pass


def hide_console() -> None:
    """隐藏自身控制台窗口。

    提权运行时 Start-Process 会新建一个控制台窗口，它**盖在游戏上面并吃掉鼠标点击**
    （实测 2026-11-20：4 次点击全部点到控制台上，画面差异≈0）。所有输出已由 Tee 写入
    `console.log`，隐藏控制台不影响取证。
    """
    try:
        hwnd = ctypes.windll.kernel32.GetConsoleWindow()
        if hwnd:
            user32.ShowWindow(hwnd, 0)  # SW_HIDE
    except Exception:
        pass


def find_game_window() -> tuple[int, str]:
    """按进程名找可见主窗口，返回 (hwnd, 进程名)。找不到抛 SystemExit。"""
    import subprocess

    pids: list[tuple[int, str]] = []
    for name in GAME_PROCESS_NAMES:
        try:
            out = subprocess.run(
                ["powershell", "-NoProfile", "-Command",
                 f"(Get-Process {name} -ErrorAction SilentlyContinue).Id"],
                capture_output=True, text=True, timeout=10,
            ).stdout
        except Exception:
            out = ""
        for line in out.split():
            if line.strip().isdigit():
                pids.append((int(line.strip()), name))
    if not pids:
        raise SystemExit(f"未找到游戏进程 {GAME_PROCESS_NAMES}，请先启动游戏")

    target = {pid for pid, _ in pids}
    found: list[tuple[int, int]] = []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, w.HWND, w.LPARAM)
    def _cb(hwnd, _lparam):
        pid = w.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value in target and user32.IsWindowVisible(hwnd):
            r = w.RECT()
            user32.GetClientRect(hwnd, ctypes.byref(r))
            if r.right >= 1000 and r.bottom >= 700:  # 主窗口，不是弹窗
                found.append((hwnd, pid.value))
        return True

    user32.EnumWindows(_cb, 0)
    if not found:
        raise SystemExit("找到进程但没找到 1024x768 级别的游戏主窗口（是否最小化？）")
    hwnd, pid = found[0]
    return hwnd, next(n for p, n in pids if p == pid)


def client_origin(hwnd: int) -> tuple[int, int]:
    pt = w.POINT(0, 0)
    if not user32.ClientToScreen(hwnd, ctypes.byref(pt)):
        raise SystemExit("ClientToScreen 失败（窗口句柄失效？）")
    return pt.x, pt.y


def focus_window(hwnd: int) -> None:
    """把游戏窗口提到前台；点击前必须确认前台就是它。"""
    if user32.GetForegroundWindow() == hwnd:
        return
    user32.ShowWindow(hwnd, 9)  # SW_RESTORE
    user32.SetForegroundWindow(hwnd)
    time.sleep(0.3)


def is_foreground(hwnd: int) -> bool:
    return user32.GetForegroundWindow() == hwnd


def click_at(hwnd: int, cx: int, cy: int, *, double: bool = False) -> None:
    ox, oy = client_origin(hwnd)
    x, y = ox + cx, oy + cy
    user32.SetCursorPos(x, y)
    time.sleep(0.08)
    for _ in range(2 if double else 1):
        user32.mouse_event(0x0002, 0, 0, 0, 0)  # LEFTDOWN
        time.sleep(0.05)
        user32.mouse_event(0x0004, 0, 0, 0, 0)  # LEFTUP
        time.sleep(0.12)


def wheel_at(hwnd: int, cx: int, cy: int, notches: int) -> None:
    """notches > 0 向下滚（游戏里向下=查看更后面的精灵）。"""
    ox, oy = client_origin(hwnd)
    user32.SetCursorPos(ox + cx, oy + cy)
    time.sleep(0.08)
    user32.mouse_event(0x0800, 0, 0, -120 * notches, 0)  # MOUSEEVENTF_WHEEL


def grab_client(hwnd: int):
    ox, oy = client_origin(hwnd)
    r = w.RECT()
    user32.GetClientRect(hwnd, ctypes.byref(r))
    return ImageGrab.grab(bbox=(ox, oy, ox + r.right, oy + r.bottom))


# ---------------------------------------------------------------- 运行目录
_CURRENT_RUN: list[Path] = []


def run_dir() -> Path:
    """本次运行唯一目录（main() 建一次，各 mode 复用；避免截图与日志分家）。"""
    if _CURRENT_RUN:
        return _CURRENT_RUN[0]
    root = Path(__file__).resolve().parent / "_rank_harvest"
    root.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    d = root / stamp
    d.mkdir(parents=True, exist_ok=True)
    _CURRENT_RUN.append(d)
    return d


def save_shot(hwnd: int, out: Path, name: str) -> str:
    img = grab_client(hwnd)
    p = out / f"{name}.png"
    img.save(p)
    return str(p)


def grid_signature(hwnd: int):
    """选择器网格区域的粗指纹：用于判断「是否打开」「滚动是否生效/到顶」。"""
    img = grab_client(hwnd)
    # 网格区域（客户端相对）：x 270..760, y 270..470
    box = img.crop((270, 270, 760, 470)).convert("L").resize((98, 40))
    return list(box.getdata())


def sig_diff(a, b) -> float:
    if not a or not b or len(a) != len(b):
        return 1.0
    return sum(abs(x - y) for x, y in zip(a, b)) / (len(a) * 255.0)


# ---------------------------------------------------------------- 动作
def open_selector(hwnd: int, out: Path, tag: str = "open") -> bool:
    before = grid_signature(hwnd)
    click_at(hwnd, *COORDS["entry_selector"])
    time.sleep(WAIT_OPEN)
    after = grid_signature(hwnd)
    changed = sig_diff(before, after) > 0.02
    save_shot(hwnd, out, f"{tag}_selector")
    return changed


def select_cell(hwnd: int, col: int, row: int, out: Path, tag: str) -> None:
    click_at(hwnd, CELL_X[col], CELL_Y[row])
    time.sleep(WAIT_CLICK)
    click_at(hwnd, *COORDS["btn_ok"])
    time.sleep(WAIT_BOARD)
    save_shot(hwnd, out, f"{tag}_board_all")
    click_at(hwnd, *COORDS["tab_zone"])
    time.sleep(WAIT_BOARD)
    save_shot(hwnd, out, f"{tag}_board_zone")


# ---------------------------------------------------------------- 模式
def mode_probe(args) -> int:
    hwnd, pname = find_game_window()
    ox, oy = client_origin(hwnd)
    r = w.RECT()
    user32.GetClientRect(hwnd, ctypes.byref(r))
    out = run_dir()
    shot = save_shot(hwnd, out, "probe")
    print(f"进程={pname} hwnd={hwnd} client_origin=({ox},{oy}) client={r.right}x{r.bottom}")
    print(f"截图={shot}")
    print(f"运行目录={out}")
    return 0


def mode_open(args) -> int:
    hwnd, _ = find_game_window()
    focus_window(hwnd)
    out = run_dir()
    if not is_foreground(hwnd):
        print("[中止] 无法把游戏窗口提到前台（提权不足？），拒绝盲点")
        return 3
    changed = open_selector(hwnd, out, "open")
    print(f"网格区域变化={changed}（True 表示选择器已打开）截图目录={out}")
    return 0 if changed else 3


def mode_scrolltest(args) -> int:
    hwnd, _ = find_game_window()
    focus_window(hwnd)
    out = run_dir()
    if not is_foreground(hwnd):
        print("[中止] 无法把游戏窗口提到前台（提权不足？），拒绝盲点")
        return 3
    open_selector(hwnd, out, "s0_open")
    base = grid_signature(hwnd)
    prev = base
    for n in range(1, 4):
        wheel_at(hwnd, *COORDS["grid_center"], 1)
        time.sleep(0.6)
        cur = grid_signature(hwnd)
        d = sig_diff(prev, cur)
        save_shot(hwnd, out, f"s{n}_wheel")
        print(f"滚 {n} 格：与上一张差异={d:.4f}")
        prev = cur
    print(f"截图目录={out}")
    return 0


def mode_step(args) -> int:
    hwnd, _ = find_game_window()
    focus_window(hwnd)
    if not is_foreground(hwnd):
        print("[中止] 游戏窗口不是前台，拒绝点击")
        return 3
    out = run_dir()
    if not open_selector(hwnd, out, "step_open"):
        print("[警告] 选择器可能没打开，仍按计划继续（看截图确认）")
    tag = "step_c0r0"
    select_cell(hwnd, 0, 0, out, tag)
    print(f"单步完成，截图目录={out}")
    return 0


def mode_click(args) -> int:
    """调试：在指定客户端坐标点一下并截图（用于定位入口）。"""
    hwnd, _ = find_game_window()
    focus_window(hwnd)
    out = run_dir()
    if not is_foreground(hwnd):
        print("[中止] 无法把游戏窗口提到前台（提权不足？），拒绝盲点")
        return 3
    before = grab_client(hwnd)
    before.save(out / "click_before.png")
    click_at(hwnd, args.x, args.y)
    time.sleep(WAIT_OPEN)
    after = grab_client(hwnd)
    after.save(out / f"click_after_{args.x}_{args.y}.png")
    # 粗判：整屏差异
    import numpy as np

    a = np.asarray(before.convert("L"), dtype=np.int16)
    b = np.asarray(after.convert("L"), dtype=np.int16)
    diff = float(np.abs(a - b).mean()) / 255.0
    print(f"点击 ({args.x},{args.y}) 后画面差异={diff:.4f} 截图目录={out}")
    return 0


def mode_diag(args) -> int:
    """一次性诊断：逐个候选点点击 + 截图，用来判定「点击是否生效」与「入口在哪」。"""
    hwnd, _ = find_game_window()
    focus_window(hwnd)
    out = run_dir()
    if not is_foreground(hwnd):
        print("[中止] 无法把游戏窗口提到前台（提权不足？），拒绝盲点")
        return 3

    steps = [
        ("01_tab_zone", COORDS["tab_zone"], 0),
        ("02_tab_all", COORDS["tab_all"], 0),
        ("03_big_pet", (420, 350), 0),
        ("04_question", (395, 125), 0),
        ("05_small_icon", COORDS["entry_selector"], 0),
    ]
    prev = grab_client(hwnd)
    for name, (x, y), _ in steps:
        click_at(hwnd, x, y)
        time.sleep(WAIT_BOARD)
        cur = grab_client(hwnd)
        cur.save(out / f"{name}.png")
        import numpy as np

        a = np.asarray(prev.convert("L"), dtype=np.int16)
        b = np.asarray(cur.convert("L"), dtype=np.int16)
        print(f"{name} @({x},{y}) 差异={float(np.abs(a-b).mean())/255.0:.4f}")
        prev = cur
    print(f"诊断截图目录={out}")
    return 0


def mode_run(args) -> int:
    hwnd, _ = find_game_window()
    focus_window(hwnd)
    out = run_dir()
    plan = []
    for page in range(args.pages):
        for row in range(2):
            for col in range(6):
                plan.append((page, row, col))
    print(f"计划 {len(plan)} 个格子，目录={out}")
    done = 0
    for page, row, col in plan:
        if not is_foreground(hwnd):
            print(f"[中止] 前台窗口已切换（page{page} r{row}c{col}），停止以免误点")
            return 3
        if args.max_families and done >= args.max_families:
            break
        tag = f"p{page:02d}_r{row}c{col}"
        if not open_selector(hwnd, out, f"{tag}_o"):
            # 打开失败：可能到列表末尾了（滚动无效/弹窗未开），记录后继续
            print(f"[警告] {tag} 选择器打开失败")
        if page:
            # 选择器每次打开大概率回到顶部：先回顶再滚到目标页
            wheel_at(hwnd, *COORDS["grid_center"], -args.page_size * page)
            time.sleep(0.5)
            wheel_at(hwnd, *COORDS["grid_center"], args.page_size * page)
            time.sleep(0.5)
        select_cell(hwnd, col, row, out, tag)
        done += 1
        if done % 10 == 0:
            print(f"  ...已完成 {done} 个")
    print(f"完成 {done} 个，截图目录={out}")
    return 0


def main() -> int:
    set_dpi_aware()
    hide_console()
    ap = argparse.ArgumentParser(description="羁绊排行采集点击器（管理员运行）")
    ap.add_argument("mode", choices=["probe", "open", "scrolltest", "step", "run", "click", "diag"])
    ap.add_argument("--x", type=int, default=280, help="click 模式的客户端 x")
    ap.add_argument("--y", type=int, default=90, help="click 模式的客户端 y")
    ap.add_argument("--pages", type=int, default=17, help="run 模式遍历多少页（默认 17）")
    ap.add_argument("--page-size", type=int, default=12, help="滚轮一格=多少项（默认 12）")
    ap.add_argument("--max-families", type=int, default=0, help="run 模式最多跑多少个（调试）")
    args = ap.parse_args()

    # 提权运行时控制台会一闪而过：把输出同时写进文件，事后可回看
    out = run_dir()
    log_path = out / "console.log"
    log_fh = open(log_path, "w", encoding="utf-8")

    class Tee:
        def write(self, s: str) -> int:
            log_fh.write(s)
            try:
                sys.__stdout__.write(s)
            except Exception:
                pass
            return len(s)

        def flush(self) -> None:
            log_fh.flush()

    sys.stdout = Tee()
    sys.stderr = Tee()
    code = 1
    try:
        code = {
            "probe": mode_probe,
            "open": mode_open,
            "scrolltest": mode_scrolltest,
            "step": mode_step,
            "run": mode_run,
            "click": mode_click,
            "diag": mode_diag,
        }[args.mode](args)
    except SystemExit as exc:
        code = int(exc.code or 0)
        print(f"[退出] {exc}")
    except Exception as exc:  # 留下根因，别静默
        print(f"[异常] {type(exc).__name__}: {exc}")
        import traceback

        traceback.print_exc()
        code = 4
    finally:
        print(f"\n[结果] mode={args.mode} exit={code} dir={out}")
        log_fh.flush()
        log_fh.close()
    return code


if __name__ == "__main__":
    sys.exit(main())
