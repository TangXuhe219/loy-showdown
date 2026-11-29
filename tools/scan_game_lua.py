#!/usr/bin/env python3
"""在运行中的游戏进程内存里搜索 Lua 5.4 字节码块（1b 4c 75 61 54），
用于绕过 luac 容器加密直接取得解密后的明文（伤害/属性公式取证）。

用法：
    python tools/scan_game_lua.py            # 扫描并统计命中
    python tools/scan_game_lua.py --dump DIR # 命中区域落盘到 DIR（每块 64KB）

只读操作：OpenProcess(PROCESS_VM_READ|PROCESS_QUERY_INFORMATION) + ReadProcessMemory，
不写进程、不注入、不改内存。
"""
import ctypes
import ctypes.wintypes as w
import os
import sys

PROCESS_VM_READ = 0x0010
PROCESS_QUERY_INFORMATION = 0x0400
MEM_COMMIT = 0x1000
PAGE_GUARD = 0x100
PAGE_NOACCESS = 0x01
MAGIC = b"\x1bLua"
LUAC54_SIG = b"\x1bLua\x54"  # Lua 5.4


class MEMORY_BASIC_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("BaseAddress", ctypes.c_void_p),
        ("AllocationBase", ctypes.c_void_p),
        ("AllocationProtect", w.DWORD),
        ("RegionSize", ctypes.c_size_t),
        ("State", w.DWORD),
        ("Protect", w.DWORD),
        ("Type", w.DWORD),
    ]


def find_pid(name_part: str) -> int:
    import subprocess

    out = subprocess.run(["tasklist", "/fo", "csv", "/nh"], capture_output=True, text=True,
                         encoding="gbk", errors="ignore").stdout
    for line in out.splitlines():
        cols = [c.strip('"') for c in line.split('","')]
        if len(cols) >= 2 and name_part.lower() in cols[0].lower():
            try:
                return int(cols[1])
            except ValueError:
                continue
    return 0


def main() -> int:
    pid = find_pid("NRC-Win64-Shipping")
    if not pid:
        print("未找到游戏进程（NRC-Win64-Shipping.exe）")
        return 1
    dump_dir = None
    if "--dump" in sys.argv:
        raw_dir = sys.argv[sys.argv.index("--dump") + 1]
        # 路径安全：拒绝含 .. 的入参，规范化后必须落在允许根内（默认 D:\pak_unpack_test）
        if ".." in raw_dir.replace("/", os.sep).split(os.sep):
            print(f"拒绝 --dump 路径（含 ..）：{raw_dir}")
            return 3
        dump_dir = os.path.realpath(raw_dir)
        allowed_root = os.path.realpath(os.environ.get("LOY_SCAN_DUMP_ROOT", r"D:\pak_unpack_test"))
        try:
            inside = os.path.commonpath([dump_dir, allowed_root]) == allowed_root
        except ValueError:  # 跨盘符：commonpath 抛错，视为越界
            inside = False
        if not inside:
            print(f"拒绝 --dump 路径（必须位于 {allowed_root} 之内）：{dump_dir}")
            return 3
        os.makedirs(dump_dir, exist_ok=True)

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
    k32.OpenProcess.restype = w.HANDLE
    k32.VirtualQueryEx.argtypes = [w.HANDLE, ctypes.c_void_p,
                                   ctypes.POINTER(MEMORY_BASIC_INFORMATION), ctypes.c_size_t]
    k32.VirtualQueryEx.restype = ctypes.c_size_t
    k32.ReadProcessMemory.argtypes = [w.HANDLE, ctypes.c_void_p, ctypes.c_void_p,
                                      ctypes.c_size_t, ctypes.POINTER(ctypes.c_size_t)]
    k32.ReadProcessMemory.restype = w.BOOL
    handle = k32.OpenProcess(PROCESS_VM_READ | PROCESS_QUERY_INFORMATION, False, pid)
    if not handle:
        print(f"OpenProcess 失败（可能需要以管理员运行）：err={ctypes.get_last_error()}")
        return 2
    print(f"[pid] {pid} handle={handle}")

    addr = 0
    total = hits = dumped = regions = read_fail = 0
    mbi = MEMORY_BASIC_INFORMATION()
    buf = ctypes.create_string_buffer(1 << 16)
    read = ctypes.c_size_t(0)
    while k32.VirtualQueryEx(handle, ctypes.c_void_p(addr), ctypes.byref(mbi), ctypes.sizeof(mbi)):
        size = mbi.RegionSize
        if size == 0:
            break
        readable = (0x02, 0x04, 0x08, 0x20, 0x40, 0x80)
        if mbi.State == MEM_COMMIT and (mbi.Protect & 0xFF) in readable and not (mbi.Protect & PAGE_GUARD):
            regions += 1
            off = 0
            while off < size:
                chunk = min(len(buf), size - off)
                ok = k32.ReadProcessMemory(handle, ctypes.c_void_p(addr + off),
                                           buf, chunk, ctypes.byref(read))
                if not ok:
                    read_fail += 1
                if ok and read.value:
                    data = buf.raw[: read.value]
                    total += len(data)
                    pos = data.find(MAGIC)
                    while pos != -1:
                        hits += 1
                        if hits <= 5 or data[pos:pos + 5] == LUAC54_SIG:
                            ver = data[pos + 4] if len(data) > pos + 4 else 0
                            print(f"[hit] va=0x{addr + off + pos:x} ver=0x{ver:02x} ctx={data[pos:pos+16].hex(' ')}")
                        if dump_dir and data[pos:pos + 5] == LUAC54_SIG:
                            dumped += 1
                            out = os.path.realpath(
                                os.path.join(dump_dir, f"lua_{addr + off + pos:x}.bin"))
                            try:
                                out_inside = os.path.commonpath([out, dump_dir]) == dump_dir
                            except ValueError:
                                out_inside = False
                            if out_inside:
                                with open(out, "wb") as fh:
                                    fh.write(data[max(0, pos - 4096):])
                        pos = data.find(MAGIC, pos + 1)
                off += chunk
        addr += size
        if addr > 0x7FFFFFFFFFFF:
            break
    k32.CloseHandle(handle)
    print(f"[done] regions={regions} read_fail={read_fail} scanned={total/1048576:.1f}MB "
          f"magic_hits={hits} lua54_dumped={dumped}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
