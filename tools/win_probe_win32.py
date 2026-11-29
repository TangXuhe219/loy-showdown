# -*- coding: utf-8 -*-
"""Win32 窗口枚举 / 进程映像名 / 矩形读取（`win_probe.py` 的平台绑定层）。

拆分理由（L2-008 行数预算 + 职责单一）：本文件只做「向 Windows 要事实」——
cts 声明、DPI 感知、窗口枚举与矩形读取；**不含任何判定语义**（匹配策略、遮挡判定、
退出码、报告格式都在 `win_probe.py`）。两者口径必须同源，禁止在别处再写一份窗口量测。

为什么不用 pywin32 / psutil / xcap（零新依赖）
--------------------------------------------
M1 采集在提权终端里跑，多一个第三方包就多一个「环境漂移」故障点；这里用到的
user32 / kernel32 调用全部是标准 DLL 导出，ctypes 直连即可，无需安装任何东西。

口径（与 tools/window_capture/main.cpp 同源，L1-016）
---------------------------------------------------
- **物理像素**：取矩形前先设 Per-Monitor-V2 DPI aware。否则在 150% 缩放下（本机实测
  3840x2160 物理 / 2560x1440 逻辑）读到的是逻辑像素，与 gdigrab 抓到的物理帧**不是同一
  坐标系** —— 档位比例换绝对像素会整体偏移（2026-09-20 实证：DPI 未感知的宿主读到
  2560x1440，同一台显示器在 PMv2 下读到 3840x2160）。
- `exe_basename` 与 `desktop/src-tauri/src/lib.rs::process_exe_name` 同口径（`QueryFullProcessImageNameW`
  取映像基名、转小写），供 W-8「目标进程名真机实测」比对，禁另造匹配名。
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
from dataclasses import dataclass

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

GA_ROOT = 2
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

user32.EnumWindows.argtypes = [WNDENUMPROC, wintypes.LPARAM]
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.IsWindowVisible.restype = wintypes.BOOL
user32.IsIconic.argtypes = [wintypes.HWND]
user32.IsIconic.restype = wintypes.BOOL
user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
user32.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
user32.ClientToScreen.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.POINT)]
user32.WindowFromPoint.argtypes = [wintypes.POINT]
user32.WindowFromPoint.restype = wintypes.HWND
user32.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
user32.GetAncestor.restype = wintypes.HWND
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel32.OpenProcess.restype = wintypes.HANDLE
kernel32.QueryFullProcessImageNameW.argtypes = [
    wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)
]
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]


def enable_dpi_awareness() -> str:
    """Per-Monitor-V2（-4）。失败如实返回原因，不冒充已设置。"""
    try:
        if user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):
            return "per_monitor_v2"
    except AttributeError:
        pass
    return "unset(宿主进程可能已设置不同模式)"


def exe_basename(pid: int) -> str:
    """映像基名（小写含扩展名）；与 lib.rs::process_exe_name 同口径。"""
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(1024)
        size = wintypes.DWORD(len(buf))
        if not kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
            return ""
        return buf.value.rsplit("\\", 1)[-1].lower()
    finally:
        kernel32.CloseHandle(handle)


def window_title(hwnd: int) -> str:
    length = user32.GetWindowTextLengthW(hwnd)
    if length <= 0:
        return ""
    buf = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buf, length + 1)
    return buf.value


def root_of(hwnd: int) -> int:
    """顶层根窗口（遮挡判定以根为单位，避免被子控件误判）。"""
    return user32.GetAncestor(hwnd, GA_ROOT) or hwnd


def window_exe(hwnd: int) -> str:
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return exe_basename(pid.value)


def memory_watermark_gb() -> tuple[float, float] | None:
    """(提交内存 GB, 物理内存 GB)；失败返回 None。

    存在的理由（D-02 实证 2026-09-15/09-20）：采集期「提交内存 54GB > 物理 34GB」⇒ 系统回收游戏
    工作集 ⇒ 硬缺页 237× ⇒ 录屏掉到 13~17fps（实测一段 18.4s 录制只有 7.8s / 144 帧），
    离线链的 PTS↔墙钟映射随之被压缩。开火前先看这个数，是保住录制质量的第一道闸门。
    """

    class MemStatus(ctypes.Structure):
        _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]

    st = MemStatus()
    st.dwLength = ctypes.sizeof(MemStatus)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st)):
        return None
    return (st.ullTotalPageFile - st.ullAvailPageFile) / 1e9, st.ullTotalPhys / 1e9


@dataclass(frozen=True)
class WindowInfo:
    hwnd: int
    pid: int
    exe: str
    title: str
    win_rect: tuple[int, int, int, int]      # (x, y, w, h) 含标题栏/边框
    client_size: tuple[int, int]             # 客户区尺寸（= 标定档位键的来源）
    client_origin: tuple[int, int]           # 客户区左上角在屏幕上的物理坐标
    minimized: bool
    iconified: bool


def enumerate_windows() -> list[WindowInfo]:
    """全部「可见 + 有标题」的顶层窗口（物理像素）。"""
    found: list[WindowInfo] = []
    exe_cache: dict[int, str] = {}

    def callback(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd) or user32.GetWindowTextLengthW(hwnd) <= 0:
            return True
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value not in exe_cache:
            exe_cache[pid.value] = exe_basename(pid.value)
        wr, cr, origin = wintypes.RECT(), wintypes.RECT(), wintypes.POINT(0, 0)
        if not user32.GetWindowRect(hwnd, ctypes.byref(wr)):
            return True
        user32.GetClientRect(hwnd, ctypes.byref(cr))
        user32.ClientToScreen(hwnd, ctypes.byref(origin))
        found.append(WindowInfo(
            hwnd=int(hwnd),
            pid=pid.value,
            exe=exe_cache[pid.value],
            title=window_title(hwnd),
            win_rect=(wr.left, wr.top, wr.right - wr.left, wr.bottom - wr.top),
            client_size=(cr.right - cr.left, cr.bottom - cr.top),
            client_origin=(origin.x, origin.y),
            minimized=wr.left < -10000,
            iconified=bool(user32.IsIconic(hwnd)),
        ))
        return True

    user32.EnumWindows(WNDENUMPROC(callback), 0)
    return found
